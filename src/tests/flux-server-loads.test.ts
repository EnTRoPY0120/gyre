import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { IN_CLUSTER_ID } from '../lib/clusters/identity.js';

let healthResult: unknown = {
	status: 'healthy',
	kubernetes: {
		connected: true,
		currentContext: 'dev-context',
		availableContexts: ['dev-context']
	}
};
let healthShouldThrow = false;
const getFluxVersionForPage = vi.fn<(locals: App.Locals) => Promise<string>>();
let overviewResult = {
	partialFailure: true,
	results: [{ type: 'GitRepository', total: 3, healthy: 2, failed: 1, suspended: 0, unknown: 0 }],
	failures: [{ kind: 'GitRepository', namespace: 'apps', name: 'demo' }]
};
let listResult = {
	resourceType: 'GitRepository',
	result: {
		items: [{ metadata: { name: 'demo' } }],
		total: 1,
		hasMore: false,
		offset: 0,
		limit: 50,
		metadata: { resourceVersion: 'rv-list' }
	}
};
let detailResult = {
	resourceType: 'GitRepository',
	resource: { metadata: { name: 'demo', namespace: 'flux-system' } }
};
let detailServiceError: unknown = null;
let clusterReadShouldThrow = false;
const getDashboardCacheCalls: string[] = [];
const getDashboardCacheKeyCalls: Array<{ clusterId: string; role: string; userId: string }> = [];
const dashboardCacheEntries = new Map<string, unknown>();
let selectableClusters = [
	{
		id: IN_CLUSTER_ID,
		name: 'In-cluster',
		description: 'Runtime Kubernetes configuration',
		source: 'in-cluster' as const,
		isActive: true,
		currentContext: 'dev-context'
	},
	{
		id: 'cluster-a',
		name: 'Uploaded Cluster A',
		description: 'Uploaded kubeconfig',
		source: 'uploaded' as const,
		isActive: true,
		currentContext: null
	}
] as const;
const setDashboardCacheCalls: Array<{ key: string; value: unknown }> = [];
const requireClusterWideReadCalls: string[] = [];
const adminReadinessCalls: boolean[] = [];
const overviewCalls: Array<{ clusterId: string; role?: string; userId?: string }> = [];
let adminReadinessResult = {
	status: 'ready' as const,
	readyCount: 4,
	attentionCount: 0,
	actionRequiredCount: 0,
	steps: []
};

function getExpectedSelectableClustersContext() {
	if (healthShouldThrow) {
		return null;
	}

	const kubernetes = (healthResult as { kubernetes?: { currentContext?: string | null } })
		.kubernetes;
	return kubernetes?.currentContext ?? null;
}

function requireClusterContextMock(locals: App.Locals) {
	if (!locals.cluster) {
		throw { status: 400, body: { message: 'Cluster context required' } };
	}

	return locals.cluster;
}

function createUser() {
	return {
		id: 'user-1',
		username: 'alice',
		role: 'admin',
		email: null,
		isLocal: true,
		preferences: null
	};
}

