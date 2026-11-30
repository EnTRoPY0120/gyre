/**
 * Route-level tests for the admin "create cluster" form action (GH #411).
 *
 * Drives the real `actions.create` from admin/clusters/+page.server.ts with a
 * multipart request, so the kubeconfig upload validation is proven to run on
 * the actual route path before anything is persisted or audited.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { importFresh } from './helpers/import-fresh';

type ClustersPageModule = typeof import('../routes/admin/clusters/+page.server.js');

const VALID_KUBECONFIG = `apiVersion: v1
kind: Config
clusters: []
contexts: []
`;

let createAction: (event: unknown) => Promise<unknown>;
let createCluster: ReturnType<typeof vi.fn>;
let logClusterChange: ReturnType<typeof vi.fn>;

function formRequest(fields: Record<string, string>): Request {
	const body = new FormData();
	for (const [key, value] of Object.entries(fields)) body.set(key, value);
	return new Request('https://gyre.example.com/admin/clusters?/create', { method: 'POST', body });
}

function adminLocals() {
	return { user: { id: 'admin-1', username: 'admin', role: 'admin', active: true } };
}

beforeEach(async () => {
	createCluster = vi.fn(async () => ({ id: 'cluster-1', contextCount: 0 }));
	logClusterChange = vi.fn(async () => {});

	vi.doMock('#lib/server/logger.js', () => ({
		logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
	}));
	vi.doMock('#lib/server/clusters.js', () => ({
		createCluster,
		getAllClustersPaginated: vi.fn(),
		testClusterConnection: vi.fn(),
		deleteCluster: vi.fn(),
		getClusterById: vi.fn(),
		updateCluster: vi.fn()
	}));
	vi.doMock('#lib/server/audit.js', () => ({ logClusterChange }));
	vi.doMock('#lib/server/rbac.js', () => ({
		isAdmin: (user: { role?: string }) => user.role === 'admin'
	}));

	const mod = await importFresh<ClustersPageModule>('../routes/admin/clusters/+page.server.js');
	createAction = mod.actions.create as unknown as (event: unknown) => Promise<unknown>;
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.resetModules();
});

describe('admin clusters create action — kubeconfig upload validation', () => {
	test.each([
		['wrong kind', 'kind: Pod\napiVersion: v1\nclusters: []\ncontexts: []'],
		['wrong apiVersion', 'kind: Config\napiVersion: v2\nclusters: []\ncontexts: []'],
		['non-array clusters', 'kind: Config\napiVersion: v1\nclusters: one\ncontexts: []'],
		['unparseable YAML', 'not: [valid'],
		['arbitrary JSON', '{"hello": "world"}']
	])('rejects a %s upload with 400 and persists nothing', async (_label, kubeconfig) => {
		const result = await createAction({
			request: formRequest({ name: 'demo-cluster', kubeconfig }),
			locals: adminLocals()
		});

		expect(result).toMatchObject({ status: 400 });
		expect(createCluster).not.toHaveBeenCalled();
		expect(logClusterChange).not.toHaveBeenCalled();
	});

	test('rejects an oversized kubeconfig with 413 before persistence', async () => {
		const { REQUEST_LIMITS } = await import('../lib/server/request-limits.js');
		const result = await createAction({
			request: formRequest({
				name: 'demo-cluster',
				kubeconfig: 'x'.repeat(REQUEST_LIMITS.KUBECONFIG_UPLOAD + 1)
			}),
			locals: adminLocals()
		});

		expect(result).toMatchObject({ status: 413 });
		expect(createCluster).not.toHaveBeenCalled();
	});

	test('rejects non-admin users with 403 before reading the upload', async () => {
		const result = await createAction({
			request: formRequest({ name: 'demo-cluster', kubeconfig: VALID_KUBECONFIG }),
			locals: { user: { id: 'u-1', username: 'viewer', role: 'viewer', active: true } }
		});

		expect(result).toMatchObject({ status: 403 });
		expect(createCluster).not.toHaveBeenCalled();
	});

	test('persists and audits a valid kubeconfig upload', async () => {
		const result = await createAction({
			request: formRequest({ name: 'demo-cluster', kubeconfig: VALID_KUBECONFIG }),
			locals: adminLocals()
		});

		expect(result).toMatchObject({ success: true });
		expect(createCluster).toHaveBeenCalledOnce();
		const persisted = createCluster.mock.calls[0][0] as { name: string; kubeconfig: string };
		expect(persisted.name).toBe('demo-cluster');
		// multipart/form-data normalizes newlines to CRLF, exactly as a browser upload would
		expect(persisted.kubeconfig.replace(/\r\n/g, '\n')).toBe(VALID_KUBECONFIG);
		expect(logClusterChange).toHaveBeenCalledOnce();
	});
});
