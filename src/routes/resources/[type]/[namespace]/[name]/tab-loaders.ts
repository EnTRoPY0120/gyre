import { resolve } from '$app/paths';
import { TabLoader, TabRequestSlot } from '#lib/components/resources/tab-loader.svelte.js';
import type { TabId } from '#lib/config/tabs.js';
import type { ManagedObjectsResponse } from '#lib/types/managed-objects.js';
import type { UsedByResponse } from '#lib/utils/resource-references.js';
import type { DiffResponse } from '#lib/types/resource.js';
import { fetchFromCluster } from '#lib/utils/cluster-fetch.js';
import { loadResourceDiff, type ResourceDiffError } from './diff-request';
import {
	emptyManagedObjects,
	emptyUsedBy,
	loadManagedObjects,
	loadResourceEvents,
	loadResourceHistory,
	loadResourceLogs,
	loadUsedBy,
	type ResourceEventsResponse,
	type ResourceHistoryResponse,
	type ResourceLogsResponse,
	type ResourceRequestError
} from './resource-requests';

export interface ResourceIdentity {
	resourceType: string;
	namespace: string;
	name: string;
}

const ENDPOINTS = {
	detail: (params: ResourceIdentity) =>
		resolve('/api/v1/flux/[resourceType]/[namespace]/[name]', params),
	events: (params: ResourceIdentity) =>
		resolve('/api/v1/flux/[resourceType]/[namespace]/[name]/events', params),
	logs: (params: ResourceIdentity) =>
		resolve('/api/v1/flux/[resourceType]/[namespace]/[name]/logs', params),
	history: (params: ResourceIdentity) =>
		resolve('/api/v1/flux/[resourceType]/[namespace]/[name]/history', params),
	diff: (params: ResourceIdentity) =>
		resolve('/api/v1/flux/[resourceType]/[namespace]/[name]/diff', params),
	managed: (params: ResourceIdentity) =>
		resolve('/api/v1/flux/[resourceType]/[namespace]/[name]/managed', params),
	usedBy: (params: ResourceIdentity) =>
		resolve('/api/v1/flux/[resourceType]/[namespace]/[name]/used-by', params),
	rollback: (params: ResourceIdentity) =>
		resolve('/api/v1/flux/[resourceType]/[namespace]/[name]/rollback', params)
};

export function resourceEndpoint(
	resource: ResourceIdentity,
	endpoint: keyof typeof ENDPOINTS
): string {
	const { resourceType, namespace, name } = resource;
	return ENDPOINTS[endpoint]({ resourceType, namespace, name });
}

export interface ResourceTabLoaders {
	events: TabLoader<ResourceEventsResponse, ResourceRequestError>;
	logs: TabLoader<ResourceLogsResponse, ResourceRequestError>;
	history: TabLoader<ResourceHistoryResponse, ResourceRequestError>;
	diff: TabLoader<DiffResponse, ResourceDiffError>;
	managed: TabLoader<ManagedObjectsResponse, ResourceRequestError>;
	usedBy: TabLoader<UsedByResponse, ResourceRequestError>;
	/** Start loading the data behind a tab, if it has any and it is not loaded yet. */
	loadTab(tab: TabId): void;
	/** Cancel the in-flight request and forget everything loaded so far. */
	reset(): void;
}

/** Lazy loaders for the data-backed tabs. They share one request slot, so switching tabs cancels. */
export function createResourceTabLoaders(
	getResource: () => ResourceIdentity & { clusterId: string },
	options: { onHistoryError?: (error: ResourceRequestError) => void } = {}
): ResourceTabLoaders {
	const slot = new TabRequestSlot();
	const fetcher: typeof fetch = (input, init) =>
		fetchFromCluster(getResource().clusterId, input, init);

	const events = new TabLoader<ResourceEventsResponse, ResourceRequestError>({
		slot,
		initial: () => ({ events: [] }),
		fetch: (signal) =>
			loadResourceEvents(resourceEndpoint(getResource(), 'events'), signal, fetcher)
	});
	const logs = new TabLoader<ResourceLogsResponse, ResourceRequestError>({
		slot,
		initial: () => ({ logs: '' }),
		fetch: (signal) => loadResourceLogs(resourceEndpoint(getResource(), 'logs'), signal, fetcher)
	});
	const history = new TabLoader<ResourceHistoryResponse, ResourceRequestError>({
		slot,
		initial: () => ({ timeline: [] }),
		fetch: (signal) =>
			loadResourceHistory(resourceEndpoint(getResource(), 'history'), signal, fetcher),
		onError: options.onHistoryError
	});
	const diff = new TabLoader<DiffResponse, ResourceDiffError>({
		slot,
		initial: () => ({ diffs: [] }),
		fetch: (signal, force) =>
			loadResourceDiff(
				new URL(resourceEndpoint(getResource(), 'diff'), window.location.origin).toString(),
				force,
				signal,
				fetcher
			)
	});

	const managed = new TabLoader<ManagedObjectsResponse, ResourceRequestError>({
		slot,
		initial: emptyManagedObjects,
		fetch: (signal) =>
			loadManagedObjects(resourceEndpoint(getResource(), 'managed'), signal, fetcher)
	});

	const usedBy = new TabLoader<UsedByResponse, ResourceRequestError>({
		slot,
		initial: emptyUsedBy,
		fetch: (signal) => loadUsedBy(resourceEndpoint(getResource(), 'usedBy'), signal, fetcher)
	});

	const byTab: Partial<Record<TabId, { load(): Promise<void> }>> = {
		overview: usedBy,
		events,
		logs,
		history,
		diff,
		managed
	};

	return {
		events,
		logs,
		history,
		diff,
		managed,
		usedBy,
		loadTab(tab) {
			void byTab[tab]?.load();
		},
		reset() {
			slot.cancel();
			for (const loader of [events, logs, history, diff, managed, usedBy]) loader.reset();
		}
	};
}
