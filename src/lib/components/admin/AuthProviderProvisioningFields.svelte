<script lang="ts">
	import * as Select from '#lib/components/ui/select/index.js';
	import type { AuthProviderFormData, AuthProviderRole } from './auth-provider';

	let {
		formData,
		idPrefix
	}: {
		formData: AuthProviderFormData;
		idPrefix: string;
	} = $props();
</script>

<div class="grid grid-cols-2 gap-4">
	<div>
		<label class="flex items-center gap-2 text-sm font-medium text-foreground/80">
			<input
				id={`${idPrefix}auto-provision`}
				type="checkbox"
				bind:checked={formData.autoProvision}
				class="rounded"
			/>
			Auto-provision users
		</label>
		<label class="mt-3 flex items-start gap-2 text-sm font-medium text-foreground/80">
			<input
				id={`${idPrefix}trust-unverified-email`}
				type="checkbox"
				bind:checked={formData.trustUnverifiedEmail}
				class="mt-0.5 rounded"
				aria-describedby={`${idPrefix}trust-unverified-email-help`}
			/>
			<span>
				Trust unverified emails
				<span
					id={`${idPrefix}trust-unverified-email-help`}
					class="mt-0.5 block text-xs font-normal text-muted-foreground"
				>
					Only for IdPs that never send <code>email_verified</code> (e.g. Microsoft Entra ID). With a
					domain allowlist, users are otherwise provisioned only with a verified email.
				</span>
			</span>
		</label>
	</div>
	<div>
		<label for={`${idPrefix}default-role`} class="mb-1 block text-sm font-medium text-foreground/80"
			>Default Role</label
		>
		<Select.Root
			type="single"
			value={formData.defaultRole}
			onValueChange={(value) => (formData.defaultRole = value as AuthProviderRole)}
		>
			<Select.Trigger id={`${idPrefix}default-role`} class="w-full">
				<Select.Value placeholder="Select Default Role">
					<span class="capitalize">{formData.defaultRole}</span>
				</Select.Value>
			</Select.Trigger>
			<Select.Content>
				<Select.Item value="viewer">Viewer</Select.Item>
				<Select.Item value="editor">Editor</Select.Item>
				<Select.Item value="admin">Admin</Select.Item>
			</Select.Content>
		</Select.Root>
	</div>
</div>
