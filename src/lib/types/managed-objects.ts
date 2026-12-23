/**
 * Health of one object a Kustomization or HelmRelease manages.
 * - `missing`: listed in the inventory but not found in the cluster.
 * - `no-access`: Gyre's Kubernetes identity may not read it (403).
 * - `not-read`: Gyre does not read it on purpose (Secrets, and objects in another cluster).
 */
export type ManagedObjectHealth =
	| 'healthy'
	| 'progressing'
	| 'failed'
	| 'suspended'
	| 'unknown'
	| 'missing'
	| 'no-access'
	| 'not-read';

export interface ManagedObjectCondition {
	type: string;
	status: string;
	reason?: string;
	message?: string;
}

export interface ManagedObjectReplicas {
	desired: number;
	ready: number;
	updated?: number;
	available?: number;
}

export interface ManagedObject {
	/** Stable key: `<namespace>_<name>_<group>_<kind>`, the same shape as a Flux inventory id. */
	id: string;
	apiVersion: string;
	group: string;
	kind: string;
	/** Empty for cluster-scoped objects. */
	namespace: string;
	name: string;
	health: ManagedObjectHealth;
	message?: string;
	createdAt?: string;
	labels?: Record<string, string>;
	conditions?: ManagedObjectCondition[];
	replicas?: ManagedObjectReplicas;
	/** Pods only. */
	phase?: string;
	restarts?: number;
	nodeName?: string;
	/** ReplicaSets under a Deployment, Pods under a ReplicaSet, StatefulSet, DaemonSet or Job. */
	children?: ManagedObject[];
	/** True when there were more children than the response includes. */
	childrenTruncated?: boolean;
	/** Set when the children could not be listed, for example without permission to list Pods. */
	childrenError?: string;
}

export interface ManagedObjectsResponse {
	resource: { kind: string; namespace: string; name: string };
	/** False when the Flux object has no `status.inventory` yet (never applied, or an older controller). */
	inventoryAvailable: boolean;
	/** Number of inventory entries; `items` holds at most the response cap. */
	totalCount: number;
	truncated: boolean;
	items: ManagedObject[];
	timestamp: number;
}
