import type {
	ManagedObjectCondition,
	ManagedObjectHealth,
	ManagedObjectReplicas
} from '#lib/types/managed-objects.js';

/** A live object as plain JSON. */
export interface LiveObject {
	apiVersion?: string;
	kind?: string;
	metadata?: {
		name?: string;
		namespace?: string;
		uid?: string;
		generation?: number;
		creationTimestamp?: string;
		deletionTimestamp?: string;
		labels?: Record<string, string>;
		ownerReferences?: Array<{ uid?: string; kind?: string; name?: string }>;
	};
	spec?: Record<string, unknown>;
	status?: Record<string, unknown>;
}

export interface HealthResult {
	health: ManagedObjectHealth;
	message?: string;
	replicas?: ManagedObjectReplicas;
}

const POD_FAILURE_REASONS = new Set([
	'CrashLoopBackOff',
	'ImagePullBackOff',
	'ErrImagePull',
	'InvalidImageName',
	'CreateContainerConfigError',
	'CreateContainerError',
	'RunContainerError'
]);

function num(value: unknown): number {
	return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export function getConditions(object: LiveObject): ManagedObjectCondition[] {
	const raw = object.status?.conditions;
	if (!Array.isArray(raw)) return [];
	const conditions: ManagedObjectCondition[] = [];
	for (const item of raw) {
		if (typeof item !== 'object' || item === null) continue;
		const { type, status, reason, message } = item as Record<string, unknown>;
		if (typeof type !== 'string' || typeof status !== 'string') continue;
		conditions.push({
			type,
			status,
			...(typeof reason === 'string' && reason ? { reason } : {}),
			...(typeof message === 'string' && message ? { message } : {})
		});
	}
	return conditions;
}

function findCondition(object: LiveObject, type: string): ManagedObjectCondition | undefined {
	return getConditions(object).find((condition) => condition.type === type);
}

/** The controller has not seen the latest spec yet. */
function isStaleGeneration(object: LiveObject): boolean {
	const generation = object.metadata?.generation;
	const observed = object.status?.observedGeneration;
	return typeof generation === 'number' && typeof observed === 'number' && observed < generation;
}

function rollout(
	replicas: ManagedObjectReplicas,
	noun: string
): Pick<HealthResult, 'health' | 'message'> {
	const { desired, ready, updated } = replicas;
	if (updated !== undefined && updated < desired) {
		return { health: 'progressing', message: `${updated} of ${desired} ${noun} updated` };
	}
	if (ready < desired) {
		return { health: 'progressing', message: `${ready} of ${desired} ${noun} ready` };
	}
	return { health: 'healthy' };
}

function deploymentHealth(object: LiveObject): HealthResult {
	const spec = object.spec ?? {};
	const status = object.status ?? {};
	const replicas: ManagedObjectReplicas = {
		desired: spec.replicas === undefined ? 1 : num(spec.replicas),
		ready: num(status.readyReplicas),
		updated: num(status.updatedReplicas),
		available: num(status.availableReplicas)
	};
	if (spec.paused === true) return { health: 'suspended', message: 'Rollout paused', replicas };
	// A deadline condition left over from the previous generation must not win (kstatus order).
	if (isStaleGeneration(object)) {
		return { health: 'progressing', message: 'Waiting for the rollout to start', replicas };
	}
	const progressing = findCondition(object, 'Progressing');
	if (progressing?.status === 'False' && progressing.reason === 'ProgressDeadlineExceeded') {
		return {
			health: 'failed',
			message: progressing.message ?? 'Progress deadline exceeded',
			replicas
		};
	}
	const total = num(status.replicas);
	if (total > replicas.desired) {
		return {
			health: 'progressing',
			message: `${total - replicas.desired} old replicas pending termination`,
			replicas
		};
	}
	const result = rollout(replicas, 'replicas');
	if (result.health === 'healthy' && num(status.availableReplicas) < replicas.desired) {
		const available = num(status.availableReplicas);
		return {
			health: 'progressing',
			message: `${available} of ${replicas.desired} replicas available`,
			replicas
		};
	}
	return { ...result, replicas };
}

function statefulSetHealth(object: LiveObject): HealthResult {
	const spec = object.spec ?? {};
	const status = object.status ?? {};
	const replicas: ManagedObjectReplicas = {
		desired: spec.replicas === undefined ? 1 : num(spec.replicas),
		ready: num(status.readyReplicas),
		updated: num(status.updatedReplicas)
	};
	if (isStaleGeneration(object)) {
		return { health: 'progressing', message: 'Waiting for the rollout to start', replicas };
	}
	const strategy = spec.updateStrategy as
		| { type?: string; rollingUpdate?: { partition?: number } }
		| undefined;
	// OnDelete sets never report updated replicas until pods are deleted by hand.
	if (strategy?.type === 'OnDelete')
		return { ...rollout({ ...replicas, updated: undefined }, 'replicas'), replicas };
	// With a partition, only the ordinals at or above it are updated.
	const partition = num(strategy?.rollingUpdate?.partition);
	if (partition > 0) {
		const target = Math.max(replicas.desired - partition, 0);
		const updated = replicas.updated ?? 0;
		if (updated < target) {
			return {
				health: 'progressing',
				message: `${updated} of ${target} partitioned replicas updated`,
				replicas
			};
		}
		return { ...rollout({ ...replicas, updated: undefined }, 'replicas'), replicas };
	}
	return { ...rollout(replicas, 'replicas'), replicas };
}

function daemonSetHealth(object: LiveObject): HealthResult {
	const status = object.status ?? {};
	const replicas: ManagedObjectReplicas = {
		desired: num(status.desiredNumberScheduled),
		ready: num(status.numberReady),
		updated: num(status.updatedNumberScheduled),
		available: num(status.numberAvailable)
	};
	if (isStaleGeneration(object)) {
		return { health: 'progressing', message: 'Waiting for the rollout to start', replicas };
	}
	const result = rollout(replicas, 'pods');
	if (result.health === 'healthy' && (replicas.available ?? 0) < replicas.desired) {
		return {
			health: 'progressing',
			message: `${replicas.available ?? 0} of ${replicas.desired} pods available`,
			replicas
		};
	}
	return { ...result, replicas };
}

function replicaSetHealth(object: LiveObject): HealthResult {
	const spec = object.spec ?? {};
	const status = object.status ?? {};
	const replicas: ManagedObjectReplicas = {
		desired: spec.replicas === undefined ? 1 : num(spec.replicas),
		ready: num(status.readyReplicas),
		available: num(status.availableReplicas)
	};
	const failure = findCondition(object, 'ReplicaFailure');
	if (failure?.status === 'True') {
		return { health: 'failed', message: failure.message ?? failure.reason, replicas };
	}
	return { ...rollout(replicas, 'replicas'), replicas };
}

interface ContainerStatus {
	name?: string;
	restartCount?: number;
	state?: { waiting?: { reason?: string; message?: string }; terminated?: { reason?: string } };
}

export function podContainerStatuses(object: LiveObject): ContainerStatus[] {
	const status = object.status ?? {};
	return [
		...((status.initContainerStatuses as ContainerStatus[] | undefined) ?? []),
		...((status.containerStatuses as ContainerStatus[] | undefined) ?? [])
	];
}

function podHealth(object: LiveObject): HealthResult {
	const phase = object.status?.phase;
	if (phase === 'Succeeded') return { health: 'healthy', message: 'Completed' };
	if (phase === 'Failed') {
		const reason = object.status?.reason;
		return { health: 'failed', message: typeof reason === 'string' ? reason : 'Pod failed' };
	}
	for (const container of podContainerStatuses(object)) {
		const waiting = container.state?.waiting;
		if (waiting?.reason && POD_FAILURE_REASONS.has(waiting.reason)) {
			return {
				health: 'failed',
				message: `${container.name ?? 'container'}: ${waiting.reason}`
			};
		}
	}
	if (object.metadata?.deletionTimestamp) return { health: 'progressing', message: 'Terminating' };
	if (phase === 'Running' && findCondition(object, 'Ready')?.status === 'True') {
		return { health: 'healthy' };
	}
	const unschedulable = findCondition(object, 'PodScheduled');
	if (unschedulable?.status === 'False' && unschedulable.reason === 'Unschedulable') {
		return { health: 'progressing', message: unschedulable.message ?? 'Unschedulable' };
	}
	return { health: 'progressing', message: typeof phase === 'string' ? phase : 'Pending' };
}

function jobHealth(object: LiveObject): HealthResult {
	if (findCondition(object, 'Complete')?.status === 'True') return { health: 'healthy' };
	const failed = findCondition(object, 'Failed');
	if (failed?.status === 'True') {
		return { health: 'failed', message: failed.message ?? failed.reason ?? 'Job failed' };
	}
	if (object.spec?.suspend === true) return { health: 'suspended', message: 'Job suspended' };
	return { health: 'progressing', message: 'Running' };
}

function persistentVolumeClaimHealth(object: LiveObject): HealthResult {
	const phase = object.status?.phase;
	if (phase === 'Bound') return { health: 'healthy' };
	if (phase === 'Lost') return { health: 'failed', message: 'Volume lost' };
	return { health: 'progressing', message: typeof phase === 'string' ? phase : 'Pending' };
}

function serviceHealth(object: LiveObject): HealthResult {
	if (object.spec?.type !== 'LoadBalancer') return { health: 'healthy' };
	const ingress = (object.status?.loadBalancer as { ingress?: unknown[] } | undefined)?.ingress;
	return Array.isArray(ingress) && ingress.length > 0
		? { health: 'healthy' }
		: { health: 'progressing', message: 'Waiting for a load balancer address' };
}

/** kstatus-style rules for objects that only report conditions (Flux objects, most CRDs). */
function conditionHealth(object: LiveObject): HealthResult {
	if (object.spec?.suspend === true) return { health: 'suspended' };
	const conditions = getConditions(object);
	if (conditions.length === 0) return { health: 'healthy' };

	const stalled = conditions.find((condition) => condition.type === 'Stalled');
	if (stalled?.status === 'True') {
		return { health: 'failed', message: stalled.message ?? stalled.reason };
	}
	if (isStaleGeneration(object)) return { health: 'progressing' };
	const reconciling = conditions.find((condition) => condition.type === 'Reconciling');
	if (reconciling?.status === 'True') {
		return { health: 'progressing', message: reconciling.message ?? reconciling.reason };
	}
	const ready = conditions.find((condition) => condition.type === 'Ready');
	if (ready?.status === 'False')
		return { health: 'failed', message: ready.message ?? ready.reason };
	if (ready?.status === 'Unknown') {
		return { health: 'progressing', message: ready.message ?? ready.reason };
	}
	return { health: 'healthy' };
}

/**
 * Health of a live object, following the rules Flux health checks use (kstatus) for the
 * built-in workload kinds. Objects with no status, such as ConfigMaps, are healthy once they exist.
 */
export function getObjectHealth(object: LiveObject, group: string, kind: string): HealthResult {
	if (object.metadata?.deletionTimestamp && kind !== 'Pod') {
		return { health: 'progressing', message: 'Being deleted' };
	}
	if (group === 'apps') {
		if (kind === 'Deployment') return deploymentHealth(object);
		if (kind === 'StatefulSet') return statefulSetHealth(object);
		if (kind === 'DaemonSet') return daemonSetHealth(object);
		if (kind === 'ReplicaSet') return replicaSetHealth(object);
	}
	if (group === '') {
		if (kind === 'Pod') return podHealth(object);
		if (kind === 'PersistentVolumeClaim') return persistentVolumeClaimHealth(object);
		if (kind === 'Service') return serviceHealth(object);
	}
	if (group === 'batch' && kind === 'Job') return jobHealth(object);
	return conditionHealth(object);
}
