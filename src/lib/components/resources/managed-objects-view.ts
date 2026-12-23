import { getResourceInfoByKind } from '#lib/config/resources.js';
import type { ManagedObject, ManagedObjectHealth } from '#lib/types/managed-objects.js';

export type ManagedObjectsView = 'table' | 'graph';

export function parseManagedObjectsView(value: string | null): ManagedObjectsView {
	return value === 'graph' ? 'graph' : 'table';
}

export const HEALTH_ORDER: ManagedObjectHealth[] = [
	'failed',
	'missing',
	'progressing',
	'suspended',
	'unknown',
	'no-access',
	'not-read',
	'healthy'
];

const LABELS: Record<ManagedObjectHealth, string> = {
	healthy: 'Healthy',
	progressing: 'Progressing',
	failed: 'Failed',
	suspended: 'Suspended',
	unknown: 'Unknown',
	missing: 'Missing',
	'no-access': 'No access',
	'not-read': 'Not read'
};

const STYLES: Record<ManagedObjectHealth, string> = {
	healthy: 'bg-emerald-500/10 text-emerald-600 border-emerald-500/20 dark:text-emerald-400',
	progressing: 'bg-primary/10 text-primary border-primary/20',
	failed: 'bg-red-500/10 text-red-600 border-red-500/20 dark:text-red-400',
	missing: 'bg-red-500/10 text-red-600 border-red-500/20 dark:text-red-400',
	suspended: 'bg-amber-500/10 text-amber-600 border-amber-500/20 dark:text-amber-400',
	unknown: 'bg-zinc-500/10 text-zinc-600 border-zinc-500/20 dark:text-zinc-400',
	'no-access': 'bg-zinc-500/10 text-zinc-600 border-zinc-500/20 dark:text-zinc-400',
	'not-read': 'bg-zinc-500/10 text-zinc-600 border-zinc-500/20 dark:text-zinc-400'
};

/** SVG fill for the graph's health accents. */
const FILLS: Record<ManagedObjectHealth, string> = {
	healthy: 'fill-emerald-500',
	progressing: 'fill-primary',
	failed: 'fill-red-500',
	missing: 'fill-red-500',
	suspended: 'fill-amber-500',
	unknown: 'fill-zinc-400',
	'no-access': 'fill-zinc-400',
	'not-read': 'fill-zinc-300 dark:fill-zinc-500'
};

export function healthFillClass(health: ManagedObjectHealth): string {
	return FILLS[health];
}

/** The graph's kind-icon tile: a faint health tint behind an icon in the health colour. */
const TILES: Record<ManagedObjectHealth, string> = {
	healthy: 'fill-emerald-500/10 text-emerald-600 dark:fill-emerald-400/10 dark:text-emerald-400',
	progressing: 'fill-primary/15 text-amber-600 dark:text-primary',
	failed: 'fill-red-500/10 text-red-600 dark:fill-red-400/15 dark:text-red-400',
	missing: 'fill-red-500/10 text-red-600 dark:fill-red-400/15 dark:text-red-400',
	suspended: 'fill-amber-500/10 text-amber-600 dark:fill-amber-400/10 dark:text-amber-400',
	unknown: 'fill-zinc-500/10 text-zinc-500 dark:fill-zinc-400/10 dark:text-zinc-400',
	'no-access': 'fill-zinc-500/10 text-zinc-500 dark:fill-zinc-400/10 dark:text-zinc-400',
	'not-read': 'fill-zinc-500/10 text-zinc-400 dark:fill-zinc-400/10 dark:text-zinc-500'
};

export function healthTileClass(health: ManagedObjectHealth): string {
	return TILES[health];
}

/** Health text colour for the graph's status line. */
const TEXTS: Record<ManagedObjectHealth, string> = {
	healthy: 'fill-emerald-600 dark:fill-emerald-400',
	progressing: 'fill-amber-600 dark:fill-primary',
	failed: 'fill-red-600 dark:fill-red-400',
	missing: 'fill-red-600 dark:fill-red-400',
	suspended: 'fill-amber-600 dark:fill-amber-400',
	unknown: 'fill-zinc-500 dark:fill-zinc-400',
	'no-access': 'fill-zinc-500 dark:fill-zinc-400',
	'not-read': 'fill-zinc-400 dark:fill-zinc-500'
};

