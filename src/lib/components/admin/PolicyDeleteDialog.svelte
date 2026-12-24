<script lang="ts">
	import { enhance } from '$app/forms';
	import { refreshAll } from '$app/navigation';
	import { reportActionFailure } from './action-result';
	import AdminConfirmDialog from '#lib/components/admin/AdminConfirmDialog.svelte';
	import Button from '#lib/components/ui/button/button.svelte';
	import { getCsrfToken } from '#lib/utils/csrf.js';
	import type { Policy } from './policy-types';

	let { policy, onClose }: { policy: Policy; onClose: () => void } = $props();
</script>

<AdminConfirmDialog title="Delete Policy" titleId="delete-policy-title" onClose={onClose}>
	<p class="mb-4 text-muted-foreground">
		Are you sure you want to delete <strong class="text-foreground">{policy.name}</strong>? This will remove
		the policy from all assigned users. This action cannot be undone.
	</p>
	{#if policy.isDefault}
		<p class="mb-4 text-muted-foreground">
			This is a built-in policy. Gyre creates it again at its next start and gives it to users who get
			the {policy.role} role from then on, but not to users who lose it now. Until then, users who get
			this role start without this access, so assign them a policy yourself.
		</p>
	{/if}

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
		class="mt-6 flex justify-end gap-3"
	>
		<input type="hidden" name="_csrf" value={getCsrfToken()} />
		<input type="hidden" name="policyId" value={policy.id} />
		<input type="hidden" name="policyName" value={policy.name} />
		<Button type="button" variant="ghost" onclick={onClose}>Cancel</Button>
		<Button type="submit" variant="destructive">Delete Policy</Button>
	</form>
</AdminConfirmDialog>
