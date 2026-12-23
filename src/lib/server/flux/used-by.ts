import type { User } from '#lib/server/db/schema.js';
import {
	getFluxResource,
	listFluxResources,
	type ReqCache
} from '#lib/server/kubernetes/client.js';
import { KubernetesError } from '#lib/server/kubernetes/errors.js';
import type { FluxResourceType } from '#lib/server/kubernetes/flux/resources.js';
import type { FluxResource } from '#lib/server/kubernetes/flux/types.js';
import { logger } from '#lib/server/logger.js';
import { checkPermission } from '#lib/server/rbac.js';
import { getResourceHealth } from '#lib/utils/flux.js';
import {
	getReferrerKinds,
	getResourceReferences,
	referenceMatches,
	type ResourceRelation,
	type UsedByItem,
	type UsedByResponse
} from '#lib/utils/resource-references.js';

export const MAX_USED_BY_ITEMS = 200;

const OWNER_RELATIONS = new Set<ResourceRelation>(['applied-by', 'created-by']);

/** How a candidate uses the target, or null when it doesn't. */
function toUsedByItem(candidate: FluxResource, target: FluxResource): UsedByItem | null {
	const references = getResourceReferences(candidate);
	const createdBy = references.some(({ relation }) => relation === 'created-by');
	// A HelmChart made by a HelmRelease repeats the source of that release, which is listed itself.
	if (candidate.kind === 'HelmChart' && createdBy) return null;

	const match = references.find(
		(reference) => !OWNER_RELATIONS.has(reference.relation) && referenceMatches(reference, target)
	);
	if (!match) return null;

	return {
		relation: match.relation,
		kind: candidate.kind,
		namespace: candidate.metadata.namespace ?? '',
		name: candidate.metadata.name,
		health: getResourceHealth(
			candidate.status?.conditions,
			candidate.spec?.suspend === true,
			candidate.status?.observedGeneration,
			candidate.metadata.generation
		)
	};
}

/** Keep what the user may read. Policies can differ for each kind and namespace. */
async function filterReadable(
	items: UsedByItem[],
	user: User,
	clusterId: string
): Promise<UsedByItem[]> {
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

/** Find the Flux resources that point at this one. */
export async function getUsedBy({
	user,
	clusterId,
	resourceType,
	namespace,
	name
}: {
	user: User;
	clusterId: string;
	resourceType: FluxResourceType;
	namespace: string;
	name: string;
}): Promise<UsedByResponse> {
	const kinds = getReferrerKinds(resourceType) as FluxResourceType[];
	if (kinds.length === 0) return { items: [], total: 0, incomplete: false };

	const reqCache: ReqCache = new Map();
	const resource = await getFluxResource(resourceType, namespace, name, clusterId, reqCache);
	const target = { ...resource, kind: resourceType };
	let incomplete = false;

	const candidates = await Promise.all(
		kinds.map(async (kind) => {
			try {
				const { items } = await listFluxResources(kind, clusterId, reqCache);
				return items.map((item) => ({ ...item, kind }));
			} catch (err) {
				// Clusters without the image controllers don't have those kinds at all.
				if (err instanceof KubernetesError && err.code === 404) return [];
				logger.warn({ kind, err }, 'Failed to search Flux resources for references');
				incomplete = true;
				return [];
			}
		})
	);

	const matches = candidates.flat().flatMap((candidate) => toUsedByItem(candidate, target) ?? []);
	const items = (await filterReadable(matches, user, clusterId)).sort(
		(a, b) =>
			a.kind.localeCompare(b.kind) ||
			a.namespace.localeCompare(b.namespace) ||
			a.name.localeCompare(b.name)
	);
	return { items: items.slice(0, MAX_USED_BY_ITEMS), total: items.length, incomplete };
}
