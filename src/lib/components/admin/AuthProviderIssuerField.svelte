<script lang="ts">
	import type { AuthProviderFormData } from './auth-provider';

	let {
		formData,
		idPrefix
	}: {
		formData: AuthProviderFormData;
		idPrefix: string;
	} = $props();
</script>

{#if formData.type === 'oidc' || formData.type === 'oauth2-generic' || formData.type === 'oauth2-gitlab'}
	<div>
		<label for={`${idPrefix}issuer-url`} class="mb-1 block text-sm font-medium text-foreground/80">
			{formData.type === 'oauth2-gitlab' ? 'GitLab Instance URL' : 'Issuer URL'}
		</label>
		<input
			id={`${idPrefix}issuer-url`}
			type="url"
			bind:value={formData.issuerUrl}
			placeholder={formData.type === 'oauth2-gitlab' ? 'https://gitlab.com' : 'https://example.com'}
			required={formData.type !== 'oauth2-gitlab'}
			class="w-full rounded-lg border border-input bg-background px-3 py-2 text-foreground placeholder:text-muted-foreground focus:border-amber-500 focus:ring-2 focus:ring-amber-500/20 focus:outline-none"
		/>
		{#if formData.type === 'oauth2-gitlab'}
			<p class="mt-1 text-xs text-muted-foreground">Leave empty to use gitlab.com</p>
		{/if}
	</div>
{/if}
