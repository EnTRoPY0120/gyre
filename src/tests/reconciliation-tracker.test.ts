import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { FluxResource } from '../lib/server/kubernetes/flux/types.js';
import { importFresh } from './helpers/import-fresh';

type TrackerModule = typeof import('../lib/server/kubernetes/flux/reconciliation-tracker.js');

const insertValues = vi.fn();
const findFirst = vi.fn();
const loggerError = vi.fn();

const db = {
	query: { reconciliationHistory: { findFirst } },
	insert: vi.fn(() => ({ values: insertValues }))
};

let captureReconciliation: TrackerModule['captureReconciliation'];

function makeResource(overrides: Partial<FluxResource> = {}): FluxResource {
	return {
		apiVersion: 'source.toolkit.fluxcd.io/v1',
		kind: 'GitRepository',
		metadata: {
			name: 'app',
			namespace: 'flux-system',
			labels: { team: 'platform' },
			annotations: { owner: 'sre' }
		},
		spec: { interval: '5m' },
		status: {
			lastAppliedRevision: 'rev-2',
			lastAttemptedRevision: 'rev-1',
			conditions: [
				{
					type: 'Ready',
					status: 'True',
					reason: 'Reconciled',
					message: 'Applied revision',
					lastTransitionTime: '2026-01-01T00:00:00.000Z'
				}
			],
			artifact: {
				path: 'artifact.tar.gz',
				url: 'https://example.test/artifact.tar.gz',
				revision: 'rev-2',
				lastUpdateTime: '2026-01-01T00:00:05.000Z'
			}
		},
		...overrides
	};
}

function captureOptions(resource?: FluxResource) {
	return {
		resourceType: 'GitRepository' as const,
		namespace: 'flux-system',
		name: 'app',
		clusterId: 'cluster-1',
		resource,
		triggerType: 'automatic' as const
	};
}

beforeEach(async () => {
	insertValues.mockReset();
	findFirst.mockReset().mockResolvedValue(null);
	db.insert.mockClear();
	loggerError.mockReset();

	vi.doMock('../lib/server/db/index.js', () => ({ getDbSync: () => db }));
	vi.doMock('../lib/server/logger.js', () => ({
		logger: { error: loggerError }
	}));

	({ captureReconciliation } = await importFresh<TrackerModule>(
		'../lib/server/kubernetes/flux/reconciliation-tracker.js'
	));
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.resetModules();
});

describe('captureReconciliation', () => {
	test('persists outcome fields, snapshots, and calculated duration', async () => {
		await captureReconciliation(captureOptions(makeResource()));

		expect(insertValues).toHaveBeenCalledOnce();
		const entry = insertValues.mock.calls[0][0];
		expect(entry).toMatchObject({
			resourceType: 'GitRepository',
			namespace: 'flux-system',
			name: 'app',
			clusterId: 'cluster-1',
			revision: 'rev-2',
			previousRevision: 'rev-1',
			status: 'success',
			readyStatus: 'True',
			readyReason: 'Reconciled',
			readyMessage: 'Applied revision',
			durationMs: 5000,
			triggerType: 'automatic'
		});
		expect(JSON.parse(entry.specSnapshot)).toEqual({ interval: '5m' });
		expect(JSON.parse(entry.metadataSnapshot)).toEqual({
			labels: { team: 'platform' },
			annotations: { owner: 'sre' }
		});
	});

	test('skips a recorded outcome only while it is still the latest one', async () => {
		const specSnapshot = JSON.stringify({ interval: '5m' });
		findFirst.mockResolvedValue({ id: 'existing', specSnapshot, status: 'success' });
		await captureReconciliation(captureOptions(makeResource()));
		expect(insertValues).not.toHaveBeenCalled();

		// The same outcome again, but another spec was in place in between.
		findFirst
			.mockResolvedValueOnce({ id: 'existing', specSnapshot, status: 'success' })
			.mockResolvedValueOnce({
				id: 'latest',
				specSnapshot: JSON.stringify({ interval: '1m' }),
				status: 'success'
			});
		await captureReconciliation(captureOptions(makeResource()));
		expect(insertValues).toHaveBeenCalledOnce();

		// The same spec, but it was recorded before it had an outcome, or it failed in between.
		for (const status of ['unknown', 'failure']) {
			findFirst
				.mockResolvedValueOnce({ id: 'existing', specSnapshot, status: 'success' })
				.mockResolvedValueOnce({ id: 'latest', specSnapshot, status });
			await captureReconciliation(captureOptions(makeResource()));
		}
		expect(insertValues).toHaveBeenCalledTimes(3);
	});

	test('records a resource without a revision again only when its outcome is new', async () => {
		const ready = {
			type: 'Ready',
			status: 'True',
			reason: 'Succeeded',
			message: 'Latest tag is 1.0.0',
			lastTransitionTime: '2026-01-01T00:00:00Z'
		};
		const capture = (condition: Partial<typeof ready>) =>
			captureReconciliation(
				captureOptions(makeResource({ status: { conditions: [{ ...ready, ...condition }] } }))
			);

		await capture({});
		findFirst.mockResolvedValue(insertValues.mock.calls[0][0]);
		await capture({});
		expect(insertValues).toHaveBeenCalledOnce();

		await capture({ message: 'Latest tag is 1.1.0' });
		await capture({ lastTransitionTime: '2026-01-02T00:00:00Z' });
		expect(insertValues).toHaveBeenCalledTimes(3);

		// Without a status, as with an Alert or a resource that was just created again, only a new spec counts.
		await captureReconciliation(captureOptions(makeResource({ status: undefined })));
		expect(insertValues).toHaveBeenCalledTimes(3);
		const edited = makeResource({ status: undefined, spec: { interval: '1m' } });
		await captureReconciliation(captureOptions(edited));
		expect(insertValues).toHaveBeenCalledTimes(4);
	});

	test('persists trigger-only entries without stale resource state', async () => {
		await captureReconciliation({
			...captureOptions(),
			resource: undefined,
			triggerType: 'manual',
			triggeredByUserId: 'user-1'
		});

		const entry = insertValues.mock.calls[0][0];
		expect(entry).toMatchObject({
			revision: null,
			previousRevision: null,
			status: 'unknown',
			readyStatus: null,
			reconcileStartedAt: null,
			durationMs: null,
			specSnapshot: null,
			metadataSnapshot: null,
			triggerType: 'manual',
			triggeredByUser: 'user-1',
			errorMessage: null,
			stalledReason: null
		});
		expect(entry.reconcileCompletedAt).toBeInstanceOf(Date);
	});

	test('swallows database failures and logs the capture error', async () => {
		insertValues.mockRejectedValue(new Error('database unavailable'));

		await expect(captureReconciliation(captureOptions(makeResource()))).resolves.toBeUndefined();
		expect(loggerError).toHaveBeenCalledWith(
			expect.any(Error),
			'[ReconciliationTracker] Failed to capture reconciliation'
		);
	});
});
