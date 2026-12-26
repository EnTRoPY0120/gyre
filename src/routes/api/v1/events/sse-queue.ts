/** Room for one poll that reports a change to every resource of a large cluster. */
export const MAX_QUEUED_BYTES = 8 * 1024 * 1024;

/** How long events may wait while the client takes none of them. */
export const MAX_STALLED_MS = 30_000;

export interface SseEventQueue {
	/** Send or queue an event. Returns false when the client is too slow to keep. */
	push: (event: Uint8Array) => boolean;
	/** Send what the stream has room for. */
	flush: () => void;
	clear: () => void;
}

/**
 * Holds events for a client that is not ready for them yet. The number of events says nothing
 * about the client, because one poll can report hundreds at once. A client is too slow when it
 * stops reading, or when it falls so far behind that the waiting events take too much memory.
 */
export function createSseEventQueue(
	controller: Pick<ReadableStreamDefaultController<Uint8Array>, 'desiredSize' | 'enqueue'>,
	onEnqueueFailure: () => void
): SseEventQueue {
	const events: Uint8Array[] = [];
	let queuedBytes = 0;
	let waitingSince = 0;

	const clear = () => {
		events.length = 0;
		queuedBytes = 0;
	};

	const flush = () => {
		while (events.length > 0 && (controller.desiredSize ?? 1) > 0) {
			const event = events.shift();
			if (!event) return;

			queuedBytes -= event.byteLength;
			waitingSince = Date.now();

			try {
				controller.enqueue(event);
			} catch {
				onEnqueueFailure();
				return;
			}
		}
	};

	const push = (event: Uint8Array) => {
		const now = Date.now();
		if (events.length === 0) waitingSince = now;
		else if (now - waitingSince > MAX_STALLED_MS) return false;

		// A single event may be over the limit, so it only counts when others wait as well.
		if (events.length > 0 && queuedBytes + event.byteLength > MAX_QUEUED_BYTES) return false;

		events.push(event);
		queuedBytes += event.byteLength;
		flush();
		return true;
	};

	return { push, flush, clear };
}
