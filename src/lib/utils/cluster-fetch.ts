import { CLUSTER_CHANGED_MESSAGE, getClusterHeader } from '#lib/clusters/identity.js';
import { clusterStore } from '#lib/stores/cluster.svelte.js';

/**
 * Send a request about what a page shows. `clusterId` is the cluster that it was loaded from: the
 * selection is a cookie, so another tab can have selected another one since. The server then refuses
 * the request with 409, and the page follows the selection.
 */
export async function fetchFromCluster(
	clusterId: string,
	input: Parameters<typeof fetch>[0],
	init?: RequestInit,
	fetcher: typeof fetch = fetch
): Promise<Response> {
	const isChange = (init?.method ?? 'GET') !== 'GET';
	// During a switch, the page and the header can show different clusters. Not so for an open editor:
	// it keeps the cluster it was opened for, and only the server knows if that one is selected again.
	if (isChange && !clusterStore.isHeld && clusterId !== clusterStore.current) {
		void clusterStore.follow();
		throw new Error(CLUSTER_CHANGED_MESSAGE);
	}

	const response = await fetcher(input, {
		...init,
		headers: { ...Object.fromEntries(new Headers(init?.headers)), ...getClusterHeader(clusterId) }
	});
	if (response.status === 409) void clusterStore.follow();
	return response;
}
