import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { RECEIVER_TEMPLATE, templates, type ResourceTemplate } from '#lib/templates/index.js';
import {
	FLUX_CONTEXT,
	GyreSession,
	createNamespace,
	createSecret,
	deleteNamespace,
	getClusterObject,
	integrationEnabled,
	startIntegrationApp,
	templateManifest,
	uniqueName,
	waitFor,
	type RuntimeApp
} from './helpers';

// notification.toolkit.fluxcd.io/v1beta3 Alerts and Providers are static objects:
// the notification-controller never writes status for them.
const STATIC_KINDS = new Set(['Alert', 'Provider']);

describe.skipIf(!integrationEnabled)('resource creation against kind + Flux', () => {
	let app: RuntimeApp;
	let admin: GyreSession;
	const namespace = uniqueName('gyre-it-create');

	beforeAll(async () => {
		app = await startIntegrationApp();
		admin = await GyreSession.loginAdmin(app);
		await createNamespace(FLUX_CONTEXT, namespace);
	}, 180_000);

	afterAll(async () => {
		await deleteNamespace(FLUX_CONTEXT, namespace);
		await app?.cleanup();
	});

	test('covers every wizard template', () => {
		expect(templates).toHaveLength(13);
	});

	test.each(templates.map((template) => [template.kind, template] as const))(
		'creates a %s from its wizard template',
		async (_kind, template: ResourceTemplate) => {
			const name = uniqueName(template.plural.slice(0, 24));
			const manifest = templateManifest(template, namespace, name);

			const response = await admin.createFluxResource(template.plural, manifest);
			expect(response.status, await response.clone().text()).toBe(201);
			expect(await response.json()).toMatchObject({
				apiVersion: `${template.group}/${template.version}`,
				kind: template.kind,
				metadata: { name, namespace }
			});

			const stored = await getClusterObject(FLUX_CONTEXT, template, namespace, name);
			expect(stored?.spec).toMatchObject(manifest.spec);

			const detail = await admin.request(`/api/v1/flux/${template.plural}/${namespace}/${name}`);
			expect(detail.status).toBe(200);

			if (!STATIC_KINDS.has(template.kind)) {
				// The responsible Flux controller picked the object up (even when the external
				// source it points at is unreachable, it records conditions).
				await waitFor(`${template.kind} ${name} to be reconciled`, async () => {
					const current = await getClusterObject(FLUX_CONTEXT, template, namespace, name);
					return (current?.status?.conditions?.length ?? 0) > 0;
				});
			}
		},
		120_000
	);

	test('a Receiver with its token Secret becomes Ready', async () => {
		const name = uniqueName('receiver-ready');
		const secretName = `${name}-token`;
		await createSecret(FLUX_CONTEXT, namespace, secretName, { token: 'integration-token' });
		const manifest = templateManifest(RECEIVER_TEMPLATE, namespace, name);
		manifest.spec.secretRef = { name: secretName };

		const response = await admin.createFluxResource(RECEIVER_TEMPLATE.plural, manifest);
		expect(response.status, await response.clone().text()).toBe(201);

		const ready = await waitFor(`Receiver ${name} to become Ready`, async () => {
			const current = await getClusterObject(FLUX_CONTEXT, RECEIVER_TEMPLATE, namespace, name);
			return current?.status?.conditions?.find(
				(condition) => condition.type === 'Ready' && condition.status === 'True'
			);
		});
		expect(ready.status).toBe('True');
	}, 120_000);
});
