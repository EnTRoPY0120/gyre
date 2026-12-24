import { error } from '@sveltejs/kit';
import { getFluxResource, type ReqCache } from '#lib/server/kubernetes/client.js';
import {
	resolveFluxResourceType,
	type FluxResourceType
} from '#lib/server/kubernetes/flux/resources.js';
import type { FluxResource } from '#lib/server/kubernetes/flux/types.js';
import { getSourceReference, type ResourceIdentifier } from '#lib/utils/resource-references.js';

export interface ReconcileTarget {
	resourceType: FluxResourceType;
	namespace: string;
	name: string;
}

type CanWrite = (resourceType: FluxResourceType, namespace: string) => Promise<boolean>;

/** Flux makes a HelmChart for a HelmRelease that has `spec.chart`, and that one has the source. */
function getDirectSource(resource: FluxResource): ResourceIdentifier | undefined {
	if (resource.kind === 'HelmRelease' && resource.spec?.chart) {
		const [namespace, name] = resource.status?.helmChart?.split('/') ?? [];
		if (namespace && name) return { kind: 'HelmChart', namespace, name };
	}
	return getSourceReference(resource);
}

/** Everything a resource is built from, starting with what has to be reconciled first. */
export async function findReconcileSources(
	target: ReconcileTarget,
	{ canWrite, clusterId }: { canWrite: CanWrite; clusterId: string }
): Promise<ReconcileTarget[]> {
	const reqCache: ReqCache = new Map();
	const read = async ({ resourceType, namespace, name }: ReconcileTarget) => ({
		...(await getFluxResource(resourceType, namespace, name, clusterId, reqCache)),
		kind: resourceType
	});
	const sources: ReconcileTarget[] = [];

	let source = getDirectSource(await read(target));
	if (!source) throw error(400, { message: `${target.name} has no source to reconcile` });

	while (source) {
		const { kind, namespace, name } = source;
		const label = `${kind} ${namespace}/${name}`;
		const resourceType = resolveFluxResourceType(kind);
		if (!resourceType) throw error(400, { message: `Gyre cannot reconcile the source ${label}` });
		if (!(await canWrite(resourceType, namespace))) {
			throw error(403, { message: `You may not reconcile the source ${label}` });
		}
		const next = { resourceType, namespace, name };
		const resource = await read(next);
		if (resource.spec?.suspend === true) {
			throw error(409, { message: `The source ${label} is suspended. Resume it first.` });
		}
		sources.unshift(next);
		source = getDirectSource(resource);
	}

	return sources;
}
