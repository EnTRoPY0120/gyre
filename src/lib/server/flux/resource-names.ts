import type { User } from '#lib/server/db/schema.js';
import { listFluxResources, type ReqCache } from '#lib/server/kubernetes/client.js';
import { KubernetesError } from '#lib/server/kubernetes/errors.js';
import { getAllResourceTypes } from '#lib/server/kubernetes/flux/resources.js';
import { logger } from '#lib/server/logger.js';
import { checkPermission } from '#lib/server/rbac.js';
import type { ResourceIdentifier } from '#lib/utils/resource-references.js';
import { filterReadable } from './readable.js';

export interface ResourceNamesResponse {
	items: ResourceIdentifier[];
	/** True when some kinds could not be listed. */
	incomplete: boolean;
}

/** The name of every Flux resource that the user may read. */
export async function getResourceNames(
	user: User,
	clusterId: string
): Promise<ResourceNamesResponse> {
	const reqCache: ReqCache = new Map();
	let incomplete = false;

	const names = await Promise.all(
		getAllResourceTypes().map(async (kind) => {
			// Without a namespace this asks whether the user may read the kind anywhere.
			if (!(await checkPermission(user, 'read', kind, undefined, clusterId))) return [];
			try {
				const { items } = await listFluxResources(kind, clusterId, reqCache);
				return items.map(({ metadata }) => ({
					kind,
					namespace: metadata.namespace ?? '',
					name: metadata.name
				}));
			} catch (err) {
				// Clusters without the image controllers don't have those kinds at all.
				if (err instanceof KubernetesError && err.code === 404) return [];
				logger.warn({ kind, err }, 'Failed to list the names of Flux resources');
				incomplete = true;
				return [];
			}
		})
	);

	return { items: await filterReadable(names.flat(), user, clusterId), incomplete };
}
