<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { copyToClipboard } from '#lib/utils/format.js';
	import type { AuthProviderSummary } from './auth-provider';

	let {
		provider,
		getProviderTypeName,
		onToggle,
		onEdit,
		onDelete
	}: {
		provider: AuthProviderSummary;
		getProviderTypeName: (type: string) => string;
		onToggle: (provider: AuthProviderSummary) => void;
		onEdit: (provider: AuthProviderSummary) => void;
		onDelete: (provider: AuthProviderSummary) => void;
	} = $props();

	async function copyCallbackUrl() {
		if (await copyToClipboard(provider.callbackUrl)) toast.success('Callback URL copied');
		else toast.error('Failed to copy to clipboard');
	}
</script>

<div class="rounded-lg border border-border bg-card p-6 transition-colors hover:border-border">
	<div class="flex items-start justify-between gap-4">
		<div class="min-w-0 flex-1">
			<div class="flex flex-wrap items-center gap-3">
				<h3 class="text-lg font-semibold text-foreground">{provider.name}</h3>
				<span
					class="rounded-full px-2.5 py-0.5 text-xs font-medium {provider.enabled
						? 'bg-green-500/10 text-green-700 dark:text-green-400'
						: 'bg-muted text-muted-foreground'}"
				>
					{provider.enabled ? 'Enabled' : 'Disabled'}
				</span>
				<span class="rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-foreground/80">
					{getProviderTypeName(provider.type)}
				</span>
			</div>

			<div class="mt-4 grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
				<div>
					<span class="text-muted-foreground">Client ID:</span>
					<span class="ml-2 font-mono text-foreground/80">{provider.clientId}</span>
				</div>
				{#if provider.issuerUrl}
					<div>
						<span class="text-muted-foreground">Issuer:</span>
						<span class="ml-2 text-foreground/80">{provider.issuerUrl}</span>
					</div>
				{/if}
				<div>
					<span class="text-muted-foreground">Auto-provision:</span>
					<span class="ml-2 text-foreground/80">{provider.autoProvision ? 'Yes' : 'No'}</span>
				</div>
				<div>
					<span class="text-muted-foreground">Default Role:</span>
					<span class="ml-2 text-foreground/80 capitalize">{provider.defaultRole}</span>
				</div>
				{#if provider.trustUnverifiedEmail}
					<div>
						<span class="text-muted-foreground">Unverified emails:</span>
						<span class="ml-2 text-amber-800 dark:text-amber-300">Trusted</span>
					</div>
				{/if}
				<div>
					<span class="text-muted-foreground">PKCE:</span>
					<span class="ml-2 text-foreground/80">Always enabled</span>
				</div>
				<div>
					<span class="text-muted-foreground">Scopes:</span>
					<span class="ml-2 font-mono text-xs text-foreground/80">{provider.scopes}</span>
				</div>
				<div class="flex min-w-0 items-center gap-2 sm:col-span-2">
					<span class="shrink-0 text-muted-foreground">Callback URL:</span>
					<code class="truncate font-mono text-xs text-foreground/80" title={provider.callbackUrl}
						>{provider.callbackUrl}</code
					>
					<button
						type="button"
						onclick={copyCallbackUrl}
						class="shrink-0 rounded-md px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
						aria-label={`Copy callback URL for ${provider.name}`}
					>
						Copy
					</button>
				</div>
			</div>
		</div>

		<div class="flex items-center gap-2">
			<button
				type="button"
				onclick={() => onToggle(provider)}
				class="rounded-lg p-2 transition-colors hover:bg-muted"
				title={provider.enabled ? 'Disable' : 'Enable'}
				aria-label={`${provider.enabled ? 'Disable' : 'Enable'} provider ${provider.name}`}
			>
				{provider.enabled ? '✓' : '×'}
			</button>
			<button
				type="button"
				onclick={() => onEdit(provider)}
				class="rounded-lg p-2 text-muted-foreground transition-colors hover:bg-muted"
				aria-label={`Edit provider ${provider.name}`}
			>
				Edit
			</button>
			<button
				type="button"
				onclick={() => onDelete(provider)}
				class="rounded-lg p-2 text-red-600 dark:text-red-400 transition-colors hover:bg-muted"
				aria-label={`Delete provider ${provider.name}`}
			>
				Delete
			</button>
		</div>
	</div>
</div>
