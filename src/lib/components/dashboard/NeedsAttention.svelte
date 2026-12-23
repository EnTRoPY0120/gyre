<script lang="ts">
	import { resolve } from '$app/paths';
	import { ChevronRight, TriangleAlert } from '@lucide/svelte';
	import { getResourceInfoByKind } from '#lib/config/resources.js';
	import type { ResourceFailure } from '#lib/types/dashboard.js';
	import { formatTimestamp } from '#lib/utils/flux.js';

	interface Props {
		failures: ResourceFailure[];
		/** All failed resources, which can be more than are listed. */
		total: number;
	}

	let { failures, total }: Props = $props();

	const COLLAPSED_COUNT = 5;
	let expanded = $state(false);
	const visible = $derived(expanded ? failures : failures.slice(0, COLLAPSED_COUNT));

	function getHref({ kind, namespace, name }: ResourceFailure): string {
		const type = getResourceInfoByKind(kind)?.type ?? kind;
		return resolve('/resources/[type]/[namespace]/[name]', { type, namespace, name });
	}
</script>

{#if failures.length > 0}
	<section
		class="overflow-hidden rounded-3xl border border-destructive/30 bg-card shadow-sm"
		aria-labelledby="needs-attention-heading"
	>
		<div class="flex items-center gap-3 border-b border-border/50 bg-destructive/5 px-5 py-4 md:px-7">
			<TriangleAlert size={18} class="shrink-0 text-destructive" aria-hidden="true" />
			<h2 id="needs-attention-heading" class="font-display text-lg font-bold text-foreground">
				Needs attention
			</h2>
			<span class="ml-auto text-sm text-muted-foreground">{total} failed</span>
		</div>

		<ul class="divide-y divide-border/50">
			{#each visible as failure (`${failure.kind}/${failure.namespace}/${failure.name}`)}
				<li>
					<a
						href={getHref(failure)}
						class="group flex items-center gap-4 px-5 py-3.5 transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none md:px-7"
					>
						<div class="min-w-0 flex-1">
							<div class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
								<span class="font-semibold break-all text-foreground group-hover:underline"
									>{failure.name}</span
								>
								<span class="text-xs text-muted-foreground">
									{getResourceInfoByKind(failure.kind)?.singularName ?? failure.kind} in {failure.namespace}
								</span>
							</div>
							<p class="mt-1 line-clamp-2 text-sm break-words text-muted-foreground">
								{#if failure.reason}
									<span class="font-medium text-destructive">{failure.reason}</span>
								{/if}
								{failure.message ?? 'No message was reported.'}
							</p>
						</div>
						{#if failure.since}
							<time
								datetime={failure.since}
								title="Status last changed {new Date(failure.since).toLocaleString()}"
								class="shrink-0 text-xs text-muted-foreground">{formatTimestamp(failure.since)}</time
							>
						{/if}
						<ChevronRight
							size={16}
							class="hidden shrink-0 text-muted-foreground/50 sm:block"
							aria-hidden="true"
						/>
					</a>
				</li>
			{/each}
		</ul>

		{#if failures.length > COLLAPSED_COUNT}
			<button
				type="button"
				class="w-full border-t border-border/50 px-5 py-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
				aria-expanded={expanded}
				onclick={() => (expanded = !expanded)}
			>
				{#if expanded}
					Show fewer
				{:else if total > failures.length}
					Show the {failures.length} most recent
				{:else}
					Show all {failures.length}
				{/if}
			</button>
		{/if}
	</section>
{/if}
