import { logger } from '../logger.js';
import { IN_CLUSTER_ID, normalizeClusterId } from '#lib/clusters/identity.js';
import { HEARTBEAT_INTERVAL_MS } from '../config/constants.js';
import { activeWorkers, SERVER_SESSION_ID } from './state.js';
import { activeWorkersGauge, fluxResourceStatusGauge, sseSubscribersGauge } from '../metrics.js';
import { poll } from './poller.js';
import { broadcast } from './dispatcher.js';
import {
	createSyncedEvent,
	normalizeError,
	type ClusterContext,
	type Subscriber
} from './types.js';

/**
 * Subscribe to events for a specific cluster
 * @param clusterId - The cluster to watch
 * @param subscriber - Callback for events
 */
export function subscribe(subscriber: Subscriber, clusterId: string = IN_CLUSTER_ID): () => void {
	const canonicalClusterId = normalizeClusterId(clusterId);

	let context = activeWorkers.get(canonicalClusterId);

	if (!context) {
		context = {
			clusterId: canonicalClusterId,
			subscribers: new Set(),
			isActive: false,
			stop: new AbortController(),
			pollTimeout: null,
			heartbeatInterval: null,
			inflightPollPromise: null,
			lastStates: new Map(),
			lastNotificationStates: new Map(),
			resourceFirstSeen: new Map(),
			pollCooldowns: new Map(),
			baselinedTypes: new Set()
		};
		activeWorkers.set(canonicalClusterId, context);
	}

	context.subscribers.add(subscriber);
	sseSubscribersGauge.labels(canonicalClusterId).set(context.subscribers.size);

	// Initial connection message
	try {
		subscriber({
			type: 'CONNECTED',
			clusterId: canonicalClusterId,
			serverSessionId: SERVER_SESSION_ID,
			message: `Connected to event stream for cluster: ${canonicalClusterId}`,
			timestamp: new Date().toISOString()
		});
		for (const resourceType of context.baselinedTypes) {
			subscriber(createSyncedEvent(canonicalClusterId, resourceType));
		}
	} catch (err) {
		context.subscribers.delete(subscriber);
		sseSubscribersGauge.labels(canonicalClusterId).set(context.subscribers.size);
		if (context.subscribers.size === 0 && !context.isActive) {
			activeWorkers.delete(canonicalClusterId);
		}
		logger.error(
			{ clusterId: canonicalClusterId, err: normalizeError(err) },
			'[EventBus] Error sending initial CONNECTED event'
		);
		return () => {};
	}

	if (!context.isActive) {
		startWorker(context);
	}

	return () => {
		const ctx = activeWorkers.get(canonicalClusterId);
		if (!ctx) return;

		ctx.subscribers.delete(subscriber);
		sseSubscribersGauge.labels(canonicalClusterId).set(ctx.subscribers.size);

		if (ctx.subscribers.size === 0) {
			stopWorker(ctx, 'no active subscribers');
			activeWorkers.delete(canonicalClusterId);
		}
	};
}

function startWorker(context: ClusterContext) {
	if (context.isActive) return;
	context.isActive = true;
	activeWorkersGauge.set(activeWorkers.size);
	logger.info({ clusterId: context.clusterId }, '[EventBus] Starting consolidated polling worker');

	poll(context);

	context.heartbeatInterval = setInterval(() => {
		broadcast(context, {
			type: 'HEARTBEAT',
			clusterId: context.clusterId,
			timestamp: new Date().toISOString()
		});
	}, HEARTBEAT_INTERVAL_MS);
}

function stopWorker(context: ClusterContext, reason: string = 'no active subscribers') {
	if (!context.isActive) return;
	context.isActive = false;
	context.stop.abort();
	activeWorkersGauge.set(Array.from(activeWorkers.values()).filter((w) => w.isActive).length);
	if (context.pollTimeout) {
		clearTimeout(context.pollTimeout);
		context.pollTimeout = null;
	}
	if (context.heartbeatInterval) {
		clearInterval(context.heartbeatInterval);
		context.heartbeatInterval = null;
	}
	for (const key of [...context.lastStates.keys(), ...context.resourceFirstSeen.keys()]) {
		const [type, namespace, name] = key.split('/');
		fluxResourceStatusGauge.remove(context.clusterId, type, namespace, name, 'Ready');
	}
	context.lastStates.clear();
	context.lastNotificationStates.clear();
	context.resourceFirstSeen.clear();
	context.pollCooldowns.clear();
	context.baselinedTypes.clear();
	logger.info(
		{ clusterId: context.clusterId, reason },
		'[EventBus] Stopping consolidated polling worker'
	);
}
