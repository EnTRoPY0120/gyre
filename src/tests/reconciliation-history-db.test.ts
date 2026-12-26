import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { migrateDatabase } from '../lib/server/db/migrate.js';
import * as schema from '../lib/server/db/schema.js';
import { MS_PER_DAY, MS_PER_HOUR } from '../lib/server/utils/time.js';
import { importFresh } from './helpers/import-fresh';

type CleanupModule = typeof import('../lib/server/kubernetes/flux/reconciliation-cleanup.js');
type TrackerModule = typeof import('../lib/server/kubernetes/flux/reconciliation-tracker.js');
type HistoryModule = typeof import('../lib/server/kubernetes/flux/history.js');

const { reconciliationHistory } = schema;
const LIVE_SPEC = { path: './live' };

let sqlite: Database.Database;
let db: ReturnType<typeof drizzle<typeof schema>>;

interface Entry {
	id: string;
	daysAgo: number;
	/** null: an entry without a snapshot. */
	spec?: string | null;
	status?: 'success' | 'failure' | 'unknown';
	name?: string;
	clusterId?: string;
	createdDaysAgo?: number;
}

function insert(...entries: Entry[]) {
	const date = (daysAgo: number) => new Date(Date.now() - daysAgo * MS_PER_DAY);
	for (const { id, daysAgo, spec = 'a', status = 'success', ...rest } of entries) {
		db.insert(reconciliationHistory)
			.values({
				id,
				resourceType: 'Kustomization',
				namespace: 'flux-system',
				name: rest.name ?? 'app',
				clusterId: rest.clusterId ?? 'in-cluster',
				status,
				specSnapshot: spec === null ? null : JSON.stringify({ path: spec }),
				reconcileCompletedAt: date(daysAgo),
				createdAt: date(rest.createdDaysAgo ?? daysAgo)
			})
			.run();
	}
}

/** Many entries of one kind, one hour apart, the newest first. */
function insertMany(count: number, prefix: string, entry: Omit<Entry, 'id'>) {
	insert(
		...Array.from({ length: count }, (_, i) => ({
			...entry,
			id: `${prefix}-${i}`,
			daysAgo: entry.daysAgo + (i * MS_PER_HOUR) / MS_PER_DAY
		}))
	);
}

const tenTimes = <T>(make: (i: number) => T) => Array.from({ length: 10 }, (_, i) => make(i));

async function runCleanup() {
	vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] });
	const { scheduleCleanup } = await importFresh<CleanupModule>(
		'../lib/server/kubernetes/flux/reconciliation-cleanup.js'
	);
	scheduleCleanup();
	// The first cleanup starts 5 to 35 minutes after startup.
	await vi.advanceTimersByTimeAsync(MS_PER_HOUR);
	vi.useRealTimers();
}

const remaining = () =>
	db
		.select({ id: reconciliationHistory.id })
		.from(reconciliationHistory)
		.all()
		.map(({ id }) => id)
		.sort();

const getTimeline = async (options = {}) => {
	const { getReconciliationHistory } = await importFresh<TrackerModule>(
		'../lib/server/kubernetes/flux/reconciliation-tracker.js'
	);
	const history = await getReconciliationHistory(
		'Kustomization',
		'flux-system',
		'app',
		'in-cluster',
		options
	);
	return history.map(({ id }) => id);
};

beforeEach(() => {
	sqlite = new Database(':memory:');
	migrateDatabase(sqlite);
	db = drizzle(sqlite, { schema });
	vi.doMock('../lib/server/db/index.js', () => ({ getDbSync: () => db }));
	vi.doMock('../lib/server/kubernetes/client.js', () => ({
		getCustomObjectsApi: async () => ({
			getNamespacedCustomObject: async () => ({ metadata: {}, spec: LIVE_SPEC })
		})
	}));
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.resetModules();
	sqlite.close();
});

