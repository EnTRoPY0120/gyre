import { beforeEach, describe, expect, test, vi } from 'vitest';

const navigation = vi.hoisted(() => ({ invalidate: vi.fn(), invalidateAll: vi.fn() }));
const requests = vi.hoisted(() => ({ requestClusterSwitch: vi.fn() }));

vi.mock('$app/navigation', () => navigation);
vi.mock('../lib/stores/cluster-requests', () => requests);

import { clusterStore } from '../lib/stores/cluster.svelte.js';

beforeEach(() => {
	vi.clearAllMocks();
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
