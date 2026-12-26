import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { ResourceEvent } from '../lib/stores/events/types.js';

const { stream } = vi.hoisted(() => ({
	stream: { status: 'connected', send: (_event: ResourceEvent) => {} }
}));
vi.mock('../lib/stores/events.svelte.js', () => ({
	eventsStore: {
		get status() {
			return stream.status;
		},
		onEvent: (callback: (event: ResourceEvent) => void) => {
			stream.send = callback;
			return () => (stream.send = () => {});
		}
	}
}));

vi.mock('$app/env', () => ({ browser: false, dev: false }));
vi.mock('$app/env/public', () => ({ PUBLIC_LOG_LEVEL: undefined }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidate: vi.fn(), invalidateAll: vi.fn() }));
vi.mock('$app/paths', () => ({ resolve: (path: string) => path }));
vi.mock('$app/state', () => ({ page: { url: new URL('http://gyre.test/'), data: {} } }));

import { createLiveReload } from '../lib/utils/live-reload.svelte.js';
import ListPage from '../routes/resources/[type]/+page.svelte';

const changed: ResourceEvent = { type: 'MODIFIED', timestamp: '' };
const synced: ResourceEvent = { type: 'SYNCED', timestamp: '' };

let destroyPage: () => void;

/** A page whose reloads stay open until the test answers them. */
function openPage() {
	let data = $state.raw({ resources: ['first load'] });
	const reloads: PromiseWithResolvers<string[]>[] = [];
	const load = vi.fn(() => {
		const reload = Promise.withResolvers<string[]>();
		reloads.push(reload);
		return reload.promise;
	});
	let live!: { readonly latest: string[] | null };
	destroyPage = $effect.root(() => {
		live = createLiveReload({
			loaded: () => data.resources,
			isRelevant: () => true,
			load
		});
	});
	flushSync();

	return {
		load,
		shown: () => live.latest ?? data.resources,
		answer: async (index: number, value: string[] | Error) => {
			if (value instanceof Error) reloads[index].reject(value);
			else reloads[index].resolve(value);
			await vi.advanceTimersByTimeAsync(0);
		},
		/** What SvelteKit does with the page's data. */
		setData: (next: { resources: string[] }) => {
			data = next;
			flushSync();
		},
		getData: () => data
	};
}

beforeEach(() => {
	vi.useFakeTimers();
	stream.status = 'connected';
});

afterEach(() => {
	destroyPage();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe('createLiveReload', () => {
	test('covers a long burst with a few reloads, the last one after the last event', async () => {
		const page = openPage();
		page.load.mockResolvedValue(['reloaded']);

		for (let i = 0; i < 200; i++) {
			stream.send(changed);
			await vi.advanceTimersByTimeAsync(100);
		}
		const duringBurst = page.load.mock.calls.length;
		expect(duringBurst).toBeGreaterThan(1);
		expect(duringBurst).toBeLessThanOrEqual(5);

		await vi.advanceTimersByTimeAsync(60_000);
		expect(page.load).toHaveBeenCalledTimes(duringBurst + 1);

		// Someone sets the clock back.
		vi.setSystemTime(Date.now() - 60 * 60_000);
		stream.send(changed);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(page.load).toHaveBeenCalledTimes(duringBurst + 2);
	});

	test('keeps what is shown when a reload fails, and tries again later', async () => {
		const page = openPage();
		stream.send(synced);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(page.load).toHaveBeenCalledTimes(1);
		await page.answer(0, new Error('429'));
		expect(page.shown()).toEqual(['first load']);

		await vi.advanceTimersByTimeAsync(29_000);
		expect(page.load).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(31_000);
		expect(page.load).toHaveBeenCalledTimes(2);
		await page.answer(1, ['reloaded']);
		expect(page.shown()).toEqual(['reloaded']);
	});

	test.each([
		['the stream is down', () => (stream.status = 'error')],
		['the page is closed', () => destroyPage()]
	])('does not try again after a failure when %s', async (_name, end) => {
		const page = openPage();
		stream.send(changed);
		await vi.advanceTimersByTimeAsync(300);
		end();
		await page.answer(0, new Error('offline'));

		await vi.advanceTimersByTimeAsync(10 * 60_000);
		expect(page.load).toHaveBeenCalledTimes(1);
	});

	test('starts no second reload while a slow one runs, so answers stay in order', async () => {
		const page = openPage();
		stream.send(changed);
		await vi.advanceTimersByTimeAsync(300);
		stream.send(changed);
		await vi.advanceTimersByTimeAsync(20_000);
		expect(page.load).toHaveBeenCalledTimes(1);

		await page.answer(0, ['before the second event']);
		expect(page.load).toHaveBeenCalledTimes(2);
		await page.answer(1, ['after the second event']);
		expect(page.shown()).toEqual(['after the second event']);
	});

	test('does not show an answer on a view that was opened in the meantime', async () => {
		const page = openPage();
		stream.send(changed);
		await vi.advanceTimersByTimeAsync(300);

		page.setData({ resources: ['other view'] });
		await page.answer(0, ['first view, reloaded']);
		expect(page.shown()).toEqual(['other view']);
	});

	test('checks again when SvelteKit may have answered with something older', async () => {
		const page = openPage();
		stream.send(changed);
		await vi.advanceTimersByTimeAsync(300);
		await page.answer(0, ['newest']);

		// Only the layout was loaded again: the page's own data is still the same.
		page.setData({ ...page.getData() });
		expect(page.shown()).toEqual(['newest']);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(page.load).toHaveBeenCalledTimes(1);

		page.setData({ resources: ['asked for before the event'] });
		await vi.advanceTimersByTimeAsync(5_000);
		expect(page.load).toHaveBeenCalledTimes(2);
		await page.answer(1, ['newest']);
		expect(page.shown()).toEqual(['newest']);
	});
});

test('the list reloads from the cluster it was loaded from, or keeps what it shows', async () => {
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		}
	);
	const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
		Response.json({ message: 'Another cluster is selected' }, { status: 409 })
	);
	vi.stubGlobal('fetch', fetch);
	const target = document.createElement('div');
	const page = mount(ListPage, {
		target,
		props: {
			data: {
				clusterId: 'prod/ü',
				resourceType: 'gitrepositories',
				resourceInfo: { displayName: 'Git Repositories', description: '' },
				resources: [
					{
						apiVersion: 'source.toolkit.fluxcd.io/v1',
						kind: 'GitRepository',
						metadata: { name: 'app', namespace: 'flux-system', uid: '1' }
					}
				],
				total: 1,
				sortBy: undefined,
				sortOrder: 'asc',
				error: null
			}
		}
	});
	destroyPage = () => void unmount(page);
	flushSync();

	stream.send({ ...changed, resourceType: 'GitRepository' });
	await vi.advanceTimersByTimeAsync(300);
	expect(fetch).toHaveBeenCalledTimes(1);
	expect(new Headers(fetch.mock.calls[0][1].headers).get('X-Gyre-Cluster')).toBe('prod%2F%C3%BC');
	expect(target.querySelector('tbody')?.textContent).toContain('app');
});
