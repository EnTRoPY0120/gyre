<script lang="ts">
	import { goto } from '$app/navigation';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as AlertDialog from '#lib/components/ui/alert-dialog/index.js';
	import { AlertTriangle, Loader2 } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import { fetchFromCluster } from '#lib/utils/cluster-fetch.js';
	import { getCsrfToken } from '#lib/utils/csrf.js';

	interface Props {
		open: boolean;
		clusterId: string;
		resourceType: string;
		namespace: string;
		name: string;
		onClose: () => void;
	}

	let {
		open = $bindable(false),
		clusterId,
		resourceType,
		namespace,
		name,
		onClose
	}: Props = $props();

	let confirmName = $state('');
	let isDeleting = $state(false);

	const canConfirm = $derived(confirmName === name);

	$effect(() => {
		if (open) confirmName = '';
	});

	async function requestResourceDeletion(): Promise<void> {
		const response = await fetchFromCluster(
			clusterId,
			`/api/v1/flux/${encodeURIComponent(resourceType)}/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`,
			{
				method: 'DELETE',
				headers: { 'X-CSRF-Token': getCsrfToken() }
			}
		);

		if (!response.ok) {
			const data = await response.json().catch(() => ({}));
			throw new Error(data.message || 'Failed to delete resource');
		}
	}

	async function handleDelete() {
		if (!canConfirm || isDeleting) return;

		isDeleting = true;

		try {
			await requestResourceDeletion();
			open = false;
			await goto(`/resources/${encodeURIComponent(resourceType)}`);
		} catch (err) {
			// Not in the dialog: it closes when the page changes to another cluster.
			toast.error(`Failed to delete ${name}`, { description: (err as Error).message });
		} finally {
			isDeleting = false;
		}
	}
</script>

<AlertDialog.Root bind:open>
	<AlertDialog.Content onEscapeKeydown={(e) => { if (isDeleting) e.preventDefault(); }}>
		<AlertDialog.Header>
			<div class="flex items-start gap-3">
				<div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-red-500/10">
					<AlertTriangle class="h-5 w-5 text-red-500" />
				</div>
				<div class="flex-1">
					<AlertDialog.Title>Delete Resource?</AlertDialog.Title>
					<AlertDialog.Description>
						This will permanently delete <span class="font-medium text-foreground">{name}</span> from
						namespace <span class="font-medium text-foreground">{namespace}</span>. This action cannot
						be undone.
					</AlertDialog.Description>
				</div>
			</div>
		</AlertDialog.Header>

		<div class="px-1 py-2">
			<label class="mb-1.5 block text-sm font-medium" for="confirm-name">
				Type <span class="font-mono font-semibold">{name}</span> to confirm
			</label>
			<input
				id="confirm-name"
				type="text"
				bind:value={confirmName}
				placeholder={name}
				disabled={isDeleting}
				onkeydown={(e) => e.key === 'Enter' && canConfirm && handleDelete()}
				class="border-input bg-background ring-offset-background placeholder:text-muted-foreground focus-visible:ring-ring flex h-9 w-full rounded-md border px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 disabled:cursor-not-allowed disabled:opacity-50"
			/>
		</div>

		<AlertDialog.Footer>
			<AlertDialog.Cancel onclick={onClose} disabled={isDeleting}>Cancel</AlertDialog.Cancel>
			<Button
				variant="destructive"
				disabled={!canConfirm || isDeleting}
				onclick={handleDelete}
			>
				{#if isDeleting}
					<Loader2 class="mr-2 h-4 w-4 animate-spin" />
					Deleting...
				{:else}
					Delete
				{/if}
			</Button>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
