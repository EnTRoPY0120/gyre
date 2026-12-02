<script lang="ts">
	import type { LucideProps } from '@lucide/svelte';

	// HorizontalPodAutoscaler, after the official Kubernetes icon (a Pod between
	// arrows that scale it out), drawn in lucide's outline style so it sits with
	// the other kind icons.
	let { size = 24, strokeWidth = 2, ...rest }: LucideProps = $props();

	const CUBE_SCALE = 0.6;
</script>

<svg
	xmlns="http://www.w3.org/2000/svg"
	width={size}
	height={size}
	viewBox="0 0 24 24"
	fill="none"
	stroke="currentColor"
	stroke-width={strokeWidth}
	stroke-linecap="round"
	stroke-linejoin="round"
	{...rest}
>
	<path d="M5 12H1.5M3.5 10l-2 2 2 2" />
	<path d="M19 12h3.5M20.5 10l2 2-2 2" />
	<g
		transform="translate(12 12) scale({CUBE_SCALE}) translate(-12 -12)"
		stroke-width={Number(strokeWidth) / CUBE_SCALE}
	>
		<path
			d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"
		/>
		<path d="m3.3 7 8.7 5 8.7-5" />
		<path d="M12 22V12" />
	</g>
</svg>