export function healthTextFillClass(health: ManagedObjectHealth): string {
	return TEXTS[health];
}

const PROBLEMS = new Set<ManagedObjectHealth>(['failed', 'missing', 'progressing', 'unknown']);

export function healthLabel(health: ManagedObjectHealth): string {
	return LABELS[health];
}

export function healthBadgeClass(health: ManagedObjectHealth): string {
	return STYLES[health];
}

/** Needs attention: not healthy, and not a state Gyre chose (not-read) or cannot see (no-access). */
export function isProblem(health: ManagedObjectHealth): boolean {
	return PROBLEMS.has(health);
}

function hasProblem(item: ManagedObject): boolean {
	return isProblem(item.health) || (item.children ?? []).some(hasProblem);
}

/** Count top-level objects per health, in HEALTH_ORDER, leaving out zero counts. */
export function countByHealth(
	items: ManagedObject[]
): Array<{ health: ManagedObjectHealth; count: number }> {
	const counts = new Map<ManagedObjectHealth, number>();
	for (const item of items) counts.set(item.health, (counts.get(item.health) ?? 0) + 1);
	return HEALTH_ORDER.filter((health) => counts.has(health)).map((health) => ({
		health,
		count: counts.get(health) ?? 0
	}));
}

export interface ManagedObjectFilter {
	query: string;
	problemsOnly: boolean;
}

function matchesQuery(item: ManagedObject, query: string): boolean {
	return [item.kind, item.name, item.namespace].some((field) =>
		field.toLowerCase().includes(query)
	);
}

/**
 * Filter top-level objects. A workload stays when one of its Pods has a problem, and the
 * text query matches kind, name or namespace of the object or any of its children.
 */
export function filterManagedObjects(
	items: ManagedObject[],
	{ query, problemsOnly }: ManagedObjectFilter
): ManagedObject[] {
	const needle = query.trim().toLowerCase();
	const matchesTree = (item: ManagedObject): boolean =>
		matchesQuery(item, needle) || (item.children ?? []).some(matchesTree);
	return items.filter(
		(item) => (!problemsOnly || hasProblem(item)) && (!needle || matchesTree(item))
	);
}

/** HEALTH_ORDER index of the worst problem in the object or its children; none sorts last. */
function problemRank(item: ManagedObject): number {
	const own = isProblem(item.health) ? HEALTH_ORDER.indexOf(item.health) : HEALTH_ORDER.length;
	return Math.min(own, ...(item.children ?? []).map((child) => problemRank(child)));
}

/**
 * Problems first, worst first (a failing Pod counts for its workload), then by kind and name,
 * so a broken object is never below the fold.
 */
export function sortManagedObjects(items: ManagedObject[]): ManagedObject[] {
	return [...items].sort(
		(a, b) =>
			problemRank(a) - problemRank(b) ||
			a.kind.localeCompare(b.kind) ||
			a.namespace.localeCompare(b.namespace) ||
			a.name.localeCompare(b.name)
	);
}

/** "3/3 ready" for workloads, the Pod phase and restarts for Pods, else the health message. */
export function describeManagedObject(item: ManagedObject): string {
	const parts: string[] = [];
	if (item.replicas) parts.push(`${item.replicas.ready}/${item.replicas.desired} ready`);
	if (item.kind === 'Pod' && item.group === '') {
		if (item.restarts) parts.push(`${item.restarts} restart${item.restarts === 1 ? '' : 's'}`);
		if (item.nodeName) parts.push(`on ${item.nodeName}`);
	}
	if (item.message) parts.push(item.message);
	return parts.join(' · ');
}

/** Route params for Gyre's own page of a Flux object a Kustomization manages (say a HelmRelease). */
export function fluxResourceRoute(
	item: ManagedObject
): { type: string; namespace: string; name: string } | null {
	if (!item.group.endsWith('.toolkit.fluxcd.io') || !item.namespace) return null;
	// Gyre reads every Flux object of its own cluster, so this one is in another.
	if (item.health === 'not-read') return null;
	const info = getResourceInfoByKind(item.kind);
	if (!info) return null;
	return { type: info.type, namespace: item.namespace, name: item.name };
}
