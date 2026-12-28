import type { ClusterOption } from '#lib/clusters/identity.js';
import { getCsrfToken } from '#lib/utils/csrf.js';

export interface ClusterSwitchResponse {
	currentClusterId?: string;
	currentCluster?: ClusterOption;
	selectableClusters?: ClusterOption[];
}

/** Null if there is no usable answer in time: an open request would block Edit and the next switch. */
async function requestSelection(
	init: RequestInit,
	fetcher: typeof fetch = fetch
): Promise<ClusterSwitchResponse | null> {
	try {
		const response = await fetcher('/api/v1/user/cluster', {
			...init,
			signal: AbortSignal.timeout(10_000)
		});
		return response.ok ? ((await response.json()) as ClusterSwitchResponse) : null;
	} catch {
		return null;
	}
}

/** Request a cluster switch and return the server's selected-cluster payload. */
export async function requestClusterSwitch(
	clusterId: string,
	fetcher?: typeof fetch
): Promise<ClusterSwitchResponse> {
	const answer = await requestSelection(
		{
			method: 'PUT',
			headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
			body: JSON.stringify({ clusterId })
		},
		fetcher
	);
	if (!answer) throw new Error('Failed to switch cluster');

	return answer;
}

/** Ask the server which cluster is selected. Null if it gives no usable answer. */
export function requestSelectedCluster(): Promise<ClusterSwitchResponse | null> {
	return requestSelection({ cache: 'no-store' });
}
