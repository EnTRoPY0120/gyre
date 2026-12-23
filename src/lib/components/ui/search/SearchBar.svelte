<script lang="ts">
	import { onDestroy } from 'svelte';
	import { Search, X } from '@lucide/svelte';

	interface Props {
		value: string;
		placeholder?: string;
		onSearch?: (value: string) => void;
		class?: string;
	}

	let { value = $bindable(''), placeholder = 'Search...', onSearch, class: className = '' }: Props = $props();

	const SEARCH_DELAY_MS = 250;

	let inputValue = $state(value);
	let lastSearch = value;
	let searchTimer: ReturnType<typeof setTimeout> | undefined;
	onDestroy(() => clearTimeout(searchTimer));

	// Follow outside changes such as back navigation, but not the echo of our own search:
	// it can arrive after the user has typed more.
	$effect(() => {
		if (value === lastSearch) return;
		lastSearch = value;
		inputValue = value;
	});

	function search(delay: number) {
		clearTimeout(searchTimer);
		searchTimer = setTimeout(() => {
			lastSearch = inputValue;
			onSearch?.(inputValue);
		}, delay);
	}

	function handleInput(e: Event) {
		inputValue = (e.target as HTMLInputElement).value;
		search(SEARCH_DELAY_MS);
	}

	function clearSearch() {
		inputValue = '';
		search(0);
	}
</script>

<div class="relative {className}">
	<div class="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3">
		<Search size={16} class="text-muted-foreground" />
	</div>
	<input
		type="text"
		value={inputValue}
		oninput={handleInput}
		placeholder={placeholder}
		class="w-full rounded-lg border border-input bg-background py-2 pl-10 pr-10 text-sm text-foreground placeholder:text-muted-foreground focus:border-amber-500 focus:outline-none"
	/>
	{#if inputValue}
		<button
			type="button"
			onclick={clearSearch}
			class="absolute inset-y-0 right-0 flex items-center pr-3 text-muted-foreground hover:text-foreground"
			aria-label="Clear search"
		>
			<X size={16} />
		</button>
	{/if}
</div>
