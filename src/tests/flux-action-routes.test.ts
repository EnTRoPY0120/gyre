import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { User } from '../lib/server/db/schema.js';
import * as actualValidation from '../lib/server/validation.js';
import { importFresh } from './helpers/import-fresh';
import { createKubernetesErrorsModuleStub, createRbacModuleStub } from './helpers/module-stubs';

type ReconcileRouteModule =
	typeof import('../routes/api/v1/flux/[resourceType]/[namespace]/[name]/reconcile/+server.js');
type ResumeRouteModule =
	typeof import('../routes/api/v1/flux/[resourceType]/[namespace]/[name]/resume/+server.js');
type SuspendRouteModule =
	typeof import('../routes/api/v1/flux/[resourceType]/[namespace]/[name]/suspend/+server.js');

const capturedPermissionChecks: unknown[][] = [];
const capturedReconcileCalls: unknown[][] = [];
const capturedToggleSuspendCalls: unknown[][] = [];
const capturedLogWrites: unknown[][] = [];
const capturedAuditCalls: unknown[][] = [];

let permissionAllowed = true;
let deniedType: string | undefined;
let fluxResources: Record<string, unknown> = {};
let reconcilePOST: ReconcileRouteModule['POST'];
let resumePOST: ResumeRouteModule['POST'];
let suspendPOST: SuspendRouteModule['POST'];

const resolveFluxResourceType = (resourceType: string) => {
	if (resourceType === 'kustomizations') return 'Kustomization';
	if (resourceType === 'gitrepositories') return 'GitRepository';
	if (resourceType === 'helmreleases') return 'HelmRelease';
	if (resourceType === 'Kustomization') return 'Kustomization';
	if (resourceType === 'GitRepository') return 'GitRepository';
	if (resourceType === 'HelmRelease') return 'HelmRelease';
	if (resourceType === 'HelmChart') return 'HelmChart';
	if (resourceType === 'HelmRepository') return 'HelmRepository';
	return undefined;
};

const getResourceDef = (resourceType: string) =>
	resolveFluxResourceType(resourceType)
		? { group: 'source.toolkit.fluxcd.io', version: 'v1', plural: `${resourceType.toLowerCase()}s` }
		: undefined;

const getResourceTypeByPlural = (plural: string) => resolveFluxResourceType(plural);

const actionsMock = {
	deleteResource: async () => {},
	reconcileResource: async (...args: unknown[]) => {
		capturedReconcileCalls.push(args);
		if (args[2] === 'bad') {
			throw new Error('reconcile failed');
		}
	},
	toggleSuspendResource: async (...args: unknown[]) => {
		capturedToggleSuspendCalls.push(args);
	}
};

const resourcesMock = {
	resolveFluxResourceType,
	getResourceDef,
	getResourceTypeByPlural,
	getAllResourcePlurals: () => ['kustomizations', 'gitrepositories', 'helmreleases']
};

const auditModuleStub = {
	logResourceWrite: async (...args: unknown[]) => {
		capturedLogWrites.push(args);
	},
	logAudit: async (...args: unknown[]) => {
		capturedAuditCalls.push(args);
	},
	logLogin: async () => {},
	logLogout: async () => {}
};

const validationMock = {
	...actualValidation,
	validateK8sNamespace: () => {},
	validateK8sName: () => {}
};

const reconciliationTrackerMock = {
	captureReconciliation: async () => {}
};

function createUser(role: User['role'] = 'editor'): User {
	const now = new Date();
	return {
		id: 'user-1',
		username: 'editor',
		email: null,
		name: 'editor',
		emailVerified: false,
		image: null,
		role,
		active: true,
		isLocal: true,
		requiresPasswordChange: false,
		createdAt: now,
		updatedAt: now,
		preferences: null
	};
}

function buildEvent(resourceType: string, body?: unknown) {
	return {
		request: new Request('http://localhost/', {
			method: 'POST',
			body: body === undefined ? undefined : JSON.stringify(body)
		}),
		params: {
			resourceType,
			namespace: 'flux-system',
			name: 'demo'
		},
		locals: {
			user: createUser(),
			cluster: 'in-cluster'
		},
		getClientAddress: () => '127.0.0.1'
	} as Parameters<ReconcileRouteModule['POST']>[0];
}

