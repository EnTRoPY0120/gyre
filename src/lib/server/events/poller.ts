import { setImmediate as nextEventLoopTurn } from 'node:timers/promises';
import { logger } from '../logger.js';
import { IN_CLUSTER_ID } from '#lib/clusters/identity.js';
import { listFluxResources } from '../kubernetes/client.js';
import { getAllResourceTypes, type FluxResourceType } from '../kubernetes/flux/resources.js';
import type { FluxResource, K8sCondition } from '../kubernetes/flux/types.js';
import { resourcePollsTotal, resourceUpdatesTotal, fluxResourceStatusGauge } from '../metrics.js';
import { captureReconciliation } from '../kubernetes/flux/reconciliation-tracker.js';
import { getKubernetesErrorDetails } from '../kubernetes/error-classification.js';
import { POLL_INTERVAL_MS, SETTLING_PERIOD_MS } from '../config/constants.js';
import { broadcast } from './dispatcher.js';
import { createSyncedEvent, normalizeError, type ClusterContext } from './types.js';

const WATCH_RESOURCES: FluxResourceType[] = [...getAllResourceTypes()];
const UNAVAILABLE_RESOURCE_COOLDOWN_MS = 60_000;

export async function poll(context: ClusterContext) {
	if (!context.isActive) return;
	context.stop = new AbortController();

	let resolvePoll: () => void = () => {};
	const promise = new Promise<void>((resolve) => {
		resolvePoll = resolve;
	});
	context.inflightPollPromise = promise;

	try {
		for (const resourceType of WATCH_RESOURCES) {
			const shouldContinue = await pollResourceType(context, resourceType);
			if (!shouldContinue) return;
		}
	} catch (err) {
		logger.error(
			{ clusterId: context.clusterId, err: normalizeError(err) },
			'[EventBus] Critical error in poll loop'
		);
	} finally {
		resolvePoll!();
		context.inflightPollPromise = null;
	}

	if (context.isActive) {
		context.pollTimeout = setTimeout(() => poll(context), POLL_INTERVAL_MS);
	}
}

async function pollResourceType(
	context: ClusterContext,
	resourceType: FluxResourceType
): Promise<boolean> {
	if (!context.isActive) return false;
	const cooldownUntil = context.pollCooldowns.get(resourceType);
	if (cooldownUntil !== undefined) {
		if (Date.now() < cooldownUntil) return true;
		context.pollCooldowns.delete(resourceType);
	}

	try {
		// Pass clusterId to listFluxResources to get resources from the correct cluster
		const resourceList = await listFluxResources(
			resourceType,
			context.clusterId === IN_CLUSTER_ID ? undefined : context.clusterId,
			undefined,
			{ signal: context.stop.signal }
		);

		if (!context.isActive) return false;

		if (resourceList && resourceList.items) {
			const shouldContinue = await processResourceItems(context, resourceType, resourceList.items);
			// Only now, so that a first poll that fails halfway does not announce the rest as created.
			if (shouldContinue && !context.baselinedTypes.has(resourceType)) {
				context.baselinedTypes.add(resourceType);
				broadcast(context, createSyncedEvent(context.clusterId, resourceType));
			}
			resourcePollsTotal.labels(context.clusterId, resourceType, 'success').inc();
			return shouldContinue;
		}

		resourcePollsTotal.labels(context.clusterId, resourceType, 'success').inc();
	} catch (err) {
		if (!context.isActive) return false;
		resourcePollsTotal.labels(context.clusterId, resourceType, 'error').inc();
		const status = err instanceof Error ? getKubernetesErrorDetails(err).status : undefined;
		if (context.isActive && (status === 403 || status === 404)) {
			context.pollCooldowns.set(resourceType, Date.now() + UNAVAILABLE_RESOURCE_COOLDOWN_MS);
		}
		logger.error(
			{ clusterId: context.clusterId, resourceType, err: normalizeError(err) },
			'[EventBus] Error polling resource type'
		);
		return context.isActive;
	}

	return true;
}

async function processResourceItems(
	context: ClusterContext,
	resourceType: FluxResourceType,
	items: FluxResource[]
): Promise<boolean> {
	const currentKeys = new Set<string>();

	for (const resource of items) {
		const shouldContinue = await processResource(context, resourceType, resource, currentKeys);
		if (!shouldContinue) return false;
	}

	return pruneMissingResources(context, resourceType, currentKeys);
}

