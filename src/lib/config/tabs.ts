export type TabId =
	| 'overview'
	| 'managed'
	| 'spec'
	| 'status'
	| 'events'
	| 'logs'
	| 'history'
	| 'diff';

export interface TabConfig {
	id: TabId;
	label: string;
}

export const BASE_TABS: TabConfig[] = [
	{ id: 'overview', label: 'Overview' },
	{ id: 'spec', label: 'YAML' },
	{ id: 'status', label: 'Status' },
	{ id: 'events', label: 'Events' },
	{ id: 'logs', label: 'Logs' },
	{ id: 'history', label: 'History' }
];

export const DIFF_TAB: TabConfig = { id: 'diff', label: 'Drift (Diff)' };

/** Kustomizations and HelmReleases record the objects they apply in `status.inventory`. */
export const MANAGED_TAB: TabConfig = { id: 'managed', label: 'Managed objects' };
export const MANAGED_TAB_RESOURCE_TYPES = ['kustomizations', 'helmreleases'];

/** The tabs a resource type shows, in order. */
export function getResourceTabs(resourceType: string): TabConfig[] {
	const [overview, ...rest] = BASE_TABS;
	return [
		overview,
		...(MANAGED_TAB_RESOURCE_TYPES.includes(resourceType) ? [MANAGED_TAB] : []),
		...rest,
		...(resourceType === 'kustomizations' ? [DIFF_TAB] : [])
	];
}
