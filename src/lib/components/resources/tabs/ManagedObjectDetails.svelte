<script lang="ts">
	import { resolve } from '$app/paths';
	import {
		describeManagedObject,
		fluxResourceRoute,
		healthBadgeClass,
		healthLabel,
		healthTileClass
	} from '../managed-objects-view.js';
	import KindIcon from '../KindIcon.svelte';
	import type { ManagedObject } from '#lib/types/managed-objects.js';
	import { formatTimestamp } from '#lib/utils/flux.js';

	interface Props {
		item: ManagedObject;
		onClose: () => void;
	}

	let { item, onClose }: Props = $props();

	const route = $derived(fluxResourceRoute(item));
	const details = $derived(describeManagedObject(item));
</script>

<aside
	class="flex h-full flex-col gap-3 overflow-y-auto border-gray-200 bg-white p-4 text-sm dark:border-zinc-800 dark:bg-zinc-900"
	aria-label="Details for {item.kind} {item.name}"
	data-testid="managed-object-details"
>
	<div class="flex items-start justify-between gap-2">
		<div class="flex min-w-0 items-start gap-3">
			<svg class="shrink-0" width="36" height="36" aria-hidden="true">
				<g class={healthTileClass(item.health)}>
					<rect width="36" height="36" rx="8" />
					<KindIcon kind={item.kind} x={9} y={9} size={18} />
				</g>
			</svg>
			<div class="min-w-0">
				<p class="text-xs tracking-wide text-gray-500 uppercase dark:text-zinc-400">{item.kind}</p>
				<h4 class="font-semibold break-all text-gray-900 dark:text-zinc-100">{item.name}</h4>
				{#if item.namespace}
					<p class="text-xs text-gray-500 dark:text-zinc-400">{item.namespace}</p>
				{/if}
			</div>
		</div>
		<button
			type="button"
			class="rounded p-1 text-gray-500 hover:bg-gray-100 hover:text-gray-900 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
			aria-label="Close details"
			onclick={onClose}
		>
			<svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
				<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
			</svg>
		</button>
	</div>

	<div class="flex flex-wrap items-center gap-2">
		<span
			class="inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium {healthBadgeClass(
				item.health
			)}">{healthLabel(item.health)}</span
		>
		{#if item.createdAt}
			<span class="text-xs text-gray-500 dark:text-zinc-400">
				created {formatTimestamp(item.createdAt)}
			</span>
		{/if}
	</div>

	{#if details}
		<p class="break-words text-gray-700 dark:text-zinc-300">{details}</p>
	{/if}

	{#if route}
		<a
			class="text-primary hover:underline"
			href={resolve('/resources/[type]/[namespace]/[name]', route)}>Open in Gyre</a
		>
	{/if}

	{#if item.childrenError}
		<p class="text-amber-700 dark:text-amber-400">Could not list Pods: {item.childrenError}</p>
	{/if}

	{#if item.conditions?.length}
		<div>
			<h5 class="mb-1 text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-zinc-400">
				Conditions
			</h5>
			<ul class="space-y-1 text-xs text-gray-700 dark:text-zinc-300">
				{#each item.conditions as condition, index (`${condition.type}-${index}`)}
					<li>
						<span class="font-medium">{condition.type}={condition.status}</span>
						{#if condition.reason}<span> · {condition.reason}</span>{/if}
						{#if condition.message}<span> · {condition.message}</span>{/if}
					</li>
				{/each}
			</ul>
		</div>
	{/if}

	{#if item.labels}
		<div>
			<h5 class="mb-1 text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-zinc-400">
				Labels
			</h5>
			<div class="flex flex-wrap gap-1 text-xs">
				{#each Object.entries(item.labels) as [key, value] (key)}
					<span class="rounded bg-gray-100 px-1.5 py-0.5 font-mono break-all dark:bg-zinc-950"
						>{key}={value}</span
					>
				{/each}
			</div>
		</div>
	{/if}
</aside>
