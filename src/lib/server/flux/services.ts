import { error } from '@sveltejs/kit';
import * as k8s from '@kubernetes/client-node';
import { normalizeClusterId } from '#lib/clusters/identity.js';
import {
	getFluxResource,
	getFluxResourceStatus,
	getKubeConfig,
	getPoolMetrics,
	listFluxResources,
	type ListOptions,
	type ReqCache
} from '#lib/server/kubernetes/client.js';
import { validateKubeConfig } from '#lib/server/kubernetes/config.js';
import { handleApiError, KubernetesError } from '#lib/server/kubernetes/errors.js';
import { getFluxNamespace } from '#lib/server/kubernetes/flux/namespace.js';
import {
	getAllResourcePlurals,
	getAllResourceTypes,
	resolveFluxResourceType
} from '#lib/server/kubernetes/flux/resources.js';
import { OPERATION_TIMEOUTS, requestTimeout } from '#lib/server/kubernetes/timeouts.js';
import { logger } from '#lib/server/logger.js';
import { getResourceStatus } from '#lib/utils/relationships.js';
import { findFailureCondition } from '#lib/utils/resource-health.js';
import type { ResourceFailure } from '#lib/types/dashboard.js';
import type { FluxResource } from '#lib/server/kubernetes/flux/types.js';
import { PageCache } from './page-cache.js';
import {
	DEFAULT_FLUX_VERSION,
	getFluxDeploymentVersion,
	getFluxNamespaceVersion
} from './version-helpers.js';

export { DEFAULT_FLUX_VERSION } from './version-helpers.js';

const CONNECTION_CACHE_TTL = 30 * 1000;
const VERSION_CACHE_TTL = 5 * 60 * 1000;

const connections = new PageCache<boolean>(false, () => CONNECTION_CACHE_TTL);
const versions = new PageCache<string>(DEFAULT_FLUX_VERSION, (version) =>
	version === DEFAULT_FLUX_VERSION ? CONNECTION_CACHE_TTL : VERSION_CACHE_TTL
);

/** The server is part of the key because a restored backup can change the kubeconfig of a cluster. */
function getCacheKey(clusterId: string | undefined, config: k8s.KubeConfig): string {
	return JSON.stringify([normalizeClusterId(clusterId), config.getCurrentCluster()?.server]);
}

function getK8sStatusCode(err: unknown): number | undefined {
	if (typeof err !== 'object' || err === null) {
		return undefined;
	}

	const candidate = err as {
		code?: unknown;
		response?: { statusCode?: unknown };
		status?: unknown;
	};
	const parseStatus = (value: unknown): number | undefined => {
		if (typeof value === 'number') {
			return value;
		}
		if (typeof value === 'string' && /^\d+$/.test(value)) {
			return Number(value);
		}
		return undefined;
	};

	const code = parseStatus(candidate.code);
	if (code !== undefined) {
		return code;
	}
	const responseCode = parseStatus(candidate.response?.statusCode);
	if (responseCode !== undefined) {
		return responseCode;
	}
	const status = parseStatus(candidate.status);
	if (status !== undefined) {
		return status;
	}
	return undefined;
}

function isNotFoundError(err: unknown): boolean {
	return getK8sStatusCode(err) === 404;
}

function ensureResolvedFluxResourceType(resourceType: string) {
	const resolvedType = resolveFluxResourceType(resourceType);
	if (!resolvedType) {
		throw error(400, {
			message: `Invalid resource type: ${resourceType}. Valid types: ${getAllResourcePlurals().join(', ')}`
		});
	}
	return resolvedType;
}

type DeploymentApi = {
	listNamespacedDeployment: (
		params: { namespace: string },
		options: k8s.ConfigurationOptions
	) => Promise<{
		items?: k8s.V1Deployment[];
	}>;
};

type NamespaceApi = {
	readNamespace: (
		params: { name: string },
		options: k8s.ConfigurationOptions
	) => Promise<k8s.V1Namespace>;
};

async function listFluxDeployments(
	appsApi: DeploymentApi,
	namespace: string
): Promise<k8s.V1Deployment[] | null> {
	try {
		const response = await appsApi.listNamespacedDeployment(
			{ namespace },
			requestTimeout(OPERATION_TIMEOUTS.get)
		);
		return response.items ?? [];
	} catch (err) {
		if (isNotFoundError(err)) {
			logger.warn({ err }, 'Flux namespace/deployments not found; using default Flux version');
			return null;
		}
		logger.warn({ err }, 'Failed to list Flux deployments');
		throw err;
	}
}

async function readFluxNamespaceVersion(
	coreApi: NamespaceApi,
	namespace: string
): Promise<{ version: string }> {
	try {
		const namespaceResponse = await coreApi.readNamespace(
			{ name: namespace },
			requestTimeout(OPERATION_TIMEOUTS.get)
		);
		return { version: getFluxNamespaceVersion(namespaceResponse.metadata?.labels) };
	} catch (err) {
		if (isNotFoundError(err)) {
			logger.warn({ err }, 'Flux namespace not found while reading version label');
			return { version: DEFAULT_FLUX_VERSION };
		}
		logger.warn({ err }, 'Failed to read Flux namespace while determining version');
		throw err;
	}
}

