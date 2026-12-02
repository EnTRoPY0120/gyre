<script lang="ts">
	import { resolve } from '$app/paths';
	import { SvelteSet } from 'svelte/reactivity';
	import Skeleton from '#lib/components/ui/Skeleton.svelte';
	import TabStateMessage from './TabStateMessage.svelte';
	import ManagedObjectsGraph from './ManagedObjectsGraph.svelte';
	import {
		countByHealth,
		describeManagedObject,
		filterManagedObjects,
		fluxResourceRoute,
		healthBadgeClass,
		healthLabel,
		sortManagedObjects,
		type ManagedObjectsView
	} from '../managed-objects-view.js';
	import type {
		ManagedObject,
		ManagedObjectHealth,
		ManagedObjectsResponse
	} from '#lib/types/managed-objects.js';
	import { formatTimestamp } from '#lib/utils/flux.js';

	interface Props {
		data: ManagedObjectsResponse;
		loading: boolean;
		/** True once a load has succeeded, so later refreshes keep the table on screen. */
		fetched: boolean;
		error: string | null;
		onRefresh: () => void;
		/** Refresh while the tab is open and the page is visible; 0 turns it off. */
		pollIntervalMs?: number;
		view?: ManagedObjectsView;
		onViewChange?: (view: ManagedObjectsView) => void;
		/** Health of the Flux object itself, for the root of the graph. */
		rootHealth?: ManagedObjectHealth;
	}

	let {
		data,
		loading,
		fetched,
		error,
		onRefresh,
		pollIntervalMs = 15_000,
		view = 'table',
		onViewChange = () => {},
		rootHealth = 'unknown'
	}: Props = $props();


	let query = $state('');
	let problemsOnly = $state(false);
	const expanded = new SvelteSet<string>();

	const counts = $derived(countByHealth(data.items));
	const filtered = $derived(filterManagedObjects(data.items, { query, problemsOnly }));
	const graphRoot = $derived({
		kind: data.resource.kind,
		name: data.resource.name,
		namespace: data.resource.namespace,
		health: rootHealth
	});
	const visible = $derived(sortManagedObjects(filtered));
	const updatedAt = $derived(
		data.timestamp ? new Date(data.timestamp).toLocaleTimeString() : null
	);

	$effect(() => {
		if (pollIntervalMs <= 0) return;
		const timer = setInterval(() => {
			// Skip while a load is in flight: starting another would abort it.
			if (document.visibilityState === 'visible' && !loading) onRefresh();
		}, pollIntervalMs);
		return () => clearInterval(timer);
	});

	function hasDetails(item: ManagedObject): boolean {
		return Boolean(
			item.children?.length ||
			item.conditions?.length ||
			(item.labels && Object.keys(item.labels).length > 0) ||
			item.childrenError
		);
	}

	function toggle(id: string): void {
		if (expanded.has(id)) expanded.delete(id);
		else expanded.add(id);
	}
</script>

{#snippet badge(item: ManagedObject)}
	<span
		class="inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap {healthBadgeClass(
			item.health
		)}"
		data-health={item.health}
	>
		{healthLabel(item.health)}
	</span>
{/snippet}

