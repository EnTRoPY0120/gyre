<script lang="ts">
	import ResourceDiffViewer from '#lib/components/flux/ResourceDiffViewer.svelte';
	import type { ResourceDiff } from '#lib/types/resource.js';
	import DiffTabError from './DiffTabError.svelte';
	import DiffTabHeader from './DiffTabHeader.svelte';
	import DiffTabLoading from './DiffTabLoading.svelte';
	import { formatDiffExport } from './diff-export';

	export interface DiffError {
		code?: string;
		message: string;
	}

	interface Props {
		diffs: ResourceDiff[];
		skippedSecrets?: number;
		loading: boolean;
		error: DiffError | null;
		timestamp: number | null;
		revision: string | null;
		onRefresh: () => void;
	}

	let { diffs, skippedSecrets = 0, loading, error, timestamp, revision, onRefresh }: Props = $props();

	function exportDiff() {
		if (diffs.length === 0) return;

		const content = formatDiffExport(diffs);

		const blob = new Blob([content], { type: 'text/plain' });
		const url = URL.createObjectURL(blob);
		const anchor = document.createElement('a');
		anchor.href = url;
		anchor.download = `drift-${revision?.slice(0, 8) || 'current'}.txt`;
		document.body.appendChild(anchor);
		anchor.click();
		document.body.removeChild(anchor);
		URL.revokeObjectURL(url);
	}
</script>

<div class="rounded-lg border border-gray-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900">
	<DiffTabHeader
		diffsCount={diffs.length}
		{loading}
		{timestamp}
		{revision}
		onExport={exportDiff}
		{onRefresh}
	/>

	{#if loading && diffs.length === 0}
		<DiffTabLoading />
	{:else if error}
		<DiffTabError {error} {onRefresh} />
	{:else if diffs.length === 0 && !loading}
		<div class="py-12 text-center text-gray-500 dark:text-zinc-400">
			No resources found in this Kustomization to compare.
		</div>
	{:else}
		<ResourceDiffViewer {diffs} />
	{/if}
	{#if skippedSecrets > 0 && !loading && !error}
		<p class="mt-4 text-sm text-muted-foreground">
			{skippedSecrets === 1 ? '1 Secret is' : `${skippedSecrets} Secrets are`} not compared, because Gyre
			never reads Secrets.
		</p>
	{/if}
</div>
