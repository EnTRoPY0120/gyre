<script lang="ts">
	import Icon from '#lib/components/ui/Icon.svelte';
	import ViewToggle from '#lib/components/layout/ViewToggle.svelte';
	import RefreshControl from '#lib/components/layout/RefreshControl.svelte';

	let {
		displayName,
		description,
		createAction = null,
		isRefreshing,
		lastRefreshTime,
		onRefresh
	}: {
		displayName: string;
		description: string;
		/** Shown only to users who may create this resource type. */
		createAction?: { href: string; label: string } | null;
		isRefreshing: boolean;
		lastRefreshTime: Date | null;
		onRefresh: () => void;
	} = $props();
</script>

<div class="flex flex-col gap-4">
	<div class="flex flex-col items-start gap-4 sm:flex-row sm:items-center sm:justify-between">
		<div>
			<h1 class="font-display text-2xl font-bold text-foreground">{displayName}</h1>
			<p class="mt-1 text-sm text-muted-foreground">{description}</p>
		</div>
		<div class="flex items-center gap-3">
			{#if createAction}
				<a
					href={createAction.href}
					data-sveltekit-preload-data="hover"
					class="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
				>
					<Icon name="plus" size={16} />
					{createAction.label}
				</a>
			{/if}
			<ViewToggle />
		</div>
	</div>
	<RefreshControl {isRefreshing} {lastRefreshTime} {onRefresh} />
</div>
