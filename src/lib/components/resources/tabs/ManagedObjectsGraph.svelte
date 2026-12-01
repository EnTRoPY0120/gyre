<script lang="ts">
	import { untrack } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import ManagedObjectDetails from './ManagedObjectDetails.svelte';
	import {
		NODE_HEIGHT,
		NODE_WIDTH,
		ROOT_ID,
		buildGraph,
		centreOn,
		edgePath,
		fitViewport,
		layoutGraph,
		minimapFrame,
		truncateLabel,
		zoomAt,
		type PositionedNode,
		type Viewport
	} from '../managed-objects-graph.js';
	import { healthFillClass, healthLabel } from '../managed-objects-view.js';
	import type { ManagedObject, ManagedObjectHealth } from '#lib/types/managed-objects.js';

	interface Props {
		root: { kind: string; name: string; namespace: string; health: ManagedObjectHealth };
		items: ManagedObject[];
	}

	let { root, items }: Props = $props();

	const PAN_STEP = 60;
	const ZOOM_STEP = 1.25;

	const expanded = new SvelteSet<string>();
	const collapsed = new SvelteSet<string>();
	const layout = $derived(layoutGraph(buildGraph(root, items, { expanded, collapsed })));

	let container = $state<HTMLDivElement | null>(null);
	let size = $state({ width: 800, height: 520 });
	let view = $state<Viewport>({ x: 0, y: 0, k: 1 });
	let fitted = false;
	let selectedId = $state<string | null>(null);
	const selected = $derived(
		layout.nodes.find((node) => node.id === selectedId)?.object ?? null
	);

	const minimap = $derived(minimapFrame(layout));
	const minimapScale = $derived(minimap.scale);

	$effect(() => {
		const element = container;
		if (!element) return;
		const measure = () => {
			const rect = element.getBoundingClientRect();
			if (rect.width > 0 && rect.height > 0) size = { width: rect.width, height: rect.height };
		};
		measure();
		if (typeof ResizeObserver === 'undefined') return;
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => observer.disconnect();
	});

	// Fit once, when the first layout is ready; later refreshes keep the user's view.
	$effect(() => {
		const current = layout;
		const box = size;
		if (fitted || current.nodes.length === 0) return;
		fitted = true;
		untrack(() => (view = fitViewport(current, box.width, box.height)));
	});

	// Wheel pans, and ctrl/⌘ + wheel (or a trackpad pinch) zooms. Needs a non-passive listener.
	$effect(() => {
		const element = container;
		if (!element) return;
		const onWheel = (event: WheelEvent) => {
			event.preventDefault();
			if (event.ctrlKey || event.metaKey) {
				const rect = element.getBoundingClientRect();
				const factor = Math.exp(-event.deltaY * 0.002);
				view = zoomAt(view, factor, event.clientX - rect.left, event.clientY - rect.top);
			} else {
				view = { ...view, x: view.x - event.deltaX, y: view.y - event.deltaY };
			}
		};
		element.addEventListener('wheel', onWheel, { passive: false });
		return () => element.removeEventListener('wheel', onWheel);
	});

	function fit(): void {
		view = fitViewport(layout, size.width, size.height);
	}

	function zoom(factor: number): void {
		view = zoomAt(view, factor, size.width / 2, size.height / 2);
	}

	function toggleCollapse(node: PositionedNode): void {
		if (node.collapsed) {
			collapsed.delete(node.id);
			expanded.add(node.id);
		} else {
			expanded.delete(node.id);
			collapsed.add(node.id);
		}
	}

	function select(node: PositionedNode): void {
		selectedId = node.id === ROOT_ID ? null : node.id;
	}

	let drag: { pointerId: number; x: number; y: number } | null = null;

	function onPointerDown(event: PointerEvent): void {
		if ((event.target as Element).closest('[data-node]')) return;
		drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
		(event.currentTarget as Element).setPointerCapture?.(event.pointerId);
	}

	function onPointerMove(event: PointerEvent): void {
		if (!drag || drag.pointerId !== event.pointerId) return;
		view = { ...view, x: view.x + event.clientX - drag.x, y: view.y + event.clientY - drag.y };
		drag = { ...drag, x: event.clientX, y: event.clientY };
	}

	function onPointerUp(): void {
		drag = null;
	}

	function onKeydown(event: KeyboardEvent): void {
		if ((event.target as Element).closest('[data-node]') && (event.key === 'Enter' || event.key === ' ')) {
			return;
		}
		const moves: Record<string, [number, number]> = {
			ArrowLeft: [PAN_STEP, 0],
			ArrowRight: [-PAN_STEP, 0],
			ArrowUp: [0, PAN_STEP],
			ArrowDown: [0, -PAN_STEP]
		};
		if (event.key in moves) {
			const [dx, dy] = moves[event.key];
			view = { ...view, x: view.x + dx, y: view.y + dy };
		} else if (event.key === '+' || event.key === '=') zoom(ZOOM_STEP);
		else if (event.key === '-' || event.key === '_') zoom(1 / ZOOM_STEP);
		else if (event.key === '0') fit();
		else if (event.key === 'Escape') selectedId = null;
		else return;
		event.preventDefault();
	}

	function onNodeKeydown(event: KeyboardEvent, node: PositionedNode): void {
		if (event.key !== 'Enter' && event.key !== ' ') return;
		event.preventDefault();
		select(node);
	}

	function onToggleKeydown(event: KeyboardEvent, node: PositionedNode): void {
		if (event.key !== 'Enter' && event.key !== ' ') return;
		event.preventDefault();
		event.stopPropagation();
		toggleCollapse(node);
	}

	let minimapDrag = false;

	function moveFromMinimap(event: PointerEvent): void {
		const rect = (event.currentTarget as Element).getBoundingClientRect();
		const gx = (event.clientX - rect.left - minimap.offsetX) / minimapScale;
		const gy = (event.clientY - rect.top - minimap.offsetY) / minimapScale;
		view = centreOn(view, gx, gy, size.width, size.height);
	}
