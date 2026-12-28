<script lang="ts">
	import { goto, invalidate } from '$app/navigation';
	import { page } from '$app/state';
	import { untrack } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { clusterStore } from '#lib/stores/cluster.svelte.js';
	import { resourceCache } from '#lib/stores/resourceCache.svelte.js';
	import { createLiveReload, fetchFresh } from '#lib/utils/live-reload.svelte.js';
	import { createAutoRefresh } from '#lib/utils/polling.svelte.js';
	import { getCsrfToken } from '#lib/utils/csrf.js';
	import { getResourceTabs, type TabId } from '#lib/config/tabs.js';
	import {
		parseManagedObjectsView,
		type ManagedObjectsView
	} from '#lib/components/resources/managed-objects-view.js';
	import ConfirmDialog from '#lib/components/flux/ConfirmDialog.svelte';
	import type { FluxResource } from '#lib/types/flux.js';
	import { requestResourceRollback } from './resource-requests';
	import { createResourceTabLoaders, resourceEndpoint } from './tab-loaders';
	import { matchesResourceEvent } from './resource-event-match';
	import ResourceDetailHeader from '#lib/components/resources/ResourceDetailHeader.svelte';
	import ResourceDetailTabPanel from '#lib/components/resources/ResourceDetailTabPanel.svelte';
	import ResourceDetailTabs from '#lib/components/resources/ResourceDetailTabs.svelte';
	import { getTabTargetIndex } from '#lib/components/resources/tab-keyboard.js';

	interface Props {
		data: {
			clusterId: string;
			resourceType: string;
			namespace: string;
			name: string;
			resource: FluxResource;
		};
	}

	let { data }: Props = $props();

	const live = createLiveReload<FluxResource>({
		loaded: () => data.resource,
		isRelevant: (event) =>
			matchesResourceEvent(event, data.resourceType, data.namespace, data.name),
		load: async () => {
			const loadKey = `flux:resource:${data.resourceType}:${data.namespace}:${data.name}`;
			const response = await fetchFresh(resourceEndpoint(data, 'detail'), data.clusterId);
			// Deleted: let the page say so. A proxy in front of Gyre has its own 404, but not in JSON.
			if (
				response.status === 404 &&
				response.headers.get('content-type')?.startsWith('application/json')
			) {
				await invalidate(loadKey);
				return data.resource;
			}
			if (!response.ok) throw new Error(`Failed to reload the resource: ${response.status}`);
			return response.json();
		}
	});
	const latest = $derived(live.latest ?? data.resource);
	const resource = $derived(
		resourceCache.getResource(data.resourceType, data.namespace, data.name, data.clusterId) || latest
	);

	createAutoRefresh({
		invalidate: async () => {
			// This load can end in an error page, and the text in an open editor would be gone.
			if (clusterStore.isHeld) return;
			// The other tabs have their own refresh button.
			if (activeTab === 'overview') loaders.usedBy.refresh();
			await Promise.all([
				invalidate(`flux:resource:${data.resourceType}:${data.namespace}:${data.name}`),
				invalidate('gyre:layout')
			]);
		}
	});

	$effect(() => {
		resourceCache.setResource(data.resourceType, data.namespace, data.name, latest, data.clusterId);
	});

	function getAvailableTabIds(resourceType = data.resourceType): TabId[] {
		return getResourceTabs(resourceType).map((tab) => tab.id);
	}

	function getValidTab(tab: string | null, resourceType = data.resourceType): TabId {
		const candidate = tab as TabId;
		return getAvailableTabIds(resourceType).includes(candidate) ? candidate : 'overview';
	}

	let activeTab = $state<TabId>(
		untrack(() => getValidTab(page.url.searchParams.get('tab')))
	);

	const managedView = $derived(parseManagedObjectsView(page.url.searchParams.get('view')));

	function setManagedView(view: ManagedObjectsView) {
		const url = new URL(page.url.href);
		if (view === 'table') url.searchParams.delete('view');
		else url.searchParams.set('view', view);
		goto(url, { replace: true, reset: false });
	}

	function setActiveTab(tab: TabId) {
		activeTab = tab;
		const url = new URL(page.url.href);
		url.searchParams.set('tab', tab);
		goto(url, { replace: true, reset: false });
	}

	const loaders = createResourceTabLoaders(() => data, {
		onHistoryError: (error) =>
			toast.error('Failed to load history', { description: error.message })
	});
	let showRawLogs = $state(false);
	let rollbackConfirmOpen = $state(false);
	let pendingRollback = $state<{ historyId: string; revision: string | null } | null>(null);

	// The cluster is part of the identity: after a cluster switch the same name is a
	// different object, so the loaded tabs must not carry over.
	const resourceKey = $derived(
		JSON.stringify([data.clusterId, data.resourceType, data.namespace, data.name])
	);
	const tabs = $derived(getResourceTabs(data.resourceType));

	$effect(() => {
		const validTab = getValidTab(page.url.searchParams.get('tab'));
		if (activeTab !== validTab) activeTab = validTab;
	});

	function focusTab(event: KeyboardEvent, targetIndex: number): void {
		((event.target as HTMLElement).parentElement?.children[targetIndex] as HTMLElement)?.focus();
	}

	function handleKeydown(event: KeyboardEvent, index: number) {
		const targetIndex = getTabTargetIndex(event.key, index, tabs.length);
		if (targetIndex === null) return;

		event.preventDefault();
		setActiveTab(tabs[targetIndex].id);
		focusTab(event, targetIndex);
	}

	function handleRollback(historyId: string, revision: string | null) {
		pendingRollback = { historyId, revision };
		rollbackConfirmOpen = true;
	}

	function getRollbackDisplayRevision(historyId: string, revision: string | null): string {
		return revision ? revision.slice(0, 8) : historyId.slice(0, 8);
	}

	async function executeRollback(historyId: string, revision: string | null): Promise<void> {
		const displayRevision = getRollbackDisplayRevision(historyId, revision);
		await requestResourceRollback(
			data.clusterId,
			resourceEndpoint(data, 'rollback'),
			{ historyId, revision },
			getCsrfToken()
		);
		toast.success(`Successfully initiated rollback to ${displayRevision}`);
		await loaders.history.load(true);
		await invalidate(`flux:resource:${data.resourceType}:${data.namespace}:${data.name}`);
	}

	function clearPendingRollback(expected: { historyId: string; revision: string | null }): void {
		if (pendingRollback === expected) pendingRollback = null;
	}

	async function confirmRollback() {
		const myPending = pendingRollback;
		if (!myPending) return;

		try {
			await executeRollback(myPending.historyId, myPending.revision);
		} catch (err) {
			toast.error(`Error: ${err instanceof Error ? err.message : 'Unknown error'}`);
		} finally {
			clearPendingRollback(myPending);
		}
	}

	async function copyToClipboard(text: string) {
		try {
			await navigator.clipboard.writeText(text);
			toast.success('Copied to clipboard');
		} catch {
			toast.error('Failed to copy to clipboard');
		}
	}

	function viewInKubectl() {
		const command = `kubectl get ${resource.kind.toLowerCase()} ${data.name} -n ${data.namespace}`;
		void copyToClipboard(command);
	}

	// Keyed on the identity string, not on fields of `data`: every invalidate (auto-refresh, a
	// Flux event) hands over a new `data` object, which would otherwise reset the loaded tabs.
	$effect(() => {
		void resourceKey;
		loaders.reset();
		showRawLogs = false;
		rollbackConfirmOpen = false;
		pendingRollback = null;
	});

	$effect(() => {
		const tab = activeTab;
		void resourceKey;
		untrack(() => loaders.loadTab(tab));
	});