async function processResource(
	context: ClusterContext,
	resourceType: FluxResourceType,
	resource: FluxResource,
	currentKeys: Set<string>
): Promise<boolean> {
	const key = buildResourceKey(resourceType, resource);
	currentKeys.add(key);

	const readyCondition = getReadyCondition(resource);

	fluxResourceStatusGauge
		.labels(
			context.clusterId,
			resourceType,
			resource.metadata.namespace || 'unknown',
			resource.metadata.name || 'unknown',
			'Ready'
		)
		.set(readyCondition?.status === 'True' ? 1 : 0);

	const currentState = buildResourceState(resource);
	const notificationState = buildNotificationState(resource);
	const previousState = context.lastStates.get(key);
	const details = { resourceType, resource, key, currentState, notificationState };

	if (!previousState) {
		if (!context.baselinedTypes.has(resourceType)) {
			return rememberExistingResource(context, details);
		}

		const now = Date.now();
		if (!context.resourceFirstSeen.has(key)) context.resourceFirstSeen.set(key, now);
		if (!isResourceSettled(context, key, now)) return true;

		return handleAddedResource(context, details);
	}

	if (previousState !== currentState) return handleModifiedResource(context, details);

	return true;
}

interface ResourceChangeDetails {
	resourceType: FluxResourceType;
	resource: FluxResource;
	key: string;
	currentState: string;
	notificationState: string;
}

/** The resource was there before anyone watched, so it is not news: no event, only history. */
async function rememberExistingResource(
	context: ClusterContext,
	details: ResourceChangeDetails
): Promise<boolean> {
	const { resourceType, resource, key, currentState, notificationState } = details;

	// While it reconciles there is no outcome yet; handleModifiedResource captures that later.
	if (getReadyCondition(resource)?.status !== 'Unknown') {
		await captureReconciliationSafely(context, resourceType, resource);

		if (!context.isActive) return false;
	}

	context.lastStates.set(key, currentState);
	context.lastNotificationStates.set(key, notificationState);

	return letOthersRun(context);
}

async function handleAddedResource(
	context: ClusterContext,
	details: ResourceChangeDetails
): Promise<boolean> {
	const { resourceType, resource, key, currentState, notificationState } = details;

	resourceUpdatesTotal.labels(context.clusterId, resourceType, 'added').inc();
	await captureReconciliationSafely(context, resourceType, resource);

	if (!context.isActive) return false;

	broadcastResourceChange(context, 'ADDED', resourceType, resource);
	context.lastStates.set(key, currentState);
	context.lastNotificationStates.set(key, notificationState);
	context.resourceFirstSeen.delete(key);

	return letOthersRun(context);
}

async function handleModifiedResource(
	context: ClusterContext,
	details: ResourceChangeDetails
): Promise<boolean> {
	const { resourceType, resource, key, currentState, notificationState } = details;
	const previousNotificationState = context.lastNotificationStates.get(key);
	let shouldNotify = false;

	if (!previousNotificationState || previousNotificationState !== notificationState) {
		const decision = shouldNotifyModified(previousNotificationState, notificationState);
		shouldNotify = decision.shouldNotify && !decision.isTransientState;

		if (shouldNotify) {
			resourceUpdatesTotal.labels(context.clusterId, resourceType, 'modified').inc();
		}
		const historyDue = decision.specChanged || decision.wasReconciling;
		if (shouldNotify || (historyDue && !decision.isTransientState)) {
			await captureReconciliationSafely(context, resourceType, resource);

			if (!context.isActive) return false;
		}

		if (!decision.isTransientState) {
			context.lastNotificationStates.set(key, notificationState);
		}
	}

	// Alerts, Providers and OCI HelmRepositories have no outcome to wait for. The tracker records them
	// only when the spec is new.
	if (!getReadyCondition(resource)) {
		await captureReconciliationSafely(context, resourceType, resource);

		if (!context.isActive) return false;
	}

	if (!shouldNotify) {
		resourceUpdatesTotal.labels(context.clusterId, resourceType, 'modified').inc();
	}
	broadcastResourceChange(
		context,
		'MODIFIED',
		resourceType,
		resource,
		shouldNotify ? undefined : false
	);
	context.lastStates.set(key, currentState);

	return letOthersRun(context);
}

async function pruneMissingResources(
	context: ClusterContext,
	resourceType: FluxResourceType,
	currentKeys: Set<string>
): Promise<boolean> {
	for (const key of Array.from(context.lastStates.keys())) {
		if (key.startsWith(`${resourceType}/`) && !currentKeys.has(key)) {
			broadcastDeletedResource(context, key);
			if (!(await letOthersRun(context))) return false;
		}
	}

	for (const key of Array.from(context.resourceFirstSeen.keys())) {
		if (key.startsWith(`${resourceType}/`) && !currentKeys.has(key)) {
			if (context.lastStates.has(key)) {
				broadcastDeletedResource(context, key);
			} else {
				cleanupResourceState(context, key);
			}
		}
	}

	return true;
}

/**
 * Broadcasts and history writes do not wait for I/O, so without a pause a poll with many changes
 * sends nothing, and answers no other request, until its end. Returns false if the worker stopped.
 */
async function letOthersRun(context: ClusterContext): Promise<boolean> {
	await nextEventLoopTurn();
	return context.isActive;
}

