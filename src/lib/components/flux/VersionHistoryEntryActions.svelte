<script lang="ts">
	import type { ReconciliationEntry } from '#lib/types/reconciliation.js';

	let {
		entry,
		isCurrent,
		onRollback
	}: {
		entry: ReconciliationEntry;
		isCurrent: boolean;
		onRollback?: (historyId: string, revision: string | null) => void;
	} = $props();
</script>

{#if isCurrent}
	<span class="text-xs text-gray-400 dark:text-zinc-500">Current</span>
{:else if onRollback && entry.specSnapshot}
	<button
		onclick={() => onRollback(entry.id, entry.revision)}
		class="text-sm font-medium text-primary transition-colors hover:text-primary/70"
		aria-label="Rollback to this revision"
	>
		Rollback
	</button>
{/if}
