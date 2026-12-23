<script lang="ts">
	import type { AuthProviderFormData } from './auth-provider';

	let {
		formData = $bindable(),
		idPrefix,
		roleMappingError
	}: {
		formData: AuthProviderFormData;
		idPrefix: string;
		roleMappingError: string;
	} = $props();
</script>

<details class="rounded-lg border border-border bg-muted/50 p-4">
	<summary class="cursor-pointer text-sm font-medium text-foreground/80">Advanced Settings</summary>
	<div class="mt-4 space-y-4">
		<div>
			<label for={`${idPrefix}scopes`} class="mb-1 block text-sm font-medium text-foreground/80">Scopes</label>
			<input
				id={`${idPrefix}scopes`}
				type="text"
				bind:value={formData.scopes}
				class="w-full rounded-lg border border-input bg-background px-3 py-2 text-foreground focus:border-amber-500 focus:ring-2 focus:ring-amber-500/20 focus:outline-none"
			/>
		</div>

		<div>
			<label for={`${idPrefix}role-mapping`} class="mb-1 block text-sm font-medium text-foreground/80"
				>Role Mapping (JSON)</label
			>
			<textarea
				id={`${idPrefix}role-mapping`}
				bind:value={formData.roleMapping}
				rows="6"
				class="w-full rounded-lg border {roleMappingError
					? 'border-red-500 focus:ring-red-500/20'
					: 'border-input focus:border-amber-500 focus:ring-amber-500/20'} bg-background px-3 py-2 font-mono text-sm text-foreground focus:ring-2 focus:outline-none"
			></textarea>
			{#if roleMappingError}
				<p class="mt-1 text-xs text-red-600 dark:text-red-400">{roleMappingError}</p>
			{/if}
		</div>
	</div>
</details>
