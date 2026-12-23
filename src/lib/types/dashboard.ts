export interface GroupCount {
	total: number;
	healthy: number;
	failed: number;
	suspended: number;
	/** Resources that report no conditions, such as Alerts and Providers. */
	unknown: number;
	error: boolean;
}

/** Counts by resource group name. Empty when the user can't read the whole cluster. */
export type GroupCounts = Record<string, GroupCount>;

export interface ResourceFailure {
	kind: string;
	namespace: string;
	name: string;
	reason?: string;
	message?: string;
	/** When the failing condition last changed. */
	since?: string;
}

export interface DashboardOverview {
	groupCounts: GroupCounts;
	/** Most recent first. Capped, so it can be shorter than the failed count. */
	failures: ResourceFailure[];
}
