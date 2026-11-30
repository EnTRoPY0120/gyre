import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { GIT_REPOSITORY_TEMPLATE } from '#lib/templates/index.js';
import {
	EDITOR_WRITE_ALL_POLICY_ID,
	FLUX_CONTEXT,
	GyreSession,
	createNamespace,
	createUser,
	deleteNamespace,
	getClusterObject,
	grantPolicy,
	integrationEnabled,
	revokePolicy,
	startIntegrationApp,
	templateManifest,
	uniqueName,
	type RuntimeApp
} from './helpers';

const PASSWORD = 'IntegrationUserPassword!7';

describe.skipIf(!integrationEnabled)('RBAC enforcement during resource creation', () => {
	let app: RuntimeApp;
	let admin: GyreSession;
	const allowedNamespace = uniqueName('gyre-it-rbac-a');
	const otherNamespace = uniqueName('gyre-it-rbac-b');

	async function expectCreate(session: GyreSession, namespace: string, expectedStatus: number) {
		const name = uniqueName('rbac');
		const manifest = templateManifest(GIT_REPOSITORY_TEMPLATE, namespace, name);
		const response = await session.createFluxResource(GIT_REPOSITORY_TEMPLATE.plural, manifest);
		expect(response.status, await response.clone().text()).toBe(expectedStatus);

		const stored = await getClusterObject(FLUX_CONTEXT, GIT_REPOSITORY_TEMPLATE, namespace, name);
		if (expectedStatus === 201) expect(stored).not.toBeNull();
		else expect(stored).toBeNull();
		return response;
	}

	beforeAll(async () => {
		app = await startIntegrationApp();
		admin = await GyreSession.loginAdmin(app);
		await createNamespace(FLUX_CONTEXT, allowedNamespace);
		await createNamespace(FLUX_CONTEXT, otherNamespace);
	}, 180_000);

	afterAll(async () => {
		await deleteNamespace(FLUX_CONTEXT, allowedNamespace);
		await deleteNamespace(FLUX_CONTEXT, otherNamespace);
		await app?.cleanup();
	});

	test('rejects anonymous requests without touching the cluster', async () => {
		await expectCreate(GyreSession.anonymous(app), allowedNamespace, 401);
	}, 60_000);

	test('rejects a signed-in request without a CSRF token', async () => {
		const name = uniqueName('no-csrf');
		const response = await admin.request(`/api/v1/flux/${GIT_REPOSITORY_TEMPLATE.plural}`, {
			method: 'POST',
			json: templateManifest(GIT_REPOSITORY_TEMPLATE, allowedNamespace, name),
			csrf: false
		});
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ message: 'Invalid or missing CSRF token' });
		expect(
			await getClusterObject(FLUX_CONTEXT, GIT_REPOSITORY_TEMPLATE, allowedNamespace, name)
		).toBeNull();
	}, 60_000);

	test('denies a viewer with no write policy', async () => {
		await createUser(admin, 'it-viewer', PASSWORD, 'viewer');
		const viewer = await GyreSession.login(app, 'it-viewer', PASSWORD);
		await expectCreate(viewer, allowedNamespace, 403);
	}, 60_000);

	test('lets a new editor write anywhere through the default editor policy', async () => {
		await createUser(admin, 'it-editor-default', PASSWORD, 'editor');
		const editor = await GyreSession.login(app, 'it-editor-default', PASSWORD);
		await expectCreate(editor, otherNamespace, 201);
	}, 60_000);

	test('denies an editor whose default write policy was removed', async () => {
		const userId = await createUser(admin, 'it-editor-revoked', PASSWORD, 'editor');
		await revokePolicy(admin, userId, EDITOR_WRITE_ALL_POLICY_ID);
		const editor = await GyreSession.login(app, 'it-editor-revoked', PASSWORD);
		await expectCreate(editor, allowedNamespace, 403);
	}, 60_000);

	test('limits a namespace-scoped editor to the namespaces its policy matches', async () => {
		const userId = await createUser(admin, 'it-editor-scoped', PASSWORD, 'editor');
		await revokePolicy(admin, userId, EDITOR_WRITE_ALL_POLICY_ID);
		await grantPolicy(admin, userId, {
			name: 'it-write-allowed-namespace',
			role: 'editor',
			action: 'write',
			namespacePattern: allowedNamespace
		});
		const editor = await GyreSession.login(app, 'it-editor-scoped', PASSWORD);

		await expectCreate(editor, allowedNamespace, 201);
		await expectCreate(editor, otherNamespace, 403);
	}, 60_000);

	test('lets an admin create in any namespace', async () => {
		await expectCreate(admin, otherNamespace, 201);
	}, 60_000);
});
