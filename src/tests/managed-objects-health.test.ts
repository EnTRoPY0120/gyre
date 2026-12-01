import { describe, expect, test } from 'vitest';
import {
	getObjectHealth,
	type LiveObject
} from '../lib/server/kubernetes/managed-objects/health.js';

function deployment(overrides: { spec?: object; status?: object; generation?: number } = {}) {
	return {
		metadata: { name: 'web', generation: overrides.generation ?? 2 },
		spec: { replicas: 3, ...overrides.spec },
		status: {
			observedGeneration: 2,
			replicas: 3,
			readyReplicas: 3,
			updatedReplicas: 3,
			availableReplicas: 3,
			...overrides.status
		}
	} satisfies LiveObject;
}

describe('Deployment health', () => {
	test('healthy when every replica is updated, ready and available', () => {
		expect(getObjectHealth(deployment(), 'apps', 'Deployment')).toEqual({
			health: 'healthy',
			replicas: { desired: 3, ready: 3, updated: 3, available: 3 }
		});
	});

	test('progressing while the controller has not observed the new generation', () => {
		expect(getObjectHealth(deployment({ generation: 3 }), 'apps', 'Deployment')).toMatchObject({
			health: 'progressing',
			message: 'Waiting for the rollout to start'
		});
	});

	test('progressing while replicas are rolling out', () => {
		expect(
			getObjectHealth(deployment({ status: { updatedReplicas: 1 } }), 'apps', 'Deployment')
		).toMatchObject({ health: 'progressing', message: '1 of 3 replicas updated' });
		expect(
			getObjectHealth(deployment({ status: { readyReplicas: 2 } }), 'apps', 'Deployment')
		).toMatchObject({ health: 'progressing', message: '2 of 3 replicas ready' });
		expect(
			getObjectHealth(deployment({ status: { availableReplicas: 2 } }), 'apps', 'Deployment')
		).toMatchObject({ health: 'progressing', message: '2 of 3 replicas available' });
	});

	test('failed when the progress deadline is exceeded', () => {
		const live = deployment({
			status: {
				readyReplicas: 1,
				conditions: [
					{
						type: 'Progressing',
						status: 'False',
						reason: 'ProgressDeadlineExceeded',
						message: 'ReplicaSet "web-1" has timed out progressing.'
					}
				]
			}
		});
		expect(getObjectHealth(live, 'apps', 'Deployment')).toMatchObject({
			health: 'failed',
			message: 'ReplicaSet "web-1" has timed out progressing.'
		});
	});

	test('suspended when the rollout is paused, and replicas default to 1', () => {
		expect(
			getObjectHealth(deployment({ spec: { paused: true } }), 'apps', 'Deployment')
		).toMatchObject({ health: 'suspended' });
		const noReplicas = deployment({
			status: { replicas: 1, readyReplicas: 1, updatedReplicas: 1, availableReplicas: 1 }
		});
		delete (noReplicas.spec as { replicas?: number }).replicas;
		expect(getObjectHealth(noReplicas, 'apps', 'Deployment').health).toBe('healthy');
	});

	test('a Deployment scaled to zero is healthy', () => {
		expect(
			getObjectHealth(
				deployment({
					spec: { replicas: 0 },
					status: { replicas: 0, readyReplicas: 0, updatedReplicas: 0, availableReplicas: 0 }
				}),
				'apps',
				'Deployment'
			).health
		).toBe('healthy');
	});
});

describe('Deployment rollout edge cases (kstatus parity)', () => {
	test('old replicas still terminating keep the rollout progressing', () => {
		expect(
			getObjectHealth(deployment({ status: { replicas: 4 } }), 'apps', 'Deployment')
		).toMatchObject({ health: 'progressing', message: '1 old replicas pending termination' });
	});

	test('a deadline condition from the previous generation does not mark a new spec failed', () => {
		const live = deployment({
			generation: 3,
			status: {
				conditions: [{ type: 'Progressing', status: 'False', reason: 'ProgressDeadlineExceeded' }]
			}
		});
		expect(getObjectHealth(live, 'apps', 'Deployment').health).toBe('progressing');
	});
});

