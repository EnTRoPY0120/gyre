import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import * as actualClient from '../lib/server/kubernetes/client.js';
import * as actualConstants from '../lib/server/config/constants.js';
import * as actualMetrics from '../lib/server/metrics.js';
import { getAllResourceTypes } from '../lib/server/kubernetes/flux/resources.js';
import { importFresh } from './helpers/import-fresh';

// Suppress console noise - must be before imports
vi.spyOn(console, 'log').mockImplementation(() => {});
vi.spyOn(console, 'warn').mockImplementation(() => {});
vi.spyOn(console, 'error').mockImplementation(() => {});

// Mock listFluxResources to control what resources are returned
let mockResources: any[] = [];
let mockListFluxResources: (resourceType: string, clusterId?: string) => Promise<any>;
let listCalls: Array<{ resourceType: string; clusterId?: string }> = [];
type EventsModule = typeof import('../lib/server/events.js');
import type { SSEEvent } from '../lib/server/events.js';
let subscribe: EventsModule['subscribe'];
let mockCaptureReconciliation: ReturnType<typeof vi.fn>;
let pollMetricIncrements: Array<{ clusterId: string; resourceType: string; status: string }>;
let throwOnStatusGaugeSet = false;
let removeStatusGauge: ReturnType<typeof vi.fn>;

function applyEventMocks(opts: { settlingPeriodMs: number; gaugeThrows?: boolean }) {
	throwOnStatusGaugeSet = opts.gaugeThrows ?? false;
	vi.doMock('../lib/server/kubernetes/client.js', () => ({
		...actualClient,
		listFluxResources: (resourceType: string, clusterId?: string) =>
			mockListFluxResources(resourceType, clusterId)
	}));
	vi.doMock('../lib/server/metrics.js', () => ({
		...actualMetrics,
		resourcePollsTotal: {
			labels: (clusterId: string, resourceType: string, status: string) => ({
				inc: () => pollMetricIncrements.push({ clusterId, resourceType, status })
			})
		},
		resourceUpdatesTotal: { labels: () => ({ inc: () => {} }) },
		sseSubscribersGauge: { labels: () => ({ set: () => {} }), reset: () => {} },
		activeWorkersGauge: { set: () => {} },
		fluxResourceStatusGauge: {
			labels: () => ({
				set: () => {
					if (throwOnStatusGaugeSet) throw new Error('status gauge unavailable');
				}
			}),
			remove: (...labels: string[]) => removeStatusGauge(...labels)
		}
	}));
	vi.doMock('../lib/server/kubernetes/flux/reconciliation-tracker.js', () => ({
		captureReconciliation: mockCaptureReconciliation
	}));
	vi.doMock('../lib/server/config/constants.js', () => ({
		...actualConstants,
		SETTLING_PERIOD_MS: opts.settlingPeriodMs,
		POLL_INTERVAL_MS: 50,
		HEARTBEAT_INTERVAL_MS: 10000
	}));
	vi.doMock('../lib/server/logger.js', () => ({
		logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
	}));
}

