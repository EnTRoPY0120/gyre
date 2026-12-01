import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
	HELM_RELEASE_TEMPLATE,
	HELM_REPOSITORY_TEMPLATE,
	KUSTOMIZATION_TEMPLATE,
	OCI_REPOSITORY_TEMPLATE
} from '#lib/templates/index.js';
import type { ManagedObject, ManagedObjectsResponse } from '#lib/types/managed-objects.js';
import {
	FIXTURES,
	FLUX_CONTEXT,
	GyreSession,
	VIEWER_READ_ALL_POLICY_ID,
	createNamespace,
	createReadyFluxResource,
	createUser,
	deleteConfigMap,
	deleteNamespace,
	grantPolicy,
	integrationEnabled,
	revokePolicy,
	startIntegrationApp,
	uniqueName,
	type RuntimeApp
} from './helpers';

const PASSWORD = 'Managed-objects-it-1!';

function find(items: ManagedObject[] | undefined, kind: string, name: string) {
	const item = items?.find((candidate) => candidate.kind === kind && candidate.name === name);
	if (!item) throw new Error(`${kind}/${name} not in ${JSON.stringify(items, null, 2)}`);
	return item;
}

describe.skipIf(!integrationEnabled)('managed objects of a Kustomization and a HelmRelease', () => {
	let app: RuntimeApp;
	let admin: GyreSession;
	const namespace = uniqueName('gyre-it-managed');
	const names = {
		ociRepository: uniqueName('workload'),
		kustomization: uniqueName('ks'),
		helmRepository: uniqueName('charts'),
		helmRelease: uniqueName('release')
	};

	const managedPath = (plural: string, name: string, ns = namespace) =>
		`/api/v1/flux/${plural}/${ns}/${name}/managed`;

	async function getManaged(
		session: GyreSession,
		plural: string,
		name: string
	): Promise<ManagedObjectsResponse> {
		const response = await session.request(managedPath(plural, name));
		expect(response.status, await response.clone().text()).toBe(200);
		expect(response.headers.get('cache-control')).toBe('no-store');
		return (await response.json()) as ManagedObjectsResponse;
	}

	beforeAll(async () => {
		app = await startIntegrationApp();
		admin = await GyreSession.loginAdmin(app);
		await createNamespace(FLUX_CONTEXT, namespace);

		await createReadyFluxResource(admin, OCI_REPOSITORY_TEMPLATE, namespace, names.ociRepository, {
			interval: '1m',
			url: `oci://${FIXTURES.registry}/gyre-it/workload`,
			ref: { tag: 'v1.0.0' },
			insecure: true
		});
		// wait: true keeps Ready=False until the Deployment is available.
		await createReadyFluxResource(admin, KUSTOMIZATION_TEMPLATE, namespace, names.kustomization, {
			interval: '10m',
			path: './',
			prune: true,
			wait: true,
			timeout: '3m',
			targetNamespace: namespace,
			sourceRef: { kind: 'OCIRepository', name: names.ociRepository }
		});
		await createReadyFluxResource(
			admin,
			HELM_REPOSITORY_TEMPLATE,
			namespace,
			names.helmRepository,
			{
				interval: '1m',
				url: FIXTURES.helmRepositoryUrl
			}
		);
		await createReadyFluxResource(admin, HELM_RELEASE_TEMPLATE, namespace, names.helmRelease, {
			interval: '10m',
			chart: {
				spec: {
					chart: FIXTURES.chart.name,
					version: FIXTURES.chart.version,
					sourceRef: { kind: 'HelmRepository', name: names.helmRepository, namespace }
				}
			}
		});
	}, 600_000);

	afterAll(async () => {
		await deleteNamespace(FLUX_CONTEXT, namespace);
		await app?.cleanup();
	});

	test('a Kustomization lists its objects with live health, down to the Pods', async () => {
		const result = await getManaged(admin, 'kustomizations', names.kustomization);
		expect(result).toMatchObject({
			resource: { kind: 'Kustomization', namespace, name: names.kustomization },
			inventoryAvailable: true,
			totalCount: 4,
			truncated: false
		});

		expect(find(result.items, 'ConfigMap', FIXTURES.workload)).toMatchObject({
			id: `${namespace}_${FIXTURES.workload}__ConfigMap`,
			apiVersion: 'v1',
			namespace,
			health: 'healthy'
		});
		expect(find(result.items, 'Service', FIXTURES.workload).health).toBe('healthy');

		const secret = find(result.items, 'Secret', FIXTURES.workload);
		expect(secret).toEqual({
			id: `${namespace}_${FIXTURES.workload}__Secret`,
			apiVersion: 'v1',
			group: '',
			kind: 'Secret',
			namespace,
			name: FIXTURES.workload,
			health: 'not-read',
			message: 'Gyre does not read Secrets'
		});

		const deployment = find(result.items, 'Deployment', FIXTURES.workload);
		expect(deployment).toMatchObject({
			group: 'apps',
			health: 'healthy',
			replicas: { desired: 1, ready: 1, updated: 1, available: 1 }
		});
		expect(deployment.children).toHaveLength(1);
		const [replicaSet] = deployment.children ?? [];
		expect(replicaSet).toMatchObject({ kind: 'ReplicaSet', health: 'healthy' });
		expect(replicaSet.name.startsWith(`${FIXTURES.workload}-`)).toBe(true);
		expect(replicaSet.children).toHaveLength(1);
		expect(replicaSet.children?.[0]).toMatchObject({
			kind: 'Pod',
			namespace,
			health: 'healthy',
			phase: 'Running',
			restarts: 0
		});
		expect(replicaSet.children?.[0].nodeName).toBeTruthy();

		// Nothing the Secret holds reaches the response.
		expect(JSON.stringify(result)).not.toContain('not-for-gyre-to-read');
	}, 60_000);

	test('an object deleted out of band is reported as missing', async () => {
		await deleteConfigMap(FLUX_CONTEXT, namespace, FIXTURES.workload);
		const result = await getManaged(admin, 'kustomizations', names.kustomization);
		expect(find(result.items, 'ConfigMap', FIXTURES.workload)).toMatchObject({
			health: 'missing',
			message: 'Not found in the cluster'
		});
		expect(find(result.items, 'Deployment', FIXTURES.workload).health).toBe('healthy');
	}, 60_000);

	test('a HelmRelease lists what its chart rendered', async () => {
		const result = await getManaged(admin, 'helmreleases', names.helmRelease);
		expect(result).toMatchObject({
			resource: { kind: 'HelmRelease', name: names.helmRelease },
			inventoryAvailable: true,
			totalCount: 1
		});
		expect(
			find(result.items, 'ConfigMap', FIXTURES.chartConfigMap(names.helmRelease))
		).toMatchObject({ namespace, health: 'healthy' });
	}, 60_000);

	test('other Flux kinds and unknown objects are rejected', async () => {
		const source = await admin.request(managedPath('ocirepositories', names.ociRepository));
		expect(source.status).toBe(400);
		expect(await source.json()).toMatchObject({
			message: 'Only Kustomizations and HelmReleases manage objects',
			code: 'INVALID_INPUT'
		});

		const missing = await admin.request(managedPath('kustomizations', 'does-not-exist'));
		expect(missing.status).toBe(404);
	}, 60_000);

	test('follows Gyre RBAC for the Flux object', async () => {
		const anonymous = await GyreSession.anonymous(app).request(
			managedPath('kustomizations', names.kustomization)
		);
		expect(anonymous.status).toBe(401);

		const username = uniqueName('it-managed-viewer');
		const userId = await createUser(admin, username, PASSWORD, 'viewer');
		await revokePolicy(admin, userId, VIEWER_READ_ALL_POLICY_ID);
		const viewer = await GyreSession.login(app, username, PASSWORD);
		const denied = await viewer.request(managedPath('kustomizations', names.kustomization));
		expect(denied.status).toBe(403);

		await grantPolicy(admin, userId, {
			name: `${username}-read`,
			role: 'viewer',
			action: 'read',
			namespacePattern: namespace
		});
		const allowed = await getManaged(viewer, 'kustomizations', names.kustomization);
		expect(allowed.inventoryAvailable).toBe(true);
	}, 60_000);
});
