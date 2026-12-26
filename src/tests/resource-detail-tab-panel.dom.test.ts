import { flushSync, mount, tick, unmount } from 'svelte';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';

vi.mock('$app/env', () => ({ browser: false, dev: false }));
vi.mock('$app/env/public', () => ({ PUBLIC_LOG_LEVEL: undefined }));
import ResourceDetailTabPanel from '../lib/components/resources/ResourceDetailTabPanel.svelte';
import {
	TabLoader,
	TabRequestSlot,
	type TabFetcher
} from '../lib/components/resources/tab-loader.svelte.js';
import type { DiffError } from '../lib/components/resources/tabs/DiffTab.svelte';
import type { TabId } from '../lib/config/tabs.js';
import type { FluxResource } from '../lib/types/flux.js';
import type { ManagedObjectsResponse } from '../lib/types/managed-objects.js';
import type { DiffResponse, K8sEvent, ReconciliationEntry } from '../lib/types/resource.js';

type RequestError = { message: string };

const mounted: Array<ReturnType<typeof mount>> = [];

// jsdom has no ResizeObserver; VirtualList (events, logs) needs one.
beforeAll(() => {
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		}
	);
});

afterAll(() => {
	vi.unstubAllGlobals();
});

afterEach(() => {
	for (const component of mounted.splice(0)) unmount(component);
	document.body.replaceChildren();
});

const resource = {
	apiVersion: 'kustomize.toolkit.fluxcd.io/v1',
	kind: 'Kustomization',
	metadata: { name: 'apps', namespace: 'flux-system' },
	spec: {},
	status: { conditions: [] }
} as unknown as FluxResource;

const event: K8sEvent = {
	type: 'Warning',
	reason: 'ReconciliationFailed',
	message: 'kustomize build failed: missing base',
	count: 2,
	firstTimestamp: '2026-11-30T10:00:00Z',
	lastTimestamp: '2026-11-30T10:05:00Z',
	involvedObject: { kind: 'Kustomization', name: 'apps', namespace: 'flux-system', uid: 'u1' },
	source: { component: 'kustomize-controller' }
};

const historyEntry: ReconciliationEntry = {
	id: 'hist-1',
	revision: 'main@sha1:0123456789abcdef',
	status: 'success',
	readyStatus: 'True',
	readyReason: 'ReconciliationSucceeded',
	readyMessage: 'Applied revision',
	reconcileCompletedAt: '2026-11-30T10:00:00Z',
	durationMs: 1200,
	triggerType: 'automatic',
	errorMessage: null,
	specSnapshot: null
};

function loader<T, E>(initial: () => T, fetch: TabFetcher<T, E>, slot: TabRequestSlot) {
	return new TabLoader<T, E>({ initial, fetch, slot });
}

function createLoaders(
	overrides: {
		events?: TabFetcher<{ events: K8sEvent[] }, RequestError>;
		history?: TabFetcher<{ timeline: ReconciliationEntry[] }, RequestError>;
	} = {}
) {
	const slot = new TabRequestSlot();
	return {
		events: loader<{ events: K8sEvent[] }, RequestError>(
			() => ({ events: [] }),
			overrides.events ?? (async () => ({ response: { events: [event] } })),
			slot
		),
		logs: loader<{ logs: string }, RequestError>(
			() => ({ logs: '' }),
			async () => ({
				response: {
					logs: '{"level":"error","msg":"apply failed for apps","ts":"2026-11-30T10:00:00Z"}'
				}
			}),
			slot
		),
		history: loader<{ timeline: ReconciliationEntry[] }, RequestError>(
			() => ({ timeline: [] }),
			overrides.history ?? (async () => ({ response: { timeline: [historyEntry] } })),
			slot
		),
		diff: loader<DiffResponse, DiffError>(
			() => ({ diffs: [] }),
			async () => ({ error: { code: 'DIFF_FAILED', message: 'dry-run rejected the manifest' } }),
			slot
		),
		managed: loader<ManagedObjectsResponse, RequestError>(
			() => ({
				resource: { kind: '', namespace: '', name: '' },
				inventoryAvailable: true,
				totalCount: 0,
				truncated: false,
				items: [],
				timestamp: 0
			}),
			async () => ({
				response: {
					resource: { kind: 'Kustomization', namespace: 'flux-system', name: 'apps' },
					inventoryAvailable: true,
					totalCount: 1,
					truncated: false,
					items: [
						{
							id: 'apps_podinfo_apps_Deployment',
							apiVersion: 'apps/v1',
							group: 'apps',
							kind: 'Deployment',
							namespace: 'apps',
							name: 'podinfo',
							health: 'progressing',
							message: '1 of 2 replicas ready'
						}
					],
					timestamp: Date.now()
				}
			}),
			slot
		)
	};
}

