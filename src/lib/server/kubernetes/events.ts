import { getCoreV1Api, handleK8sError, OPERATION_TIMEOUTS } from './client';
import type { K8sEvent } from '#lib/types/events.js';
import { requestTimeout } from './timeouts.js';
import { compareEventsByRecentTimestamp, isFluxEvent, mapKubernetesEvent } from './event-utils.js';

export type { K8sEvent };

/**
 * Fetch events related to a specific Kubernetes resource
 */
export async function getResourceEvents(
	namespace: string,
	resourceName: string,
	resourceKind: string,
	context?: string
): Promise<K8sEvent[]> {
	const coreApi = await getCoreV1Api(context, undefined, OPERATION_TIMEOUTS.get);

	try {
		// Fetch events from the namespace, filtered by involved object name
		const response = await coreApi.listNamespacedEvent({
			namespace,
			fieldSelector: `involvedObject.name=${resourceName},involvedObject.kind=${resourceKind}`
		});

		const events: K8sEvent[] = (response.items || [])
			.map((event) => mapKubernetesEvent(event))
			.sort(compareEventsByRecentTimestamp);

		return events;
	} catch (error) {
		throw handleK8sError(error, `fetch events for ${resourceName}`);
	}
}

const EVENTS_PAGE_SIZE = 500;
/** For all pages together. */
const EVENTS_TIME_LIMIT_MS = 20_000;

/**
 * The kinds that most events are about. Flux controllers report nothing about them. Kubernetes has
 * no "or" for selectors, so leaving these out is how to get all Flux events with a single list.
 */
const FIELD_SELECTOR = [
	'Pod',
	'Node',
	'ReplicaSet',
	'Deployment',
	'StatefulSet',
	'DaemonSet',
	'Job',
	'CronJob',
	'HorizontalPodAutoscaler',
	'PersistentVolumeClaim',
	'Service',
	'Ingress'
]
	.map((kind) => `involvedObject.kind!=${kind}`)
	.join(',');

export interface RecentEvents {
	events: K8sEvent[];
	/** True when not all events could be read, so newer ones can be missing. */
	incomplete: boolean;
}

/**
 * Fetch the newest events from the cluster related to FluxCD. Kubernetes lists events by name, not
 * by time, so this has to read all pages.
 */
export async function getAllRecentEvents(limit = 10, context?: string): Promise<RecentEvents> {
	const coreApi = await getCoreV1Api(context, undefined, OPERATION_TIMEOUTS.list);
	const deadline = Date.now() + EVENTS_TIME_LIMIT_MS;
	let events: K8sEvent[] = [];
	let _continue: string | undefined;

	try {
		do {
			const page = await coreApi.listEventForAllNamespaces(
				{ fieldSelector: FIELD_SELECTOR, limit: EVENTS_PAGE_SIZE, _continue },
				requestTimeout(Math.max(0, deadline - Date.now()))
			);
			const fluxEvents = (page.items || [])
				.filter(isFluxEvent)
				.map((event) => mapKubernetesEvent(event, true));
			events = [...events, ...fluxEvents].sort(compareEventsByRecentTimestamp).slice(0, limit);
			_continue = page.metadata?._continue;
		} while (_continue && Date.now() < deadline);

		return { events, incomplete: Boolean(_continue) };
	} catch (error) {
		const failure = handleK8sError(error, 'fetch all recent events');
		// A later page can time out or expire. The events of the pages before it still count.
		if (_continue) return { events, incomplete: true };
		throw failure;
	}
}
