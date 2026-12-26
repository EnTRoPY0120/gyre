import { getClusterHeader } from '#lib/clusters/identity.js';
import { eventsStore } from '#lib/stores/events.svelte.js';
import type { ResourceEvent } from '#lib/stores/events/types.js';

/** One poll can report a change to every resource; one reload covers them all. */
const GROUP_MS = 300;
/** A long series of changes must not use up the request limit that users behind one address share. */
const MIN_GAP_MS = 5_000;
/** All connected tabs get SYNCED at the same moment, so spread their reloads. */
const SYNCED_SPREAD_MS = 5_000;
/** Doubled at random, for the same reason. */
const RETRY_MS = 30_000;
/**
 * How long SvelteKit may need to load the page. It does not tell when it started. Keep this below
 * the automatic refresh (30 s by default), or every refresh causes another reload.
 */
const PAGE_LOAD_MS = 20_000;

/**
 * Ask Gyre itself, not the browser's cache, and do not wait forever. `clusterId` is the cluster that
 * the page was loaded from: another tab can have selected another one since.
 */
export function fetchFresh(url: string, clusterId: string): Promise<Response> {
	return fetch(url, {
		cache: 'no-store',
		headers: getClusterHeader(clusterId),
		signal: AbortSignal.timeout(30_000)
	});
}

/**
 * Loads what a page shows again when a live event concerns it. This does not use invalidate():
 * SvelteKit replaces the page when that request fails, and with it an editor that is open.
 */
export function createLiveReload<T>(options: {
	/** What SvelteKit loaded. A new object means that it loaded the page again. */
	loaded: () => object;
	isRelevant: (event: ResourceEvent) => boolean;
	load: () => Promise<T>;
}) {
	let answer = $state.raw<{ replaces: object; value: T } | null>(null);
	const loaded = $derived(options.loaded());

	let timer: ReturnType<typeof setTimeout> | undefined;
	// From performance.now(), because the system clock can be set back.
	let dueAt = Infinity;
	let startedAt = -Infinity;
	let running = false;
	let stopped = false;

	function schedule(delay: number) {
		const at = Math.max(performance.now() + delay, startedAt + MIN_GAP_MS);
		if (stopped || at >= dueAt) return;
		dueAt = at;
		clearTimeout(timer);
		// One at a time, so that an older answer cannot arrive after a newer one.
		if (!running) timer = setTimeout(run, at - performance.now());
	}

	async function run() {
		const replaces = loaded;
		let retryIn = Infinity;
		dueAt = Infinity;
		startedAt = performance.now();
		running = true;

		try {
			answer = { replaces, value: await options.load() };
		} catch {
			// Without a stream there is no hurry: SYNCED follows as soon as it is back.
			if (eventsStore.status === 'connected') retryIn = RETRY_MS * (1 + Math.random());
		}

		running = false;
		const plannedIn = dueAt - performance.now();
		dueAt = Infinity;
		schedule(Math.min(plannedIn, retryIn));
	}

	$effect(() => {
		const unsubscribe = eventsStore.onEvent((event) => {
			if (!options.isRelevant(event)) return;
			schedule(event.type === 'SYNCED' ? Math.random() * SYNCED_SPREAD_MS : GROUP_MS);
		});

		return () => {
			stopped = true;
			clearTimeout(timer);
			unsubscribe();
		};
	});

	$effect(() => {
		void loaded;
		// SvelteKit loaded again, but it may have asked before the last reload here did.
		if (running || performance.now() - startedAt < PAGE_LOAD_MS) schedule(GROUP_MS);
	});

	return {
		/** The last answer, until SvelteKit loads the page again. */
		get latest(): T | null {
			return answer?.replaces === loaded ? answer.value : null;
		}
	};
}
