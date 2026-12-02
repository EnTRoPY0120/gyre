import type { ManagedObject, ManagedObjectHealth } from '#lib/types/managed-objects.js';
import { healthLabel } from './managed-objects-view.js';

/** One card in the graph: the Flux object at the root, or a managed object below it. */
export interface GraphNode {
	id: string;
	kind: string;
	name: string;
	namespace: string;
	health: ManagedObjectHealth;
	/** The managed object behind the card; null for the root. */
	object: ManagedObject | null;
	children: GraphNode[];
	/** Number of descendants hidden because this node is collapsed. */
	hiddenCount: number;
	/** Has children, so it can be collapsed or expanded. */
	expandable: boolean;
	collapsed: boolean;
	/** This object, or anything under it (collapsed or not), failed or is missing. */
	failing: boolean;
}

export interface PositionedNode extends GraphNode {
	x: number;
	y: number;
	depth: number;
}

export interface GraphEdge {
	id: string;
	from: PositionedNode;
	to: PositionedNode;
}

export interface GraphLayout {
	nodes: PositionedNode[];
	edges: GraphEdge[];
	width: number;
	height: number;
}

export const NODE_WIDTH = 240;
export const NODE_HEIGHT = 64;
const COLUMN_GAP = 72;
const ROW_GAP = 14;
const PADDING = 24;

/** A subtree with more descendants than this starts collapsed. */
export const COLLAPSE_THRESHOLD = 6;

export const ROOT_ID = '__root__';

function countDescendants(item: ManagedObject): number {
	return (item.children ?? []).reduce((total, child) => total + 1 + countDescendants(child), 0);
}

const FAILING = new Set<ManagedObjectHealth>(['failed', 'missing']);

function isFailing(item: ManagedObject): boolean {
	return FAILING.has(item.health) || (item.children ?? []).some(isFailing);
}

export interface CollapseState {
	/** Ids the user expanded, overriding a default collapse. */
	expanded: ReadonlySet<string>;
	/** Ids the user collapsed. */
	collapsed: ReadonlySet<string>;
}

export function isCollapsed(item: ManagedObject, state: CollapseState): boolean {
	if (!item.children?.length) return false;
	if (state.collapsed.has(item.id)) return true;
	if (state.expanded.has(item.id)) return false;
	return countDescendants(item) > COLLAPSE_THRESHOLD;
}

function toNode(item: ManagedObject, state: CollapseState): GraphNode {
	const collapsed = isCollapsed(item, state);
	const children = collapsed
		? []
		: [...(item.children ?? [])].sort(byKindAndName).map((child) => toNode(child, state));
	return {
		id: item.id,
		kind: item.kind,
		name: item.name,
		namespace: item.namespace,
		health: item.health,
		object: item,
		children,
		hiddenCount: collapsed ? countDescendants(item) : 0,
		expandable: Boolean(item.children?.length),
		collapsed,
		failing: isFailing(item)
	};
}

function byKindAndName(a: ManagedObject, b: ManagedObject): number {
	return (
		a.kind.localeCompare(b.kind) ||
		a.namespace.localeCompare(b.namespace) ||
		a.name.localeCompare(b.name)
	);
}

/** The tree the graph draws: the Flux object, then its managed objects, sorted by kind and name. */
export function buildGraph(
	root: { kind: string; name: string; namespace: string; health: ManagedObjectHealth },
	items: ManagedObject[],
	state: CollapseState
): GraphNode {
	return {
		id: ROOT_ID,
		...root,
		object: null,
		children: [...items].sort(byKindAndName).map((item) => toNode(item, state)),
		hiddenCount: 0,
		expandable: false,
		collapsed: false,
		failing: FAILING.has(root.health) || items.some(isFailing)
	};
}

/**
 * Left-to-right tidy tree: one column per depth, one row per leaf, and every parent
 * centred on the rows its children span.
 */
export function layoutGraph(root: GraphNode): GraphLayout {
	const nodes: PositionedNode[] = [];
	const edges: GraphEdge[] = [];
	let nextRow = 0;
	let maxDepth = 0;

	const place = (node: GraphNode, depth: number): PositionedNode => {
		maxDepth = Math.max(maxDepth, depth);
		const x = PADDING + depth * (NODE_WIDTH + COLUMN_GAP);
		const positioned: PositionedNode = { ...node, x, y: 0, depth };
		nodes.push(positioned);
		if (node.children.length === 0) {
			positioned.y = PADDING + nextRow * (NODE_HEIGHT + ROW_GAP);
			nextRow++;
			return positioned;
		}
		const placed = node.children.map((child) => place(child, depth + 1));
		positioned.y = (placed[0].y + placed[placed.length - 1].y) / 2;
		for (const child of placed) {
			edges.push({ id: `${node.id}->${child.id}`, from: positioned, to: child });
		}
		return positioned;
	};

	place(root, 0);
	const rows = Math.max(nextRow, 1);
	return {
		nodes,
		edges,
		width: PADDING * 2 + (maxDepth + 1) * NODE_WIDTH + maxDepth * COLUMN_GAP,
		height: PADDING * 2 + rows * NODE_HEIGHT + (rows - 1) * ROW_GAP
	};
}