async function captureReconciliationSafely(
	context: ClusterContext,
	resourceType: FluxResourceType,
	resource: FluxResource
): Promise<void> {
	try {
		await captureReconciliation({
			resourceType,
			namespace: resource.metadata.namespace || '',
			name: resource.metadata.name || '',
			clusterId: context.clusterId,
			resource,
			triggerType: 'automatic'
		});
	} catch (err) {
		logger.error(
			{
				err: normalizeError(err),
				resourceType,
				resourceName: resource.metadata.name,
				namespace: resource.metadata.namespace
			},
			'[EventBus] Failed to capture reconciliation history'
		);
		// Don't fail event broadcast if history capture fails
	}
}

function broadcastResourceChange(
	context: ClusterContext,
	type: 'ADDED' | 'MODIFIED',
	resourceType: FluxResourceType,
	resource: FluxResource,
	notify?: boolean
): void {
	broadcast(context, {
		type,
		notify,
		clusterId: context.clusterId,
		resourceType,
		resource: {
			metadata: {
				name: resource.metadata.name,
				namespace: resource.metadata.namespace,
				uid: resource.metadata.uid || 'unknown'
			},
			status: resource.status
		},
		timestamp: new Date().toISOString()
	});
}

function buildResourceKey(resourceType: FluxResourceType, resource: FluxResource): string {
	return `${resourceType}/${resource.metadata.namespace}/${resource.metadata.name}`;
}

function buildResourceState(resource: FluxResource): string {
	return JSON.stringify({
		resourceVersion: resource.metadata?.resourceVersion,
		generation: resource.metadata?.generation,
		observedGeneration: resource.status?.observedGeneration,
		spec: resource.spec
	});
}

function buildNotificationState(resource: FluxResource): string {
	const readyCondition = getReadyCondition(resource);

	return JSON.stringify({
		// A resource that was deleted and created again can look the same in everything below.
		uid: resource.metadata?.uid,
		revision: getResourceRevision(resource),
		readyStatus: readyCondition?.status,
		readyReason: readyCondition?.reason,
		messagePreview: readyCondition?.message?.substring(0, 100) || '',
		// Changes once a controller has processed an edited spec.
		observedGeneration: resource.status?.observedGeneration
	});
}

function getReadyCondition(
	resource: FluxResource
): Pick<K8sCondition, 'type' | 'status' | 'reason' | 'message'> | undefined {
	const readyCondition = resource.status?.conditions?.find(
		(condition) => condition.type === 'Ready'
	);
	if (!readyCondition) return undefined;

	return {
		type: readyCondition.type,
		status: readyCondition.status,
		reason: readyCondition.reason,
		message: readyCondition.message
	};
}

function isResourceSettled(context: ClusterContext, key: string, now: number): boolean {
	return context.resourceFirstSeen.has(key)
		? now - context.resourceFirstSeen.get(key)! > SETTLING_PERIOD_MS
		: true;
}

function shouldNotifyModified(
	previousNotificationState: string | undefined,
	notificationState: string
): {
	shouldNotify: boolean;
	specChanged: boolean;
	wasReconciling: boolean;
	isTransientState: boolean;
} {
	const prevState = previousNotificationState ? JSON.parse(previousNotificationState) : {};
	const currState = JSON.parse(notificationState);

	const revisionChanged = prevState.revision !== currState.revision;
	const becameFailed = currState.readyStatus === 'False';
	const becameHealthy = prevState.readyStatus === 'False' && currState.readyStatus === 'True';
	const isTransientState = !currState.readyStatus || currState.readyStatus === 'Unknown';

	return {
		shouldNotify: revisionChanged || becameFailed || becameHealthy,
		specChanged:
			prevState.observedGeneration !== currState.observedGeneration ||
			prevState.uid !== currState.uid,
		wasReconciling: prevState.readyStatus === 'Unknown',
		isTransientState
	};
}

function broadcastDeletedResource(context: ClusterContext, key: string) {
	const [type, namespace, name] = key.split('/');

	resourceUpdatesTotal.labels(context.clusterId, type, 'deleted').inc();
	broadcast(context, {
		type: 'DELETED',
		clusterId: context.clusterId,
		resourceType: type,
		resource: {
			metadata: {
				name: name,
				namespace: namespace,
				uid: 'unknown'
			}
		},
		timestamp: new Date().toISOString()
	});

	cleanupResourceState(context, key);
}

function cleanupResourceState(context: ClusterContext, key: string) {
	const [type, namespace, name] = key.split('/');

	fluxResourceStatusGauge.remove(context.clusterId, type, namespace, name, 'Ready');
	context.lastStates.delete(key);
	context.lastNotificationStates.delete(key);
	context.resourceFirstSeen.delete(key);
}

function getResourceRevision(resource: FluxResource): string {
	return (
		resource.status?.lastAppliedRevision ||
		resource.status?.artifact?.revision ||
		resource.status?.lastAttemptedRevision ||
		''
	);
}
