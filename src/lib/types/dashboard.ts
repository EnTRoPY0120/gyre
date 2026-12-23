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
