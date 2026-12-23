import { beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('$app/env', () => ({ dev: false }));
vi.mock('$app/env/public', () => ({ PUBLIC_LOG_LEVEL: undefined }));

const getFluxResource = vi.fn();
const read = vi.fn();
const list = vi.fn();

vi.mock('../lib/server/kubernetes/flux/crud.js', () => ({ getFluxResource }));
vi.mock('../lib/server/kubernetes/client-pool.js', () => ({
	getKubernetesObjectApi: vi.fn(async () => ({ read, list }))
}));

const { getManagedObjects, mapWithConcurrency, MAX_MANAGED_OBJECTS, MAX_CHILDREN } =
	await import('../lib/server/kubernetes/managed-objects/managed-objects.js');

function apiError(code: number, message = 'HTTP error'): Error {
	return Object.assign(new Error(message), { code });
}

function withInventory(...ids: string[]) {
	return { status: { inventory: { entries: ids.map((id) => ({ id, v: 'v1' })) } } };
}

const objects = new Map<string, unknown>();
function key(apiVersion: string, kind: string, namespace: string | undefined, name: string) {
	return `${apiVersion}|${kind}|${namespace ?? ''}|${name}`;
}

const params = {
	clusterId: 'in-cluster',
	resourceType: 'Kustomization' as const,
	namespace: 'flux-system',
	name: 'apps'
};

beforeEach(() => {
	vi.clearAllMocks();
	objects.clear();
	read.mockImplementation(
		async (spec: {
			apiVersion: string;
			kind: string;
			metadata: { name: string; namespace?: string };
		}) => {
			const found = objects.get(
				key(spec.apiVersion, spec.kind, spec.metadata.namespace, spec.metadata.name)
			);
			if (found instanceof Error) throw found;
			if (!found) throw apiError(404, 'not found');
			return found;
		}
	);
	list.mockResolvedValue({ items: [] });
});

describe('getManagedObjects', () => {
	test('reports a missing inventory without reading anything', async () => {
		getFluxResource.mockResolvedValue({ status: { conditions: [] } });
		const result = await getManagedObjects(params);
		expect(result).toMatchObject({
			resource: { kind: 'Kustomization', namespace: 'flux-system', name: 'apps' },
			inventoryAvailable: false,
			totalCount: 0,
			truncated: false,
			items: []
		});
		expect(read).not.toHaveBeenCalled();
	});

	test('never reads Secrets, and maps 404, 403 and unserved APIs per object', async () => {
		getFluxResource.mockResolvedValue(
			withInventory(
				'apps_db-password__Secret',
				'apps_settings__ConfigMap',
				'apps_gone__ConfigMap',
				'_admin_rbac.authorization.k8s.io_ClusterRole',
				'apps_widget_example.com_Widget'
			)
		);
		objects.set(key('v1', 'ConfigMap', 'apps', 'settings'), {
			metadata: {
				name: 'settings',
				creationTimestamp: new Date('2026-01-01T00:00:00Z'),
				labels: { app: 'web' }
			}
		});
		objects.set(
			key('rbac.authorization.k8s.io/v1', 'ClusterRole', undefined, 'admin'),
			apiError(403, 'forbidden: User "system:serviceaccount:gyre:gyre" cannot get resource')
		);
		objects.set(
			key('example.com/v1', 'Widget', 'apps', 'widget'),
			new Error('Unrecognized API version and kind: example.com/v1 Widget')
		);

		const { items, totalCount } = await getManagedObjects(params);
		expect(totalCount).toBe(5);
		expect(items.map((item) => [item.kind, item.name, item.health])).toEqual([
			['Secret', 'db-password', 'not-read'],
			['ConfigMap', 'settings', 'healthy'],
			['ConfigMap', 'gone', 'missing'],
			['ClusterRole', 'admin', 'no-access'],
			['Widget', 'widget', 'unknown']
		]);
		expect(items[1]).toMatchObject({
			id: 'apps_settings__ConfigMap',
			apiVersion: 'v1',
			createdAt: '2026-01-01T00:00:00.000Z',
			labels: { app: 'web' }
		});
		expect(items[3].message).not.toContain('serviceaccount');
		expect(items[4].message).toBe('This API is not served by the cluster');
		expect(read).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'Secret' }));
		// Cluster-scoped objects are read without a namespace.
		expect(read).toHaveBeenCalledWith(
			expect.objectContaining({ kind: 'ClusterRole', metadata: { name: 'admin' } })
		);
	});

	test('only lists the objects of another cluster', async () => {
		getFluxResource.mockResolvedValue({
			...withInventory('apps_settings__ConfigMap'),
			spec: { kubeConfig: { secretRef: { name: 'remote' } } }
		});
		const { items } = await getManagedObjects(params);
		expect(items).toMatchObject([{ kind: 'ConfigMap', name: 'settings', health: 'not-read' }]);
		expect(read).not.toHaveBeenCalled();
	});

	test('expands a Deployment into its active ReplicaSets and their Pods', async () => {
		getFluxResource.mockResolvedValue(withInventory('apps_web_apps_Deployment'));
		objects.set(key('apps/v1', 'Deployment', 'apps', 'web'), {
			metadata: { name: 'web', uid: 'dep-1', generation: 1 },
			spec: { replicas: 2, selector: { matchLabels: { app: 'web' } } },
			status: { observedGeneration: 1, readyReplicas: 1, updatedReplicas: 2, availableReplicas: 1 }
		});
		list.mockImplementation(
			async (apiVersion: string, kind: string, namespace: string, ...rest: unknown[]) => {
				expect(namespace).toBe('apps');
				expect(rest[4]).toBe('app=web');
				if (kind === 'ReplicaSet') {
					return {
						items: [
							{
								metadata: { name: 'web-new', uid: 'rs-new', ownerReferences: [{ uid: 'dep-1' }] },
								spec: { replicas: 2 },
								status: { replicas: 2, readyReplicas: 1 }
							},
							{
								metadata: { name: 'web-old', uid: 'rs-old', ownerReferences: [{ uid: 'dep-1' }] },
								spec: { replicas: 0 },
								status: { replicas: 0 }
							},
							{
								metadata: { name: 'other', uid: 'rs-other', ownerReferences: [{ uid: 'dep-2' }] },
								spec: { replicas: 1 },
								status: { replicas: 1 }
							}
						]
					};
				}
				return {
					items: [
						{
							metadata: { name: 'web-new-b', ownerReferences: [{ uid: 'rs-new' }] },
							spec: { nodeName: 'node-1' },
							status: {
								phase: 'Running',
								conditions: [{ type: 'Ready', status: 'False' }],
								containerStatuses: [
									{
										name: 'app',
										restartCount: 3,
										state: { waiting: { reason: 'CrashLoopBackOff' } }
									}
								]
							}
						},
						{
							metadata: { name: 'web-new-a', ownerReferences: [{ uid: 'rs-new' }] },
							status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] }
						},
						{ metadata: { name: 'stray', ownerReferences: [{ uid: 'rs-other' }] }, status: {} }
					]
				};
			}
		);

		const [deployment] = (await getManagedObjects(params)).items;
		expect(deployment).toMatchObject({
			kind: 'Deployment',
			health: 'progressing',
			replicas: { desired: 2, ready: 1 }
		});
		expect(deployment.children?.map((child) => child.name)).toEqual(['web-new']);
		const [replicaSet] = deployment.children ?? [];
		expect(replicaSet).toMatchObject({ kind: 'ReplicaSet', id: 'apps_web-new_apps_ReplicaSet' });
		expect(replicaSet.children?.map((pod) => [pod.name, pod.health])).toEqual([
			['web-new-a', 'healthy'],
			['web-new-b', 'failed']
		]);
		expect(replicaSet.children?.[1]).toMatchObject({
			kind: 'Pod',
			phase: 'Running',
			restarts: 3,
			nodeName: 'node-1',
			message: 'app: CrashLoopBackOff'
		});
	});

	test('StatefulSets own Pods directly; children are capped; list errors are reported', async () => {
		getFluxResource.mockResolvedValue(
			withInventory('apps_db_apps_StatefulSet', 'apps_agent_apps_DaemonSet')
		);
		objects.set(key('apps/v1', 'StatefulSet', 'apps', 'db'), {
			metadata: { name: 'db', uid: 'sts-1' },
			spec: { replicas: 60, selector: { matchLabels: { app: 'db' } } },
			status: { readyReplicas: 60, updatedReplicas: 60 }
		});
		objects.set(key('apps/v1', 'DaemonSet', 'apps', 'agent'), {
			metadata: { name: 'agent', uid: 'ds-1' },
			spec: { selector: { matchLabels: { app: 'agent' } } },
			status: {
				desiredNumberScheduled: 1,
				numberReady: 1,
				updatedNumberScheduled: 1,
				numberAvailable: 1
			}
		});
		list.mockImplementation(
			async (_apiVersion: string, kind: string, _ns: string, ...rest: unknown[]) => {
				expect(kind).toBe('Pod');
				if (rest[4] === 'app=agent') throw apiError(403, 'forbidden');
				return {
					items: Array.from({ length: 60 }, (_, index) => ({
						metadata: {
							name: `db-${String(index).padStart(2, '0')}`,
							ownerReferences: [{ uid: 'sts-1' }]
						},
						status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] }
					}))
				};
			}
		);

		const [statefulSet, daemonSet] = (await getManagedObjects(params)).items;
		expect(statefulSet.health).toBe('healthy');
		expect(statefulSet.children).toHaveLength(MAX_CHILDREN);
		expect(statefulSet.childrenTruncated).toBe(true);
		expect(daemonSet.health).toBe('healthy');
		expect(daemonSet.children).toBeUndefined();
		expect(daemonSet.childrenError).toBe("Gyre's Kubernetes identity may not read this kind");
	});

	test('pages through Pods and flags children when the listing stops early', async () => {
		getFluxResource.mockResolvedValue(
			withInventory('apps_db_apps_StatefulSet', 'apps_agent_apps_DaemonSet')
		);
		objects.set(key('apps/v1', 'StatefulSet', 'apps', 'db'), {
			metadata: { name: 'db', uid: 'sts-1' },
			spec: { replicas: 2, selector: { matchExpressions: [{ key: 'app', operator: 'Exists' }] } },
			status: { readyReplicas: 2, updatedReplicas: 2 }
		});
		objects.set(key('apps/v1', 'DaemonSet', 'apps', 'agent'), {
			metadata: { name: 'agent', uid: 'ds-1' },
			spec: { selector: { matchLabels: { app: 'agent' } } },
			status: {
				desiredNumberScheduled: 1,
				numberReady: 1,
				updatedNumberScheduled: 1,
				numberAvailable: 1
			}
		});
		const filler = (count: number, prefix: string) =>
			Array.from({ length: count }, (_, index) => ({
				metadata: { name: `${prefix}-${index}`, ownerReferences: [{ uid: 'someone-else' }] }
			}));
		list.mockImplementation(async (...args: unknown[]) => {
			const [labelSelector, , continueToken] = args.slice(7) as [
				string | undefined,
				unknown,
				string | undefined
			];
			if (labelSelector === 'app=agent') {
				// Never-ending pages: Gyre must stop and say the list is incomplete.
				return {
					items: filler(500, `other-${continueToken ?? 0}`),
					metadata: { continue: `${Number(continueToken ?? 0) + 1}` }
				};
			}
			// matchExpressions-only selector: the whole namespace is listed, the Pods are on page 2.
			expect(labelSelector).toBeUndefined();
			if (!continueToken) return { items: filler(500, 'p1'), metadata: { _continue: 'page-2' } };
			expect(continueToken).toBe('page-2');
			return {
				items: [
					{
						metadata: { name: 'db-0', ownerReferences: [{ uid: 'sts-1' }] },
						status: { phase: 'Running' }
					},
					{
						metadata: { name: 'db-1', ownerReferences: [{ uid: 'sts-1' }] },
						status: { phase: 'Running' }
					}
				],
				metadata: {}
			};
		});

		const [statefulSet, daemonSet] = (await getManagedObjects(params)).items;
		expect(statefulSet.children?.map((pod) => pod.name)).toEqual(['db-0', 'db-1']);
		expect(statefulSet.childrenTruncated).toBeUndefined();
		expect(daemonSet.children).toBeUndefined();
		expect(daemonSet.childrenTruncated).toBe(true);
		expect(list.mock.calls.filter((call) => call[7] === 'app=agent')).toHaveLength(10);
	});

	test('stops after a fixed number of pages even when they are empty', async () => {
		getFluxResource.mockResolvedValue(withInventory('apps_db_apps_StatefulSet'));
		objects.set(key('apps/v1', 'StatefulSet', 'apps', 'db'), {
			metadata: { name: 'db', uid: 'sts-1' },
			spec: { replicas: 1, selector: { matchLabels: { app: 'db' } } },
			status: { readyReplicas: 1, updatedReplicas: 1 }
		});
		let page = 0;
		list.mockImplementation(async () => ({ items: [], metadata: { continue: `t${++page}` } }));

		const [statefulSet] = (await getManagedObjects(params)).items;
		expect(list).toHaveBeenCalledTimes(10);
		expect(statefulSet.children).toBeUndefined();
		expect(statefulSet.childrenTruncated).toBe(true);
	});

	test('an object whose CRD was uninstalled is an unserved API, not a missing object', async () => {
		getFluxResource.mockResolvedValue(withInventory('apps_w_example.com_Widget'));
		objects.set(
			key('example.com/v1', 'Widget', 'apps', 'w'),
			Object.assign(
				new Error('Failed to fetch resource metadata for example.com/v1/Widget: HTTP-Code: 404'),
				{
					code: 404
				}
			)
		);
		const [widget] = (await getManagedObjects(params)).items;
		expect(widget).toMatchObject({
			health: 'unknown',
			message: 'This API is not served by the cluster'
		});
	});

	test(`caps the response at ${MAX_MANAGED_OBJECTS} objects and says so`, async () => {
		const ids = Array.from(
			{ length: MAX_MANAGED_OBJECTS + 3 },
			(_, index) => `apps_cm-${index}__ConfigMap`
		);
		getFluxResource.mockResolvedValue(withInventory(...ids));
		read.mockResolvedValue({ metadata: {} });

		const result = await getManagedObjects(params);
		expect(result.totalCount).toBe(MAX_MANAGED_OBJECTS + 3);
		expect(result.truncated).toBe(true);
		expect(result.items).toHaveLength(MAX_MANAGED_OBJECTS);
		expect(read).toHaveBeenCalledTimes(MAX_MANAGED_OBJECTS);
	});

	test('propagates a failure to read the Flux object itself', async () => {
		getFluxResource.mockRejectedValue(new Error('not found'));
		await expect(getManagedObjects(params)).rejects.toThrow('not found');
	});
});

describe('mapWithConcurrency', () => {
	test('keeps the input order and never exceeds the limit', async () => {
		let active = 0;
		let peak = 0;
		const result = await mapWithConcurrency([5, 1, 4, 2, 3], 2, async (value) => {
			active++;
			peak = Math.max(peak, active);
			await new Promise((resolve) => setTimeout(resolve, value));
			active--;
			return value * 10;
		});
		expect(result).toEqual([50, 10, 40, 20, 30]);
		expect(peak).toBe(2);
	});

	test('handles an empty list', async () => {
		expect(await mapWithConcurrency([], 4, async () => 1)).toEqual([]);
	});
});