beforeEach(async () => {
	permissionAllowed = true;
	deniedType = undefined;
	fluxResources = {};
	capturedPermissionChecks.length = 0;
	capturedReconcileCalls.length = 0;
	capturedToggleSuspendCalls.length = 0;
	capturedLogWrites.length = 0;
	capturedAuditCalls.length = 0;

	vi.doMock('#lib/server/rbac.js', () =>
		createRbacModuleStub({
			checkPermission: async (...args: unknown[]) => {
				capturedPermissionChecks.push(args);
				return permissionAllowed && args[2] !== deniedType;
			}
		})
	);

	vi.doMock('#lib/server/kubernetes/flux/actions.js', () => actionsMock);
	vi.doMock('#lib/server/kubernetes/client.js', () => ({
		getControllerLogs: async () => [],
		getFluxResource: async (type: string, _namespace: string, name: string) =>
			fluxResources[`${type}/${name}`]
	}));

	vi.doMock('#lib/server/kubernetes/flux/resources.js', () => resourcesMock);
	vi.doMock('#lib/server/kubernetes/flux/resources.js', () => resourcesMock);

	vi.doMock('#lib/server/audit.js', () => auditModuleStub);
	vi.doMock('#lib/server/audit.js', () => auditModuleStub);

	vi.doMock('#lib/server/kubernetes/errors.js', () => createKubernetesErrorsModuleStub());

	vi.doMock('#lib/server/validation.js', () => validationMock);
	vi.doMock('#lib/server/validation.js', () => validationMock);

	vi.doMock(
		'#lib/server/kubernetes/flux/reconciliation-tracker.js',
		() => reconciliationTrackerMock
	);
	vi.doMock(
		'#lib/server/kubernetes/flux/reconciliation-tracker.js',
		() => reconciliationTrackerMock
	);

	reconcilePOST = (
		await importFresh<ReconcileRouteModule>(
			'../routes/api/v1/flux/[resourceType]/[namespace]/[name]/reconcile/+server.js'
		)
	).POST;
	resumePOST = (
		await importFresh<ResumeRouteModule>(
			'../routes/api/v1/flux/[resourceType]/[namespace]/[name]/resume/+server.js'
		)
	).POST;
	suspendPOST = (
		await importFresh<SuspendRouteModule>(
			'../routes/api/v1/flux/[resourceType]/[namespace]/[name]/suspend/+server.js'
		)
	).POST;
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.resetModules();
});

