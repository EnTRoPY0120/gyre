import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { GIT_REPOSITORY_TEMPLATE, KUSTOMIZATION_TEMPLATE } from '#lib/templates/index.js';
import {
	FLUX_CONTEXT,
	GyreSession,
	PARTIAL_FLUX_CONTEXT,
	UNREACHABLE_CONTEXT,
	createNamespace,
	deleteNamespace,
	getClusterObject,
	integrationEnabled,
	startIntegrationApp,
	templateManifest,
	uniqueName,
	type RuntimeApp
} from './helpers';

describe.skipIf(!integrationEnabled)('multi-cluster creation and error handling', () => {
	let app: RuntimeApp;
	let admin: GyreSession;
	const namespace = uniqueName('gyre-it-errors');

	function gitRepository(name = uniqueName('gitrepo')) {
		return templateManifest(GIT_REPOSITORY_TEMPLATE, namespace, name);
	}

	beforeAll(async () => {
		app = await startIntegrationApp();
		admin = await GyreSession.loginAdmin(app);
		await createNamespace(FLUX_CONTEXT, namespace);
		await createNamespace(PARTIAL_FLUX_CONTEXT, namespace);
	}, 180_000);

	afterAll(async () => {
		await deleteNamespace(FLUX_CONTEXT, namespace);
		await deleteNamespace(PARTIAL_FLUX_CONTEXT, namespace);
		await app?.cleanup();
	});

	describe('multi-cluster', () => {
		afterAll(() => admin.selectCluster(null));

		test.each([
			[FLUX_CONTEXT, PARTIAL_FLUX_CONTEXT],
			[PARTIAL_FLUX_CONTEXT, FLUX_CONTEXT]
		])(
			'creates only in the selected cluster (%s)',
			async (selected, other) => {
				admin.selectCluster(selected);
				const manifest = gitRepository();
				const name = manifest.metadata.name as string;

				const response = await admin.createFluxResource(GIT_REPOSITORY_TEMPLATE.plural, manifest);
				expect(response.status, await response.clone().text()).toBe(201);

				expect(
					await getClusterObject(selected, GIT_REPOSITORY_TEMPLATE, namespace, name)
				).not.toBeNull();
				expect(await getClusterObject(other, GIT_REPOSITORY_TEMPLATE, namespace, name)).toBeNull();
			},
			60_000
		);

		test('fails cleanly when the selected cluster does not have the Flux CRD', async () => {
			// kind-gyre-int-b only has the source-controller CRDs.
			admin.selectCluster(PARTIAL_FLUX_CONTEXT);
			const manifest = templateManifest(KUSTOMIZATION_TEMPLATE, namespace, uniqueName('ks'));

			const response = await admin.createFluxResource(KUSTOMIZATION_TEMPLATE.plural, manifest);
			expect(response.status).toBe(404);
			expect(await response.json()).toMatchObject({
				message: expect.stringContaining('resource type is not installed on the cluster')
			});
		}, 60_000);

		test('returns 503 when the selected cluster is unreachable', async () => {
			admin.selectCluster(UNREACHABLE_CONTEXT);

			const response = await admin.createFluxResource(
				GIT_REPOSITORY_TEMPLATE.plural,
				gitRepository()
			);
			expect(response.status).toBe(503);
			expect(await response.json()).toMatchObject({ message: expect.any(String) });
		}, 60_000);

		test('blocks writes but still serves reads when the selected context no longer exists', async () => {
			// A create meant for a missing cluster must never land on the default cluster.
			admin.selectCluster('gyre-int-does-not-exist');
			const manifest = gitRepository();
			const name = manifest.metadata.name as string;

			const response = await admin.createFluxResource(GIT_REPOSITORY_TEMPLATE.plural, manifest);
			expect(response.status, await response.clone().text()).toBe(409);
			expect(await response.json()).toMatchObject({
				message: expect.stringContaining('selected cluster is no longer available')
			});
			expect(
				await getClusterObject(FLUX_CONTEXT, GIT_REPOSITORY_TEMPLATE, namespace, name)
			).toBeNull();

			// Reads fall back to the default cluster, and the stale selection is kept.
			const list = await admin.request(`/api/v1/flux/${GIT_REPOSITORY_TEMPLATE.plural}`);
			expect(list.status, await list.clone().text()).toBe(200);
			const retry = await admin.createFluxResource(GIT_REPOSITORY_TEMPLATE.plural, manifest);
			expect(retry.status).toBe(409);
		}, 60_000);
	});

	describe('Kubernetes API errors', () => {
		test('returns 409 for a duplicate resource name', async () => {
			const manifest = gitRepository();
			const first = await admin.createFluxResource(GIT_REPOSITORY_TEMPLATE.plural, manifest);
			expect(first.status, await first.clone().text()).toBe(201);

			const duplicate = await admin.createFluxResource(GIT_REPOSITORY_TEMPLATE.plural, manifest);
			expect(duplicate.status).toBe(409);
			expect(await duplicate.json()).toMatchObject({
				message: expect.stringContaining(`"${manifest.metadata.name as string}" already exists`)
			});
		}, 60_000);

		test('returns 422 when the API server rejects the spec', async () => {
			// Gyre does not validate GitRepository intervals; the CRD schema does.
			const manifest = gitRepository();
			manifest.spec.interval = 'every-five-minutes';

			const response = await admin.createFluxResource(GIT_REPOSITORY_TEMPLATE.plural, manifest);
			expect(response.status).toBe(422);
			expect(await response.json()).toMatchObject({
				message: expect.stringMatching(/is invalid: .*spec\.interval/)
			});
			expect(
				await getClusterObject(
					FLUX_CONTEXT,
					GIT_REPOSITORY_TEMPLATE,
					namespace,
					manifest.metadata.name as string
				)
			).toBeNull();
		}, 60_000);

		test('returns 404 when the namespace does not exist', async () => {
			const missingNamespace = uniqueName('gyre-it-missing');
			const manifest = templateManifest(
				GIT_REPOSITORY_TEMPLATE,
				missingNamespace,
				uniqueName('gitrepo')
			);

			const response = await admin.createFluxResource(GIT_REPOSITORY_TEMPLATE.plural, manifest);
			expect(response.status).toBe(404);
			expect(await response.json()).toMatchObject({
				message: `Namespace "${missingNamespace}" not found`
			});
		}, 60_000);
	});

	describe('request validation before the cluster is called', () => {
		test('rejects an unknown resource type', async () => {
			const response = await admin.createFluxResource('widgets', gitRepository());
			expect(response.status).toBe(400);
		});

		test('rejects a manifest whose kind does not match the endpoint', async () => {
			const manifest = gitRepository();
			const response = await admin.createFluxResource(KUSTOMIZATION_TEMPLATE.plural, manifest);
			expect(response.status).toBe(400);
			expect(
				await getClusterObject(
					FLUX_CONTEXT,
					GIT_REPOSITORY_TEMPLATE,
					namespace,
					manifest.metadata.name as string
				)
			).toBeNull();
		});

		test('returns 422 for an invalid Kustomization substitution variable', async () => {
			const name = uniqueName('ks-invalid');
			const manifest = templateManifest(KUSTOMIZATION_TEMPLATE, namespace, name);
			manifest.spec.postBuild = { substitute: { '1invalid': 'value' } };

			const response = await admin.createFluxResource(KUSTOMIZATION_TEMPLATE.plural, manifest);
			expect(response.status).toBe(422);
			expect(
				await getClusterObject(FLUX_CONTEXT, KUSTOMIZATION_TEMPLATE, namespace, name)
			).toBeNull();
		});
	});
});
