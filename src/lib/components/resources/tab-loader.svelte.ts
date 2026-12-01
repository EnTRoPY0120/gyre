export type TabLoadResult<T, E> = { response: T } | { error: E } | { aborted: true };

export type TabFetcher<T, E> = (
	signal: AbortSignal,
	force: boolean
) => Promise<TabLoadResult<T, E>>;

/** One in-flight request per page: starting a load in any tab cancels the previous one. */
export class TabRequestSlot {
	#controller: AbortController | null = null;

	next(): AbortSignal {
		this.#controller?.abort();
		this.#controller = new AbortController();
		return this.#controller.signal;
	}

	cancel(): void {
		this.#controller?.abort();
		this.#controller = null;
	}
}

/** Lazily loaded data for one detail-page tab. */
export class TabLoader<T, E> {
	data = $state<T>(undefined as T);
	loading = $state(false);
	error = $state<E | null>(null);
	fetched = $state(false);

	readonly #initial: () => T;
	readonly #fetch: TabFetcher<T, E>;
	readonly #slot: TabRequestSlot;
	readonly #onError: ((error: E) => void) | undefined;
	#signal: AbortSignal | null = null;

	constructor(options: {
		initial: () => T;
		fetch: TabFetcher<T, E>;
		slot: TabRequestSlot;
		onError?: (error: E) => void;
	}) {
		this.#initial = options.initial;
		this.#fetch = options.fetch;
		this.#slot = options.slot;
		this.#onError = options.onError;
		this.data = options.initial();
	}

	/** Load once; `force` reloads even when data is already present. */
	async load(force = false): Promise<void> {
		if (this.fetched && !force) return;

		const signal = this.#slot.next();
		this.#signal = signal;
		this.loading = true;
		this.error = null;

		const result = await this.#fetch(signal, force);
		// A newer load or a reset owns the state now.
		if (signal !== this.#signal) return;
		this.loading = false;

		if ('aborted' in result) return;
		if ('error' in result) {
			this.error = result.error;
			this.#onError?.(result.error);
			return;
		}
		this.data = result.response;
		this.fetched = true;
	}

	refresh(): void {
		void this.load(true);
	}

	reset(): void {
		this.#signal = null;
		this.data = this.#initial();
		this.loading = false;
		this.error = null;
		this.fetched = false;
	}
}
