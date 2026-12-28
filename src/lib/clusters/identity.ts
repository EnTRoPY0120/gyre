export const IN_CLUSTER_ID = 'in-cluster';

/** Names the cluster, URL-encoded, that a request is meant for. */
export const CLUSTER_HEADER = 'X-Gyre-Cluster';

/** With this header, the server refuses the request while another cluster is selected. */
export function getClusterHeader(clusterId: string): Record<string, string> {
	return { [CLUSTER_HEADER]: encodeURIComponent(clusterId) };
}

export const CLUSTER_CHANGED_MESSAGE =
	'Refused, because another cluster was selected in the meantime. Select the right one again, here or in another tab, and retry.';

export type ClusterId = string;

export interface ClusterOption {
	id: string;
	name: string;
	description?: string | null;
	source: 'in-cluster' | 'local-kubeconfig' | 'uploaded';
	isActive: boolean;
	currentContext?: string | null;
	connected?: boolean;
}

export function normalizeClusterId(value?: string | null): string {
	const normalized = value?.trim();
	if (!normalized || normalized === 'default' || normalized === IN_CLUSTER_ID) {
		return IN_CLUSTER_ID;
	}
	return normalized;
}