describe('Flux action routes normalize plural resource types', () => {
	test('reconcile route resolves plural params before RBAC and audit', async () => {
		await reconcilePOST(buildEvent('kustomizations'));

		expect(capturedPermissionChecks).toHaveLength(1);
		expect(capturedPermissionChecks[0][1]).toBe('write');
		expect(capturedPermissionChecks[0][2]).toBe('Kustomization');
		expect(capturedReconcileCalls[0]).toEqual([
			'Kustomization',
			'flux-system',
			'demo',
			'in-cluster',
			{}
		]);
		expect(capturedAuditCalls[0][1]).toBe('write:reconcile');
		expect(capturedAuditCalls[0][2]).toMatchObject({ resourceType: 'Kustomization' });
	});

	test('reconcile route accepts singular PascalCase resource names', async () => {
		const response = await reconcilePOST(buildEvent('GitRepository'));

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			success: true,
			message: 'Reconciliation triggered for demo'
		});
		expect(capturedPermissionChecks).toHaveLength(1);
		expect(capturedPermissionChecks[0][1]).toBe('write');
		expect(capturedPermissionChecks[0][2]).toBe('GitRepository');
		expect(capturedReconcileCalls[0]).toEqual([
			'GitRepository',
			'flux-system',
			'demo',
			'in-cluster',
			{}
		]);
		expect(capturedAuditCalls[0][1]).toBe('write:reconcile');
		expect(capturedAuditCalls[0][2]).toMatchObject({ resourceType: 'GitRepository' });
	});

	test('reconciles the source before the resource, and audits both', async () => {
		fluxResources = {
			'Kustomization/demo': {
				metadata: { name: 'demo', namespace: 'flux-system' },
				spec: { sourceRef: { kind: 'GitRepository', name: 'repo', namespace: 'sources' } }
			},
			'GitRepository/repo': { metadata: { name: 'repo', namespace: 'sources' }, spec: {} }
		};

		await reconcilePOST(buildEvent('kustomizations', { withSource: true }));

		expect(capturedReconcileCalls.map((call) => call.slice(0, 3))).toEqual([
			['GitRepository', 'sources', 'repo'],
			['Kustomization', 'flux-system', 'demo']
		]);
		expect(capturedPermissionChecks.map((check) => check.slice(1, 4))).toContainEqual([
			'write',
			'GitRepository',
			'sources'
		]);
		expect(capturedAuditCalls.map(([, , entry]) => entry)).toMatchObject([
			{ resourceName: 'repo', details: { reconciledWith: 'Kustomization flux-system/demo' } },
			{ resourceName: 'demo', details: { withSource: true } }
		]);
	});

	test('changes nothing when one of the sources may not be reconciled', async () => {
		// The HelmChart that Flux made is in reach, but the repository behind it is not.
		fluxResources = {
			'HelmRelease/demo': {
				metadata: { name: 'demo', namespace: 'flux-system' },
				spec: { chart: { spec: { sourceRef: { kind: 'HelmRepository', name: 'charts' } } } },
				status: { helmChart: 'flux-system/flux-system-demo' }
			},
			'HelmChart/flux-system-demo': {
				metadata: { name: 'flux-system-demo', namespace: 'flux-system' },
				spec: { sourceRef: { kind: 'HelmRepository', name: 'charts' } }
			},
			'HelmRepository/charts': {
				metadata: { name: 'charts', namespace: 'flux-system' },
				spec: { suspend: true }
			}
		};
		const reconcile = () => reconcilePOST(buildEvent('helmreleases', { withSource: true }));

		await expect(reconcile()).rejects.toMatchObject({ status: 409 });
		deniedType = 'HelmRepository';
		await expect(reconcile()).rejects.toMatchObject({ status: 403 });
		expect(capturedReconcileCalls).toHaveLength(0);
	});

	test('forces only a HelmRelease', async () => {
		await reconcilePOST(buildEvent('helmreleases', { force: true }));
		expect(capturedReconcileCalls[0][4]).toEqual({ force: true });

		await expect(
			reconcilePOST(buildEvent('kustomizations', { force: true }))
		).rejects.toMatchObject({ status: 400 });
		await expect(
			reconcilePOST(buildEvent('helmreleases', { withsource: true }))
		).rejects.toMatchObject({ status: 400 });
		expect(capturedReconcileCalls).toHaveLength(1);
	});

	test('suspend route resolves plural params before RBAC and action execution', async () => {
		await suspendPOST(buildEvent('gitrepositories'));

		expect(capturedPermissionChecks[0][2]).toBe('GitRepository');
		expect(capturedToggleSuspendCalls[0]).toEqual([
			'GitRepository',
			'flux-system',
			'demo',
			true,
			'in-cluster'
		]);
		expect(capturedAuditCalls[0][1]).toBe('write:suspend');
		expect(capturedAuditCalls[0][2]).toMatchObject({ resourceType: 'GitRepository' });
	});

	test('resume route resolves plural params before RBAC and action execution', async () => {
		await resumePOST(buildEvent('helmreleases'));

		expect(capturedPermissionChecks[0][2]).toBe('HelmRelease');
		expect(capturedToggleSuspendCalls[0]).toEqual([
			'HelmRelease',
			'flux-system',
			'demo',
			false,
			'in-cluster'
		]);
		expect(capturedAuditCalls[0][1]).toBe('write:resume');
		expect(capturedAuditCalls[0][2]).toMatchObject({ resourceType: 'HelmRelease' });
	});

	test('reconcile denies RBAC failures before action or audit side effects', async () => {
		permissionAllowed = false;

		await expect(reconcilePOST(buildEvent('kustomizations'))).rejects.toMatchObject({
			status: 403,
			body: { message: 'Permission denied' }
		});

		expect(capturedPermissionChecks).toHaveLength(1);
		expect(capturedReconcileCalls).toHaveLength(0);
		expect(capturedLogWrites).toHaveLength(0);
		expect(capturedAuditCalls).toHaveLength(0);
	});

	test('suspend denies RBAC failures before action or audit side effects', async () => {
		permissionAllowed = false;

		await expect(suspendPOST(buildEvent('gitrepositories'))).rejects.toMatchObject({
			status: 403,
			body: { message: 'Permission denied' }
		});

		expect(capturedPermissionChecks).toHaveLength(1);
		expect(capturedToggleSuspendCalls).toHaveLength(0);
		expect(capturedLogWrites).toHaveLength(0);
		expect(capturedAuditCalls).toHaveLength(0);
	});

	test('resume denies RBAC failures before action or audit side effects', async () => {
		permissionAllowed = false;

		await expect(resumePOST(buildEvent('helmreleases'))).rejects.toMatchObject({
			status: 403,
			body: { message: 'Permission denied' }
		});

		expect(capturedPermissionChecks).toHaveLength(1);
		expect(capturedToggleSuspendCalls).toHaveLength(0);
		expect(capturedLogWrites).toHaveLength(0);
		expect(capturedAuditCalls).toHaveLength(0);
	});

	test('invalid resource types are rejected before RBAC checks run', async () => {
		await expect(reconcilePOST(buildEvent('not-a-real-type'))).rejects.toMatchObject({
			status: 400,
			body: {
				message:
					'Invalid resource type: not-a-real-type. Valid types: kustomizations, gitrepositories, helmreleases'
			}
		});

		expect(capturedPermissionChecks).toHaveLength(0);
		expect(capturedReconcileCalls).toHaveLength(0);
	});
});
