import type { FluxResource } from '#lib/types/flux.js';
import type { ResourceHealth } from '#lib/types/view.js';

export type ResourceRelation =
	| 'source'
	| 'dependency'
	| 'include'
	| 'image-repository'
	| 'provider'
	| 'event-source'
	| 'trigger'
	| 'applied-by'
	| 'created-by';

export interface ResourceIdentifier {
	kind: string;
	namespace: string;
	name: string;
}

export interface ResourceReference extends ResourceIdentifier {
	relation: ResourceRelation;
	/** Only covers resources with these labels. Used by Alerts and Receivers. */
	matchLabels?: Record<string, string>;
}

type RawReference = {
	kind?: string;
	namespace?: string;
	name?: string;
	matchLabels?: Record<string, string>;
};

/** The spec fields that point at another Flux resource, for each kind that has any. */
function getSpecReferences({ kind, spec = {} }: FluxResource): Array<{
	relation: ResourceRelation;
	kind?: string;
	refs: Array<RawReference | undefined>;
}> {
	const one = (value: unknown) => [value as RawReference | undefined];
	const many = (value: unknown) => (Array.isArray(value) ? (value as RawReference[]) : []);

	switch (kind) {
		case 'Kustomization':
			return [
				{ relation: 'source', refs: one(spec.sourceRef) },
				{ relation: 'dependency', kind, refs: many(spec.dependsOn) }
			];
		case 'HelmRelease': {
			const chart = spec.chart as { spec?: { sourceRef?: unknown } } | undefined;
			return [
				{ relation: 'source', refs: [...one(chart?.spec?.sourceRef), ...one(spec.chartRef)] },
				{ relation: 'dependency', kind, refs: many(spec.dependsOn) }
			];
		}
		case 'GitRepository': {
			const include = many(spec.include) as Array<{ repository?: RawReference }>;
			return [{ relation: 'include', kind, refs: include.map(({ repository }) => repository) }];
		}
		case 'HelmChart':
			return [{ relation: 'source', refs: one(spec.sourceRef) }];
		case 'ImagePolicy':
			return [
				{
					relation: 'image-repository',
					kind: 'ImageRepository',
					refs: one(spec.imageRepositoryRef)
				}
			];
		case 'ImageUpdateAutomation':
			return [{ relation: 'source', kind: 'GitRepository', refs: one(spec.sourceRef) }];
		case 'Alert':
			return [
				{ relation: 'provider', kind: 'Provider', refs: one(spec.providerRef) },
				{ relation: 'event-source', refs: many(spec.eventSources) }
			];
		case 'Receiver':
			return [{ relation: 'trigger', refs: many(spec.resources) }];
		default:
			return [];
	}
}

/** Flux labels everything that a Kustomization applies or a HelmRelease creates or installs. */
const OWNER_LABELS = [
	{ relation: 'applied-by', kind: 'Kustomization', prefix: 'kustomize.toolkit.fluxcd.io' },
	{ relation: 'created-by', kind: 'HelmRelease', prefix: 'helm.toolkit.fluxcd.io' }
] as const;

/** Every Flux resource that this one points at. A name can be `*`, meaning all of that kind. */
export function getResourceReferences(resource: FluxResource): ResourceReference[] {
	const { name: ownName, namespace: ownNamespace = '', labels = {} } = resource.metadata;
	const references: ResourceReference[] = [];

	for (const { relation, kind: defaultKind, refs } of getSpecReferences(resource)) {
		for (const ref of refs) {
			// The kind is fixed for some references. Those never carry a kind of their own.
			const kind = ref?.kind ?? defaultKind;
			if (!ref?.name || !kind) continue;
			references.push({
				relation,
				kind,
				namespace: ref.namespace || ownNamespace,
				name: ref.name,
				...(ref.matchLabels && { matchLabels: ref.matchLabels })
			});
		}
	}

	for (const { relation, kind, prefix } of OWNER_LABELS) {
		const name = labels[`${prefix}/name`];
		const namespace = labels[`${prefix}/namespace`];
		if (!name || !namespace) continue;
		// The bootstrap Kustomization applies itself.
		if (kind === resource.kind && name === ownName && namespace === ownNamespace) continue;
		references.push({ relation, kind, namespace, name });
	}

	return references;
}

/** What `flux reconcile --with-source` covers. */
const KINDS_WITH_SOURCE = ['Kustomization', 'HelmRelease', 'HelmChart'];

/** The source that this resource is built from, if it can be reconciled together with it. */
export function getSourceReference(resource: FluxResource): ResourceReference | undefined {
	if (!KINDS_WITH_SOURCE.includes(resource.kind)) return undefined;
	return getResourceReferences(resource).find(({ relation }) => relation === 'source');
}

/** Whether a reference covers the target, taking `*` and `matchLabels` into account. */
export function referenceMatches(reference: ResourceReference, target: FluxResource): boolean {
	const { name, namespace = '', labels = {} } = target.metadata;
	if (reference.kind !== target.kind || reference.namespace !== namespace) return false;
	if (reference.name !== '*' && reference.name !== name) return false;
	return Object.entries(reference.matchLabels ?? {}).every(([key, value]) => labels[key] === value);
}

const EVENT_CONSUMERS = ['Alert', 'Receiver'];

/** The kinds that can point at each kind, so that only those have to be searched. */
const REFERRER_KINDS: Record<string, string[]> = {
	GitRepository: [
		'GitRepository',
		'Kustomization',
		'HelmRelease',
		'HelmChart',
		'ImageUpdateAutomation',
		...EVENT_CONSUMERS
	],
	OCIRepository: ['Kustomization', 'HelmRelease', ...EVENT_CONSUMERS],
	Bucket: ['Kustomization', 'HelmRelease', 'HelmChart', ...EVENT_CONSUMERS],
	HelmRepository: ['HelmRelease', 'HelmChart', ...EVENT_CONSUMERS],
	HelmChart: ['HelmRelease', ...EVENT_CONSUMERS],
	Kustomization: ['Kustomization', ...EVENT_CONSUMERS],
	HelmRelease: ['HelmRelease', ...EVENT_CONSUMERS],
	ImageRepository: ['ImagePolicy', ...EVENT_CONSUMERS],
	ImagePolicy: EVENT_CONSUMERS,
	ImageUpdateAutomation: EVENT_CONSUMERS,
	Provider: ['Alert']
};

export function getReferrerKinds(kind: string): string[] {
	return REFERRER_KINDS[kind] ?? [];
}

export interface UsedByItem extends ResourceIdentifier {
	relation: ResourceRelation;
	health: ResourceHealth;
}

export interface UsedByResponse {
	/** Capped, so it can be shorter than `total`. */
	items: UsedByItem[];
	total: number;
	/** True when some kinds could not be searched. */
	incomplete: boolean;
}
