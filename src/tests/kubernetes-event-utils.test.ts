import * as k8s from '@kubernetes/client-node';
import { afterEach, describe, expect, test, vi } from 'vitest';

const cluster = vi.hoisted(() => ({ listEventForAllNamespaces: vi.fn() }));
vi.mock('../lib/server/kubernetes/client.js', async (importOriginal) => ({
	...(await importOriginal<typeof import('../lib/server/kubernetes/client.js')>()),
	getCoreV1Api: async () => cluster
}));
import { getAllRecentEvents } from '../lib/server/kubernetes/events.js';
import {
	compareEventsByRecentTimestamp,
	isFluxEvent,
	mapKubernetesEvent
} from '../lib/server/kubernetes/event-utils.js';

function makeEvent(overrides: Partial<k8s.CoreV1Event> = {}): k8s.CoreV1Event {
	return {
		type: 'Normal',
		reason: 'Reconciled',
		message: 'ok',
		count: 1,
		involvedObject: { kind: 'Kustomization', name: 'app', namespace: 'flux-system', uid: 'uid' },
		source: { component: 'kustomize-controller' },
		...overrides
	} as k8s.CoreV1Event;
}

describe('Kubernetes event helpers', () => {
	test('maps event fields and fallback timestamps', () => {
		const timestamp = new Date('2026-08-21T00:00:00.000Z');
		// The Kubernetes client returns this field as text.
		const eventTime = '2026-08-21T00:00:00.000000Z' as unknown as Date;
		const event = mapKubernetesEvent(makeEvent({ eventTime }), true);
		expect(event.lastTimestamp).toBe(timestamp.toISOString());
		expect(event.involvedObject.name).toBe('app');
	});

	test('recognizes Flux events and sorts newest first', () => {
		const fluxEvent = makeEvent();
		const otherEvent = makeEvent({
			involvedObject: { kind: 'Pod', name: 'pod', namespace: 'default', uid: 'pod-uid' },
			source: { component: 'scheduler' }
		});
		expect(isFluxEvent(fluxEvent)).toBe(true);
		expect(isFluxEvent(otherEvent)).toBe(false);

		const newer = mapKubernetesEvent(
			makeEvent({ lastTimestamp: new Date('2026-08-21T00:02:00.000Z') })
		);
		const older = mapKubernetesEvent(
			makeEvent({ lastTimestamp: new Date('2026-08-21T00:01:00.000Z') })
		);
		expect(compareEventsByRecentTimestamp(newer, older)).toBeLessThan(0);
	});
});

describe('recent Flux events of a busy cluster', () => {
	afterEach(() => vi.useRealTimers());

	/** Like the API server: it applies the selector, then returns pages in storage order. */
	function serveEvents(all: k8s.CoreV1Event[], onPage = () => {}) {
		cluster.listEventForAllNamespaces.mockReset().mockImplementation(async (options) => {
			onPage();
			const excluded = String(options.fieldSelector ?? '')
				.split(',')
				.map((term) => /^involvedObject\.kind!=(\w+)$/.exec(term)?.[1]);
			const matches = all.filter(({ involvedObject }) => !excluded.includes(involvedObject.kind));
			const start = Number(options._continue ?? 0);
			const end = start + options.limit;
			return {
				items: matches.slice(start, end),
				metadata: { _continue: end < matches.length ? String(end) : '' }
			};
		});
	}

	const START = Date.parse('2026-08-21T00:00:00.000Z');
	const eventAt = (seconds: number, kind: string, component: string) =>
		makeEvent({
			message: String(seconds),
			lastTimestamp: new Date(START + seconds * 1000),
			involvedObject: { kind, name: 'app', namespace: 'apps', uid: 'uid' },
			source: { component }
		});

	test('returns the newest Flux events up to the documented maximum', async () => {
		const pods = Array.from({ length: 20_000 }, (_, i) => eventAt(i, 'Pod', 'kubelet'));
		const others = Array.from({ length: 700 }, (_, i) => eventAt(i, 'Certificate', 'cert-manager'));
		// The newest is neither first nor last in storage order.
		const flux = Array.from({ length: 1200 }, (_, i) =>
			eventAt((i * 7) % 1200, 'HelmRelease', 'helm-controller')
		);
		const leader = eventAt(5000, 'Lease', 'source-controller-7d9c-abcde_1f2e');
		serveEvents([...pods, ...others, ...flux, leader]);

		const { events, incomplete } = await getAllRecentEvents(1000);

		expect(incomplete).toBe(false);
		expect(events.map(({ message }) => Number(message))).toEqual([
			5000,
			...Array.from({ length: 999 }, (_, i) => 1199 - i)
		]);
		expect(cluster.listEventForAllNamespaces).toHaveBeenCalledTimes(4);
	});

	test('stops after the time limit and says that events can be missing', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const flux = Array.from({ length: 5000 }, (_, i) => eventAt(i, 'Bucket', 'source-controller'));
		serveEvents(flux, () => vi.setSystemTime(Date.now() + 8000));

		const { events, incomplete } = await getAllRecentEvents(2);

		expect(incomplete).toBe(true);
		expect(events.map(({ message }) => message)).toEqual(['1499', '1498']);
	});

	test('keeps what it found when a later page fails', async () => {
		const flux = Array.from({ length: 600 }, (_, i) => eventAt(i, 'Bucket', 'source-controller'));
		let pages = 0;
		serveEvents(flux, () => {
			if (++pages === 2) throw new Error('expired');
		});

		const { events, incomplete } = await getAllRecentEvents(1);

		expect(incomplete).toBe(true);
		expect(events.map(({ message }) => message)).toEqual(['499']);
	});
});
