<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import Icon from '#lib/components/ui/Icon.svelte';
	import { resourceGroups } from '#lib/config/resources.js';
	import { commandPaletteOpen } from '#lib/stores/commandPalette.js';
	import CommandPaletteFooter from './CommandPaletteFooter.svelte';
	import CommandPaletteResults from './CommandPaletteResults.svelte';
	import type { CommandItem, SearchResult } from './CommandPaletteTypes';
	import { buildCommandItems, buildNamedResourceItems } from './command-palette-items';
	import { createCommandSearch } from './command-palette-search';
	import {
		applyCommandPaletteKeyAction,
		getCommandPaletteKeyAction
	} from './command-palette-keyboard';

	let open = $state(false);
	let searchQuery = $state('');
	let selectedIndex = $state(0);
	let listEl = $state<HTMLElement | null>(null);
	let inputEl = $state<HTMLInputElement | null>(null);

	const userRole = $derived(page.data.user?.role || 'viewer');
	const isAdmin = $derived(userRole === 'admin');
	const canCreate = $derived(userRole === 'admin' || userRole === 'editor');

	const allItems = $derived.by(() => buildCommandItems(resourceGroups, { isAdmin, canCreate }));

	let namedItems = $state.raw<CommandItem[]>([]);
	let namesStatus = $state<'loading' | 'complete' | 'incomplete'>('loading');
	let latestLoad = 0;

	async function loadNames() {
		const load = ++latestLoad;
		// The names can be those of another cluster by now.
		namedItems = [];
		namesStatus = 'loading';
		let items: CommandItem[] = [];
		let isComplete = false;
		try {
			const response = await fetch(resolve('/api/v1/flux/names'));
			if (response.ok) {
				const names = await response.json();
				items = buildNamedResourceItems(names.items);
				isComplete = !names.incomplete;
			}
		} catch {
			// The palette says that names are missing, and everything else keeps working.
		}
		if (load !== latestLoad) return;
		namedItems = items;
		namesStatus = isComplete ? 'complete' : 'incomplete';
	}

	const search = $derived(createCommandSearch(allItems, namedItems));

	const filteredItems = $derived.by((): SearchResult[] => {
		if (searchQuery.trim() === '') {
			return allItems.map((item) => ({
				item,
				labelSegments: [{ text: item.label, highlighted: false }],
				descSegments: item.description
					? [{ text: item.description, highlighted: false }]
					: null,
				labelKeyword: false,
				descKeyword: false
			}));
		}
		return search(searchQuery);
	});

	const groupedItems = $derived.by(() => {
		const groups = new Map<string, SearchResult[]>();
		for (const result of filteredItems) {
			const category = result.item.category;
			if (!groups.has(category)) groups.set(category, []);
			groups.get(category)!.push(result);
		}
		return groups;
	});
	// Grouping changes the order, and the keyboard follows what is on the screen.
	const visibleItems = $derived([...groupedItems.values()].flat());

	$effect(() => {
		void filteredItems;
		selectedIndex = 0;
	});

	async function scrollSelectedIntoView() {
		await tick();
		listEl?.querySelector('[data-selected]')?.scrollIntoView({ block: 'nearest' });
	}

	function handleInputKeydown(event: KeyboardEvent) {
		const action = getCommandPaletteKeyAction(event.key, selectedIndex, visibleItems.length);
		if (!action.preventDefault) return;

		event.preventDefault();
		applyCommandPaletteKeyAction(
			action,
			(index) => {
				selectedIndex = index;
				void scrollSelectedIntoView();
			},
			() => handleSelect(visibleItems[selectedIndex]?.item)
		);
	}

	function handleSelect(item: CommandItem | undefined) {
		if (!item) return;
		open = false;
		if (item.action) item.action();
		else if (item.href) void goto(item.href);
	}

	// The palette can be closed by itself, by a shortcut or by a choice: all of them end up here.
	$effect(() => {
		if (open) {
			untrack(() => void loadNames());
			void tick().then(() => inputEl?.focus());
		} else {
			searchQuery = '';
			commandPaletteOpen.close();
		}
	});

	function handleKeydown(event: KeyboardEvent) {
		if ((event.metaKey || event.ctrlKey) && event.key === 'k') {
			event.preventDefault();
			open = !open;
		}
	}

	$effect(() => {
		window.addEventListener('keydown', handleKeydown);
		const unsubscribe = commandPaletteOpen.subscribe((value) => {
			untrack(() => {
				if (value && !open) open = true;
			});
		});
		return () => {
			window.removeEventListener('keydown', handleKeydown);
			unsubscribe();
		};
	});

	const flatIndexMap = $derived(
		new Map(visibleItems.map((result, index) => [result.item.id, index]))
	);
</script>

<Dialog.Dialog bind:open>
	<Dialog.Content class="max-w-2xl p-0 shadow-2xl">
		<div class="flex h-full w-full flex-col overflow-hidden rounded-lg bg-zinc-900 text-zinc-50">
			<div class="flex items-center border-b border-zinc-800 px-3">
				<Icon name="search" size={18} class="mr-2 shrink-0 opacity-50" />
				<input
					bind:this={inputEl}
					bind:value={searchQuery}
					onkeydown={handleInputKeydown}
					class="flex h-12 w-full bg-transparent py-3 text-sm outline-none placeholder:text-zinc-500"
					placeholder="Search resources by name, commands, and navigation..."
					autocomplete="off"
					spellcheck={false}
				/>
			</div>
			<div bind:this={listEl}>
				<CommandPaletteResults
					{filteredItems}
					{groupedItems}
					{flatIndexMap}
					{selectedIndex}
					namesStatus={searchQuery.trim() ? namesStatus : 'complete'}
					onSelect={handleSelect}
					onHover={(index) => (selectedIndex = index)}
				/>
			</div>
			<CommandPaletteFooter />
		</div>
	</Dialog.Content>
</Dialog.Dialog>
