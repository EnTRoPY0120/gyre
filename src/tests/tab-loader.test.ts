import { describe, expect, test, vi } from 'vitest';
import {
	TabLoader,
	TabRequestSlot,
	type TabLoadResult
} from '../lib/components/resources/tab-loader.svelte.js';

type Result = TabLoadResult<{ items: string[] }, { message: string }>;

function deferred() {
	let resolve!: (value: Result) => void;
	const promise = new Promise<Result>((r) => (resolve = r));
	return { promise, resolve };
}

function createLoader(fetch: (signal: AbortSignal, force: boolean) => Promise<Result>) {
	const slot = new TabRequestSlot();
	const onError = vi.fn();
	const loader = new TabLoader<{ items: string[] }, { message: string }>({
		slot,
		initial: () => ({ items: [] }),
		fetch,
		onError
	});
	return { loader, slot, onError };
}

describe('TabLoader', () => {
	test('loads once and only reloads when forced', async () => {
		const fetch = vi.fn(async (): Promise<Result> => ({ response: { items: ['a'] } }));
		const { loader } = createLoader(fetch);

		await loader.load();
		await loader.load();
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(loader.data).toEqual({ items: ['a'] });
		expect(loader.fetched).toBe(true);
		expect(loader.loading).toBe(false);

		await loader.load(true);
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(fetch).toHaveBeenLastCalledWith(expect.any(AbortSignal), true);
	});

	test('keeps the error, reports it, and retries on the next load', async () => {
		const fetch = vi
			.fn<() => Promise<Result>>()
			.mockResolvedValueOnce({ error: { message: 'boom' } })
			.mockResolvedValueOnce({ response: { items: ['b'] } });
		const { loader, onError } = createLoader(fetch);

		await loader.load();
		expect(loader.error).toEqual({ message: 'boom' });
		expect(loader.fetched).toBe(false);
		expect(onError).toHaveBeenCalledWith({ message: 'boom' });

		await loader.load();
		expect(loader.error).toBeNull();
		expect(loader.data).toEqual({ items: ['b'] });
	});

	test('a newer load wins over a slower earlier one', async () => {
		const first = deferred();
		const second = deferred();
		const fetch = vi
			.fn<(signal: AbortSignal) => Promise<Result>>()
			.mockReturnValueOnce(first.promise)
			.mockReturnValueOnce(second.promise);
		const { loader } = createLoader(fetch);

		const firstLoad = loader.load();
		const secondLoad = loader.load(true);
		expect(fetch.mock.calls[0][0].aborted).toBe(true);

		second.resolve({ response: { items: ['new'] } });
		await secondLoad;
		first.resolve({ response: { items: ['old'] } });
		await firstLoad;

		expect(loader.data).toEqual({ items: ['new'] });
		expect(loader.loading).toBe(false);
	});

	test('another tab on the same slot aborts the request without an error', async () => {
		const pending = deferred();
		const { loader, slot, onError } = createLoader(() => pending.promise);

		const load = loader.load();
		expect(loader.loading).toBe(true);
		slot.next();
		pending.resolve({ aborted: true });
		await load;

		expect(loader.loading).toBe(false);
		expect(loader.error).toBeNull();
		expect(loader.fetched).toBe(false);
		expect(onError).not.toHaveBeenCalled();
	});

	test('reset clears data and ignores a request that finishes afterwards', async () => {
		const pending = deferred();
		const { loader } = createLoader(
			vi
				.fn<() => Promise<Result>>()
				.mockResolvedValueOnce({ response: { items: ['a'] } })
				.mockReturnValueOnce(pending.promise)
		);

		await loader.load();
		const reload = loader.load(true);
		loader.reset();
		pending.resolve({ response: { items: ['stale'] } });
		await reload;

		expect(loader.data).toEqual({ items: [] });
		expect(loader.fetched).toBe(false);
		expect(loader.loading).toBe(false);
	});
});