beforeEach(() => {
	vi.resetModules();
	healthResult = {
		status: 'healthy',
		kubernetes: {
			connected: true,
			currentContext: 'dev-context',
			availableContexts: ['dev-context']
		}
	};
	healthShouldThrow = false;
	getFluxVersionForPage.mockReset().mockResolvedValue('v2.3.0');
	overviewResult = {
		partialFailure: true,
		results: [{ type: 'GitRepository', total: 3, healthy: 2, failed: 1, suspended: 0, unknown: 0 }],
		failures: [{ kind: 'GitRepository', namespace: 'apps', name: 'demo' }]
	};
	listResult = {
		resourceType: 'GitRepository',
		result: {
			items: [{ metadata: { name: 'demo' } }],
			total: 1,
			hasMore: false,
			offset: 0,
			limit: 50,
			metadata: { resourceVersion: 'rv-list' }
		}
	};
	detailResult = {
		resourceType: 'GitRepository',
		resource: { metadata: { name: 'demo', namespace: 'flux-system' } }
	};
	detailServiceError = null;
	clusterReadShouldThrow = false;
	getDashboardCacheCalls.length = 0;
	getDashboardCacheKeyCalls.length = 0;
	requireClusterWideReadCalls.length = 0;
	setDashboardCacheCalls.length = 0;
	adminReadinessCalls.length = 0;
	overviewCalls.length = 0;
	dashboardCacheEntries.clear();
	adminReadinessResult = {
		status: 'ready',
		readyCount: 4,
		attentionCount: 0,
		actionRequiredCount: 0,
		steps: []
	};
	selectableClusters = [
		{
			id: IN_CLUSTER_ID,
			name: 'In-cluster',
			description: 'Runtime Kubernetes configuration',
			source: 'in-cluster' as const,
			isActive: true,
			currentContext: 'dev-context'
		},
		{
			id: 'cluster-a',
			name: 'Uploaded Cluster A',
			description: 'Uploaded kubeconfig',
			source: 'uploaded' as const,
			isActive: true,
			currentContext: null
		}
	] as const;

	vi.doMock('#lib/server/flux/services.js', () => ({
		DEFAULT_FLUX_VERSION: 'v2.x.x',
		getFluxHealthSummary: async () => {
			if (healthShouldThrow) {
				throw { status: 503, body: { message: 'Unable to connect to Kubernetes cluster' } };
			}
			return healthResult;
		},
		getFluxVersionForPage,
		getFluxOverviewSummary: async ({ locals }: { locals: App.Locals }) => {
			overviewCalls.push({
				clusterId: locals.cluster ?? IN_CLUSTER_ID,
				role: locals.user?.role,
				userId: locals.user?.id
			});
			return overviewResult;
		},
		getFluxResourceDetail: async () => {
			if (detailServiceError) {
				throw detailServiceError;
			}
			return detailResult;
		},
		listFluxResourcesForType: async () => listResult
	}));

	vi.doMock('#lib/server/http/guards.js', () => ({
		requireClusterContext: (locals: App.Locals) => requireClusterContextMock(locals),
		requireClusterWideRead: async (locals: App.Locals) => {
			const clusterId = requireClusterContextMock(locals);
			if (!locals.user) {
				throw { status: 403, body: { message: 'Permission denied' } };
			}
			requireClusterWideReadCalls.push(clusterId);
			if (clusterReadShouldThrow) {
				throw { status: 403, body: { message: 'Permission denied' } };
			}
		},
		requireScopedPermission: async (locals: App.Locals) => {
			requireClusterContextMock(locals);
			if (!locals.user) {
				throw { status: 403, body: { message: 'Permission denied' } };
			}
		}
	}));

	vi.doMock('#lib/server/clusters.js', () => ({
		getSelectableClusters: async (currentContext?: string | null) => {
			const expectedContext = getExpectedSelectableClustersContext();
			if (currentContext !== expectedContext) {
				throw new Error(
					`Expected getSelectableClusters currentContext ${String(expectedContext)}, received ${String(currentContext)}`
				);
			}

			return selectableClusters;
		}
	}));

	vi.doMock('#lib/server/dashboard-cache.js', () => ({
		getDashboardCache: (key: string) => {
			getDashboardCacheCalls.push(key);
			return dashboardCacheEntries.get(key) ?? null;
		},
		getDashboardCacheKey: (parts: { clusterId: string; role: string; userId: string }) => {
			getDashboardCacheKeyCalls.push(parts);
			return `dashboard:user:${parts.userId}:role:${parts.role}:cluster:${parts.clusterId}`;
		},
		setDashboardCache: (key: string, value: unknown) => {
			dashboardCacheEntries.set(key, value);
			setDashboardCacheCalls.push({ key, value });
		}
	}));

	vi.doMock('#lib/server/metrics.js', () => ({
		loginAttemptsTotal: { labels: () => ({ inc: () => {} }) },
		sessionsCleanedUpTotal: { inc: () => {} }
	}));

	vi.doMock('#lib/server/admin-readiness.js', () => ({
		getAdminReadinessSummary: async () => {
			adminReadinessCalls.push(true);
			return adminReadinessResult;
		}
	}));
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.resetModules();
});

