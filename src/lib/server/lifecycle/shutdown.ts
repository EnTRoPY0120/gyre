const listeners = new Set<() => void>();
let stopping = false;

/**
 * Runs `listener` when the server is asked to stop, or now if it already was. The server waits for
 * every open response before it exits, so a response that never ends by itself has to end then.
 * Returns a function that removes the listener.
 */
export function onServerStop(listener: () => void): () => void {
	if (stopping) listener();
	else listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** Call this once per process. adapter-node has its own handlers, which stop the server. */
export function watchStopSignals(): void {
	for (const signal of ['SIGTERM', 'SIGINT']) {
		process.once(signal, () => {
			stopping = true;
			for (const listener of listeners) listener();
		});
	}
}
