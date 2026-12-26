<script lang="ts">
	import { RefreshCw } from '@lucide/svelte';
	import { MAX_BATCH_SIZE } from '#lib/config/limits.js';
import type { BatchAction } from './bulk-actions';

	let {
		currentOperation,
		processed,
		total
	}: { currentOperation: BatchAction | null; processed: number; total: number } = $props();
</script>

<div class="fixed inset-0 z-40 flex items-center justify-center bg-background/50 backdrop-blur-sm">
	<div class="rounded-lg border border-border bg-card p-6 shadow-xl">
		<div class="flex items-center gap-3">
			<RefreshCw size={20} class="animate-spin text-primary" />
			<div>
				<p class="text-sm font-medium">Processing {currentOperation} operation...</p>
				{#if total > MAX_BATCH_SIZE}
					<p class="text-sm text-muted-foreground">
						{processed} of {total} processed. Keep this tab open.
					</p>
				{/if}
			</div>
		</div>
	</div>
</div>