{#snippet row(item: ManagedObject, depth: number)}
	{@const route = fluxResourceRoute(item)}
	{@const open = expanded.has(item.id)}
	<tr
		class="border-t border-gray-100 align-top dark:border-zinc-800/60"
		data-testid="managed-object-row"
		data-kind={item.kind}
		data-depth={depth}
	>
		<td class="py-2 pr-2 pl-3" style="padding-left: {0.75 + depth * 1.25}rem">
			{#if hasDetails(item)}
				<button
					type="button"
					class="rounded p-0.5 text-gray-500 hover:bg-gray-100 hover:text-gray-900 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
					aria-expanded={open}
					aria-label="{open ? 'Collapse' : 'Expand'} {item.kind} {item.name}"
					onclick={() => toggle(item.id)}
				>
					<svg
						class="h-4 w-4 transition-transform {open ? 'rotate-90' : ''}"
						fill="none"
						stroke="currentColor"
						viewBox="0 0 24 24"
						aria-hidden="true"
					>
						<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7" />
					</svg>
				</button>
			{/if}
		</td>
		<td class="py-2 pr-4 text-sm whitespace-nowrap text-gray-600 dark:text-zinc-400">
			{item.kind}
		</td>
		<td class="max-w-xs py-2 pr-4 text-sm">
			{#if route}
				<a
					class="font-medium break-all text-primary hover:underline"
					href={resolve('/resources/[type]/[namespace]/[name]', route)}>{item.name}</a
				>
			{:else}
				<span class="font-medium break-all text-gray-900 dark:text-zinc-100">{item.name}</span>
			{/if}
			{#if item.namespace}
				<div class="text-xs text-gray-500 dark:text-zinc-400">{item.namespace}</div>
			{/if}
		</td>
		<td class="py-2 pr-4">{@render badge(item)}</td>
		<td class="py-2 pr-4 text-sm break-words text-gray-600 dark:text-zinc-400">
			{describeManagedObject(item)}
		</td>
		<td class="py-2 pr-3 text-right text-xs whitespace-nowrap text-gray-500 dark:text-zinc-400">
			{item.createdAt ? formatTimestamp(item.createdAt) : ''}
		</td>
	</tr>
	{#if open}
		{#if item.conditions?.length || item.labels || item.childrenError}
			<tr class="bg-gray-50/60 dark:bg-zinc-950/30">
				<td></td>
				<td colspan="5" class="py-2 pr-3 text-xs text-gray-600 dark:text-zinc-400">
					{#if item.childrenError}
						<p class="mb-2 text-amber-700 dark:text-amber-400">
							Could not list Pods: {item.childrenError}
						</p>
					{/if}
					{#if item.conditions?.length}
						<ul class="mb-2 space-y-1" aria-label="Conditions">
							{#each item.conditions as condition, index (`${condition.type}-${index}`)}
								<li>
									<span class="font-medium text-gray-800 dark:text-zinc-200"
										>{condition.type}={condition.status}</span
									>
									{#if condition.reason}<span> · {condition.reason}</span>{/if}
									{#if condition.message}<span> · {condition.message}</span>{/if}
								</li>
							{/each}
						</ul>
					{/if}
					{#if item.labels}
						<div class="flex flex-wrap gap-1" aria-label="Labels">
							{#each Object.entries(item.labels) as [key, value] (key)}
								<span
									class="rounded bg-gray-100 px-1.5 py-0.5 font-mono break-all dark:bg-zinc-900"
									>{key}={value}</span
								>
							{/each}
						</div>
					{/if}
				</td>
			</tr>
		{/if}
		{#each item.children ?? [] as child (child.id)}
			{@render row(child, depth + 1)}
		{/each}
		{#if item.childrenTruncated}
			<tr>
				<td></td>
				<td
					colspan="5"
					class="py-1 text-xs text-gray-500 dark:text-zinc-400"
					style="padding-left: {(depth + 1) * 1.25}rem"
				>
					Showing the first {item.children?.length} only.
				</td>
			</tr>
		{/if}
	{/if}
{/snippet}

<div
	class="rounded-lg border border-gray-200 bg-white p-4 sm:p-6 dark:border-zinc-800 dark:bg-zinc-900"
>
	<div class="mb-4 flex flex-wrap items-center justify-between gap-3">
		<div>
			<h3 class="text-lg font-semibold text-gray-900 dark:text-zinc-100">Managed objects</h3>
			{#if fetched && updatedAt}
				<p class="text-xs text-gray-500 dark:text-zinc-400">
					Updated {updatedAt}{pollIntervalMs > 0
						? ` · refreshes every ${Math.round(pollIntervalMs / 1000)}s`
						: ''}
				</p>
			{/if}
		</div>
		<div class="flex items-center gap-2">
		<div
			class="inline-flex rounded-md border border-gray-200 p-0.5 dark:border-zinc-700"
			role="group"
			aria-label="View"
		>
			{#each [{ id: 'table', label: 'Table' }, { id: 'graph', label: 'Graph' }] as option (option.id)}
				<button
					type="button"
					class="rounded px-3 py-1 text-sm font-medium transition-colors {view === option.id
						? 'bg-gray-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
						: 'text-gray-600 hover:bg-gray-100 dark:text-zinc-300 dark:hover:bg-zinc-800'}"
					aria-pressed={view === option.id}
					onclick={() => onViewChange(option.id as ManagedObjectsView)}>{option.label}</button
				>
			{/each}
		</div>
		<button
			type="button"
			class="inline-flex items-center gap-1.5 rounded-md bg-gray-100 px-3 py-1.5 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-200 disabled:opacity-50 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700"
			onclick={onRefresh}
			disabled={loading}
			aria-label="Refresh managed objects"
		>
			<svg
				class="h-4 w-4 {loading ? 'animate-spin' : ''}"
				fill="none"
				stroke="currentColor"
				viewBox="0 0 24 24"
				aria-hidden="true"
			>
				<path
					stroke-linecap="round"
					stroke-linejoin="round"
					stroke-width="2"
					d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
				/>
			</svg>
			Refresh
		</button>
		</div>
	</div>

	{#if !fetched && error}
		<TabStateMessage title="Failed to load managed objects" message={error} onRetry={onRefresh} />
	{:else if !fetched}
		<div class="space-y-3" aria-busy="true" aria-label="Loading managed objects">
			{#each [0, 1, 2, 3] as index (index)}
				<Skeleton class="h-8 w-full" />
			{/each}
		</div>
	{:else if !data.inventoryAvailable}
		<p class="rounded-md bg-gray-50 p-4 text-sm text-gray-600 dark:bg-zinc-950/40 dark:text-zinc-400">
			This resource has no inventory yet. It appears after the first successful reconciliation.
		</p>
	{:else if data.items.length === 0}
		<p class="rounded-md bg-gray-50 p-4 text-sm text-gray-600 dark:bg-zinc-950/40 dark:text-zinc-400">
			This resource does not manage any objects.
		</p>
	{:else}
		{#if error}
			<p
				class="mb-3 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-400"
				role="status"
			>
				The last refresh failed ({error}). Showing the previous result.
			</p>
		{/if}
		{#if data.truncated}
			<p
				class="mb-3 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-400"
				role="status"
			>
				Showing the first {data.items.length} of {data.totalCount} objects.
			</p>
		{/if}

		<div class="mb-3 flex flex-wrap items-center gap-2" aria-label="Health summary">
			{#each counts as { health, count } (health)}
				<span
					class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium {healthBadgeClass(
						health
					)}"
					data-testid="health-count"
				>
					{count}
					{healthLabel(health)}
				</span>
			{/each}
		</div>

		<div class="mb-3 flex flex-wrap items-center gap-3">
			<input
				type="search"
				class="w-full rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm sm:w-64 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
				placeholder="Filter by kind, name or namespace"
				aria-label="Filter managed objects"
				bind:value={query}
			/>
			<label class="inline-flex items-center gap-2 text-sm text-gray-700 dark:text-zinc-300">
				<input type="checkbox" bind:checked={problemsOnly} />
				Problems only
			</label>
		</div>

		{#if visible.length === 0}
			<p class="p-4 text-sm text-gray-600 dark:text-zinc-400">No objects match the filter.</p>
		{:else if view === 'graph'}
			<ManagedObjectsGraph root={graphRoot} items={filtered} />
		{:else}
			<div class="overflow-x-auto">
				<table class="w-full min-w-[40rem] text-left">
					<thead>
						<tr class="text-xs tracking-wide text-gray-500 uppercase dark:text-zinc-400">
							<th class="w-8 py-2 pl-3"><span class="sr-only">Expand</span></th>
							<th class="py-2 pr-4 font-medium">Kind</th>
							<th class="py-2 pr-4 font-medium">Name</th>
							<th class="py-2 pr-4 font-medium">Health</th>
							<th class="py-2 pr-4 font-medium">Details</th>
							<th class="py-2 pr-3 text-right font-medium">Age</th>
						</tr>
					</thead>
					<tbody>
						{#each visible as item (item.id)}
							{@render row(item, 0)}
						{/each}
					</tbody>
				</table>
			</div>
		{/if}
	{/if}
</div>
