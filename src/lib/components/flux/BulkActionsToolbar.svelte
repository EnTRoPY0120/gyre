<script lang="ts">
	import type { FluxResource } from '#lib/types/flux.js';
	import { toast } from 'svelte-sonner';
	import { CLUSTER_CHANGED_MESSAGE } from '#lib/clusters/identity.js';
	import { MAX_BATCH_SIZE } from '#lib/config/limits.js';
	import { clusterStore } from '#lib/stores/cluster.svelte.js';
	import { getCsrfToken } from '#lib/utils/csrf.js';
	import BulkActionsDeleteDialog from './BulkActionsDeleteDialog.svelte';
	import BulkActionsProcessingOverlay from './BulkActionsProcessingOverlay.svelte';
	import BulkActionsRetryPanel from './BulkActionsRetryPanel.svelte';
	import BulkActionsSelectionBar from './BulkActionsSelectionBar.svelte';
	import {
		partitionBatchOperationResult,
		runBatchOperation,
		type BatchAction,
		type BatchOperationResponse,
		type FailedBatchResource
	} from './bulk-actions';

	interface Props {
		selectedResources: FluxResource[];
		/** The cluster that the resources were loaded from. */
		clusterId: string;
		onClearSelection: () => void;
		onSetSelection: (resources: FluxResource[]) => void;
		onOperationComplete?: () => void;
	}

	let {
		selectedResources,
		clusterId,
		onClearSelection,
		onSetSelection,
		onOperationComplete
	}: Props = $props();

	let isProcessing = $state(false);
	let processed = $state(0);
	let total = $state(0);
	let showDeleteDialog = $state(false);
	let currentOperation = $state<BatchAction | null>(null);
	let lastBatchResult = $state<{
		action: BatchAction;
		failedResources: FailedBatchResource[];
	} | null>(null);

	const pastTenseMap: Record<BatchAction, string> = {
		suspend: 'suspended',
		resume: 'resumed',
		reconcile: 'reconciled',
		delete: 'deleted'
	};

	function getResourceKey(resource: FluxResource): string {
		return `${resource.kind || ''}:${resource.metadata.namespace || ''}:${resource.metadata.name || ''}`;
	}

	// A failed resource can be deselected or disappear from the list, and the others can still be
	// retried. Selecting anything else ends the retry.
	$effect(() => {
		if (!lastBatchResult) return;

		const { action, failedResources } = lastBatchResult;
		const selectedKeys = new Set(selectedResources.map((resource) => getResourceKey(resource)));
		const remaining = failedResources.filter((failure) =>
			selectedKeys.has(getResourceKey(failure.originalResource))
		);
		if (remaining.length !== selectedResources.length) {
			lastBatchResult = null;
		} else if (remaining.length !== failedResources.length) {
			lastBatchResult = { action, failedResources: remaining };
		}
	});

	function applyBatchResult(
		action: BatchAction,
		resourcesToOperateOn: FluxResource[],
		data: BatchOperationResponse
	): void {
		const result = partitionBatchOperationResult(resourcesToOperateOn, data);
		const reason = data.refusal ? `. ${data.refusal}` : '';

		if (result.allSucceeded) {
			toast.success(`Successfully ${pastTenseMap[action]} ${data.summary.successful} resource(s)`, {
				description: 'All operations completed successfully'
			});
			lastBatchResult = null;
			onClearSelection();
		} else if (result.allFailed) {
			toast.error(`Failed to ${action} resources`, {
				description: `All ${data.summary.failed} operations failed${reason}`
			});
			lastBatchResult = { action, failedResources: result.failedResources };
			onSetSelection(result.nextSelectedResources);
		} else {
			toast.warning(`Partially completed ${action} operation`, {
				description: `${data.summary.successful} succeeded, ${data.summary.failed} failed${reason}`
			});
			lastBatchResult = { action, failedResources: result.failedResources };
			onSetSelection(result.nextSelectedResources);
		}

		onOperationComplete?.();
	}

	// Closing or reloading the tab drops the parts that are not sent yet.
	function confirmLeaving(event: BeforeUnloadEvent) {
		if (total - processed > MAX_BATCH_SIZE) event.preventDefault();
	}

	async function performBatchOperation(
		action: BatchAction,
		resourcesToOperateOn: FluxResource[] = selectedResources
	) {
		if (resourcesToOperateOn.length === 0) return;

		// The rows can come from another cluster than the header shows, for example right after a switch.
		if (clusterId !== clusterStore.current) {
			toast.error(`Failed to ${action} resources`, { description: CLUSTER_CHANGED_MESSAGE });
			return;
		}

		isProcessing = true;
		currentOperation = action;
		processed = 0;
		total = resourcesToOperateOn.length;
		window.addEventListener('beforeunload', confirmLeaving);

		try {
			const data = await runBatchOperation(action, resourcesToOperateOn, {
				clusterId,
				csrfToken: getCsrfToken(),
				onProgress: (count) => (processed = count)
			});
			applyBatchResult(action, resourcesToOperateOn, data);
		} catch (err) {
			toast.error(`Error performing ${action} operation`, {
				description: err instanceof Error ? err.message : 'Unknown error'
			});
		} finally {
			window.removeEventListener('beforeunload', confirmLeaving);
			isProcessing = false;
			currentOperation = null;
		}
	}

	async function handleSuspend() {
		await performBatchOperation('suspend');
	}

	async function handleResume() {
		await performBatchOperation('resume');
	}

	async function handleReconcile() {
		await performBatchOperation('reconcile');
	}

	async function handleRetryFailed() {
		if (!lastBatchResult || lastBatchResult.failedResources.length === 0) return;

		const resourcesToRetry = lastBatchResult.failedResources.map((failure) => failure.originalResource);
		await performBatchOperation(lastBatchResult.action, resourcesToRetry);
	}

	function handleDeleteClick() {
		showDeleteDialog = true;
	}

	async function handleDeleteConfirm() {
		showDeleteDialog = false;
		await performBatchOperation('delete');
	}

	const selectedCount = $derived(selectedResources.length);
</script>

<div
	class="fixed bottom-6 left-1/2 z-50 w-[min(92vw,56rem)] -translate-x-1/2 transform rounded-xl border border-border bg-card/95 px-6 py-4 shadow-2xl backdrop-blur-lg transition-all duration-300"
>
	<div class="space-y-4">
		<BulkActionsSelectionBar
			{selectedCount}
			{isProcessing}
			{currentOperation}
			onClearSelection={onClearSelection}
			onSuspend={handleSuspend}
			onResume={handleResume}
			onReconcile={handleReconcile}
			onDelete={handleDeleteClick}
		/>

		{#if lastBatchResult && lastBatchResult.failedResources.length > 0}
			<BulkActionsRetryPanel
				{lastBatchResult}
				{isProcessing}
				{currentOperation}
				onRetryFailed={handleRetryFailed}
			/>
		{/if}
	</div>
</div>

<BulkActionsDeleteDialog
	bind:open={showDeleteDialog}
		{selectedCount}
	onConfirm={handleDeleteConfirm}
/>

{#if isProcessing}
	<BulkActionsProcessingOverlay {currentOperation} {processed} {total} />
{/if}
