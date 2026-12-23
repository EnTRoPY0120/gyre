<script lang="ts">
	import CodeViewer from '#lib/components/common/CodeViewer.svelte';
	import ErrorDisplay from '#lib/components/ui/ErrorDisplay.svelte';
	import DiffTab, { type DiffError } from '#lib/components/resources/tabs/DiffTab.svelte';
	import EventsTab from '#lib/components/resources/tabs/EventsTab.svelte';
	import HistoryTab from '#lib/components/resources/tabs/HistoryTab.svelte';
	import LogsTab from '#lib/components/resources/tabs/LogsTab.svelte';
	import ManagedObjectsTab from '#lib/components/resources/tabs/ManagedObjectsTab.svelte';
	import OverviewTab from '#lib/components/resources/tabs/OverviewTab.svelte';
	import type { TabId } from '#lib/config/tabs.js';
	import type { FluxResource } from '#lib/types/flux.js';
	import type { ManagedObjectsResponse } from '#lib/types/managed-objects.js';
	import type { DiffResponse, K8sEvent, ReconciliationEntry } from '#lib/types/resource.js';
	import { sanitizeResource } from '#lib/utils/kubernetes.js';
	import type { UsedByResponse } from '#lib/utils/resource-references.js';
	import { formatLogLine } from './log-formatting';
	import type { ManagedObjectsView } from './managed-objects-view.js';
	import { getResourceHealth } from '#lib/utils/flux.js';
	import type { TabLoader } from './tab-loader.svelte';

	type RequestError = { message: string };

	let {
		activeTab,
		resource,
		resourceType,
		resourceKey,
		events,
		logs,
		history,
		diff,
		managed,
		usedBy,
		managedView = 'table',
		onManagedViewChange = () => {},
		showRawLogs = $bindable(false),
		onRollback
	}: {
		activeTab: TabId;
		resource: FluxResource;
		resourceType: string;
		resourceKey: string;
		events: TabLoader<{ events: K8sEvent[] }, RequestError>;
		logs: TabLoader<{ logs: string }, RequestError>;
		history: TabLoader<{ timeline: ReconciliationEntry[] }, RequestError>;
		diff: TabLoader<DiffResponse, DiffError>;
		managed?: TabLoader<ManagedObjectsResponse, RequestError>;
		usedBy?: TabLoader<UsedByResponse, RequestError>;
		managedView?: ManagedObjectsView;
		onManagedViewChange?: (view: ManagedObjectsView) => void;
		showRawLogs: boolean;
		onRollback: (historyId: string, revision: string | null) => void;
	} = $props();

	const conditions = $derived(resource.status?.conditions ?? []);
	const resourceHealth = $derived(
		getResourceHealth(
			resource.status?.conditions,
			resource.spec?.suspend === true,
			resource.status?.observedGeneration,
			resource.metadata?.generation
		)
	);
	const formattedLogs = $derived(
		logs.data.logs
			.split('\n')
			.filter((line) => line.trim())
			.map(formatLogLine)
	);

	let logContainer = $state<HTMLDivElement | null>(null);
	$effect(() => {
		if (logs.data.logs && logContainer && !showRawLogs) {
			logContainer.scrollTop = logContainer.scrollHeight;
		}
	});
</script>

<svelte:boundary>
	<div class="pt-2">
		{#if activeTab === 'overview'}
			<div id="overview-panel" role="tabpanel" aria-labelledby="overview-tab">
				<OverviewTab {resource} {resourceType} {conditions} {usedBy} />
			</div>
		{:else if activeTab === 'managed' && managed}
			<div id="managed-panel" role="tabpanel" aria-labelledby="managed-tab">
				<!-- Filters and expanded rows belong to one resource. -->
				{#key resourceKey}
					<ManagedObjectsTab
						data={managed.data}
						loading={managed.loading}
						fetched={managed.fetched}
						error={managed.error?.message ?? null}
						onRefresh={() => managed.refresh()}
						view={managedView}
						onViewChange={onManagedViewChange}
						rootHealth={resourceHealth}
					/>
				{/key}
			</div>
		{:else if activeTab === 'spec'}
			<div id="spec-panel" role="tabpanel" aria-labelledby="spec-tab">
				<CodeViewer
					data={sanitizeResource(resource) as unknown as Record<string, unknown>}
					title="Full Resource Manifest"
				/>
			</div>
		{:else if activeTab === 'status'}
			<div id="status-panel" role="tabpanel" aria-labelledby="status-tab">
				<CodeViewer
					data={(resource.status as Record<string, unknown>) || {}}
					title="Resource Status"
					showDownload={false}
				/>
			</div>
		{:else if activeTab === 'events'}
			<div id="events-panel" role="tabpanel" aria-labelledby="events-tab">
				<EventsTab
					events={events.data.events}
					loading={events.loading}
					error={events.error?.message ?? null}
					onRefresh={() => events.refresh()}
				/>
			</div>
		{:else if activeTab === 'logs'}
			<div id="logs-panel" role="tabpanel" aria-labelledby="logs-tab">
				{#key resourceKey}
					<LogsTab
						logs={logs.data.logs}
						{formattedLogs}
						loading={logs.loading}
						error={logs.error?.message ?? null}
						{showRawLogs}
						onRefresh={() => logs.refresh()}
						onToggleRaw={(value) => (showRawLogs = value)}
						bind:logContainer
					/>
				{/key}
			</div>
		{:else if activeTab === 'history'}
			<div id="history-panel" role="tabpanel" aria-labelledby="history-tab">
				<HistoryTab
					timeline={history.data.timeline}
					loading={history.loading}
					onRefresh={() => history.refresh()}
					{onRollback}
				/>
			</div>
		{:else if activeTab === 'diff'}
			<div id="diff-panel" role="tabpanel" aria-labelledby="diff-tab">
				<DiffTab
					diffs={diff.data.diffs ?? []}
					skippedSecrets={diff.data.skippedSecrets}
					loading={diff.loading}
					error={diff.error}
					timestamp={diff.data.timestamp ?? null}
					revision={diff.data.revision ?? null}
					onRefresh={() => diff.refresh()}
				/>
			</div>
		{/if}
	</div>

	{#snippet failed(error, reset)}
		<div id="{activeTab}-panel" role="tabpanel" aria-labelledby="{activeTab}-tab">
			<ErrorDisplay
				status={500}
				message={error instanceof Error ? error.message : 'An unexpected error occurred'}
				onRetry={reset}
			/>
		</div>
	{/snippet}
</svelte:boundary>