</script>

<div class="space-y-6">
	<ResourceDetailHeader
		{resource}
		clusterId={data.clusterId}
		resourceType={data.resourceType}
		namespace={data.namespace}
		name={data.name}
		onCopyName={() => void copyToClipboard(data.name)}
		onViewInKubectl={viewInKubectl}
	/>

	<ResourceDetailTabs
		{tabs}
		{activeTab}
		onSelectTab={setActiveTab}
		onKeydown={handleKeydown}
	/>

	{#key activeTab}
		<ResourceDetailTabPanel
			{activeTab}
			{resource}
			resourceType={data.resourceType}
			{resourceKey}
			events={loaders.events}
			logs={loaders.logs}
			history={loaders.history}
			diff={loaders.diff}
			managed={loaders.managed}
			usedBy={loaders.usedBy}
			{managedView}
			onManagedViewChange={setManagedView}
			bind:showRawLogs
			onRollback={handleRollback}
		/>

	{/key}
</div>

<ConfirmDialog
	bind:open={rollbackConfirmOpen}
	title="Confirm Rollback"
	description="Are you sure you want to rollback to {pendingRollback?.revision ? pendingRollback.revision.slice(0, 8) : (pendingRollback?.historyId.slice(0, 8) ?? '')}? This will revert the resource to a previous state."
	confirmLabel="Rollback"
	variant="destructive"
	onConfirm={confirmRollback}
/>