/** With `quick`, a slow cluster does not hold up the caller: the last known state then counts. */
export async function getFluxHealthSummary({
	locals,
	includeDetails,
	quick = false
}: {
	locals: App.Locals;
	includeDetails: boolean;
	quick?: boolean;
}) {
	try {
		const selectedCluster = normalizeClusterId(locals.cluster);
		const config = await getKubeConfig(selectedCluster);
		const currentContext = config.getCurrentContext();

		const isValid = await connections.get(
			getCacheKey(selectedCluster, config),
			() => validateKubeConfig(config),
			quick
		);

		if (!isValid) {
			throw error(503, {
				message: 'Unable to connect to Kubernetes cluster'
			});
		}

		if (!includeDetails) {
			return { status: 'healthy' as const };
		}

		const isInCluster = !!process.env.KUBERNETES_SERVICE_HOST;

		return {
			status: 'healthy' as const,
			kubernetes: {
				connected: true,
				configStrategy: isInCluster ? 'in-cluster' : 'local-kubeconfig',
				configSource: isInCluster ? 'ServiceAccount' : 'kubeconfig',
				currentContext,
				availableContexts: config.getContexts().map((context) => context.name),
				connectionPool: getPoolMetrics()
			}
		};
	} catch (err) {
		handleApiError(err, 'Error fetching Flux health summary');
	}
}

export async function getFluxInstalledVersion({ locals }: { locals: App.Locals }) {
	try {
		const config = await getKubeConfig(locals.cluster);
		const namespace = getFluxNamespace();
		const appsApi = config.makeApiClient(k8s.AppsV1Api);
		const deployments = await listFluxDeployments(appsApi, namespace);
		if (deployments === null) return { version: DEFAULT_FLUX_VERSION };

		const deploymentVersion = getFluxDeploymentVersion(deployments);
		if (deploymentVersion) return { version: deploymentVersion };

		const coreApi = config.makeApiClient(k8s.CoreV1Api);
		return readFluxNamespaceVersion(coreApi, namespace);
	} catch (err) {
		handleApiError(err, 'Error fetching Flux version');
	}
}

/** The version for the page header. It is asked for only now and then, and is never an error. */
export async function getFluxVersionForPage(locals: App.Locals): Promise<string> {
	const key = getCacheKey(locals.cluster, await getKubeConfig(locals.cluster));
	const ask = async () => (await getFluxInstalledVersion({ locals })).version;
	return versions.get(key, ask, true);
}

const MAX_OVERVIEW_FAILURES = 50;
const MAX_FAILURE_MESSAGE_LENGTH = 500;

function toResourceFailure(kind: string, resource: FluxResource): ResourceFailure {
	const condition = findFailureCondition(resource.status?.conditions);
	return {
		kind,
		namespace: resource.metadata.namespace ?? '',
		name: resource.metadata.name,
		reason: condition?.reason,
		message: condition?.message?.slice(0, MAX_FAILURE_MESSAGE_LENGTH),
		since: condition?.lastTransitionTime
	};
}

export async function getFluxOverviewSummary({ locals }: { locals: App.Locals }) {
	const context = locals.cluster;
	const resourceTypes = getAllResourceTypes();
	const reqCache: ReqCache = new Map();
	const failures: ResourceFailure[] = [];

	const results = await Promise.all(
		resourceTypes.map(async (type) => {
			try {
				const data = await listFluxResources(type, context, reqCache);
				const items = data.items || [];

				let healthy = 0;
				let failed = 0;
				let suspended = 0;
				let unknown = 0;

				for (const item of items) {
					const status = getResourceStatus(item);
					if (status === 'ready') healthy++;
					else if (status === 'failed') {
						failed++;
						failures.push(toResourceFailure(type, item));
					} else if (status === 'suspended') suspended++;
					else if (!item.status?.conditions?.length) unknown++;
				}

				return {
					type,
					total: items.length,
					healthy,
					failed,
					suspended,
					unknown
				};
			} catch (err) {
				// Clusters without the image controllers don't have those kinds at all.
				if (err instanceof KubernetesError && err.code === 404) {
					return { type, total: 0, healthy: 0, failed: 0, suspended: 0, unknown: 0 };
				}
				logger.warn({ type, err }, 'Failed to list Flux resources for overview');
				return { type, total: 0, healthy: 0, failed: 0, suspended: 0, unknown: 0, error: true };
			}
		})
	);

	return {
		timestamp: new Date().toISOString(),
		partialFailure: results.some((result) => result.error),
		results: results.filter((result) => !result.error),
		failures: failures
			.sort((a, b) => (b.since ?? '').localeCompare(a.since ?? ''))
			.slice(0, MAX_OVERVIEW_FAILURES)
	};
}

export async function listFluxResourcesForType({
	locals,
	query,
	resourceType
}: {
	locals: App.Locals;
	query: ListOptions;
	resourceType: string;
}) {
	const resolvedType = ensureResolvedFluxResourceType(resourceType);

	const reqCache: ReqCache = new Map();

	try {
		const result = await listFluxResources(resolvedType, locals.cluster, reqCache, query);
		return {
			resourceType: resolvedType,
			result
		};
	} catch (err) {
		handleApiError(err, `Error listing ${resolvedType} resources`);
	}
}

export async function getFluxResourceDetail({
	locals,
	name,
	namespace,
	resourceType,
	statusOnly
}: {
	locals: App.Locals;
	name: string;
	namespace: string;
	resourceType: string;
	statusOnly: boolean;
}) {
	const resolvedType = ensureResolvedFluxResourceType(resourceType);

	const reqCache: ReqCache = new Map();

	try {
		const resource = statusOnly
			? await getFluxResourceStatus(resolvedType, namespace, name, locals.cluster, reqCache)
			: await getFluxResource(resolvedType, namespace, name, locals.cluster, reqCache);

		return {
			resource,
			resourceType: resolvedType
		};
	} catch (err) {
		handleApiError(err, `Error fetching ${resolvedType} ${namespace}/${name}`);
	}
}
