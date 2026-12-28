<script lang="ts">
	import { onMount } from 'svelte';
	import ErrorDisplay from '#lib/components/ui/ErrorDisplay.svelte';
	import { clusterStore } from '#lib/stores/cluster.svelte.js';

	// An error does not say which cluster it came from, and that can be another one than in the header.
	onMount(() => void clusterStore.follow());
</script>

<ErrorDisplay />
