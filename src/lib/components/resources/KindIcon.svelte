<script lang="ts">
	import Icon from '#lib/components/ui/Icon.svelte';
	import { kindIcon } from './managed-objects-icons.js';

	interface Props {
		kind: string;
		size?: number;
		x?: number;
		y?: number;
	}

	let { kind, size = 18, x, y }: Props = $props();

	const source = $derived(kindIcon(kind));
</script>

<!-- Works inside an <svg> (x and y place it) and in HTML. -->
{#if typeof source === 'string'}
	<Icon name={source} {size} {x} {y} aria-hidden="true" data-icon={source} />
{:else}
	{@const Lucide = source}
	<Lucide {size} {x} {y} strokeWidth={1.75} aria-hidden="true" />
{/if}