describe('migrated server loads', () => {
	async function loadDashboardPage(locals: App.Locals, parentClusterId = 'cluster-b') {
		const { load } = await import('../routes/+page.server.js');

		return await load({
			locals,
			parent: async () => ({
				health: {
					connected: true,
					currentClusterId: parentClusterId,
					currentClusterName: parentClusterId,
					availableClusters: []
				}
			}),
			setHeaders: () => {}
		} as Parameters<typeof load>[0]);
	}

	test('layout load gives signed-out visitors no cluster details', async () => {
		const { load } = await import('../routes/+layout.server.js');

		const result = await load({
			depends: () => {},
			locals: { cluster: 'cluster-a', requestId: 'req-1', session: null, user: null }
		} as Parameters<typeof load>[0]);

		expect(result).toMatchObject({
			health: { connected: false, currentClusterId: IN_CLUSTER_ID, availableClusters: [] },
			user: null
		});
	});

	test('layout load uses shared services and preserves health/version fallbacks', async () => {
		const { load } = await import('../routes/+layout.server.js');

		const success = await load({
			depends: () => {},
			locals: {
				cluster: 'cluster-a',
				requestId: 'req-1',
				session: null,
				user: createUser()
			}
		} as Parameters<typeof load>[0]);

		expect(success).toMatchObject({
			health: {
				connected: true,
				currentClusterId: 'cluster-a',
				currentClusterName: 'Uploaded Cluster A',
				availableClusters: [
					{
						id: IN_CLUSTER_ID,
						name: 'In-cluster'
					},
					{
						id: 'cluster-a',
						name: 'Uploaded Cluster A',
						connected: true
					}
				],
				error: undefined
			},
			fluxVersion: 'v2.3.0'
		});

		expect(getFluxVersionForPage).toHaveBeenCalledOnce();

		healthShouldThrow = true;

		const fallback = await load({
			depends: () => {},
			locals: {
				cluster: 'cluster-a',
				requestId: 'req-1',
				session: null,
				user: createUser()
			}
		} as Parameters<typeof load>[0]);

		expect(fallback).toMatchObject({
			health: {
				connected: false,
				currentClusterId: 'cluster-a',
				currentClusterName: 'Uploaded Cluster A',
				availableClusters: [
					{
						id: IN_CLUSTER_ID,
						name: 'In-cluster'
					},
					{
						id: 'cluster-a',
						name: 'Uploaded Cluster A'
					}
				],
				error: 'Failed to retrieve cluster health status'
			},
			fluxVersion: 'v2.x.x'
		});
		// Asking an unreachable cluster for its version would only hold up the page.
		expect(getFluxVersionForPage).toHaveBeenCalledOnce();

		healthShouldThrow = false;
		clusterReadShouldThrow = true;
		const forbidden = await load({
			depends: () => {},
			locals: { cluster: 'cluster-a', requestId: 'req-1', session: null, user: createUser() }
		} as Parameters<typeof load>[0]);
		expect(forbidden).toMatchObject({ health: { connected: true }, fluxVersion: 'v2.x.x' });
		expect(getFluxVersionForPage).toHaveBeenCalledOnce();
	});

	test('dashboard load uses overview service and preserves grouped counts plus cache writes', async () => {
		const result = await loadDashboardPage({
			cluster: 'cluster-a',
			requestId: 'req-1',
			session: null,
			user: createUser()
		} as App.Locals);

		const overview = await result.streamed.overview;
		const { groupCounts, failures } = overview;
		expect(result.clusterId).toBe('cluster-a');
		expect(result.adminReadiness).toEqual(adminReadinessResult);
		expect(groupCounts.Sources).toEqual({
			total: 3,
			healthy: 2,
			failed: 1,
			suspended: 0,
			unknown: 0,
			error: true
		});
		expect(failures).toEqual(overviewResult.failures);
		expect(setDashboardCacheCalls).toEqual([
			{
				key: 'dashboard:user:user-1:role:admin:cluster:cluster-a',
				value: overview
			}
		]);
		expect(getDashboardCacheKeyCalls).toEqual([
			{ userId: 'user-1', role: 'admin', clusterId: 'cluster-a' }
		]);
		expect(getDashboardCacheCalls).toEqual(['dashboard:user:user-1:role:admin:cluster:cluster-a']);
		expect(requireClusterWideReadCalls).toEqual(['cluster-a']);
		expect(adminReadinessCalls).toEqual([true]);
		expect(overviewCalls).toEqual([{ clusterId: 'cluster-a', role: 'admin', userId: 'user-1' }]);
	});

	test('dashboard load does not access cache before permission checks fail', async () => {
		clusterReadShouldThrow = true;
		const result = await loadDashboardPage(
			{
				cluster: 'cluster-a',
				requestId: 'req-1',
				session: null,
				user: createUser()
			} as App.Locals,
			'cluster-a'
		);

		expect(await result.streamed.overview).toEqual({ groupCounts: {}, failures: [] });
		expect(getDashboardCacheKeyCalls).toEqual([]);
		expect(getDashboardCacheCalls).toEqual([]);
		expect(setDashboardCacheCalls).toEqual([]);
		expect(requireClusterWideReadCalls).toEqual(['cluster-a']);
		expect(adminReadinessCalls).toEqual([true]);
		expect(overviewCalls).toEqual([]);
	});

	test('dashboard load does not include admin readiness for non-admin users', async () => {
		const result = await loadDashboardPage(
			{
				cluster: 'cluster-a',
				requestId: 'req-1',
				session: null,
				user: { ...createUser(), role: 'editor' }
			} as App.Locals,
			'cluster-a'
		);

		expect(result.adminReadiness).toBeUndefined();
		expect(adminReadinessCalls).toEqual([]);
	});

	test('dashboard cache isolates entries by user id', async () => {
		const cachedGroupCounts = {
			Sources: { total: 99, healthy: 99, failed: 0, suspended: 0, unknown: 0, error: false }
		};
		dashboardCacheEntries.set(
			'dashboard:user:user-1:role:admin:cluster:cluster-a',
			cachedGroupCounts
		);

		const cachedResult = await loadDashboardPage(
			{
				cluster: 'cluster-a',
				requestId: 'req-1',
				session: null,
				user: createUser()
			} as App.Locals,
			'cluster-a'
		);
		expect(await cachedResult.streamed.overview).toBe(cachedGroupCounts);

		const freshResult = await loadDashboardPage(
			{
				cluster: 'cluster-a',
				requestId: 'req-2',
				session: null,
				user: { ...createUser(), id: 'user-2', username: 'bob' }
			} as App.Locals,
			'cluster-a'
		);
		expect(await freshResult.streamed.overview).not.toBe(cachedGroupCounts);

		expect(getDashboardCacheCalls).toEqual([
			'dashboard:user:user-1:role:admin:cluster:cluster-a',
			'dashboard:user:user-2:role:admin:cluster:cluster-a'
		]);
		expect(overviewCalls).toEqual([{ clusterId: 'cluster-a', role: 'admin', userId: 'user-2' }]);
	});

	test('dashboard cache isolates entries by role', async () => {
		const cachedGroupCounts = {
			Sources: { total: 7, healthy: 7, failed: 0, suspended: 0, unknown: 0, error: false }
		};
		dashboardCacheEntries.set(
			'dashboard:user:user-1:role:admin:cluster:cluster-a',
			cachedGroupCounts
		);

		const adminResult = await loadDashboardPage(
			{
				cluster: 'cluster-a',
				requestId: 'req-1',
				session: null,
				user: createUser()
			} as App.Locals,
			'cluster-a'
		);
		expect(await adminResult.streamed.overview).toBe(cachedGroupCounts);

		const editorResult = await loadDashboardPage(
			{
				cluster: 'cluster-a',
				requestId: 'req-2',
				session: null,
				user: { ...createUser(), role: 'editor' }
			} as App.Locals,
			'cluster-a'
		);
		expect(await editorResult.streamed.overview).not.toBe(cachedGroupCounts);

		expect(getDashboardCacheCalls).toEqual([
			'dashboard:user:user-1:role:admin:cluster:cluster-a',
			'dashboard:user:user-1:role:editor:cluster:cluster-a'
		]);
		expect(overviewCalls).toEqual([{ clusterId: 'cluster-a', role: 'editor', userId: 'user-1' }]);
	});

	test('dashboard cache isolates entries by locals.cluster instead of parent health cluster', async () => {
		const cachedGroupCounts = {
			Sources: { total: 5, healthy: 5, failed: 0, suspended: 0, unknown: 0, error: false }
		};
		dashboardCacheEntries.set(
			'dashboard:user:user-1:role:admin:cluster:cluster-a',
			cachedGroupCounts
		);

		const result = await loadDashboardPage(
			{
				cluster: 'cluster-b',
				requestId: 'req-1',
				session: null,
				user: createUser()
			} as App.Locals,
			'cluster-a'
		);
		expect(await result.streamed.overview).not.toBe(cachedGroupCounts);

		expect(getDashboardCacheKeyCalls).toEqual([
			{ userId: 'user-1', role: 'admin', clusterId: 'cluster-b' }
		]);
		expect(getDashboardCacheCalls).toEqual(['dashboard:user:user-1:role:admin:cluster:cluster-b']);
		expect(overviewCalls).toEqual([{ clusterId: 'cluster-b', role: 'admin', userId: 'user-1' }]);
	});

	test('resource list load calls the shared service and keeps the UI-facing shape', async () => {
		const { load } = await import('../routes/resources/[type]/+page.server.js');

		const result = await load({
			depends: () => {},
			locals: { cluster: 'cluster-a', requestId: 'req-1', session: null, user: createUser() },
			params: { type: 'gitrepositories' },
			url: new URL('http://localhost/resources/gitrepositories?sortBy=name&sortOrder=desc')
		} as Parameters<typeof load>[0]);

		expect(result).toMatchObject({
			clusterId: 'cluster-a',
			resourceType: 'gitrepositories',
			resources: [{ metadata: { name: 'demo' } }],
			total: 1,
			sortBy: 'name',
			sortOrder: 'desc',
			error: null
		});
	});

	test('empty OCI repository lists render as an empty state without an error', async () => {
		listResult = {
			resourceType: 'OCIRepository',
			result: {
				items: [],
				total: 0,
				hasMore: false,
				offset: 0,
				limit: 0,
				metadata: { resourceVersion: 'rv-empty' }
			}
		};
		const { load } = await import('../routes/resources/[type]/+page.server.js');

		const result = await load({
			depends: () => {},
			locals: { cluster: 'cluster-a', requestId: 'req-1', session: null, user: createUser() },
			params: { type: 'ocirepositories' },
			url: new URL('http://localhost/resources/ocirepositories')
		} as Parameters<typeof load>[0]);

		expect(result).toMatchObject({
			resourceType: 'ocirepositories',
			resources: [],
			total: 0,
			error: null
		});
	});

	test('resource detail load calls the shared service and preserves 404/error semantics', async () => {
		const { load } = await import('../routes/resources/[type]/[namespace]/[name]/+page.server.js');

		const result = await load({
			depends: () => {},
			locals: { cluster: 'cluster-a', requestId: 'req-1', session: null, user: createUser() },
			params: { type: 'gitrepositories', namespace: 'flux-system', name: 'demo' }
		} as Parameters<typeof load>[0]);

		expect(result).toMatchObject({
			clusterId: 'cluster-a',
			resourceType: 'gitrepositories',
			namespace: 'flux-system',
			name: 'demo',
			resource: { metadata: { name: 'demo', namespace: 'flux-system' } }
		});

		await expect(
			load({
				depends: () => {},
				locals: { cluster: 'cluster-a', requestId: 'req-1', session: null, user: createUser() },
				params: { type: 'gitrepositories', namespace: 'apps/gitrepositories/a', name: 'demo' }
			} as Parameters<typeof load>[0])
		).rejects.toMatchObject({ status: 400 });

		detailServiceError = { status: 404, body: { message: 'upstream missing' } };
		const { load: load404 } =
			await import('../routes/resources/[type]/[namespace]/[name]/+page.server.js');
		await expect(
			load404({
				depends: () => {},
				locals: {
					cluster: 'cluster-a',
					requestId: 'req-1',
					session: null,
					user: createUser()
				},
				params: { type: 'gitrepositories', namespace: 'flux-system', name: 'demo' }
			} as Parameters<typeof load404>[0])
		).rejects.toMatchObject({
			status: 404,
			body: { message: 'Resource not found: flux-system/demo' }
		});

		detailServiceError = { status: 500, body: { message: 'service exploded' } };
		const { load: load500 } =
			await import('../routes/resources/[type]/[namespace]/[name]/+page.server.js');
		await expect(
			load500({
				depends: () => {},
				locals: {
					cluster: 'cluster-a',
					requestId: 'req-1',
					session: null,
					user: createUser()
				},
				params: { type: 'gitrepositories', namespace: 'flux-system', name: 'demo' }
			} as Parameters<typeof load500>[0])
		).rejects.toMatchObject({
			status: 500,
			body: { message: 'service exploded' }
		});
	});
});
