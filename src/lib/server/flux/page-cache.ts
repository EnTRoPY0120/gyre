/** How long a page waits for an answer. */
const PAGE_WAIT_MS = 3_000;
/** A value this many times its lifetime old says nothing any more. */
const STALE_FACTOR = 10;
const MAX_CLUSTERS = 20;

interface Entry<T> {
	value: T;
	time: number;
	request?: Promise<T>;
}

async function within<T>(answer: Promise<T>, waitMs: number, fallback: T): Promise<T> {
	let timer: NodeJS.Timeout | undefined;
	const timeout = new Promise<T>((resolve) => {
		timer = setTimeout(resolve, waitMs, fallback);
	});
	return Promise.race([answer, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Remembers what pages show about each cluster, so that they don't wait for a cluster that is slow
 * or unreachable. A request that takes too long goes on, and the next page has its answer.
 */
export class PageCache<T> {
	private readonly entries = new Map<string, Entry<T>>();

	constructor(
		/** The value while nothing is known. */
		private readonly unknown: T,
		private readonly getLifetimeMs: (value: T) => number
	) {}

	/**
	 * Without `quick` it waits for the answer. Callers share one request, so `ask` has to end by
	 * itself: its requests need a timeout.
	 */
	async get(key: string, ask: () => Promise<T>, quick: boolean): Promise<T> {
		const entry = this.getEntry(key);
		const age = Date.now() - entry.time;
		const lifetime = this.getLifetimeMs(entry.value);
		if (age < lifetime) return entry.value;

		const known = age < STALE_FACTOR * lifetime ? entry.value : this.unknown;
		// A failed request tells nothing new, so the known value stays for another lifetime.
		entry.request ??= ask()
			.catch(() => known)
			.then((value) => {
				Object.assign(entry, { value, time: Date.now(), request: undefined });
				return value;
			});
		return quick ? within(entry.request, PAGE_WAIT_MS, known) : entry.request;
	}

	private getEntry(key: string): Entry<T> {
		const entry = this.entries.get(key) ?? { value: this.unknown, time: 0 };
		this.entries.set(key, entry);
		if (this.entries.size > MAX_CLUSTERS) {
			const [oldest] = this.entries.keys();
			this.entries.delete(oldest);
		}
		return entry;
	}
}
