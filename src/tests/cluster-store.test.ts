import { beforeEach, describe, expect, test, vi } from 'vitest';

const navigation = vi.hoisted(() => ({ invalidate: vi.fn(), invalidateAll: vi.fn() }));
const requests = vi.hoisted(() => ({
	requestClusterSwitch: vi.fn(),
	requestSelectedCluster: vi.fn()
}));
const appState = vi.hoisted(() => ({
	navigating: { complete: null as Promise<void> | null },
	page: { data: {} as { clusterId?: string } }
}));

vi.mock('$app/navigation', () => navigation);
vi.mock('$app/state', () => appState);
vi.mock('../lib/stores/cluster-requests', () => requests);

import { toast } from 'svelte-sonner';
import { clusterStore } from '../lib/stores/cluster.svelte.js';

beforeEach(() => {
	vi.clearAllMocks();
	appState.page.data = {};
	clusterStore.setCurrent('cluster-a');
	clusterStore.setError(null);
});

describe('clusterStore.setCluster', () => {
	test('reloads every load on the page, not just the layout', async () => {
		requests.requestClusterSwitch.mockResolvedValue({ currentClusterId: 'cluster-b' });

		await clusterStore.setCluster('cluster-b');

		expect(clusterStore.current).toBe('cluster-b');
		expect(navigation.invalidateAll).toHaveBeenCalledTimes(1);
	});

	test('reloads nothing and restores the selection when the switch fails', async () => {
		requests.requestClusterSwitch.mockRejectedValue(new Error('Failed to switch cluster'));

		await expect(clusterStore.setCluster('cluster-b')).rejects.toThrow('Failed to switch cluster');

		expect(clusterStore.current).toBe('cluster-a');
		expect(clusterStore.error).toBe('Failed to switch cluster');
		expect(navigation.invalidateAll).not.toHaveBeenCalled();
	});
});

describe('clusterStore.follow', () => {
	const info = vi.spyOn(toast, 'info');
	/** What the server says about the selection. */
	const select = (id: string) =>
		requests.requestSelectedCluster.mockResolvedValue({
			currentClusterId: id,
			currentCluster: { id, name: `Name of ${id}` }
		});

	beforeEach(() => {
		select('cluster-b');
		navigation.invalidateAll.mockImplementation(async () => clusterStore.setCurrent('cluster-b'));
	});

	test('loads everything again once, however many requests noticed the other cluster', async () => {
		const reload = Promise.withResolvers<void>();
		navigation.invalidateAll.mockImplementation(async () => {
			await reload.promise;
			clusterStore.setCurrent('cluster-b');
		});

		const following = Promise.all([clusterStore.follow(), clusterStore.follow()]);
		await vi.waitFor(() => expect(navigation.invalidateAll).toHaveBeenCalled());
		await clusterStore.follow();
		reload.resolve();
		await following;
		await clusterStore.follow();

		expect(navigation.invalidateAll).toHaveBeenCalledTimes(1);
		expect(info).toHaveBeenCalledTimes(1);
		expect(info.mock.calls[0][0]).toContain('Name of cluster-b');
	});

	test.each([
		['following another tab', () => clusterStore.follow()],
		['a switch in this tab', () => clusterStore.setCluster('cluster-b')]
	])('%s reloads after a navigation that is running, which would drop it', async (_name, start) => {
		requests.requestClusterSwitch.mockResolvedValue({ currentClusterId: 'cluster-b' });
		const [aborted, last] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
		appState.navigating.complete = aborted.promise;
		const switched = start();
		await new Promise((resolve) => setTimeout(resolve));

		appState.navigating.complete = last.promise;
		aborted.reject(new Error('navigation aborted'));
		await new Promise((resolve) => setTimeout(resolve));
		expect(navigation.invalidateAll).not.toHaveBeenCalled();

		appState.navigating.complete = null;
		last.resolve();
		await switched;
		expect(navigation.invalidateAll).toHaveBeenCalledTimes(1);
	});

	test('waits for an open editor', async () => {
		const release = clusterStore.hold();
		await clusterStore.follow();
		expect(navigation.invalidateAll).not.toHaveBeenCalled();

		release();
		await vi.waitFor(() => expect(info).toHaveBeenCalledTimes(1));
	});

	test('keeps the page, and a form on it, when the server does not answer', async () => {
		requests.requestSelectedCluster.mockResolvedValue(null);
		await clusterStore.follow();
		expect(navigation.invalidateAll).not.toHaveBeenCalled();
	});

	test('loads again when only the header already shows the selected cluster', async () => {
		select('cluster-a');
		appState.page.data.clusterId = 'cluster-b';
		await clusterStore.follow();
		expect(navigation.invalidateAll).toHaveBeenCalledTimes(1);

		appState.page.data.clusterId = 'cluster-a';
		clusterStore.setCurrent('cluster-a');
		await clusterStore.follow();
		expect(navigation.invalidateAll).toHaveBeenCalledTimes(1);
	});
});
