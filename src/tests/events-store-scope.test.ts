import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { importFresh } from './helpers/import-fresh';
import type { NotificationStorage } from '../lib/stores/events/storage.js';

type EventsModule = typeof import('../lib/stores/events.svelte.js');

let storage: NotificationStorage;
let values: Map<string, string>;
let getCalls: string[];
let eventsStore: EventsModule['eventsStore'];
let previousWindow: typeof globalThis.window | undefined;
let previousLocalStorage: typeof globalThis.localStorage | undefined;

beforeEach(async () => {
	vi.resetModules();
	values = new Map();
	getCalls = [];
	storage = {
		getItem: (key) => {
			getCalls.push(key);
			if (key.startsWith('gyre_notifications_cluster-a_')) {
				return JSON.stringify([
					{
						id: 'restored',
						clusterId: 'cluster-a',
						type: 'info',
						title: 'Restored',
						message: 'from scoped storage',
						timestamp: '2026-01-01T00:00:00.000Z',
						read: false
					}
				]);
			}
			return values.get(key) ?? null;
		},
		setItem: (key, value) => values.set(key, value),
		removeItem: (key) => values.delete(key)
	};

	previousWindow = globalThis.window;
	previousLocalStorage = globalThis.localStorage;
	Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
	Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });

	eventsStore = (await importFresh<EventsModule>('../lib/stores/events.svelte.js')).eventsStore;
});

afterEach(() => {
	if (previousWindow === undefined) delete (globalThis as { window?: unknown }).window;
	else Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
	if (previousLocalStorage === undefined)
		delete (globalThis as { localStorage?: unknown }).localStorage;
	else
		Object.defineProperty(globalThis, 'localStorage', {
			configurable: true,
			value: previousLocalStorage
		});
	vi.restoreAllMocks();
	vi.resetModules();
});

describe('eventsStore.setStorageScope', () => {
	test('clears stale state and restores notifications for the new cluster and user', () => {
		eventsStore.setStorageScope({ clusterId: 'cluster-a', userIdentity: 'user-1' });

		expect(eventsStore.notifications).toHaveLength(1);
		expect(eventsStore.notifications[0]?.id).toBe('restored');
		expect(getCalls.some((key) => key.startsWith('gyre_notifications_cluster-a_'))).toBe(true);
	});

	test('does not reload storage when the normalized scope is unchanged', () => {
		eventsStore.setStorageScope({ clusterId: 'cluster-a', userIdentity: 'user-1' });
		const readsAfterFirstScopeChange = getCalls.length;

		eventsStore.setStorageScope({ clusterId: 'cluster-a', userIdentity: 'user-1' });

		expect(getCalls).toHaveLength(readsAfterFirstScopeChange);
	});

	test('normalizes the default cluster and clears the user scope when omitted', () => {
		eventsStore.setStorageScope({ clusterId: 'cluster-a', userIdentity: 'user-1' });

		eventsStore.setStorageScope({ clusterId: 'default' });

		expect(eventsStore.notifications).toEqual([]);
	});
});

describe('eventsStore notification suppression', () => {
	test('notify=false still reaches subscribers and a later default event stores a notification', () => {
		const received: unknown[] = [];
		const unsubscribe = eventsStore.onEvent((event) => received.push(event));
		const event = {
			type: 'MODIFIED' as const,
			clusterId: 'cluster-a',
			resourceType: 'GitRepository',
			resource: {
				metadata: { name: 'demo', namespace: 'flux-system', uid: 'uid-1' },
				status: { conditions: [{ type: 'Ready', status: 'True', message: 'Ready' }] }
			},
			timestamp: '2026-01-01T00:00:00.000Z'
		};

		try {
			(
				eventsStore as unknown as {
					handleMessage: (value: typeof event & { notify?: boolean }) => void;
				}
			).handleMessage({ ...event, notify: false });
			expect(received).toHaveLength(1);
			expect(eventsStore.notifications).toHaveLength(0);

			(eventsStore as unknown as { handleMessage: (value: typeof event) => void }).handleMessage(
				event
			);
			expect(received).toHaveLength(2);
			expect(eventsStore.notifications).toHaveLength(1);
		} finally {
			unsubscribe();
		}
	});
});

class FakeEventSource {
	static readonly CONNECTING = 0;
	static readonly OPEN = 1;
	static readonly CLOSED = 2;
	static attempts: FakeEventSource[] = [];