describe('StatefulSet, DaemonSet and ReplicaSet health', () => {
	test('StatefulSet waits for ready and updated replicas', () => {
		const live = {
			metadata: { generation: 1 },
			spec: { replicas: 2 },
			status: { observedGeneration: 1, readyReplicas: 1, updatedReplicas: 2 }
		};
		expect(getObjectHealth(live, 'apps', 'StatefulSet')).toMatchObject({
			health: 'progressing',
			message: '1 of 2 replicas ready'
		});
		live.status.readyReplicas = 2;
		expect(getObjectHealth(live, 'apps', 'StatefulSet').health).toBe('healthy');
	});

	test('StatefulSet with OnDelete ignores updated replicas', () => {
		const live = {
			spec: { replicas: 2, updateStrategy: { type: 'OnDelete' } },
			status: { readyReplicas: 2, updatedReplicas: 0 }
		};
		expect(getObjectHealth(live, 'apps', 'StatefulSet').health).toBe('healthy');
	});

	test('a partitioned StatefulSet only waits for the ordinals above the partition', () => {
		const live = {
			spec: {
				replicas: 3,
				updateStrategy: { type: 'RollingUpdate', rollingUpdate: { partition: 2 } }
			},
			status: { readyReplicas: 3, updatedReplicas: 0 }
		};
		expect(getObjectHealth(live, 'apps', 'StatefulSet')).toMatchObject({
			health: 'progressing',
			message: '0 of 1 partitioned replicas updated'
		});
		live.status.updatedReplicas = 1;
		expect(getObjectHealth(live, 'apps', 'StatefulSet').health).toBe('healthy');
		live.status.readyReplicas = 2;
		expect(getObjectHealth(live, 'apps', 'StatefulSet').health).toBe('progressing');
	});

	test('DaemonSet waits for pods to become available (minReadySeconds)', () => {
		const live = {
			status: {
				desiredNumberScheduled: 3,
				numberReady: 3,
				updatedNumberScheduled: 3,
				numberAvailable: 1
			}
		};
		expect(getObjectHealth(live, 'apps', 'DaemonSet')).toMatchObject({
			health: 'progressing',
			message: '1 of 3 pods available'
		});
	});

	test('DaemonSet compares against the scheduled pod count', () => {
		const live = {
			status: {
				desiredNumberScheduled: 3,
				numberReady: 3,
				updatedNumberScheduled: 2,
				numberAvailable: 3
			}
		};
		expect(getObjectHealth(live, 'apps', 'DaemonSet')).toMatchObject({
			health: 'progressing',
			message: '2 of 3 pods updated'
		});
		live.status.updatedNumberScheduled = 3;
		expect(getObjectHealth(live, 'apps', 'DaemonSet').health).toBe('healthy');
	});

	test('ReplicaSet reports a ReplicaFailure condition', () => {
		const live = {
			spec: { replicas: 1 },
			status: {
				readyReplicas: 0,
				conditions: [{ type: 'ReplicaFailure', status: 'True', message: 'exceeded quota' }]
			}
		};
		expect(getObjectHealth(live, 'apps', 'ReplicaSet')).toMatchObject({
			health: 'failed',
			message: 'exceeded quota'
		});
	});
});

describe('Pod health', () => {
	test('running and ready is healthy; succeeded is healthy', () => {
		expect(
			getObjectHealth(
				{ status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] } },
				'',
				'Pod'
			).health
		).toBe('healthy');
		expect(getObjectHealth({ status: { phase: 'Succeeded' } }, '', 'Pod')).toEqual({
			health: 'healthy',
			message: 'Completed'
		});
	});

	test('failed for a crash loop or image pull error, even while Running', () => {
		const live = {
			status: {
				phase: 'Running',
				containerStatuses: [
					{ name: 'app', restartCount: 4, state: { waiting: { reason: 'CrashLoopBackOff' } } }
				]
			}
		};
		expect(getObjectHealth(live, '', 'Pod')).toEqual({
			health: 'failed',
			message: 'app: CrashLoopBackOff'
		});
		expect(
			getObjectHealth(
				{
					status: {
						phase: 'Pending',
						initContainerStatuses: [
							{ name: 'init', state: { waiting: { reason: 'ImagePullBackOff' } } }
						]
					}
				},
				'',
				'Pod'
			)
		).toEqual({ health: 'failed', message: 'init: ImagePullBackOff' });
	});

	test('pending, unschedulable and not-ready pods are progressing', () => {
		expect(getObjectHealth({ status: { phase: 'Pending' } }, '', 'Pod')).toEqual({
			health: 'progressing',
			message: 'Pending'
		});
		expect(
			getObjectHealth(
				{
					status: {
						phase: 'Pending',
						conditions: [
							{
								type: 'PodScheduled',
								status: 'False',
								reason: 'Unschedulable',
								message: '0/1 nodes are available'
							}
						]
					}
				},
				'',
				'Pod'
			)
		).toEqual({ health: 'progressing', message: '0/1 nodes are available' });
		expect(
			getObjectHealth(
				{ status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'False' }] } },
				'',
				'Pod'
			).health
		).toBe('progressing');
	});

	test('a failed pod reports its reason', () => {
		expect(getObjectHealth({ status: { phase: 'Failed', reason: 'Evicted' } }, '', 'Pod')).toEqual({
			health: 'failed',
			message: 'Evicted'
		});
	});
});

