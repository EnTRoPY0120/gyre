import type * as k8s from '@kubernetes/client-node';
import type {
	ManagedObject,
	ManagedObjectHealth,
	ManagedObjectsResponse
} from '#lib/types/managed-objects.js';
import { logger } from '../../logger.js';
import { getKubernetesObjectApi } from '../client-pool.js';
import { getKubernetesErrorDetails } from '../error-classification.js';
import { sanitizeK8sErrorMessage } from '../errors.js';
import { getFluxResource } from '../flux/crud.js';
import type { FluxResourceType } from '../flux/resources.js';
import type { ReqCache } from '../kubeconfig-provider.js';
import { getConditions, getObjectHealth, podContainerStatuses, type LiveObject } from './health.js';
import { readInventory, type InventoryEntry } from './inventory.js';

/** Flux kinds that record what they applied in `status.inventory`. */
export const MANAGED_OBJECT_SOURCES = ['Kustomization', 'HelmRelease'] as const;
export type ManagedObjectSource = (typeof MANAGED_OBJECT_SOURCES)[number];

export function isManagedObjectSource(type: FluxResourceType): type is ManagedObjectSource {
	return (MANAGED_OBJECT_SOURCES as readonly string[]).includes(type);
}

export const MAX_MANAGED_OBJECTS = 500;
export const MAX_CHILDREN = 50;
const LIST_PAGE_SIZE = 500;
/**
 * Stop paging after this many requests. Counted in pages, not objects: the API server may
 * return empty pages with a continue token while it filters.
 */
const MAX_LIST_PAGES = 10;
const FETCH_CONCURRENCY = 8;
const MAX_CONDITIONS = 10;

/** Run `fn` over `items` with at most `limit` calls in flight, keeping the input order. */
export async function mapWithConcurrency<T, R>(
	items: readonly T[],
	limit: number,
	fn: (item: T) => Promise<R>
): Promise<R[]> {
	const results: R[] = Array.from({ length: items.length });
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const index = next++;
			results[index] = await fn(items[index]);
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
	return results;
}

interface ObjectIdentity {
	group: string;
	version: string;
	kind: string;
	namespace: string;
	name: string;
}

function objectId({ namespace, name, group, kind }: ObjectIdentity): string {
	return `${namespace}_${name}_${group}_${kind}`;
}

function baseObject(identity: ObjectIdentity, id = objectId(identity)): ManagedObject {
	const { group, version, kind, namespace, name } = identity;
	return {
		id,
		apiVersion: group ? `${group}/${version}` : version,
		group,
		kind,
		namespace,
		name,
		health: 'unknown'
	};
}

/** client-node returns typed models with Date fields; the rules work on plain JSON. */
function toPlain(object: unknown): LiveObject {
	return JSON.parse(JSON.stringify(object)) as LiveObject;
}

function describeReadError(error: unknown): { health: ManagedObjectHealth; message: string } {
	if (error instanceof Error) {
		// Discovery failed (the CRD is gone) or the version has no such kind: the API, not the
		// object, is missing. Checked first because a failed discovery also carries a 404.
		if (
			error.message.includes('Failed to fetch resource metadata') ||
			error.message.includes('Unrecognized API version and kind')
		) {
			return { health: 'unknown', message: 'This API is not served by the cluster' };
		}
		const { status } = getKubernetesErrorDetails(error);
		if (status === 404) return { health: 'missing', message: 'Not found in the cluster' };
		if (status === 403) {
			return { health: 'no-access', message: "Gyre's Kubernetes identity may not read this kind" };
		}
		return { health: 'unknown', message: sanitizeK8sErrorMessage(error.message) };
	}
	return { health: 'unknown', message: 'Could not read this object' };
}