beforeEach(async () => {
	mockResources = [];
	listCalls = [];
	mockListFluxResources = async (resourceType, clusterId) => {
		listCalls.push({ resourceType, clusterId });
		return { items: mockResources };
	};
	mockCaptureReconciliation = vi.fn(async () => {});
	removeStatusGauge = vi.fn();
	pollMetricIncrements = [];
	applyEventMocks({ settlingPeriodMs: -1 });
	const eventsModule = await importFresh<EventsModule>('../lib/server/events.js');
	subscribe = eventsModule.subscribe;
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.resetModules();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeResource(
	name: string,
	namespace: string,
	resourceVersion: string,
	readyStatus = 'True',
	revision = 'rev-1'
) {
	return {
		metadata: { name, namespace, resourceVersion, generation: 1, uid: 'test-uid' },
		status: {
			observedGeneration: 1,
			conditions: [
				{ type: 'Ready', status: readyStatus, reason: 'Reconciled', message: 'Applied revision' }
			],
			lastAppliedRevision: revision
		}
	};
}

function wait(ms: number) {
	return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

// Unique cluster ID generator to isolate each test's worker
let testCounter = 0;
function uniqueClusterId(label: string) {
	return `test-${label}-${++testCounter}-${Date.now()}`;
}

// ---------------------------------------------------------------------------
// subscribe() - basic behavior
// ---------------------------------------------------------------------------
// Each test calls unsub() to stop the worker cleanly.
// ---------------------------------------------------------------------------

describe('subscribe()', () => {
	test('subscriber receives CONNECTED event immediately on subscribe', () => {
		const events: SSEEvent[] = [];
		const clusterId = uniqueClusterId('connected');
		const unsub = subscribe((e) => events.push(e), clusterId);
		try {
			expect(events).toHaveLength(1);
			expect(events[0].type).toBe('CONNECTED');
			expect(events[0].clusterId).toBe(clusterId);
		} finally {
			unsub();
		}
	});

	test('worker starts when first subscriber subscribes (poll runs and delivers events)', async () => {
		const events: SSEEvent[] = [];
		const clusterId = uniqueClusterId('worker-start');

		const unsub = subscribe((e) => events.push(e), clusterId);
		try {
			await wait(120);
			mockResources = [makeResource('my-app', 'flux-system', 'v1')];
			await wait(120);
			// CONNECTED is sent synchronously; ADDED comes from the poll worker
			expect(events.some((e) => e.type === 'CONNECTED')).toBe(true);
			expect(events.some((e) => e.type === 'ADDED')).toBe(true);
		} finally {
			unsub();
		}
	});

	test('tells every subscriber once from when on the changes to a type are reported', async () => {
		const first: SSEEvent[] = [];
		const later: SSEEvent[] = [];
		const clusterId = uniqueClusterId('synced');
		const syncedTypes = (events: SSEEvent[]) =>
			events.filter((e) => e.type === 'SYNCED').map((e) => e.resourceType);

		const unsubFirst = subscribe((e) => first.push(e), clusterId);
		expect(syncedTypes(first)).toEqual([]);
		await wait(120);
		const unsubLater = subscribe((e) => later.push(e), clusterId);
		const laterAtOnce = syncedTypes(later);
		await wait(120);

		try {
			expect(laterAtOnce).toEqual(getAllResourceTypes());
			expect(later[0]?.type).toBe('CONNECTED');
			expect(syncedTypes(later)).toEqual(getAllResourceTypes());
			expect(syncedTypes(first)).toEqual(getAllResourceTypes());
		} finally {
			unsubFirst();
			unsubLater();
		}
	});

	test('unsubscribe function returned; calling it removes subscriber', async () => {
		const events: SSEEvent[] = [];
		const clusterId = uniqueClusterId('unsub');
		mockResources = [];

		const unsub = subscribe((e) => events.push(e), clusterId);
		// CONNECTED arrives synchronously
		expect(events).toHaveLength(1);

		// Unsubscribe before the poll delivers any more events
		unsub();

		// Add resources and wait — should receive no further events
		mockResources = [makeResource('my-app', 'flux-system', 'v1')];
		await wait(150);

		// Still only the 1 CONNECTED event from before the unsubscribe
		expect(events).toHaveLength(1);
	});

	test('worker stops when last subscriber unsubscribes', async () => {
		const events: SSEEvent[] = [];
		const clusterId = uniqueClusterId('worker-stop');
		mockResources = [];

		const unsub = subscribe((e) => events.push(e), clusterId);
		await wait(100);
		const countBeforeUnsub = events.length;

		// Unsubscribe — this is the last (and only) subscriber
		unsub();

		// Resources appear, but worker should be stopped
		mockResources = [makeResource('my-app', 'flux-system', 'v1')];
		await wait(150);

		// No new events should have arrived after unsubscribe
		expect(events.length).toBe(countBeforeUnsub);
	});

	test('multiple subscribers all receive broadcast events', async () => {
		const events1: SSEEvent[] = [];
		const events2: SSEEvent[] = [];
		const clusterId = uniqueClusterId('multi');
		mockResources = [];

		const unsub1 = subscribe((e) => events1.push(e), clusterId);
		const unsub2 = subscribe((e) => events2.push(e), clusterId);
		await wait(120);

		// Set resources and wait for poll
		mockResources = [makeResource('my-app', 'flux-system', 'v1')];
		await wait(150);

		try {
			// Both received CONNECTED synchronously
			expect(events1[0].type).toBe('CONNECTED');
			expect(events2[0].type).toBe('CONNECTED');

			// Both should have received the same number of ADDED events
			const addedIn1 = events1.filter((e) => e.type === 'ADDED').length;
			const addedIn2 = events2.filter((e) => e.type === 'ADDED').length;
			expect(addedIn1).toBe(addedIn2);
			expect(addedIn1).toBeGreaterThan(0);
		} finally {
			unsub1();
			unsub2();
		}
	});
});

// ---------------------------------------------------------------------------
// Poll change detection
// ---------------------------------------------------------------------------

describe('Poll change detection', () => {
	test('resource processing rejection increments poll error metric', async () => {
		const events: SSEEvent[] = [];
		const clusterId = uniqueClusterId('processing-error');
		throwOnStatusGaugeSet = true;
		mockResources = [makeResource('my-app', 'flux-system', 'v1')];

		const unsub = subscribe((e) => events.push(e), clusterId);
		await wait(150);

		try {
			expect(
				pollMetricIncrements.some(
					(metric) =>
						metric.clusterId === clusterId &&
						metric.resourceType === 'GitRepository' &&
						metric.status === 'error'
				)
			).toBe(true);
			expect(
				pollMetricIncrements.some(
					(metric) =>
						metric.clusterId === clusterId &&
						metric.resourceType === 'GitRepository' &&
						metric.status === 'success'
				)
			).toBe(false);
		} finally {
			unsub();
		}
	});

	test('resource with changed resourceVersion broadcasts MODIFIED event', async () => {
		const events: SSEEvent[] = [];
		const clusterId = uniqueClusterId('modified');

		// Start with resource at v1
		mockResources = [makeResource('my-app', 'flux-system', 'v1')];
		const unsub = subscribe((e) => events.push(e), clusterId);

		// Wait for first poll to record the resource in lastStates
		await wait(150);

		// Update resourceVersion and revision
		mockResources = [makeResource('my-app', 'flux-system', 'v2', 'True', 'rev-2')];
		await wait(150);

		try {
			const modified = events.filter((e) => e.type === 'MODIFIED');
			expect(modified.length).toBeGreaterThan(0);
		} finally {
			unsub();
		}
	});

	test('spec-only edits refresh subscribers without storing a notification', async () => {
		const events: SSEEvent[] = [];
		const clusterId = uniqueClusterId('spec-only');
		mockResources = [{ ...makeResource('my-app', 'flux-system', 'v1'), spec: { suspend: false } }];
		const unsub = subscribe((event) => events.push(event), clusterId);
		await wait(120);
		const initialHistoryCalls = mockCaptureReconciliation.mock.calls.length;

		mockResources = [{ ...makeResource('my-app', 'flux-system', 'v1'), spec: { suspend: true } }];
		await wait(120);

		try {
			const modified = events.filter(
				(event) => event.type === 'MODIFIED' && event.resourceType === 'GitRepository'
			);
			expect(modified).toHaveLength(1);
			expect(modified[0]?.notify).toBe(false);
			expect(mockCaptureReconciliation).toHaveBeenCalledTimes(initialHistoryCalls);
		} finally {
			unsub();
		}
	});

	test('an edit of a resource without a Ready condition goes to the history without a notification', async () => {
		const events: SSEEvent[] = [];
		const makeAlert = (resourceVersion: string, generation: number, eventSeverity: string) => ({
			metadata: { name: 'alert', namespace: 'flux-system', resourceVersion, generation },
			spec: { eventSeverity }
		});
		const captured = () =>
			mockCaptureReconciliation.mock.calls
				.map(([options]) => options)
				.filter((options) => options.resourceType === 'Alert')
				.map((options) => options.resource.spec.eventSeverity);

		mockResources = [makeAlert('v1', 1, 'info')];
		const unsub = subscribe((event) => events.push(event), uniqueClusterId('no-ready-edit'));
		await wait(120);
		mockResources = [makeAlert('v2', 2, 'error')];
		await wait(120);

		try {
			expect(captured()).toEqual(['info', 'error']);
			expect(
				events
					.filter((event) => event.type === 'MODIFIED' && event.resourceType === 'Alert')
					.map((event) => event.notify)
			).toEqual([false]);
		} finally {
			unsub();
		}
	});

	test('an edit that was seen before the Ready condition disappeared goes to the history', async () => {
		const repository = makeResource('charts', 'flux-system', 'v1');
		const oci = { type: 'oci' };
		mockResources = [{ ...repository, spec: { type: 'default' } }];
		const unsub = subscribe(() => {}, uniqueClusterId('ready-gone'));
		await wait(120);
		const metadata = { ...repository.metadata, generation: 2 };
		mockResources = [{ ...repository, metadata, spec: oci }];
		await wait(120);
		mockCaptureReconciliation.mockClear();
		mockResources = [{ metadata: { ...metadata, resourceVersion: 'v3' }, spec: oci, status: {} }];
		await wait(120);

		try {
			const types = mockCaptureReconciliation.mock.calls.map(([options]) => options.resourceType);
			expect(types).toEqual(getAllResourceTypes());
		} finally {
			unsub();
		}
	});

	test('a resource that was created again between two polls goes to the history', async () => {
		const events: SSEEvent[] = [];
		const repository = makeResource('my-app', 'flux-system', 'v1');
		mockResources = [{ ...repository, spec: { interval: '1m' } }];
		const unsub = subscribe((event) => events.push(event), uniqueClusterId('created-again'));
		await wait(120);
		mockCaptureReconciliation.mockClear();
		const metadata = { ...repository.metadata, resourceVersion: 'v2', uid: 'new-uid' };
		mockResources = [{ ...repository, metadata, spec: { interval: '5m' } }];
		await wait(120);

		try {
			const types = mockCaptureReconciliation.mock.calls.map(([options]) => options.resourceType);
			expect(types).toEqual(getAllResourceTypes());
			expect(
				events.filter((event) => event.type === 'MODIFIED').every((event) => event.notify === false)
			).toBe(true);
		} finally {
			unsub();
		}
	});

	test('unchanged resources emit no MODIFIED event or reconciliation history', async () => {
		const events: SSEEvent[] = [];
		const clusterId = uniqueClusterId('unchanged');
		mockResources = [makeResource('my-app', 'flux-system', 'v1')];
		const unsub = subscribe((event) => events.push(event), clusterId);
		await wait(120);
		const historyCallsAfterAdd = mockCaptureReconciliation.mock.calls.length;
		await wait(120);

		try {
			expect(
				events.filter(
					(event) => event.type === 'MODIFIED' && event.resourceType === 'GitRepository'
				)
			).toHaveLength(0);
			expect(mockCaptureReconciliation).toHaveBeenCalledTimes(historyCallsAfterAdd);
		} finally {
			unsub();
		}
	});

	test('polls every supported Flux type sequentially', async () => {
		const clusterId = uniqueClusterId('all-resource-types');
		const unsub = subscribe(() => {}, clusterId);
		await wait(120);

		try {
			const firstCycleTypes = listCalls
				.slice(0, getAllResourceTypes().length)
				.map((call) => call.resourceType);
			expect(firstCycleTypes).toEqual(getAllResourceTypes());
		} finally {
			unsub();
		}
	});

	test('403/404 failures preserve cached state and retry after the type cooldown', async () => {
		const events: SSEEvent[] = [];
		const clusterId = uniqueClusterId('cooldown');
		let responseMode: 'success' | 'failure' | 'corrected' = 'success';
		let clock = Date.now();
		const originalNow = Date.now;
		vi.spyOn(Date, 'now').mockImplementation(() => clock);
		mockListFluxResources = async (resourceType) => {
			listCalls.push({ resourceType });
			if (resourceType === 'GitRepository' && responseMode === 'failure') {
				throw Object.assign(new Error('API unavailable'), { response: { statusCode: 404 } });
			}
			if (resourceType === 'GitRepository' && responseMode === 'corrected') {
				return {
					items: [{ ...makeResource('cached', 'flux-system', 'v2'), spec: { suspend: true } }]
				};
			}
			return { items: [makeResource('cached', 'flux-system', 'v1')] };
		};
		const unsub = subscribe((event) => events.push(event), clusterId);
		await wait(120);
		responseMode = 'failure';
		await wait(120);

		try {
			const failedCallCount = listCalls.filter(
				(call) => call.resourceType === 'GitRepository'
			).length;
			expect(
				events.some((event) => event.type === 'DELETED' && event.resourceType === 'GitRepository')
			).toBe(false);
			await wait(120);
			expect(listCalls.filter((call) => call.resourceType === 'GitRepository')).toHaveLength(
				failedCallCount
			);

			clock = originalNow() + 60_001;
			responseMode = 'corrected';
			await wait(120);
			expect(
				listCalls.filter((call) => call.resourceType === 'GitRepository').length
			).toBeGreaterThan(failedCallCount);
			expect(
				events.some(
					(event) =>
						event.type === 'MODIFIED' &&
						event.resourceType === 'GitRepository' &&
						event.notify === false
				)
			).toBe(true);
		} finally {
			unsub();
		}
	});

	test('unavailable-type cooldowns are isolated by cluster', async () => {
		const clusterWithFailure = uniqueClusterId('cooldown-isolated-a');
		const healthyCluster = uniqueClusterId('cooldown-isolated-b');
		mockListFluxResources = async (resourceType, clusterId) => {
			listCalls.push({ resourceType, clusterId });
			if (clusterId === clusterWithFailure && resourceType === 'GitRepository') {
				throw Object.assign(new Error('forbidden'), { code: 403 });
			}
			return { items: [] };
		};
		const unsubscribeFailedCluster = subscribe(() => {}, clusterWithFailure);
		const unsubscribeHealthyCluster = subscribe(() => {}, healthyCluster);
		await wait(180);

		try {
			const failedClusterCalls = listCalls.filter(
				(call) => call.clusterId === clusterWithFailure && call.resourceType === 'GitRepository'
			);
			const healthyClusterCalls = listCalls.filter(
				(call) => call.clusterId === healthyCluster && call.resourceType === 'GitRepository'
			);
			expect(failedClusterCalls).toHaveLength(1);
			expect(healthyClusterCalls.length).toBeGreaterThan(1);
		} finally {
			unsubscribeFailedCluster();
			unsubscribeHealthyCluster();
		}
	});

	test('a pending unavailable-type response after stop does not continue polling', async () => {
		let rejectGitRepository!: (error: Error) => void;
		const pending = new Promise<never>((_resolve, reject) => {
			rejectGitRepository = reject;
		});
		mockListFluxResources = async (resourceType) => {
			listCalls.push({ resourceType });
			if (resourceType === 'GitRepository') return pending;
			return { items: [] };
		};
		const unsub = subscribe(() => {}, uniqueClusterId('stop-pending'));
		await wait(20);
		unsub();
		rejectGitRepository(Object.assign(new Error('forbidden'), { code: 403 }));
		await wait(80);

		expect(listCalls.map((call) => call.resourceType)).toEqual(['GitRepository']);
	});

	test('resource disappearing from poll broadcasts DELETED event', async () => {
		const events: SSEEvent[] = [];
		const clusterId = uniqueClusterId('deleted');

		// Start with a resource present
		mockResources = [makeResource('my-app', 'flux-system', 'v1')];
		const unsub = subscribe((e) => events.push(e), clusterId);

		// Wait for first poll
		await wait(150);

		// Remove the resource
		mockResources = [];
		await wait(150);

		try {
			const deleted = events.filter((e) => e.type === 'DELETED');
			expect(deleted.length).toBeGreaterThan(0);
		} finally {
			unsub();
		}
	});

	test('new resource after settling period broadcasts ADDED event', async () => {
		const events: SSEEvent[] = [];
		const clusterId = uniqueClusterId('added-settle');

		// Start with no resources
		mockResources = [];
		const unsub = subscribe((e) => events.push(e), clusterId);

		// Wait for initial poll (empty)
		await wait(150);

		// Add a resource — with SETTLING_PERIOD_MS=-1 it should be notified immediately
		mockResources = [makeResource('new-app', 'flux-system', 'v1')];
		await wait(150);

		try {
			const added = events.filter((e) => e.type === 'ADDED');
			expect(added.length).toBeGreaterThan(0);
		} finally {
			unsub();
		}
	});

	test('resource removed before settling is cleaned up without DELETED broadcast', async () => {
		vi.resetModules();
		applyEventMocks({ settlingPeriodMs: 60_000 });
		const eventsModule = await importFresh<EventsModule>('../lib/server/events.js');
		const subscribeWithSettling = eventsModule.subscribe;

		const events: SSEEvent[] = [];
		const clusterId = uniqueClusterId('removed-before-settle');
		const unsub = subscribeWithSettling((e) => events.push(e), clusterId);
		await wait(120);

		mockResources = [makeResource('new-app', 'flux-system', 'v1')];
		await wait(150);

		mockResources = [];
		await wait(150);

		try {
			expect(events.some((e) => e.type === 'ADDED')).toBe(false);
			expect(events.some((e) => e.type === 'DELETED')).toBe(false);
		} finally {
			unsub();
		}
	});

	test('stopping the worker removes the status metric of a resource that is still settling', async () => {
		vi.resetModules();
		applyEventMocks({ settlingPeriodMs: 60_000 });
		const eventsModule = await importFresh<EventsModule>('../lib/server/events.js');
		const clusterId = uniqueClusterId('stopped-before-settle');
		const unsub = eventsModule.subscribe(() => {}, clusterId);
		await wait(120);
		mockResources = [makeResource('new-app', 'flux-system', 'v1')];
		await wait(120);

		unsub();

		const labels = [clusterId, 'GitRepository', 'flux-system', 'new-app', 'Ready'];
		expect(removeStatusGauge).toHaveBeenCalledWith(...labels);
	});

	test('resource seen during settling is announced exactly once after the period elapses (GH #411)', async () => {
		vi.resetModules();
		applyEventMocks({ settlingPeriodMs: 300 });
		const eventsModule = await importFresh<EventsModule>('../lib/server/events.js');
		const subscribeWithSettling = eventsModule.subscribe;

		const events: SSEEvent[] = [];
		const clusterId = uniqueClusterId('settling-boundary');
		const isGitRepo = (e: SSEEvent) => e.resourceType === 'GitRepository';
		const unsub = subscribeWithSettling((e) => events.push(e), clusterId);

		try {
			await wait(120);
			mockResources = [makeResource('settling-app', 'flux-system', 'v1', 'True', 'rev-1')];

			// Inside the settling window: nothing is announced, even when the resource changes.
			await wait(120);
			mockResources = [makeResource('settling-app', 'flux-system', 'v2', 'True', 'rev-2')];
			await wait(120);
			expect(events.filter((e) => isGitRepo(e) && e.type === 'ADDED')).toHaveLength(0);
			expect(events.filter((e) => isGitRepo(e) && e.type === 'MODIFIED')).toHaveLength(0);

			// Past the settling window: announced exactly once, not on every subsequent poll.
			await wait(350);
			expect(events.filter((e) => isGitRepo(e) && e.type === 'ADDED')).toHaveLength(1);

			// Once settled, normal change notifications resume.
			const eventsAfterSettle = events.length;
			mockResources = [makeResource('settling-app', 'flux-system', 'v3', 'True', 'rev-3')];
			await wait(150);
			const modified = events
				.slice(eventsAfterSettle)
				.filter((e) => isGitRepo(e) && e.type === 'MODIFIED');
			expect(modified.length).toBeGreaterThan(0);
			expect(events.filter((e) => isGitRepo(e) && e.type === 'ADDED')).toHaveLength(1);
		} finally {
			unsub();
		}
	});

	test('captureReconciliation failure does not block ADDED event broadcast', async () => {
		const events: SSEEvent[] = [];
		const clusterId = uniqueClusterId('reconciliation-failure');
		mockCaptureReconciliation.mockRejectedValueOnce(new Error('history unavailable'));

		const unsub = subscribe((e) => events.push(e), clusterId);
		await wait(120);
		mockResources = [makeResource('new-app', 'flux-system', 'v1')];
		await wait(120);

		try {
			expect(mockCaptureReconciliation).toHaveBeenCalled();
			expect(events.some((e) => e.type === 'ADDED')).toBe(true);
		} finally {
			unsub();
		}
	});

	test('transient Unknown ready status refreshes subscribers without notification', async () => {
		const events: SSEEvent[] = [];
		const clusterId = uniqueClusterId('unknown-transient');

		// Start with a healthy resource
		mockResources = [makeResource('my-app', 'flux-system', 'v1', 'True', 'rev-1')];
		const unsub = subscribe((e) => events.push(e), clusterId);

		// Wait for first poll to record the resource
		await wait(150);
		const eventsAfterFirstPoll = events.length;

		// Transition to Unknown (transient) - same revision, no failure
		mockResources = [makeResource('my-app', 'flux-system', 'v2', 'Unknown', 'rev-1')];
		await wait(150);

		try {
			const modifiedAfter = events
				.slice(eventsAfterFirstPoll)
				.filter((e) => e.type === 'MODIFIED' && e.resourceType === 'GitRepository');
			expect(modifiedAfter).toHaveLength(1);
			expect(modifiedAfter[0]?.notify).toBe(false);
		} finally {
			unsub();
		}
	});

	test('transient Unknown ready status with changed revision waits for stable notification', async () => {
		const events: SSEEvent[] = [];
		const clusterId = uniqueClusterId('unknown-revision-transient');

		mockResources = [makeResource('my-app', 'flux-system', 'v1', 'True', 'rev-1')];
		const unsub = subscribe((e) => events.push(e), clusterId);

		await wait(150);
		const eventsAfterFirstPoll = events.length;

		mockResources = [makeResource('my-app', 'flux-system', 'v2', 'Unknown', 'rev-2')];
		await wait(150);

		const modifiedWhileUnknown = events
			.slice(eventsAfterFirstPoll)
			.filter((e) => e.type === 'MODIFIED' && e.resourceType === 'GitRepository');

		mockResources = [makeResource('my-app', 'flux-system', 'v3', 'True', 'rev-2')];
		await wait(150);

		try {
			const stableModified = events
				.slice(eventsAfterFirstPoll)
				.filter(
					(e) => e.type === 'MODIFIED' && e.resourceType === 'GitRepository' && e.notify !== false
				);
			expect(modifiedWhileUnknown).toHaveLength(1);
			expect(modifiedWhileUnknown[0]?.notify).toBe(false);
			expect(stableModified).toHaveLength(1);
			expect(stableModified[0]?.notify).toBeUndefined();
		} finally {
			unsub();
		}
	});

	test('failed resources recover with notification after passing through transient Unknown', async () => {
		const events: SSEEvent[] = [];
		const clusterId = uniqueClusterId('failed-recovery');
		mockResources = [makeResource('recovering-app', 'flux-system', 'v1', 'True', 'rev-1')];
		const unsub = subscribe((event) => events.push(event), clusterId);
		await wait(120);
		const historyAfterAdd = mockCaptureReconciliation.mock.calls.length;

		mockResources = [makeResource('recovering-app', 'flux-system', 'v2', 'False', 'rev-1')];
		await wait(120);
		const historyAfterFailure = mockCaptureReconciliation.mock.calls.length;
		mockResources = [makeResource('recovering-app', 'flux-system', 'v3', 'Unknown', 'rev-1')];
		await wait(120);
		const historyAfterTransient = mockCaptureReconciliation.mock.calls.length;
		mockResources = [makeResource('recovering-app', 'flux-system', 'v4', 'True', 'rev-1')];
		await wait(120);

		try {
			const modified = events.filter(
				(event) => event.type === 'MODIFIED' && event.resourceType === 'GitRepository'
			);
			expect(historyAfterFailure).toBeGreaterThan(historyAfterAdd);
			expect(historyAfterTransient).toBe(historyAfterFailure);
			expect(mockCaptureReconciliation.mock.calls.length).toBeGreaterThan(historyAfterTransient);
			expect(modified).toHaveLength(3);
			expect(modified.map((event) => event.notify)).toEqual([undefined, false, undefined]);
		} finally {
			unsub();
		}
	});

	test('resource becoming False (failed) triggers notification', async () => {
		const events: SSEEvent[] = [];
		const clusterId = uniqueClusterId('failed');

		// Start with healthy resource
		mockResources = [makeResource('my-app', 'flux-system', 'v1', 'True', 'rev-1')];
		const unsub = subscribe((e) => events.push(e), clusterId);

		// Wait for first poll
		await wait(150);

		// Resource fails with same revision but status becomes False
		mockResources = [
			{
				metadata: {
					name: 'my-app',
					namespace: 'flux-system',
					resourceVersion: 'v2',
					generation: 1,
					uid: 'test-uid'
				},
				status: {
					observedGeneration: 1,
					conditions: [
						{
							type: 'Ready',
							status: 'False',
							reason: 'ReconciliationFailed',
							message: 'Apply failed: error'
						}
					],
					lastAppliedRevision: 'rev-1' // same revision, failure
				}
			}
		];
		await wait(150);

		try {
			const modified = events.filter((e) => e.type === 'MODIFIED');
			expect(modified.length).toBeGreaterThan(0);
		} finally {
			unsub();
		}
	});
});

// ---------------------------------------------------------------------------
// Resources that exist before the worker starts
// ---------------------------------------------------------------------------

describe('Baseline of the first poll', () => {
	const resourceEvents = (events: SSEEvent[]) =>
		events.filter((e) => e.resourceType === 'GitRepository' && e.resource);
	const capturedRevisions = () =>
		mockCaptureReconciliation.mock.calls
			.map(([options]) => options)
			.filter((options) => options.resourceType === 'GitRepository')
			.map((options) => options.resource.status.lastAppliedRevision);

	test('existing resources go to the history without an event, also after a restart', async () => {
		const events: SSEEvent[] = [];
		const clusterId = uniqueClusterId('baseline');
		mockResources = [makeResource('my-app', 'flux-system', 'v1', 'True', 'rev-1')];
		const unsubFirst = subscribe((e) => events.push(e), clusterId);
		await wait(120);
		unsubFirst();

		// Changed while nobody watched
		mockResources = [makeResource('my-app', 'flux-system', 'v2', 'True', 'rev-2')];
		const unsub = subscribe((e) => events.push(e), clusterId);
		await wait(120);

		try {
			expect(resourceEvents(events)).toEqual([]);
			expect(capturedRevisions()).toEqual(['rev-1', 'rev-2']);
		} finally {
			unsub();
		}
	});

	test.each(['the list request', 'processing the list'])(
		'a type gets its baseline later when %s fails at first',
		async (failure) => {
			const events: SSEEvent[] = [];
			let failing = true;
			throwOnStatusGaugeSet = failure === 'processing the list';
			mockResources = [makeResource('old-app', 'flux-system', 'v1')];
			mockListFluxResources = async () => {
				if (failing && failure === 'the list request') throw new Error('timeout');
				return { items: mockResources };
			};
			const unsub = subscribe((e) => events.push(e), uniqueClusterId('late-baseline'));

			try {
				await wait(120);
				expect(events.some((e) => e.type === 'SYNCED')).toBe(false);

				failing = false;
				throwOnStatusGaugeSet = false;
				await wait(120);
				expect(resourceEvents(events)).toEqual([]);
				expect(capturedRevisions()).toHaveLength(1);

				mockResources = [...mockResources, makeResource('new-app', 'flux-system', 'v1')];
				await wait(120);
				expect(resourceEvents(events)).toMatchObject([
					{ type: 'ADDED', resource: { metadata: { name: 'new-app' } } }
				]);
			} finally {
				unsub();
			}
		}
	);

	test('a resource that is reconciling goes to the history once its outcome is known', async () => {
		const events: SSEEvent[] = [];
		mockResources = [makeResource('my-app', 'flux-system', 'v1', 'Unknown', 'rev-1')];
		const unsub = subscribe((e) => events.push(e), uniqueClusterId('baseline-reconciling'));

		try {
			await wait(120);
			expect(capturedRevisions()).toEqual([]);

			mockResources = [makeResource('my-app', 'flux-system', 'v2', 'True', 'rev-1')];
			await wait(120);
			expect(capturedRevisions()).toEqual(['rev-1']);
			expect(resourceEvents(events)).toMatchObject([{ type: 'MODIFIED', notify: false }]);
		} finally {
			unsub();
		}
	});
});

test('a poll with many changes lets the server send them in between', async () => {
	const names = Array.from({ length: 50 }, (_, i) => `app-${i}`);
	const makeAll = (version: string) =>
		names.map((name) => makeResource(name, 'flux-system', version, 'True', version));
	let eventsInARow = 0;
	let longestRow = 0;
	let received = 0;
	mockResources = makeAll('v1');
	const unsub = subscribe((e) => {
		if (e.resourceType !== 'GitRepository' || !e.resource) return;
		received++;
		longestRow = Math.max(longestRow, ++eventsInARow);
		// Sockets are written to in the same phase as other I/O, not between two microtasks.
		setImmediate(() => (eventsInARow = 0));
	}, uniqueClusterId('burst'));

	try {
		await wait(150);
		mockResources = makeAll('v2');
		await wait(150);
		mockResources = [];
		await wait(150);
		expect(received).toBe(100);
		expect(longestRow).toBeLessThan(5);
	} finally {
		unsub();
	}
});
