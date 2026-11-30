import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
	HELM_CHART_TEMPLATE,
	HELM_RELEASE_TEMPLATE,
	HELM_REPOSITORY_TEMPLATE,
	IMAGE_POLICY_TEMPLATE,
	IMAGE_REPOSITORY_TEMPLATE,
	KUSTOMIZATION_TEMPLATE,
	OCI_REPOSITORY_TEMPLATE,
	type ResourceTemplate
} from '#lib/templates/index.js';
import {
	FIXTURES,
	FLUX_CONTEXT,
	GyreSession,
	createNamespace,
	deleteNamespace,
	getClusterObject,
	getConfigMap,
	integrationEnabled,
	startIntegrationApp,
	templateManifest,
	uniqueName,
	waitFor,
	type ClusterObject,
	type RuntimeApp
} from './helpers';

// GitRepository, Bucket and ImageUpdateAutomation need a Git server or S3 endpoint and stay
// acceptance-only (resource-create.test.ts). Everything else reconciles against in-cluster fixtures.
describe.skipIf(!integrationEnabled)('reconcile to Ready against in-cluster sources', () => {
	let app: RuntimeApp;
	let admin: GyreSession;
	const namespace = uniqueName('gyre-it-ready');
	const names = {
		ociRepository: uniqueName('oci'),
		helmRepository: uniqueName('charts'),
		imageRepository: uniqueName('app')
	};

	beforeAll(async () => {
		app = await startIntegrationApp();
		admin = await GyreSession.loginAdmin(app);
		await createNamespace(FLUX_CONTEXT, namespace);
	}, 180_000);

	afterAll(async () => {
		await deleteNamespace(FLUX_CONTEXT, namespace);
		await app?.cleanup();
	});

	/** Create through Gyre from the wizard template, then wait for Ready=True on this generation. */
	async function createReady(
		template: ResourceTemplate,
		name: string,
		spec: Record<string, unknown>
	): Promise<ClusterObject> {
		const manifest = templateManifest(template, namespace, name);
		manifest.spec = spec;
		const response = await admin.createFluxResource(template.plural, manifest);
		expect(response.status, await response.clone().text()).toBe(201);

		let last: ClusterObject | null = null;
		try {
			return await waitFor(
				`${template.kind} ${name} to become Ready`,
				async () => {
					last = await getClusterObject(FLUX_CONTEXT, template, namespace, name);
					const ready = last?.status?.conditions?.find((condition) => condition.type === 'Ready');
					const current = last?.status?.observedGeneration === last?.metadata.generation;
					return ready?.status === 'True' && current ? last : null;
				},
				{ timeoutMs: 180_000 }
			);
		} catch (error) {
			throw new Error(`${(error as Error).message}; last status: ${JSON.stringify(last?.status)}`, {
				cause: error
			});
		}
	}

	describe('OCI artifacts', () => {
		test('an OCIRepository pulls the manifests artifact', async () => {
			const ready = await createReady(OCI_REPOSITORY_TEMPLATE, names.ociRepository, {
				interval: '1m',
				url: `oci://${FIXTURES.registry}/gyre-it/manifests`,
				ref: { tag: 'v1.0.0' },
				insecure: true
			});
			expect(ready.status?.artifact?.revision).toMatch(/^v1\.0\.0@sha256:/);
		}, 240_000);

		test('a Kustomization applies the OCIRepository artifact', async () => {
			await createReady(KUSTOMIZATION_TEMPLATE, uniqueName('ks'), {
				interval: '1m',
				path: './',
				prune: true,
				targetNamespace: namespace,
				sourceRef: { kind: 'OCIRepository', name: names.ociRepository }
			});
			expect(
				await getConfigMap(FLUX_CONTEXT, namespace, FIXTURES.kustomizedConfigMap)
			).toMatchObject({ data: { source: 'gyre-integration' } });
		}, 240_000);
	});

	describe('Helm', () => {
		test('a HelmRepository indexes the in-cluster chart repository', async () => {
			const ready = await createReady(HELM_REPOSITORY_TEMPLATE, names.helmRepository, {
				interval: '1m',
				url: FIXTURES.helmRepositoryUrl
			});
			expect(ready.status?.artifact?.revision).toBeTruthy();
		}, 240_000);

		test('a HelmChart fetches the chart from the HelmRepository', async () => {
			const ready = await createReady(HELM_CHART_TEMPLATE, uniqueName('chart'), {
				interval: '1m',
				chart: FIXTURES.chart.name,
				version: FIXTURES.chart.version,
				sourceRef: { kind: 'HelmRepository', name: names.helmRepository }
			});
			expect(ready.status?.artifact?.revision).toBe(FIXTURES.chart.version);
		}, 240_000);

		test('a HelmRelease installs the chart', async () => {
			const name = uniqueName('release');
			await createReady(HELM_RELEASE_TEMPLATE, name, {
				interval: '1m',
				chart: {
					spec: {
						chart: FIXTURES.chart.name,
						version: FIXTURES.chart.version,
						sourceRef: { kind: 'HelmRepository', name: names.helmRepository, namespace }
					}
				}
			});
			expect(
				await getConfigMap(FLUX_CONTEXT, namespace, FIXTURES.chartConfigMap(name))
			).toMatchObject({ data: { source: 'gyre-integration' } });
		}, 240_000);
	});

	describe('image automation', () => {
		test('an ImageRepository scans the registry tags', async () => {
			await createReady(IMAGE_REPOSITORY_TEMPLATE, names.imageRepository, {
				interval: '1m',
				image: `${FIXTURES.registry}/gyre-it/app`,
				insecure: true
			});
		}, 240_000);

		test('an ImagePolicy selects the newest semver tag', async () => {
			const ready = await createReady(IMAGE_POLICY_TEMPLATE, uniqueName('policy'), {
				imageRepositoryRef: { name: names.imageRepository },
				policy: { semver: { range: '>=1.0.0' } }
			});
			expect(ready.status?.latestRef?.tag).toBe('1.1.0');
		}, 240_000);
	});
});
