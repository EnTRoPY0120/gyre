<script lang="ts">
	import { resolve } from '$app/paths';
	import { resolveResourceRouteType } from '#lib/config/resources.js';

	interface Props {
		kind: string;
		namespace: string;
		name: string;
		class?: string;
	}

	let { kind, namespace, name, class: className = '' }: Props = $props();

	const type = $derived(resolveResourceRouteType(kind));
</script>

{#if type && namespace && name !== '*'}
	<a
		href={resolve('/resources/[type]/[namespace]/[name]', { type, namespace, name })}
		class="underline decoration-current/30 underline-offset-4 transition-colors hover:decoration-current {className}"
		>{name}</a
	>
{:else}
	<span class={className}>{name}</span>
{/if}
