<script lang="ts">
	import { untrack } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { Minus, Plus, Scan } from '@lucide/svelte';
	import ManagedObjectDetails from './ManagedObjectDetails.svelte';
	import {
		NODE_HEIGHT,
		NODE_WIDTH,
		ROOT_ID,
		branchIds,
		buildGraph,
		centreOn,
		edgePath,
		fitViewport,
		layoutGraph,
		minimapFrame,
		statusLine,
		truncateLabel,
		zoomAt,
		type PositionedNode,
		type Viewport
	} from '../managed-objects-graph.js';
	import KindIcon from '../KindIcon.svelte';
	import {
		HEALTH_ORDER,
		healthFillClass,
		healthLabel,
		healthTextFillClass,
		healthTileClass
	} from '../managed-objects-view.js';
	import type { ManagedObject, ManagedObjectHealth } from '#lib/types/managed-objects.js';

	interface Props {
		root: { kind: string; name: string; namespace: string; health: ManagedObjectHealth };
		items: ManagedObject[];
	}

	let { root, items }: Props = $props();

	const PAN_STEP = 60;
	const ZOOM_STEP = 1.25;
	/** Room kept above the graph when fitting, so the toolbar does not cover it. */
	const TOOLBAR_INSET = 48;

	function fittedView(current: typeof layout, box: { width: number; height: number }): Viewport {
		const view = fitViewport(current, box.width, Math.max(box.height - TOOLBAR_INSET, 1));
		return { ...view, y: view.y + TOOLBAR_INSET };
	}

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

	// Hovering or selecting a node keeps its branch in focus and dims the rest.
	let hoveredId = $state<string | null>(null);
	const focusId = $derived(hoveredId ?? selectedId);
	const focus = $derived(
		focusId && focusId !== ROOT_ID && layout.nodes.some((node) => node.id === focusId)
			? branchIds(layout, focusId)
			: null
	);
	const inFocus = (id: string) => !focus || focus.has(id);

	const legend = $derived(
		HEALTH_ORDER.filter((health) => layout.nodes.some((node) => node.health === health))
	);
	const hasFailingPath = $derived(layout.edges.some((edge) => edge.to.failing));

	const uid = $props.id();
	const patternId = `managed-objects-dots-${uid}`;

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
		untrack(() => (view = fittedView(current, box)));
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
		view = fittedView(layout, size);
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
		// Nodes and the overlaid controls handle their own pointers. Capturing one that
		// starts on a toolbar button would retarget its click to the canvas.
		if ((event.target as Element).closest('[data-node], [data-graph-control]')) return;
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
	<div
		class="flex h-[32rem] min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950"
	>
		<!-- A pan/zoom canvas: it takes focus and keys like a widget (role="application"). -->
		<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
		<div
			bind:this={container}
			class="relative min-h-0 flex-1 touch-none overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset"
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
				<defs>
					<pattern
						id={patternId}
						width="20"
						height="20"
						patternUnits="userSpaceOnUse"
						patternTransform="translate({view.x} {view.y}) scale({view.k})"
					>
						<circle cx="1" cy="1" r="1" class="fill-zinc-300 dark:fill-zinc-800" />
					</pattern>
				</defs>
				<rect width="100%" height="100%" fill="url(#{patternId})" />
				<g transform="translate({view.x} {view.y}) scale({view.k})" data-testid="graph-viewport">
					{#each layout.edges as edge (edge.id)}
						<path
							d={edgePath(edge)}
							class="fill-none transition-opacity duration-150 {edge.to.failing
								? 'stroke-red-400 dark:stroke-red-500/70'
								: 'stroke-zinc-300 dark:stroke-zinc-700'}"
							stroke-width={edge.to.failing ? 1.75 : 1.5}
							opacity={inFocus(edge.from.id) && inFocus(edge.to.id) ? 1 : 0.2}
							data-edge={edge.id}
							data-failing={edge.to.failing || undefined}
						/>
					{/each}
					{#each layout.nodes as node (node.id)}
						{@const isRoot = node.id === ROOT_ID}
						{@const isSelected = selectedId === node.id}
							<g
							transform="translate({node.x} {node.y})"
							class="transition-opacity duration-150"
							opacity={inFocus(node.id) ? 1 : 0.35}
							data-node={node.id}
							data-kind={node.kind}
						>
							<g
								role="button"
								tabindex="0"
								aria-label="{node.kind} {node.name}: {healthLabel(node.health)}"
								aria-pressed={isSelected}
								class="group cursor-pointer outline-none"
								onclick={() => select(node)}
								onkeydown={(event) => onNodeKeydown(event, node)}
								onpointerenter={() => (hoveredId = node.id)}
								onpointerleave={() => (hoveredId = null)}
							>
								<title>{node.kind} {node.namespace ? `${node.namespace}/` : ''}{node.name}</title>
								{#if isSelected}
									<rect
										x="-4"
										y="-4"
										width={NODE_WIDTH + 8}
										height={NODE_HEIGHT + 8}
										rx="14"
										class="fill-zinc-900/5 dark:fill-white/5"
									/>
								{/if}
								<rect
									width={NODE_WIDTH}
									height={NODE_HEIGHT}
									rx="10"
									class="fill-white drop-shadow-sm group-focus-visible:stroke-primary dark:fill-zinc-900 {isSelected
										? 'stroke-zinc-900 dark:stroke-zinc-100'
										: isRoot
											? 'stroke-zinc-400 group-hover:stroke-zinc-500 dark:stroke-zinc-600 dark:group-hover:stroke-zinc-500'
											: 'stroke-zinc-200 group-hover:stroke-zinc-400 dark:stroke-zinc-800 dark:group-hover:stroke-zinc-600'}"
									stroke-width={isSelected ? 1.5 : 1}
								/>
								<g class={healthTileClass(node.health)}>
									<rect x="12" y="14" width="36" height="36" rx="8" data-health={node.health} />
									<KindIcon kind={node.kind} x={21} y={23} size={18} />
								</g>
								<text x="60" y="21" class="fill-zinc-500 text-[11px] dark:fill-zinc-400"
									>{node.kind}</text
								>
								<text
									x="60"
									y="38"
									class="fill-zinc-900 text-[13px] font-medium dark:fill-zinc-100"
									>{truncateLabel(node.name)}</text
								>
								<text x="60" y="54" class="text-[11px] {healthTextFillClass(node.health)}"
									>{truncateLabel(statusLine(node), 28)}</text
								>
							</g>
							{#if node.expandable}
								{@const pillWidth = node.collapsed ? 16 + String(node.hiddenCount).length * 7 : 24}
								<g
									role="button"
									tabindex="0"
									aria-label="{node.collapsed ? 'Expand' : 'Collapse'} {node.kind} {node.name}"
									aria-expanded={!node.collapsed}
									class="group cursor-pointer outline-none"
									transform="translate({NODE_WIDTH + 8} {NODE_HEIGHT / 2 - 10})"
									onclick={(event) => {
										event.stopPropagation();
										toggleCollapse(node);
									}}
									onkeydown={(event) => onToggleKeydown(event, node)}
									data-testid="collapse-toggle"
								>
									<rect
										width={pillWidth}
										height="20"
										rx="10"
										class="fill-white group-hover:fill-zinc-100 group-focus-visible:stroke-primary dark:fill-zinc-900 dark:group-hover:fill-zinc-800 {node.collapsed &&
										node.failing
											? 'stroke-red-400 dark:stroke-red-500/70'
											: 'stroke-zinc-300 dark:stroke-zinc-700'}"
									/>
									{#if node.collapsed}
										<text
											x={pillWidth / 2}
											y="10"
											text-anchor="middle"
											dominant-baseline="central"
											class="fill-zinc-700 text-[10px] font-semibold dark:fill-zinc-200"
											>+{node.hiddenCount}</text
										>
									{:else}
										<path
											d="M 14 6 L 10 10 L 14 14"
											class="fill-none stroke-zinc-500 dark:stroke-zinc-400"
											stroke-width="1.5"
											stroke-linecap="round"
											stroke-linejoin="round"
										/>
									{/if}
								</g>
							{/if}
						</g>
					{/each}
				</g>
			</svg>

			<div
				data-graph-control
				class="absolute top-3 left-3 flex items-center rounded-lg border border-zinc-200 bg-white/90 text-zinc-600 shadow-sm backdrop-blur dark:border-zinc-800 dark:bg-zinc-900/90 dark:text-zinc-300"
			>
				<button
					type="button"
					class="rounded-l-lg p-1.5 hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
					aria-label="Zoom out"
					onclick={() => zoom(1 / ZOOM_STEP)}><Minus class="h-4 w-4" aria-hidden="true" /></button
				>
				<span class="w-11 text-center text-xs tabular-nums" aria-live="polite"
					>{Math.round(view.k * 100)}%</span
				>
				<button
					type="button"
					class="p-1.5 hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
					aria-label="Zoom in"
					onclick={() => zoom(ZOOM_STEP)}><Plus class="h-4 w-4" aria-hidden="true" /></button
				>
				<span class="h-5 w-px bg-zinc-200 dark:bg-zinc-800" aria-hidden="true"></span>
				<button
					type="button"
					class="inline-flex items-center gap-1 rounded-r-lg px-2 py-1.5 text-xs font-medium hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
					aria-label="Fit to view"
					onclick={fit}><Scan class="h-3.5 w-3.5" aria-hidden="true" />Fit</button
				>
			</div>

			{#if layout.nodes.length > 1}
				<div
					data-graph-control
					class="absolute right-3 bottom-3 overflow-hidden rounded-lg border border-zinc-200 bg-white/90 shadow-sm backdrop-blur dark:border-zinc-800 dark:bg-zinc-900/90"
				>
					<svg
						class="block cursor-pointer"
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
									rx="1.5"
									class={healthFillClass(node.health)}
									opacity="0.75"
								/>
							{/each}
							<rect
								x={(-view.x / view.k) * minimapScale}
								y={(-view.y / view.k) * minimapScale}
								width={(size.width / view.k) * minimapScale}
								height={(size.height / view.k) * minimapScale}
								rx="2"
								class="fill-zinc-900/5 stroke-zinc-500 dark:fill-white/5 dark:stroke-zinc-400"
								stroke-width="1"
								data-testid="minimap-viewport"
							/>
						</g>
					</svg>
				</div>
			{/if}
		</div>

		<div
			class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-zinc-200 bg-white px-3 py-2 text-[11px] text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400"
		>
			<div class="flex flex-wrap items-center gap-x-3 gap-y-1" aria-label="Legend" data-testid="graph-legend">
				{#each legend as health (health)}
					<span class="inline-flex items-center gap-1.5">
						<svg width="8" height="8" aria-hidden="true"
							><circle cx="4" cy="4" r="4" class={healthFillClass(health)} /></svg
						>{healthLabel(health)}
					</span>
				{/each}
				{#if hasFailingPath}
					<span class="inline-flex items-center gap-1.5">
						<svg width="14" height="8" aria-hidden="true"
							><line
								x1="0"
								y1="4"
								x2="14"
								y2="4"
								class="stroke-red-400 dark:stroke-red-500/70"
								stroke-width="2"
							/></svg
						>Path to a failure
					</span>
				{/if}
			</div>
			<span class="hidden text-zinc-500 sm:inline dark:text-zinc-500"
				>Drag to pan · Ctrl/⌘ + scroll to zoom · click a card for details</span
			>
		</div>
	</div>

	{#if selected}
		<div
			class="w-full shrink-0 overflow-hidden rounded-lg border border-zinc-200 lg:h-[32rem] lg:w-80 dark:border-zinc-800"
		>
			<ManagedObjectDetails item={selected} onClose={() => (selectedId = null)} />
		</div>
	{/if}
</div>