	readyState = FakeEventSource.CONNECTING;
	onopen: (() => void) | null = null;
	onmessage: ((event: { data: string }) => void) | null = null;
	onerror: (() => void) | null = null;

	constructor() {
		FakeEventSource.attempts.push(this);
	}

	close() {
		this.readyState = FakeEventSource.CLOSED;
	}

	open() {
		this.readyState = FakeEventSource.OPEN;
		this.onopen?.();
	}

	fail() {
		this.readyState = FakeEventSource.CONNECTING;
		this.onerror?.();
	}

	shutDown(reason: string) {
		this.onmessage?.({ data: JSON.stringify({ type: 'SHUTDOWN', reason, timestamp: '' }) });
	}
}

describe('eventsStore reconnecting', () => {
	const attempts = () => FakeEventSource.attempts;
	const latest = () => FakeEventSource.attempts.at(-1)!;
	let page: EventTarget & { visibilityState: string };

	beforeEach(() => {
		vi.useFakeTimers();
		FakeEventSource.attempts = [];
		page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
		vi.stubGlobal('window', new EventTarget());
		vi.stubGlobal('document', page);
		vi.stubGlobal('EventSource', FakeEventSource);
		// In development a permanent shutdown is ignored.
		vi.stubEnv('DEV', false);
	});

	afterEach(() => {
		eventsStore.disconnect();
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	/** Let every attempt fail for this long and return how many there were. */
	async function failFor(ms: number): Promise<number> {
		const before = attempts().length;
		const end = Date.now() + ms;
		while (Date.now() < end) {
			const source = latest();
			if (source.readyState === FakeEventSource.CONNECTING) source.fail();
			await vi.advanceTimersByTimeAsync(250);
		}
		return attempts().length - before;
	}

	test('keeps trying through a long outage and says that live updates are down', async () => {
		const statuses: string[] = [];
		eventsStore.connect();
		latest().open();
		eventsStore.onStatusChange((status) => statuses.push(status));
		latest().fail();

		await failFor(10 * 60_000);
		const perMinute = await failFor(60_000);
		expect(perMinute).toBeGreaterThanOrEqual(2);
		expect(perMinute).toBeLessThanOrEqual(3);
		expect(new Set(statuses)).toEqual(new Set(['error']));

		await vi.advanceTimersByTimeAsync(30_000);
		latest().open();
		expect(eventsStore.status).toBe('connected');
	});

	test('tries at once when the browser is online again or the tab becomes visible', async () => {
		eventsStore.connect();
		await failFor(5 * 60_000);
		latest().fail();

		let before = attempts().length;
		window.dispatchEvent(new Event('online'));
		expect(attempts()).toHaveLength(before + 1);
		// It replaces the planned attempt, which would otherwise open a second stream.
		await vi.advanceTimersByTimeAsync(60_000);
		expect(attempts()).toHaveLength(before + 1);
		latest().fail();

		before = attempts().length;
		page.visibilityState = 'hidden';
		page.dispatchEvent(new Event('visibilitychange'));
		expect(attempts()).toHaveLength(before);

		page.visibilityState = 'visible';
		page.dispatchEvent(new Event('visibilitychange'));
		window.dispatchEvent(new Event('focus'));
		expect(attempts()).toHaveLength(before + 1);
	});

	test.each([
		['disconnect()', () => eventsStore.disconnect()],
		['destroy()', () => eventsStore.destroy()],
		[
			'a permanent shutdown',
			() => {
				window.dispatchEvent(new Event('online'));
				latest().open();
				latest().shutDown('server_shutdown');
			}
		]
	])('stays disconnected after %s', async (_name, end) => {
		eventsStore.connect();
		latest().fail();
		end();
		const before = attempts().length;

		window.dispatchEvent(new Event('online'));
		window.dispatchEvent(new Event('focus'));
		page.dispatchEvent(new Event('visibilitychange'));
		await vi.advanceTimersByTimeAsync(60 * 60_000);

		expect(attempts()).toHaveLength(before);
		expect(eventsStore.status).toBe('disconnected');
	});

	test('waits for the user when the session has ended', async () => {
		eventsStore.connect();
		latest().open();
		latest().shutDown('access_revoked');
		await vi.advanceTimersByTimeAsync(60 * 60_000);
		expect(attempts()).toHaveLength(1);
		expect(eventsStore.status).toBe('disconnected');

		// Signed in again in another tab
		window.dispatchEvent(new Event('focus'));
		expect(attempts()).toHaveLength(2);
		latest().open();
		expect(eventsStore.status).toBe('connected');
	});
});
