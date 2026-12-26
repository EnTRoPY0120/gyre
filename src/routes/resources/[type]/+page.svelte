<script lang="ts">
	import { goto, invalidate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { untrack } from 'svelte';
	import { resolveResourceRouteType } from '#lib/config/resources.js';
	import { preferences } from '#lib/stores/preferences.svelte.js';
	import { createLiveReload, fetchFresh } from '#lib/utils/live-reload.svelte.js';
	import { createAutoRefresh } from '#lib/utils/polling.svelte.js';
	import {
		filterResources,
		getUniqueNamespaces,
		hasActiveFilters as checkActiveFilters,
		searchParamsToFilters,
		filtersToSearchParams,
		defaultFilterState,
		type FilterState
	} from '#lib/utils/filtering.js';
	import { parseQuery, validateResourceSearchRegex } from '#lib/utils/search.js';
	import type { FluxResource } from '#lib/types/flux.js';
	import { SORT_FIELDS, type SortBy } from '#lib/config/sorting.js';
	import { getResourceStats } from './resource-stats';
	import { getResourceCreateAction } from './resource-create-action';
	import ResourceListContent from './ResourceListContent.svelte';
	import ResourceListFilters from './ResourceListFilters.svelte';
	import ResourceListHeader from './ResourceListHeader.svelte';
	import ResourceStatsCards from './ResourceStatsCards.svelte';

	interface Props {
		data: {
			clusterId: string;
			resourceType: string;
			resourceInfo: {
				displayName: string;
				description: string;
			};
			resources: FluxResource[];
			total: number | null;
			limit?: number;
			offset?: number;
			sortBy: 'name' | 'age' | 'status' | undefined;
			sortOrder: 'asc' | 'desc';
			error: string | null;
		};
	}

	let { data }: Props = $props();

	const createAction = $derived(getResourceCreateAction(data.resourceType, page.data.user?.role));

	const viewMode = $derived(preferences.viewMode);
	const showNamespace = $derived(preferences.showNamespace);

	const autoRefresh = createAutoRefresh({
		invalidate: async () => {
			await Promise.all([invalidate(`flux:${data.resourceType}`), invalidate('gyre:layout')]);
		}
	});

	const live = createLiveReload({
		loaded: () => data.resources,
		isRelevant: (event) => resolveResourceRouteType(event.resourceType ?? '') === data.resourceType,
		load: async () => {
			const query = new URLSearchParams();
			for (const key of ['limit', 'offset', 'sortBy', 'sortOrder'] as const) {
				if (data[key] !== undefined) query.set(key, String(data[key]));
			}
			const url = resolve('/api/v1/flux/[resourceType]', { resourceType: data.resourceType });
			const response = await fetchFresh(`${url}?${query}`, data.clusterId);
			if (!response.ok) throw new Error(`Failed to reload the list: ${response.status}`);
			const { items, total } = await response.json();
			return { resources: items as FluxResource[], total: total as number | null, error: null };
		}
	});
	const list = $derived(live.latest ?? data);

	function parseSortBy(raw: string | null): SortBy | undefined {
		return SORT_FIELDS.some((field) => field.key === raw) ? (raw as SortBy) : undefined;
	}

	let filters = $state<FilterState>(searchParamsToFilters(new URLSearchParams(page.url.search)));
	let lastSearchParams = $state(page.url.search.toString());
	let sortBy = $state<SortBy | undefined>(parseSortBy(page.url.searchParams.get('sortBy')));
	let sortOrder = $state<'asc' | 'desc'>(
		page.url.searchParams.get('sortOrder') === 'desc' ? 'desc' : 'asc'
	);

	$effect(() => {
		const currentSync = page.url.search.toString();
		if (currentSync !== untrack(() => lastSearchParams)) {
			filters = searchParamsToFilters(new URLSearchParams(page.url.search));
			sortBy = parseSortBy(page.url.searchParams.get('sortBy'));
			sortOrder = page.url.searchParams.get('sortOrder') === 'desc' ? 'desc' : 'asc';
			lastSearchParams = currentSync;
		}
	});

	let debouncedSearch = $state(untrack(() => filters.search));

	$effect(() => {
		const search = filters.search;
		if (search === '') {
			debouncedSearch = '';
			return;
		}
		const timeoutId = setTimeout(() => {
			debouncedSearch = search;
		}, 200);
		return () => clearTimeout(timeoutId);
	});

	const namespaces = $derived(getUniqueNamespaces(list.resources || []));
	const filteredResources = $derived(
		filterResources(list.resources || [], { ...filters, search: debouncedSearch })
	);
	const regexError = $derived(
		filters.useRegex ? validateResourceSearchRegex(debouncedSearch).error : null
	);
	const invalidSearch = $derived(Boolean(regexError) || parseQuery(debouncedSearch).errors.length > 0);
	const hasActiveFilters = $derived(checkActiveFilters(filters));
	const stats = $derived(getResourceStats(filteredResources));

	function handleResourceClick(resource: FluxResource) {
		goto(getResourceUrl(resource));
	}

	function getResourceUrl(resource: FluxResource): string {
		const namespace = resource.metadata.namespace || 'default';
		return resolve('/resources/[type]/[namespace]/[name]', {
			type: data.resourceType,
			namespace,
			name: resource.metadata.name
		});
	}

	$effect(() => {
		const currentFilters = {
			search: filters.search,
			namespace: filters.namespace,
			status: filters.status,
			labels: filters.labels,
			useRegex: filters.useRegex
		};
		const currentSortBy = sortBy;
		const currentSortOrder = sortOrder;

		const timeoutId = setTimeout(() => {
			const params = filtersToSearchParams(currentFilters);
			if (currentSortBy) {
				params.set('sortBy', currentSortBy);
				params.set('sortOrder', currentSortOrder);
			}
			const newSearch = params.toString();

			if (newSearch !== page.url.search.toString().replace(/^\?/, '')) {
				void goto(`?${newSearch}`, {
					replace: true,
					reset: false
				});
				lastSearchParams = `?${newSearch}`;
			}
		}, 300);

		return () => clearTimeout(timeoutId);
	});

	function clearFilters() {
		filters.search = defaultFilterState.search;
		filters.namespace = defaultFilterState.namespace;
		filters.status = defaultFilterState.status;
		filters.labels = defaultFilterState.labels;
		filters.useRegex = defaultFilterState.useRegex;
	}

	function handleSearch() {
		// Search is handled by reactive filtering of filteredResources.
	}

	function applySort(field: SortBy) {
		if (sortBy === field) {
			sortOrder = sortOrder === 'asc' ? 'desc' : 'asc';
		} else {
			sortBy = field;
			sortOrder = 'asc';
		}
	}
</script>

<div class="space-y-6">
	<ResourceListHeader
		displayName={data.resourceInfo.displayName}
		description={data.resourceInfo.description}
		{createAction}
		isRefreshing={autoRefresh.isRefreshing}
		lastRefreshTime={autoRefresh.lastRefreshTime}
		onRefresh={autoRefresh.refresh}
	/>

	<ResourceListFilters
		bind:filters
		namespaces={namespaces}
		{sortBy}
		{sortOrder}
		filteredCount={filteredResources.length}
		total={list.total}
		resourceCount={list.resources?.length ?? 0}
		{hasActiveFilters}
		validationSearch={debouncedSearch}
		onClearFilters={clearFilters}
		onSearch={handleSearch}
		onSort={applySort}
	/>

	{#if list.error}
		<div class="rounded-lg border border-destructive/20 bg-destructive/5 p-4">
			<div class="flex items-center gap-3">
				<svg class="h-5 w-5 text-destructive" fill="none" stroke="currentColor" viewBox="0 0 24 24">
					<path
						stroke-linecap="round"
						stroke-linejoin="round"
						stroke-width="2"
						d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
					/>
				</svg>
				<p class="text-sm text-destructive">{list.error}</p>
			</div>
		</div>
	{/if}

	<ResourceStatsCards {stats} />
	<ResourceListContent
		resources={filteredResources}
		clusterId={data.clusterId}
		{viewMode}
		{showNamespace}
		{hasActiveFilters}
		{invalidSearch}
		onClearFilters={clearFilters}
		onResourceClick={handleResourceClick}
		{getResourceUrl}
	/>
</div>
