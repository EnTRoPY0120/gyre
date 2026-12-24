import type { User } from '#lib/server/db/schema.js';
import { checkPermission } from '#lib/server/rbac.js';

/** Keep what the user may read. Policies can differ for each kind and namespace. */
export async function filterReadable<T extends { kind: string; namespace: string }>(
	items: T[],
	user: User,
	clusterId: string
): Promise<T[]> {
	const decisions = new Map<string, Promise<boolean>>();
	const readable = await Promise.all(
		items.map(({ kind, namespace }) => {
			const key = `${kind}/${namespace}`;
			const decision =
				decisions.get(key) ?? checkPermission(user, 'read', kind, namespace, clusterId);
			decisions.set(key, decision);
			return decision;
		})
	);
	return items.filter((_, index) => readable[index]);
}
