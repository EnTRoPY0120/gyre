<script lang="ts">
	import { buttonVariants } from '#lib/components/ui/button/index.js';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import type { ResourceIdentifier } from '#lib/utils/resource-references.js';
	import { ChevronDown } from '@lucide/svelte';
	import type { ReconcileOptions } from './action-feedback';

	let {
		source,
		isHelmRelease,
		disabled,
		onReconcile,
		onForce
	}: {
		source?: ResourceIdentifier;
		isHelmRelease: boolean;
		disabled: boolean;
		onReconcile: (options: ReconcileOptions) => void;
		onForce: () => void;
	} = $props();
</script>

{#snippet item(label: string, description: string, onSelect: () => void)}
	<DropdownMenu.Item class="flex-col items-start gap-0.5" {onSelect}>
		<span class="font-medium">{label}</span>
		<span class="text-xs text-muted-foreground">{description}</span>
	</DropdownMenu.Item>
{/snippet}

<DropdownMenu.Root>
	<DropdownMenu.Trigger
		{disabled}
		class="{buttonVariants({ variant: 'outline', size: 'sm' })} -ml-px rounded-l-none px-1.5"
		aria-label="More ways to reconcile"
	>
		<ChevronDown class="h-4 w-4" />
	</DropdownMenu.Trigger>
	<DropdownMenu.Content align="end" class="w-72">
		{#if source}
			{@render item(
				'Reconcile with source',
				`Checks ${source.kind} ${source.name} for a new version first`,
				() => onReconcile({ withSource: true })
			)}
		{/if}
		{#if isHelmRelease}
			{@render item(
				'Retry after failures',
				'Clears the count of failed attempts, so that Flux tries again',
				() => onReconcile({ reset: true })
			)}
			{@render item('Force upgrade…', 'Runs a Helm upgrade even if nothing changed', onForce)}
		{/if}
	</DropdownMenu.Content>
</DropdownMenu.Root>