</script>

<div class="flex flex-col gap-3 lg:flex-row">
	<!-- A pan/zoom canvas: it takes focus and keys like a widget (role="application"). -->
	<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
	<div
		bind:this={container}
		class="relative h-[32rem] min-w-0 flex-1 touch-none overflow-hidden rounded-md border border-gray-200 bg-gray-50 outline-none focus-visible:ring-2 focus-visible:ring-primary dark:border-gray-700 dark:bg-gray-900/40"
		role="application"
		aria-label="Managed objects graph. Drag or use the arrow keys to pan, plus and minus to zoom, 0 to fit."
		tabindex="0"
		onkeydown={onKeydown}
		onpointerdown={onPointerDown}
		onpointermove={onPointerMove}
		onpointerup={onPointerUp}
		onpointercancel={onPointerUp}
		data-testid="managed-objects-graph"
	>
		<svg class="h-full w-full select-none" role="presentation">
			<g transform="translate({view.x} {view.y}) scale({view.k})" data-testid="graph-viewport">
				{#each layout.edges as edge (edge.id)}
					<path
						d={edgePath(edge)}
						class="fill-none stroke-gray-300 dark:stroke-gray-600"
						stroke-width="1.5"
					/>
				{/each}
				{#each layout.nodes as node (node.id)}
					{@const isRoot = node.id === ROOT_ID}
					<g transform="translate({node.x} {node.y})" data-node={node.id} data-kind={node.kind}>
						<g
							role="button"
							tabindex="0"
							aria-label="{node.kind} {node.name}: {healthLabel(node.health)}"
							aria-pressed={selectedId === node.id}
							class="cursor-pointer outline-none focus-visible:[&>rect:first-child]:stroke-primary"
							onclick={() => select(node)}
							onkeydown={(event) => onNodeKeydown(event, node)}
						>
							<title>{node.kind} {node.namespace ? `${node.namespace}/` : ''}{node.name}</title>
							<rect
								width={NODE_WIDTH}
								height={NODE_HEIGHT}
								rx="8"
								class="fill-white dark:fill-gray-800 {selectedId === node.id
									? 'stroke-primary'
									: 'stroke-gray-300 dark:stroke-gray-600'}"
								stroke-width={selectedId === node.id || isRoot ? 2 : 1}
							/>
							<rect width="5" height={NODE_HEIGHT} rx="2" class={healthFillClass(node.health)} />
							<text
								x="16"
								y="21"
								class="fill-gray-500 text-[11px] dark:fill-gray-400"
								>{node.kind}</text
							>
							<text
								x="16"
								y="40"
								class="fill-gray-900 text-[13px] font-medium dark:fill-gray-100"
								>{truncateLabel(node.name)}</text
							>
							<circle
								cx={NODE_WIDTH - 14}
								cy="16"
								r="5"
								class={healthFillClass(node.health)}
								data-health={node.health}
							/>
						</g>
						{#if node.expandable}
							<g
								role="button"
								tabindex="0"
								aria-label="{node.collapsed ? 'Expand' : 'Collapse'} {node.kind} {node.name}"
								aria-expanded={!node.collapsed}
								class="cursor-pointer outline-none"
								transform="translate({NODE_WIDTH} {NODE_HEIGHT / 2})"
								onclick={(event) => {
									event.stopPropagation();
									toggleCollapse(node);
								}}
								onkeydown={(event) => onToggleKeydown(event, node)}
								data-testid="collapse-toggle"
							>
								<circle
									r="11"
									class="fill-white stroke-gray-400 dark:fill-gray-800 dark:stroke-gray-500"
								/>
								<text
									text-anchor="middle"
									dominant-baseline="central"
									class="fill-gray-700 text-[10px] font-semibold dark:fill-gray-200"
									>{node.collapsed ? `+${node.hiddenCount}` : '−'}</text
								>
							</g>
						{/if}
					</g>
				{/each}
			</g>
		</svg>

		<div class="absolute top-2 left-2 flex gap-1">
			{#each [{ label: 'Zoom in', text: '+', action: () => zoom(ZOOM_STEP) }, { label: 'Zoom out', text: '−', action: () => zoom(1 / ZOOM_STEP) }, { label: 'Fit to view', text: 'Fit', action: fit }] as control (control.label)}
				<button
					type="button"
					class="min-w-8 rounded-md border border-gray-200 bg-white px-2 py-1 text-xs font-medium text-gray-700 shadow-sm hover:bg-gray-100 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
					aria-label={control.label}
					onclick={control.action}>{control.text}</button
				>
			{/each}
			<span
				class="self-center rounded bg-white/80 px-1.5 text-xs text-gray-500 dark:bg-gray-800/80 dark:text-gray-400"
				aria-live="polite">{Math.round(view.k * 100)}%</span
			>
		</div>

		{#if layout.nodes.length > 1}
			<svg
				class="absolute right-2 bottom-2 cursor-pointer rounded border border-gray-200 bg-white/90 shadow-sm dark:border-gray-600 dark:bg-gray-800/90"
				width={minimap.width}
				height={minimap.height}
				role="presentation"
				data-testid="graph-minimap"
				onpointerdown={(event) => {
					event.stopPropagation();
					minimapDrag = true;
					(event.currentTarget as Element).setPointerCapture?.(event.pointerId);
					moveFromMinimap(event);
				}}
				onpointermove={(event) => {
					if (minimapDrag) moveFromMinimap(event);
				}}
				onpointerup={() => (minimapDrag = false)}
			>
				<g transform="translate({minimap.offsetX} {minimap.offsetY})">
					{#each layout.nodes as node (node.id)}
						<rect
							x={node.x * minimapScale}
							y={node.y * minimapScale}
							width={Math.max(NODE_WIDTH * minimapScale, 1)}
							height={Math.max(NODE_HEIGHT * minimapScale, 1)}
							class={healthFillClass(node.health)}
							opacity="0.7"
						/>
					{/each}
					<rect
						x={(-view.x / view.k) * minimapScale}
						y={(-view.y / view.k) * minimapScale}
						width={(size.width / view.k) * minimapScale}
						height={(size.height / view.k) * minimapScale}
						class="fill-primary/10 stroke-primary"
						stroke-width="1"
						data-testid="minimap-viewport"
					/>
				</g>
			</svg>
		{/if}
	</div>

	{#if selected}
		<div
			class="w-full shrink-0 overflow-hidden rounded-md border border-gray-200 lg:h-[32rem] lg:w-80 dark:border-gray-700"
		>
			<ManagedObjectDetails item={selected} onClose={() => (selectedId = null)} />
		</div>
	{/if}
</div>
