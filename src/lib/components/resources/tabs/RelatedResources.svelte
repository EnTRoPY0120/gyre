<script lang="ts">
	import ResourceLink from '#lib/components/flux/ResourceLink.svelte';
	import type { TabLoader } from '#lib/components/resources/tab-loader.svelte.js';
	import { getResourceInfoByKind } from '#lib/config/resources.js';
	import type { FluxResource } from '#lib/types/flux.js';
	import { getHealthLabel } from '#lib/utils/flux.js';
	import {
		getReferrerKinds,
		getResourceReferences,
		type ResourceIdentifier,
		type ResourceReference,
		type ResourceRelation,
		type UsedByResponse
	} from '#lib/utils/resource-references.js';

	interface Props {
		resource: FluxResource;
		usedBy?: TabLoader<UsedByResponse, { message: string }>;
	}

	let { resource, usedBy }: Props = $props();

	const COLLAPSED_COUNT = 8;
	const REFERENCE_LABELS: Record<ResourceRelation, string> = {
		source: 'Source',
		dependency: 'Depends on',
		include: 'Includes',
		'image-repository': 'Image repository',
		provider: 'Sends to',
		'event-source': 'Watches',
		trigger: 'Triggers',
		'applied-by': 'Applied by',
		'created-by': 'Created by'
	};
	const USED_BY_LABELS: Partial<Record<ResourceRelation, string>> = {
		source: 'Uses it as source',
		dependency: 'Depends on it',
		include: 'Includes it',
		'image-repository': 'Picks its tags',
		provider: 'Sends alerts to it',
		'event-source': 'Watches it',
		trigger: 'Triggers it'
	};

	// `*` stands for many resources, so there is no single page to link to.
	const references = $derived(getResourceReferences(resource).filter(({ name }) => name !== '*'));
	const isOwner = ({ relation }: ResourceReference) =>
		relation === 'applied-by' || relation === 'created-by';
	const groups = $derived(
		[
			{ title: 'Managed by', items: references.filter(isOwner) },
			{ title: 'Uses', items: references.filter((reference) => !isOwner(reference)) }
		].filter(({ items }) => items.length > 0)
	);
	const canBeUsed = $derived(getReferrerKinds(resource.kind).length > 0);
	let expanded = $state(false);
	const users = $derived(usedBy?.data.items ?? []);
	const visibleUsers = $derived(expanded ? users : users.slice(0, COLLAPSED_COUNT));
</script>

{#snippet row(item: ResourceIdentifier, label: string | undefined, failed = false)}
	<li class="py-2 first:pt-0 last:pb-0">
		<div class="flex items-baseline justify-between gap-3">
			<ResourceLink {...item} class="min-w-0 text-sm font-medium break-all text-foreground" />
			{#if failed}
				<span class="shrink-0 text-xs font-medium text-destructive">{getHealthLabel('failed')}</span>
			{/if}
		</div>
		<p class="mt-0.5 text-xs text-muted-foreground">
			{label} · {getResourceInfoByKind(item.kind)?.singularName ?? item.kind} in {item.namespace}
		</p>
	</li>
{/snippet}

{#if groups.length > 0 || (canBeUsed && usedBy)}
	<div
		class="space-y-5 rounded-lg border border-gray-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900"
	>
		<h3 class="text-lg font-semibold text-gray-900 dark:text-zinc-100">Related resources</h3>

		{#each groups as { title, items } (title)}
			<div>
				<h4 class="mb-2 text-sm font-medium text-muted-foreground">{title}</h4>
				<ul class="divide-y divide-border/50">
					{#each items as item, index (index)}
						{@render row(item, REFERENCE_LABELS[item.relation])}
					{/each}
				</ul>
			</div>
		{/each}

		{#if canBeUsed && usedBy}
			<div>
				<h4 class="mb-2 text-sm font-medium text-muted-foreground">
					Used by{usedBy.fetched ? ` (${usedBy.data.total})` : ''}
				</h4>
				{#if usedBy.error}
					<p class="text-sm text-destructive">{usedBy.error.message}</p>
					<button
						type="button"
						class="mt-1 text-sm font-medium text-foreground underline underline-offset-4"
						onclick={() => usedBy.refresh()}>Try again</button
					>
				{:else if !usedBy.fetched}
					<div class="h-9 animate-pulse rounded bg-muted" role="status" aria-label="Loading"></div>
				{:else}
					{#if users.length === 0}
						<p class="text-sm text-muted-foreground">None found.</p>
					{:else}
						<ul class="divide-y divide-border/50">
							{#each visibleUsers as item (`${item.kind}/${item.namespace}/${item.name}`)}
								{@render row(item, USED_BY_LABELS[item.relation], item.health === 'failed')}
							{/each}
						</ul>
						{#if users.length > COLLAPSED_COUNT}
							<button
								type="button"
								class="mt-2 text-sm font-medium text-foreground underline underline-offset-4"
								aria-expanded={expanded}
								onclick={() => (expanded = !expanded)}
								>{#if expanded}Show fewer{:else if usedBy.data.total > users.length}Show the first
									{users.length}{:else}Show all {users.length}{/if}</button
							>
						{/if}
					{/if}
					{#if usedBy.data.incomplete}
						<p class="mt-2 text-xs text-muted-foreground">
							Some kinds could not be searched, so this list may be incomplete.
						</p>
					{/if}
				{/if}
			</div>
		{/if}
	</div>
{/if}
