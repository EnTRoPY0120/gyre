import { getResourceDef, getResourceTypeByPlural } from './resources.js';
import { getCoreV1Api } from '../client-pool.js';
import type { ReqCache } from '../kubeconfig-provider.js';
import { getFluxNamespace } from './namespace.js';
import { handleK8sError } from '../error-handler.js';
import { OPERATION_TIMEOUTS } from '../timeouts.js';
import type { CoreV1Api } from '@kubernetes/client-node';

function getResourceDefinition(resourceType: string) {
	const resourceDef =
		getResourceDef(resourceType) ?? getResourceDef(getResourceTypeByPlural(resourceType) ?? '');
	if (!resourceDef) throw new Error(`Unknown resource type: ${resourceType}`);
	return resourceDef;
}

async function findControllerPod(coreApi: CoreV1Api, controllerName: string): Promise<string> {
	const namespace = getFluxNamespace();
	const primaryResponse = await coreApi.listNamespacedPod({
		namespace,
		labelSelector: `app=${controllerName}`
	});
	let pods = primaryResponse.items;

	if (pods.length === 0) {
		const fallbackResponse = await coreApi.listNamespacedPod({
			namespace,
			labelSelector: `app.kubernetes.io/name=${controllerName}`
		});
		if (fallbackResponse.items.length === 0) {
			throw new Error(`No pods found for controller ${controllerName} in namespace ${namespace}`);
		}
		pods = fallbackResponse.items;
	}

	const pod = pods.find((candidate) => candidate.status?.phase === 'Running') ?? pods[0];
	const podName = pod.metadata?.name;
	if (!podName) throw new Error(`Could not determine pod name for controller ${controllerName}`);
	return podName;
}

interface ResourceIdentity {
	kind: string;
	namespace: string;
	name: string;
}

type LogRecord = Record<string, unknown>;

function isRecord(value: unknown): value is LogRecord {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseLogRecord(line: string): LogRecord | null {
	const start = line.indexOf('{');
	if (start === -1) return null;
	try {
		const parsed: unknown = JSON.parse(line.slice(start));
		return isRecord(parsed) ? parsed : null;
	} catch {
		return null;
	}
}

function isObjectRef(value: unknown, { namespace, name }: ResourceIdentity): boolean {
	return isRecord(value) && value.name === name && value.namespace === namespace;
}

/**
 * Whether a structured controller log record is about this exact object. One
 * controller reconciles several kinds (source-controller has GitRepository,
 * HelmRepository, OCIRepository, ...), so the kind must match as well as the
 * name and namespace, or a same-named object of another kind would show here.
 */
function recordMatches(record: LogRecord, resource: ResourceIdentity): boolean {
	// Reconciler lines: {"controllerKind":"GitRepository","GitRepository":{"name":..,"namespace":..},"name":..,"namespace":..}
	// Webhook lines of notification-controller: {"reconciler kind":"Receiver","name":..,"namespace":..}
	if (record.controllerKind === resource.kind || record['reconciler kind'] === resource.kind) {
		return (
			isObjectRef(record[resource.kind], resource) ||
			(record.name === resource.name && record.namespace === resource.namespace)
		);
	}
	// Notifications that were sent or failed: {"alert":{"name":..,"namespace":..}}
	if (resource.kind === 'Alert' && isObjectRef(record.alert ?? record.Alert, resource)) return true;
	// Event recorder lines: {"object":{"kind":"GitRepository","name":..,"namespace":..}}
	const object = record.object;
	return isRecord(object) && object.kind === resource.kind && isObjectRef(object, resource);
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function field(key: string, value: string): RegExp {
	return new RegExp(`"${escapeRegExp(key)}"\\s*:\\s*"${escapeRegExp(value)}"`);
}

/** For lines that aren't one JSON object: the same fields, matched as text. */
function textMatches(line: string, resource: ResourceIdentity): boolean {
	const kindMatches =
		field('controllerKind', resource.kind).test(line) || field('kind', resource.kind).test(line);
	return (
		kindMatches &&
		field('name', resource.name).test(line) &&
		field('namespace', resource.namespace).test(line)
	);
}

export function filterResourceLogs(logs: string, resource: ResourceIdentity): string {
	const filteredLines = logs.split('\n').filter((line) => {
		if (!line.trim()) return false;
		const record = parseLogRecord(line);
		return record ? recordMatches(record, resource) : textMatches(line, resource);
	});

	return filteredLines.length > 0
		? filteredLines.join('\n')
		: `No controller log lines matched ${resource.kind} ${resource.namespace}/${resource.name}.`;
}

/**
 * Get logs for a FluxCD controller responsible for a specific resource
 */
export async function getControllerLogs(
	resourceType: string,
	namespace: string,
	name: string,
	context?: string,
	reqCache?: ReqCache
): Promise<string> {
	const resourceDef = getResourceDefinition(resourceType);
	const controllerName = resourceDef.controller;

	try {
		const coreApi = await getCoreV1Api(context, reqCache, OPERATION_TIMEOUTS.logs);
		const podName = await findControllerPod(coreApi, controllerName);

		// 2. Fetch logs (last 500 lines)
		const logsResponse = await coreApi.readNamespacedPodLog({
			name: podName,
			namespace: getFluxNamespace(),
			tailLines: 1000
		});

		return filterResourceLogs(logsResponse, { kind: resourceDef.kind, namespace, name });
	} catch (error) {
		throw handleK8sError(error, `fetch logs for ${controllerName}`, OPERATION_TIMEOUTS.logs);
	}
}
