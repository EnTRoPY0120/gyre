import { afterEach, describe, expect, test, vi } from 'vitest';
import type { SSEEvent } from '../lib/server/events/types.js';
import {
	createSseEventQueue,
	MAX_QUEUED_BYTES,
	MAX_STALLED_MS
} from '../routes/api/v1/events/sse-queue.js';

const { release, unsubscribe, stream } = vi.hoisted(() => ({
	release: vi.fn(),
	unsubscribe: vi.fn(),
	stream: { send: (_event: SSEEvent) => {} }
}));

vi.mock('#lib/server/events.js', () => ({
	subscribe: (subscriber: (event: SSEEvent) => void) => {
		stream.send = subscriber;
		return unsubscribe;
	}
}));
vi.mock('#lib/server/http/guards.js', () => ({
	acquireSseConnectionSlot: () => ({ allowed: true, release }),
	requireAuthenticatedUser: () => ({ id: 'user-1' }),
	requireClusterWideRead: async () => {}
}));
vi.mock('../routes/api/v1/events/stream-access.js', () => ({
	hasEventStreamAccess: async () => true,
	watchEventStreamAccess: () => () => {}
}));

afterEach(() => {
	vi.useRealTimers();
	vi.clearAllMocks();
});

function createStream(desiredSize: number) {
	const received: Uint8Array[] = [];
	return { desiredSize, received, enqueue: (event: Uint8Array) => void received.push(event) };
}

describe('createSseEventQueue', () => {
	test('holds events back until the stream has room again', () => {
		const controller = createStream(0);
		const queue = createSseEventQueue(controller, vi.fn());
		const events = [new Uint8Array([1]), new Uint8Array([2])];

		for (const event of events) expect(queue.push(event)).toBe(true);
		expect(controller.received).toEqual([]);

		controller.desiredSize = 1;
		queue.flush();
		expect(controller.received).toEqual(events);
	});

	test('runs cleanup when the stream rejects an enqueue', () => {
		const cleanup = vi.fn();
		const queue = createSseEventQueue(
			{
				desiredSize: 1,
				enqueue: () => {
					throw new Error('stream closed');
				}
			},
			cleanup
		);

		queue.push(new Uint8Array([1]));

		expect(cleanup).toHaveBeenCalledOnce();
	});

	test('refuses a client that takes nothing for too long, but not one that is only slow', () => {
		vi.useFakeTimers();
		const stalled = createStream(0);
		const slow = createStream(0);
		const stalledQueue = createSseEventQueue(stalled, vi.fn());
		const slowQueue = createSseEventQueue(slow, vi.fn());
		for (const queue of [stalledQueue, slowQueue]) {
			queue.push(new Uint8Array([1]));
			queue.push(new Uint8Array([2]));
		}

		vi.advanceTimersByTime(MAX_STALLED_MS);
		// The slow client takes one event and leaves the other.
		Object.defineProperty(slow, 'desiredSize', { get: () => 1 - slow.received.length });
		slowQueue.flush();
		vi.advanceTimersByTime(1);

		expect(stalledQueue.push(new Uint8Array([3]))).toBe(false);
		expect(slowQueue.push(new Uint8Array([3]))).toBe(true);
	});

	test('limits the memory for waiting events, but accepts one event of any size', () => {
		const controller = createStream(0);
		const queue = createSseEventQueue(controller, vi.fn());

		expect(queue.push(new Uint8Array(MAX_QUEUED_BYTES + 1))).toBe(true);
		expect(queue.push(new Uint8Array(1))).toBe(false);

		// What was sent no longer counts.
		controller.desiredSize = 1;
		queue.flush();
		controller.desiredSize = 0;
		expect(queue.push(new Uint8Array(MAX_QUEUED_BYTES))).toBe(true);
	});
});

describe('GET /api/v1/events', () => {
	async function openStream() {
		const { GET } = await import('../routes/api/v1/events/+server.js');
		const response = (await GET({
			request: new Request('http://localhost/api/v1/events'),
			locals: { session: { id: 'session-1' } },
			getClientAddress: () => '127.0.0.1'
		} as unknown as Parameters<typeof GET>[0])) as Response;
		return response.body!.getReader();
	}

	function changed(name: string, message = ''): SSEEvent {
		return { type: 'MODIFIED', resource: { metadata: { name } }, message, timestamp: '' };
	}

	test('delivers a change to hundreds of resources in one poll', async () => {
		const reader = await openStream();
		for (let i = 0; i < 500; i++) stream.send(changed(`app-${i}`));

		for (let i = 0; i < 500; i++) {
			const { value } = await reader.read();
			expect(new TextDecoder().decode(value)).toContain(`"app-${i}"`);
		}
		expect(unsubscribe).not.toHaveBeenCalled();
		await reader.cancel();
	});

	test('drops a client that falls too far behind and frees its slot', async () => {
		const reader = await openStream();
		const megabyte = 'x'.repeat(1024 * 1024);

		for (let i = 0; i < 12; i++) stream.send(changed(`app-${i}`, megabyte));

		expect(unsubscribe).toHaveBeenCalledOnce();
		expect(release).toHaveBeenCalledOnce();
		await reader.cancel();
	});
});