describe('cleanup of the version history', () => {
	test.each<{ name: string; entries: Entry[]; kept: string[] }>([
		{
			name: 'the last version that worked stays, however many failures came after it',
			entries: [
				{ id: 'older', daysAgo: 500 },
				{ id: 'good', daysAgo: 400 },
				{ id: 'old-failure', daysAgo: 380, status: 'failure', spec: 'b' },
				{ id: 'failure', daysAgo: 370, status: 'failure' }
			],
			kept: ['failure', 'good']
		},
		{
			name: 'an entry without a snapshot does not count as a version',
			entries: [
				{ id: 'good', daysAgo: 200 },
				{ id: 'no-snapshot', daysAgo: 100, spec: null },
				{ id: 'manual', daysAgo: 1, spec: null, status: 'unknown' }
			],
			kept: ['good', 'manual']
		},
		{
			name: 'the last ten versions that did not fail stay, with one entry each',
			entries: Array.from({ length: 12 }, (_, i): Entry[] => [
				{ id: `v${i}`, daysAgo: 400 + i * 10, spec: `v${i}` },
				{ id: `v${i}-repeat`, daysAgo: 405 + i * 10, spec: `v${i}` },
				{ id: `v${i}-failed`, daysAgo: 401 + i * 10, spec: `failed-${i}`, status: 'failure' }
			]).flat(),
			kept: tenTimes((i) => `v${i}`)
		},
		{
			// A source that is edited keeps its artifact, and with it the completion time.
			name: 'the age of an entry counts from when it was recorded',
			entries: [
				{ id: 'first', daysAgo: 400 },
				{ id: 'bad-edit', daysAgo: 400, createdDaysAgo: 0.4, spec: 'b', status: 'failure' },
				{ id: 'undone', daysAgo: 400, createdDaysAgo: 0.3 },
				{ id: 'bad-edit-2', daysAgo: 400, createdDaysAgo: 0.2, spec: 'c', status: 'failure' },
				{ id: 'undone-2', daysAgo: 400, createdDaysAgo: 0.1 }
			],
			kept: ['bad-edit', 'bad-edit-2', 'undone', 'undone-2']
		},
		{
			name: 'resources and clusters do not share their versions',
			entries: [
				{ id: 'good', daysAgo: 300 },
				{ id: 'failed', daysAgo: 100, spec: 'b', status: 'failure' },
				...tenTimes((i) => ({ id: `app-${i}`, daysAgo: 200, name: `app-${i}` })),
				...tenTimes((i) => ({ id: `cluster-${i}`, daysAgo: 200, clusterId: `cluster-${i}` }))
			],
			kept: [...tenTimes((i) => `app-${i}`), ...tenTimes((i) => `cluster-${i}`), 'failed', 'good']
		}
	])('$name', async ({ entries, kept }) => {
		insert(...entries);
		await runCleanup();
		expect(remaining()).toEqual(kept);
	});

	test('the limit per resource keeps the newest entries and the last versions that worked', async () => {
		insert({ id: 'previous', daysAgo: 60, spec: 'a' }, { id: 'good', daysAgo: 50, spec: 'b' });
		insertMany(100, 'failure', { daysAgo: 10, status: 'failure', spec: 'c' });
		// Editing a source keeps its completion time, so only the creation time tells which is newer.
		insert(
			{ id: 'tie-older', daysAgo: 5, spec: 'd', status: 'failure', createdDaysAgo: 5 },
			{ id: 'tie-newer', daysAgo: 5, spec: 'e', status: 'failure', createdDaysAgo: 4 }
		);
		insertMany(99, 'manual', { daysAgo: 0, status: 'unknown', spec: null });
		await runCleanup();

		const ids = remaining();
		expect(ids).toHaveLength(102);
		expect(ids.filter((id) => !id.startsWith('manual'))).toEqual(['good', 'previous', 'tie-newer']);
	});
});

describe('versions behind many newer entries', () => {
	beforeEach(() => {
		insert(
			{ id: 'failed-long-ago', daysAgo: 60, spec: 'a', status: 'failure' },
			{ id: 'good', daysAgo: 50, spec: 'b' },
			{ id: 'other-app', daysAgo: 40, spec: 'x', name: 'other' },
			{ id: 'current', daysAgo: 30, spec: 'c', status: 'failure' }
		);
		insertMany(120, 'manual', { daysAgo: 1, status: 'unknown', spec: null });
	});

	test('are at the end of the timeline, unless the caller sets a limit or a filter', async () => {
		const timeline = await getTimeline();
		expect(timeline).toHaveLength(102);
		expect(timeline.slice(99)).toEqual(['manual-99', 'current', 'good']);

		expect(await getTimeline({ limit: 100 })).toHaveLength(100);
		expect(await getTimeline({ status: 'unknown' })).toHaveLength(100);
	});

	test('can be rolled back to', async () => {
		const { rollbackResource } = await importFresh<HistoryModule>(
			'../lib/server/kubernetes/flux/history.js'
		);
		const rollback = (id: string) =>
			rollbackResource('Kustomization', 'flux-system', 'app', id, undefined, true);

		// Not part of the default timeline, but a caller with a higher limit sees it.
		expect(await rollback('failed-long-ago')).toMatchObject({
			historyEntry: { id: 'failed-long-ago' },
			patch: [{ op: 'replace', path: '/spec', value: { path: 'a' } }, {}]
		});
		await expect(rollback('other-app')).rejects.toThrow('No history entry found');
	});
});
