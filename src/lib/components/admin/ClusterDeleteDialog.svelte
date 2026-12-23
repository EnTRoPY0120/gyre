<script lang="ts">
	import { enhance } from '$app/forms';
	import { refreshAll } from '$app/navigation';
	import { reportActionFailure } from './action-result';
	import AdminConfirmDialog from '#lib/components/admin/AdminConfirmDialog.svelte';
	import type { ClusterSummary } from '#lib/components/admin/cluster-types.js';
	import Button from '#lib/components/ui/button/button.svelte';
	import { getCsrfToken } from '#lib/utils/csrf.js';

	let {
		cluster,
		onClose
	}: {
		cluster: ClusterSummary;
		onClose: () => void;
	} = $props();
</script>

<AdminConfirmDialog title="Delete Cluster" titleId="delete-cluster-title" {onClose}>
	<p class="mb-6 text-muted-foreground">
		Are you sure you want to delete <strong class="text-foreground">{cluster.name}</strong>? This will remove
		the cluster configuration and all associated data. This action cannot be undone.
	</p>

	<form
		method="POST"
		action="?/delete"
		use:enhance={() => {
			return async ({ result }) => {
				if (result.type === 'success') {
					onClose();
					refreshAll();
				} else {
					await reportActionFailure(result);
				}
			};
		}}
		class="flex justify-end gap-3"
	>
		<input type="hidden" name="_csrf" value={getCsrfToken()} />
		<input type="hidden" name="clusterId" value={cluster.id} />
		<input type="hidden" name="clusterName" value={cluster.name} />
		<Button type="button" variant="ghost" onclick={onClose}>Cancel</Button>
		<Button type="submit" variant="destructive">Delete Cluster</Button>
	</form>
</AdminConfirmDialog>
