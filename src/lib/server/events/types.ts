import type { FluxResourceType } from '../kubernetes/flux/resources.js';

export function normalizeError(value: unknown): Error | { message: string; value: unknown } {
	if (value instanceof Error) return value;
	if (typeof value === 'string') return new Error(value);
	return { message: 'Non-Error rejection', value };
}

export interface SSEEvent {
	type: 'CONNECTED' | 'SYNCED' | 'ADDED' | 'MODIFIED' | 'DELETED' | 'HEARTBEAT' | 'SHUTDOWN';
	clusterId?: string;
	resourceType?: string;
	resource?: unknown;
	notify?: boolean;
	message?: string;
	timestamp: string;
	serverSessionId?: string;
	reason?: string;
}

/**
 * Tells a client that changes to this type are reported from now on. What it loaded before may miss
 * a change that nobody reported.
 */
export function createSyncedEvent(clusterId: string, resourceType: FluxResourceType): SSEEvent {
	return { type: 'SYNCED', clusterId, resourceType, timestamp: new Date().toISOString() };
}

export type Subscriber = (event: SSEEvent) => void;

export interface ClusterContext {
	clusterId: string;
	subscribers: Set<Subscriber>;
	isActive: boolean;
	/**
	 * Ends the running poll when the worker stops, so that a request without an answer does not go
	 * on. Each poll gets a new one, because older Node versions keep a record of every request in it.
	 */
	stop: AbortController;
	pollTimeout: NodeJS.Timeout | null;
	heartbeatInterval: NodeJS.Timeout | null;
	inflightPollPromise: Promise<void> | null;
	lastStates: Map<string, string>;
	lastNotificationStates: Map<string, string>;
	resourceFirstSeen: Map<string, number>;
	pollCooldowns: Map<FluxResourceType, number>;
	/** Types with a completed first poll: only what appears after it counts as created. */
	baselinedTypes: Set<FluxResourceType>;
}