async function renderTab(activeTab: TabId, loaders: ReturnType<typeof createLoaders>) {
	const target = document.createElement('div');
	document.body.append(target);
	mounted.push(
		mount(ResourceDetailTabPanel, {
			target,
			props: {
				activeTab,
				resource,
				resourceType: 'kustomizations',
				resourceKey: 'apps',
				...loaders,
				showRawLogs: false,
				onRollback: () => {}
			}
		})
	);
	await tick();
	return target;
}

describe('resource detail tab panel', () => {
	test.each([
		['events', 'kustomize build failed: missing base'],
		['logs', 'apply failed for apps'],
		['history', 'ReconciliationSucceeded: Applied revision'],
		['diff', 'dry-run rejected the manifest'],
		['managed', '1 of 2 replicas ready']
	] as const)('renders what the %s loader returned', async (tab, expected) => {
		const loaders = createLoaders();
		await loaders[tab].load();

		const target = await renderTab(tab, loaders);

		expect(target.querySelector(`#${tab}-panel`)).not.toBeNull();
		expect(target.textContent).toContain(expected);
	});

	test('the filter of the history does not change which version is current', async () => {
		const entry = (id: string, overrides: Partial<ReconciliationEntry>): ReconciliationEntry => ({
			...historyEntry,
			id,
			readyMessage: id,
			specSnapshot: '{}',
			...overrides
		});
		const loaders = createLoaders({
			history: async () => ({
				response: {
					timeline: [
						entry('manual', { status: 'unknown', triggerType: 'manual', specSnapshot: null }),
						entry('broken', { status: 'failure' }),
						entry('good', {}),
						entry('older', {})
					]
				}
			})
		});
		await loaders.history.load();
		const target = await renderTab('history', loaders);
		const shown = () =>
			[...target.querySelectorAll('.border.p-4')].map((card) => {
				const id = card.textContent?.match(/Succeeded: (\w+)/)?.[1];
				if (card.textContent?.includes('CURRENT')) return `${id} (current)`;
				return card.querySelector('button') ? `${id} (rollback)` : id;
			});
		const filter = (label: string) => {
			target.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)?.click();
			flushSync();
		};

		expect(shown()).toEqual(['manual', 'broken (current)', 'good (rollback)', 'older (rollback)']);
		filter('Show successful reconciliations');
		expect(shown()).toEqual(['good (rollback)', 'older (rollback)']);
		filter('Show failed reconciliations');
		expect(shown()).toEqual(['broken (current)']);
	});

	test('shows a load error and reloads with force when refreshed', async () => {
		const fetchEvents = vi
			.fn<TabFetcher<{ events: K8sEvent[] }, RequestError>>()
			.mockResolvedValueOnce({ error: { message: 'Failed to fetch events: Forbidden' } })
			.mockResolvedValueOnce({ response: { events: [event] } });
		const loaders = createLoaders({ events: fetchEvents });
		await loaders.events.load();

		const target = await renderTab('events', loaders);
		expect(target.textContent).toContain('Failed to fetch events: Forbidden');

		const refresh = [...target.querySelectorAll('button')].find((button) =>
			button.textContent?.includes('Refresh')
		);
		expect(refresh).toBeDefined();
		refresh?.click();
		await vi.waitFor(() => expect(loaders.events.fetched).toBe(true));
		flushSync();

		expect(fetchEvents).toHaveBeenLastCalledWith(expect.any(AbortSignal), true);
		expect(target.textContent).toContain('kustomize build failed: missing base');
	});
});