/**
 * The ids to keep in focus when `id` is hovered or selected: the node, the
 * path up to the root, and everything below it.
 */
export function branchIds(layout: GraphLayout, id: string): Set<string> {
	const parent = new Map<string, string>();
	const children = new Map<string, string[]>();
	for (const edge of layout.edges) {
		parent.set(edge.to.id, edge.from.id);
		children.set(edge.from.id, [...(children.get(edge.from.id) ?? []), edge.to.id]);
	}
	const ids = new Set<string>();
	for (let current: string | undefined = id; current !== undefined; current = parent.get(current)) {
		ids.add(current);
	}
	const below = [...(children.get(id) ?? [])];
	while (below.length > 0) {
		const next = below.pop() as string;
		ids.add(next);
		below.push(...(children.get(next) ?? []));
	}
	return ids;
}

/** The short third line of a card: replica counts, Pod phase and restarts, or the health. */
export function statusLine(node: Pick<GraphNode, 'health' | 'object'>): string {
	const item = node.object;
	if (item?.replicas) return `${item.replicas.ready}/${item.replicas.desired} ready`;
	if (item?.kind === 'Pod' && item.group === '' && item.phase) {
		const restarts = item.restarts
			? ` · ${item.restarts} restart${item.restarts === 1 ? '' : 's'}`
			: '';
		return `${item.phase}${restarts}`;
	}
	return healthLabel(node.health);
}

/** SVG path for an edge: a horizontal S-curve from the right side of `from` to the left of `to`. */
export function edgePath(edge: GraphEdge): string {
	const x1 = edge.from.x + NODE_WIDTH;
	const y1 = edge.from.y + NODE_HEIGHT / 2;
	const x2 = edge.to.x;
	const y2 = edge.to.y + NODE_HEIGHT / 2;
	const mid = (x1 + x2) / 2;
	return `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`;
}

export interface Viewport {
	x: number;
	y: number;
	k: number;
}

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 2;

export function clampZoom(k: number): number {
	return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k));
}

/** Scale and centre the whole graph inside a `width` × `height` box, never above 100 %. */
export function fitViewport(layout: GraphLayout, width: number, height: number): Viewport {
	const k = clampZoom(Math.min(width / layout.width, height / layout.height, 1));
	return {
		k,
		x: (width - layout.width * k) / 2,
		y: Math.max((height - layout.height * k) / 2, 0)
	};
}

/** Zoom by `factor` keeping the graph point under (`cx`, `cy`) in place. */
export function zoomAt(view: Viewport, factor: number, cx: number, cy: number): Viewport {
	const k = clampZoom(view.k * factor);
	const ratio = k / view.k;
	return { k, x: cx - (cx - view.x) * ratio, y: cy - (cy - view.y) * ratio };
}

/** Move the view so graph point (`gx`, `gy`) sits in the centre of the box. */
export function centreOn(
	view: Viewport,
	gx: number,
	gy: number,
	width: number,
	height: number
): Viewport {
	return { k: view.k, x: width / 2 - gx * view.k, y: height / 2 - gy * view.k };
}

export const MINIMAP_MAX_WIDTH = 180;
export const MINIMAP_MAX_HEIGHT = 120;
export const MINIMAP_MIN_SIDE = 36;

export interface MinimapFrame {
	width: number;
	height: number;
	scale: number;
	/** Where the scaled graph starts inside the frame, so it is centred. */
	offsetX: number;
	offsetY: number;
}

/**
 * Size the minimap to the graph's shape, up to the maximum box, so a wide
 * graph gets a short minimap instead of a mostly empty one. Very wide or tall
 * graphs keep a minimum side so the minimap stays easy to click, with the
 * graph centred in it.
 */
export function minimapFrame(
	layout: Pick<GraphLayout, 'width' | 'height'>,
	maxWidth = MINIMAP_MAX_WIDTH,
	maxHeight = MINIMAP_MAX_HEIGHT,
	minSide = MINIMAP_MIN_SIDE
): MinimapFrame {
	const scale = Math.min(maxWidth / layout.width, maxHeight / layout.height);
	const contentWidth = layout.width * scale;
	const contentHeight = layout.height * scale;
	const width = Math.max(Math.ceil(contentWidth), minSide);
	const height = Math.max(Math.ceil(contentHeight), minSide);
	return {
		width,
		height,
		scale,
		offsetX: (width - contentWidth) / 2,
		offsetY: (height - contentHeight) / 2
	};
}

const MAX_NAME_CHARS = 25;

export function truncateLabel(text: string, max = MAX_NAME_CHARS): string {
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