function summarize(identity: ObjectIdentity, live: LiveObject, id?: string): ManagedObject {
	const result = getObjectHealth(live, identity.group, identity.kind);
	const item: ManagedObject = { ...baseObject(identity, id), health: result.health };
	if (result.message) item.message = result.message;
	if (result.replicas) item.replicas = result.replicas;
	if (live.metadata?.creationTimestamp) item.createdAt = live.metadata.creationTimestamp;
	if (live.metadata?.labels && Object.keys(live.metadata.labels).length > 0) {
		item.labels = live.metadata.labels;
	}
	const conditions = getConditions(live).slice(0, MAX_CONDITIONS);
	if (conditions.length > 0) item.conditions = conditions;

	if (identity.group === '' && identity.kind === 'Pod') {
		const status = live.status ?? {};
		if (typeof status.phase === 'string') item.phase = status.phase;
		item.restarts = podContainerStatuses(live).reduce(
			(total, container) => total + (container.restartCount ?? 0),
			0
		);
		const nodeName = live.spec?.nodeName;
		if (typeof nodeName === 'string') item.nodeName = nodeName;
	}
	return item;
}

function selectorFor(live: LiveObject): string | undefined {
	const selector = live.spec?.selector as { matchLabels?: Record<string, string> } | undefined;
	const labels = selector?.matchLabels;
	if (!labels || Object.keys(labels).length === 0) return undefined;
	return Object.entries(labels)
		.map(([key, value]) => `${key}=${value}`)
		.join(',');
}

function isOwnedBy(live: LiveObject, ownerUid: string | undefined): boolean {
	return (
		ownerUid !== undefined &&
		(live.metadata?.ownerReferences ?? []).some((owner) => owner.uid === ownerUid)
	);
}

interface OwnedList {
	items: LiveObject[];
	/** The namespace had more matching objects than Gyre pages through. */
	incomplete: boolean;
}

/** Page through `kind` in `namespace` and keep what `ownerUids` own. */
async function listOwned(
	api: k8s.KubernetesObjectApi,
	apiVersion: string,
	kind: string,
	namespace: string,
	labelSelector: string | undefined,
	ownerUids: Set<string>
): Promise<OwnedList> {
	const owned: LiveObject[] = [];
	let continueToken: string | undefined;
	let pages = 0;
	do {
		const page = await api.list(
			apiVersion,
			kind,
			namespace,
			undefined,
			undefined,
			undefined,
			undefined,
			labelSelector,
			LIST_PAGE_SIZE,
			continueToken
		);
		pages++;
		const items = toPlain(page.items ?? []) as unknown as LiveObject[];
		for (const item of items) {
			const owners = item.metadata?.ownerReferences ?? [];
			if (owners.some((owner) => owner.uid !== undefined && ownerUids.has(owner.uid))) {
				owned.push(item);
			}
		}
		// The typed model calls it `_continue`; a raw list body calls it `continue`.
		const meta = page.metadata as { _continue?: string; continue?: string } | undefined;
		continueToken = meta?._continue || meta?.continue || undefined;
	} while (continueToken && pages < MAX_LIST_PAGES);
	return { items: owned, incomplete: continueToken !== undefined };
}

function capChildren(item: ManagedObject, children: ManagedObject[], incomplete = false): void {
	if (incomplete) item.childrenTruncated = true;
	if (children.length === 0) return;
	children.sort((a, b) => a.name.localeCompare(b.name));
	item.children = children.slice(0, MAX_CHILDREN);
	if (children.length > MAX_CHILDREN) item.childrenTruncated = true;
}

function podObject(namespace: string, live: LiveObject): ManagedObject {
	return summarize(
		{ group: '', version: 'v1', kind: 'Pod', namespace, name: live.metadata?.name ?? '' },
		live
	);
}

/** Deployment → active ReplicaSets → Pods. Old ReplicaSets scaled to zero are left out. */
async function expandDeployment(
	api: k8s.KubernetesObjectApi,
	item: ManagedObject,
	live: LiveObject
): Promise<void> {
	const uid = live.metadata?.uid;
	if (!uid) return;
	const selector = selectorFor(live);
	const replicaSetList = await listOwned(
		api,
		'apps/v1',
		'ReplicaSet',
		item.namespace,
		selector,
		new Set([uid])
	);
	const replicaSets = replicaSetList.items.filter(
		(replicaSet) =>
			Number(replicaSet.spec?.replicas ?? 0) > 0 || Number(replicaSet.status?.replicas ?? 0) > 0
	);
	const replicaSetUids = new Set(
		replicaSets.map((replicaSet) => replicaSet.metadata?.uid).filter((value) => value !== undefined)
	);
	const podList: OwnedList =
		replicaSetUids.size === 0
			? { items: [], incomplete: false }
			: await listOwned(api, 'v1', 'Pod', item.namespace, selector, replicaSetUids);

	const children = replicaSets.map((replicaSet) => {
		const child = summarize(
			{
				group: 'apps',
				version: 'v1',
				kind: 'ReplicaSet',
				namespace: item.namespace,
				name: replicaSet.metadata?.name ?? ''
			},
			replicaSet
		);
		capChildren(
			child,
			podList.items
				.filter((pod) => isOwnedBy(pod, replicaSet.metadata?.uid))
				.map((pod) => podObject(item.namespace, pod)),
			podList.incomplete
		);
		return child;
	});
	capChildren(item, children, replicaSetList.incomplete);
}

