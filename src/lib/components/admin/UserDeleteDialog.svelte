<script lang="ts">
	import { enhance } from '$app/forms';
	import { refreshAll } from '$app/navigation';
	import { reportActionFailure } from './action-result';
	import AdminConfirmDialog from '#lib/components/admin/AdminConfirmDialog.svelte';
	import Button from '#lib/components/ui/button/button.svelte';
	import { getCsrfToken } from '#lib/utils/csrf.js';
	import type { User } from './user-types';

	let { user, onClose }: { user: User; onClose: () => void } = $props();
</script>

<AdminConfirmDialog title="Delete User" titleId="delete-user-title" onClose={onClose}>
	<p class="mb-6 text-muted-foreground">
		Are you sure you want to delete <strong class="text-foreground">{user.username}</strong>? This action
		cannot be undone.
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
		<input type="hidden" name="userId" value={user.id} />
		<input type="hidden" name="username" value={user.username} />
		<Button type="button" variant="ghost" onclick={onClose}>Cancel</Button>
		<Button type="submit" variant="destructive">Delete User</Button>
	</form>
</AdminConfirmDialog>