describe('other built-in kinds', () => {
	test('Job', () => {
		expect(
			getObjectHealth(
				{ status: { conditions: [{ type: 'Complete', status: 'True' }] } },
				'batch',
				'Job'
			).health
		).toBe('healthy');
		expect(
			getObjectHealth(
				{
					status: {
						conditions: [{ type: 'Failed', status: 'True', reason: 'BackoffLimitExceeded' }]
					}
				},
				'batch',
				'Job'
			)
		).toEqual({ health: 'failed', message: 'BackoffLimitExceeded' });
		expect(getObjectHealth({ spec: { suspend: true } }, 'batch', 'Job').health).toBe('suspended');
		expect(getObjectHealth({ status: {} }, 'batch', 'Job').health).toBe('progressing');
	});

	test('PersistentVolumeClaim', () => {
		expect(
			getObjectHealth({ status: { phase: 'Bound' } }, '', 'PersistentVolumeClaim').health
		).toBe('healthy');
		expect(
			getObjectHealth({ status: { phase: 'Pending' } }, '', 'PersistentVolumeClaim').health
		).toBe('progressing');
		expect(getObjectHealth({ status: { phase: 'Lost' } }, '', 'PersistentVolumeClaim').health).toBe(
			'failed'
		);
	});

	test('LoadBalancer Services wait for an address; other Services are healthy', () => {
		expect(getObjectHealth({ spec: { type: 'ClusterIP' } }, '', 'Service').health).toBe('healthy');
		expect(
			getObjectHealth({ spec: { type: 'LoadBalancer' }, status: {} }, '', 'Service').health
		).toBe('progressing');
		expect(
			getObjectHealth(
				{
					spec: { type: 'LoadBalancer' },
					status: { loadBalancer: { ingress: [{ ip: '10.0.0.1' }] } }
				},
				'',
				'Service'
			).health
		).toBe('healthy');
	});

	test('objects without status exist and are healthy', () => {
		expect(getObjectHealth({ metadata: { name: 'cm' } }, '', 'ConfigMap')).toEqual({
			health: 'healthy'
		});
	});

	test('objects being deleted are progressing', () => {
		expect(
			getObjectHealth({ metadata: { deletionTimestamp: '2026-01-01T00:00:00Z' } }, '', 'ConfigMap')
		).toEqual({ health: 'progressing', message: 'Being deleted' });
	});
});

describe('condition-based health (Flux objects and CRDs)', () => {
	const ready = (status: string, extra: object = {}) => ({
		metadata: { generation: 1 },
		status: { observedGeneration: 1, conditions: [{ type: 'Ready', status, ...extra }] }
	});

	test('Ready=True is healthy, Ready=False is failed, Ready=Unknown is progressing', () => {
		const group = 'kustomize.toolkit.fluxcd.io';
		expect(getObjectHealth(ready('True'), group, 'Kustomization').health).toBe('healthy');
		expect(
			getObjectHealth(ready('False', { message: 'build failed' }), group, 'Kustomization')
		).toEqual({ health: 'failed', message: 'build failed' });
		expect(getObjectHealth(ready('Unknown'), group, 'Kustomization').health).toBe('progressing');
	});

	test('Stalled wins over Ready; Reconciling and stale generations are progressing', () => {
		const stalled = ready('True');
		stalled.status.conditions.push({
			type: 'Stalled',
			status: 'True',
			message: 'invalid spec'
		} as never);
		expect(getObjectHealth(stalled, 'example.com', 'Widget')).toEqual({
			health: 'failed',
			message: 'invalid spec'
		});

		const reconciling = ready('Unknown');
		reconciling.status.conditions.push({ type: 'Reconciling', status: 'True' } as never);
		expect(getObjectHealth(reconciling, 'example.com', 'Widget').health).toBe('progressing');

		const stale = ready('True');
		stale.metadata.generation = 2;
		expect(getObjectHealth(stale, 'example.com', 'Widget').health).toBe('progressing');
	});

	test('a suspended Flux object is suspended', () => {
		expect(
			getObjectHealth(
				{ spec: { suspend: true }, ...ready('True') },
				'helm.toolkit.fluxcd.io',
				'HelmRelease'
			).health
		).toBe('suspended');
	});
});
