/** One object listed in a Flux `status.inventory`. */
export interface InventoryEntry {
	id: string;
	group: string;
	version: string;
	kind: string;
	/** Empty for cluster-scoped objects. */
	namespace: string;
	name: string;
	apiVersion: string;
}

/**
 * Parse a Flux inventory entry id, `<namespace>_<name>_<group>_<kind>` (cli-utils ObjMetadata).
 * Names may contain `:` (RBAC objects), which the id encodes as `__`, so the namespace is the
 * first field, the group and kind are the last two, and everything between is the name.
 */
export function parseInventoryId(id: string, version: string): InventoryEntry | null {
	const fields = id.split('_');
	if (fields.length < 4) return null;

	const namespace = fields[0];
	const kind = fields[fields.length - 1];
	const group = fields[fields.length - 2];
	const name = fields.slice(1, -2).join('_').replaceAll('__', ':');
	if (!name || !kind || !version) return null;

	return {
		id,
		group,
		version,
		kind,
		namespace,
		name,
		apiVersion: group ? `${group}/${version}` : version
	};
}

/** Read `status.inventory.entries` from a Kustomization or HelmRelease. Null when absent. */
export function readInventory(resource: { status?: unknown }): InventoryEntry[] | null {
	const status = resource.status as { inventory?: { entries?: unknown } } | undefined;
	const entries = status?.inventory?.entries;
	if (!Array.isArray(entries)) return null;

	const parsed: InventoryEntry[] = [];
	for (const entry of entries) {
		if (typeof entry !== 'object' || entry === null) continue;
		const { id, v } = entry as { id?: unknown; v?: unknown };
		if (typeof id !== 'string' || typeof v !== 'string') continue;
		const item = parseInventoryId(id, v);
		if (item) parsed.push(item);
	}
	return parsed;
}