/** StatefulSet, DaemonSet and Job own their Pods directly. */
async function expandPods(
	api: k8s.KubernetesObjectApi,
	item: ManagedObject,
	live: LiveObject
): Promise<void> {
	const uid = live.metadata?.uid;
	if (!uid) return;
	const pods = await listOwned(api, 'v1', 'Pod', item.namespace, selectorFor(live), new Set([uid]));
	capChildren(
		item,
		pods.items.map((pod) => podObject(item.namespace, pod)),
		pods.incomplete
	);
}

async function expandChildren(
	api: k8s.KubernetesObjectApi,
	item: ManagedObject,
	live: LiveObject
): Promise<void> {
	const { group, kind } = item;
	try {
		if (group === 'apps' && kind === 'Deployment') await expandDeployment(api, item, live);
		else if (
			(group === 'apps' && (kind === 'StatefulSet' || kind === 'DaemonSet')) ||
			(group === 'batch' && kind === 'Job')
		) {
			await expandPods(api, item, live);
		}
	} catch (error) {
		item.childrenError = describeReadError(error).message;
		logger.debug({ err: error, kind, name: item.name }, 'Could not list managed object children');
	}
}

async function describeEntry(
	api: k8s.KubernetesObjectApi,
	entry: InventoryEntry
): Promise<ManagedObject> {
	const item = baseObject(entry, entry.id);
	// Gyre never reads Secrets: the row comes from the inventory alone.
	if (entry.group === '' && entry.kind === 'Secret') {
		return { ...item, health: 'not-read', message: 'Gyre does not read Secrets' };
	}

	let live: LiveObject;
	try {
		live = toPlain(
			await api.read({
				apiVersion: entry.apiVersion,
				kind: entry.kind,
				metadata: { name: entry.name, ...(entry.namespace ? { namespace: entry.namespace } : {}) }
			})
		);
	} catch (error) {
		return { ...item, ...describeReadError(error) };
	}

	const summary = summarize(entry, live, entry.id);
	await expandChildren(api, summary, live);
	return summary;
}

export interface GetManagedObjectsParams {
	clusterId: string;
	resourceType: ManagedObjectSource;
	namespace: string;
	name: string;
	reqCache?: ReqCache;
}

/** The objects a Kustomization or HelmRelease applied, with their live health. */
export async function getManagedObjects({
	clusterId,
	resourceType,
	namespace,
	name,
	reqCache = new Map()
}: GetManagedObjectsParams): Promise<ManagedObjectsResponse> {
	const resource = await getFluxResource(resourceType, namespace, name, clusterId, reqCache);
	const inventory = readInventory(resource);
	const response: ManagedObjectsResponse = {
		resource: { kind: resourceType, namespace, name },
		inventoryAvailable: inventory !== null,
		totalCount: inventory?.length ?? 0,
		truncated: (inventory?.length ?? 0) > MAX_MANAGED_OBJECTS,
		items: [],
		timestamp: Date.now()
	};
	if (!inventory || inventory.length === 0) return response;

	const entries = inventory.slice(0, MAX_MANAGED_OBJECTS);
	if (resource.spec?.kubeConfig) {
		response.items = entries.map((entry) => ({
			...baseObject(entry, entry.id),
			health: 'not-read',
			message: 'Runs in the cluster that spec.kubeConfig points to'
		}));
		return response;
	}

	const api = await getKubernetesObjectApi(clusterId, reqCache);
	response.items = await mapWithConcurrency(entries, FETCH_CONCURRENCY, (entry) =>
		describeEntry(api, entry)
	);
	return response;
}
