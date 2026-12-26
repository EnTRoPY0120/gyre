import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createKubernetesErrorsModuleStub } from './helpers/module-stubs';
import {
	DEFAULT_FLUX_VERSION,
	getFluxDeploymentVersion,
	getFluxNamespaceVersion
} from '../lib/server/flux/version-helpers.js';

const validateKubeConfig = vi.fn<() => Promise<boolean>>();
let listDeploymentsImpl = async () => ({
	items: [
		{ metadata: { labels: { 'app.kubernetes.io/version': 'v2.3.0' }, name: 'source-controller' } }
	]
});
let readNamespaceImpl = async () => ({
	metadata: { labels: { 'app.kubernetes.io/version': 'v2.2.0' } }
});
let listFluxResourcesImpl = async (_type: string) => ({
	items: [],
	limit: 50,
	hasMore: false,
	metadata: { resourceVersion: 'rv-1' },
	offset: 0,
	total: 0
});
let getFluxResourceImpl = async () => ({
	apiVersion: 'source.toolkit.fluxcd.io/v1',
	kind: 'GitRepository',
	metadata: { name: 'demo', namespace: 'flux-system', resourceVersion: 'rv-2' }
});
let getFluxResourceStatusImpl = async () => ({
	metadata: { name: 'demo', namespace: 'flux-system', resourceVersion: 'rv-status' },
	status: { observedGeneration: 1 }
});

beforeEach(() => {
	vi.resetModules();
	validateKubeConfig.mockReset().mockResolvedValue(true);
	listDeploymentsImpl = async () => ({
		items: [
			{ metadata: { labels: { 'app.kubernetes.io/version': 'v2.3.0' }, name: 'source-controller' } }
		]
	});
	readNamespaceImpl = async () => ({
		metadata: { labels: { 'app.kubernetes.io/version': 'v2.2.0' } }
	});
	listFluxResourcesImpl = async (type: string) => {
		if (type === 'GitRepository') {
			return {
				items: [
					{
						metadata: { name: 'healthy', resourceVersion: 'rv-1' },
						status: { conditions: [{ status: 'True', type: 'Ready' }] }
					},
					{
						metadata: { name: 'failed', namespace: 'apps' },
						status: {
							conditions: [
								{ status: 'True', type: 'Stalled', reason: 'Stalled', message: 'gave up' },
								{
									status: 'False',
									type: 'Ready',
									reason: 'GitOperationFailed',
									message: 'authentication required',
									lastTransitionTime: '2026-12-23T08:00:00Z'
								}
							]
						}
					},
					{ metadata: { name: 'reports-no-status' } }
				],
				limit: 50,
				hasMore: false,
				metadata: { resourceVersion: 'rv-1' },
				offset: 0,
				total: 2
			};
		}

		throw new Error('overview failure');
	};
	getFluxResourceImpl = async () => ({
		apiVersion: 'source.toolkit.fluxcd.io/v1',
		kind: 'GitRepository',
		metadata: { name: 'demo', namespace: 'flux-system', resourceVersion: 'rv-2' }
	});
	getFluxResourceStatusImpl = async () => ({
		metadata: { name: 'demo', namespace: 'flux-system', resourceVersion: 'rv-status' },
		status: { observedGeneration: 1 }
	});

	vi.doMock('#lib/server/kubernetes/config.js', () => ({
		validateKubeConfig
	}));

	vi.doMock('#lib/server/kubernetes/client.js', () => ({
		getFluxResource: (...args: unknown[]) => getFluxResourceImpl(...args),
		getFluxResourceStatus: (...args: unknown[]) => getFluxResourceStatusImpl(...args),
		getKubeConfig: async (clusterId: string) => ({
			getCurrentCluster: () => ({ server: `https://${clusterId}.example.com` }),
			getContexts: () => [{ name: 'dev-context' }, { name: 'staging-context' }],
			getCurrentContext: () => 'dev-context',
			makeApiClient: (clientType: { name?: string }) => {
				if (clientType.name?.includes('AppsV1Api')) {
					return {
						listNamespacedDeployment: (...args: unknown[]) => listDeploymentsImpl(...args)
					};
				}

				return {
					readNamespace: (...args: unknown[]) => readNamespaceImpl(...args)
				};
			}
		}),
		getPoolMetrics: () => ({
			evictions: 1,
			hits: 2,
			misses: 3,
			poolSizes: { appsV1: 1, coreV1: 1, customObjects: 1 }
		}),
		listFluxResources: (...args: unknown[]) => listFluxResourcesImpl(...args)
	}));

	vi.doMock('#lib/server/kubernetes/errors.js', () => createKubernetesErrorsModuleStub());

	vi.doMock('#lib/server/kubernetes/flux/resources.js', () => ({
		getAllResourcePlurals: () => ['gitrepositories'],
		getAllResourceTypes: () => ['GitRepository', 'Kustomization'],
		resolveFluxResourceType: (resourceType: string) =>
			resourceType === 'gitrepositories' || resourceType === 'GitRepository'
				? 'GitRepository'
				: undefined
	}));

	vi.doMock('#lib/server/logger.js', () => ({
		logger: {
			error: () => {},
			warn: () => {}
		}
	}));
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.resetModules();
});

const localsFor = (cluster: string) =>
	({ cluster, requestId: 'req-1', session: null, user: null }) as App.Locals;

describe('flux shared services', () => {
	test('selects Flux deployment and namespace version labels predictably', () => {
		expect(
			getFluxDeploymentVersion([
				{ metadata: { name: 'other-controller', labels: { 'app.kubernetes.io/version': 'v1' } } },
				{
					metadata: {
						name: 'source-controller',
						labels: { 'app.kubernetes.io/version': 'v2' }
					}
				}
			])
		).toBe('v2');
		expect(
			getFluxDeploymentVersion([
				{ metadata: { name: 'other-controller', labels: { 'app.kubernetes.io/version': 'v1' } } }
			])
		).toBeUndefined();
		expect(getFluxDeploymentVersion([])).toBeUndefined();
		expect(getFluxNamespaceVersion({ 'app.kubernetes.io/version': 'v2.4.0' })).toBe('v2.4.0');
		expect(getFluxNamespaceVersion()).toBe(DEFAULT_FLUX_VERSION);
	});

	test('returns basic health for unauthenticated callers when details are not requested', async () => {
		const { getFluxHealthSummary } = await import('#lib/server/flux/services.js');

		await expect(
			getFluxHealthSummary({
				locals: { cluster: 'cluster-a', requestId: 'req-1', session: null, user: null },
				includeDetails: false
			})
		).resolves.toEqual({ status: 'healthy' });
	});

	test('returns detailed health metadata when requested', async () => {
		const { getFluxHealthSummary } = await import('#lib/server/flux/services.js');

		const result = await getFluxHealthSummary({
			locals: { cluster: 'cluster-a', requestId: 'req-1', session: null, user: null },
			includeDetails: true
		});

		expect(result).toEqual({
			status: 'healthy',
			kubernetes: {
				connected: true,
				configStrategy: 'local-kubeconfig',
				configSource: 'kubeconfig',
				currentContext: 'dev-context',
				availableContexts: ['dev-context', 'staging-context'],
				connectionPool: {
					evictions: 1,
					hits: 2,
					misses: 3,
					poolSizes: { appsV1: 1, coreV1: 1, customObjects: 1 }
				}
			}
		});
	});

	test('a page waits a short time only, and a slow answer counts for the next page', async () => {
		vi.useFakeTimers();
		const { getFluxHealthSummary } = await import('#lib/server/flux/services.js');
		const answerAfter = (ms: number, connected: boolean) =>
			validateKubeConfig.mockImplementationOnce(
				() => new Promise((resolve) => setTimeout(resolve, ms, connected))
			);
		/** What a page shows, and how long it waited for that. */
		async function loadPage() {
			const start = Date.now();
			const page = getFluxHealthSummary({
				locals: localsFor('cluster-a'),
				includeDetails: false,
				quick: true
			}).then(
				() => ({ connected: true, waited: Date.now() - start }),
				() => ({ connected: false, waited: Date.now() - start })
			);
			await vi.advanceTimersByTimeAsync(10_000);
			return page;
		}

		// The page does not wait for the answer, but the next one has it.
		answerAfter(8000, true);
		expect(await loadPage()).toEqual({ connected: false, waited: 3000 });
		expect(await loadPage()).toEqual({ connected: true, waited: 0 });

		// The answer is old, and the cluster needs 15 seconds to fail.
		await vi.advanceTimersByTimeAsync(20_000);
		answerAfter(15_000, false);
		expect(await loadPage()).toEqual({ connected: true, waited: 3000 });
		expect(await loadPage()).toEqual({ connected: true, waited: 3000 });
		expect(await loadPage()).toEqual({ connected: false, waited: 0 });
		expect(validateKubeConfig).toHaveBeenCalledTimes(2);

		// The cluster is back, but slow.
		await vi.advanceTimersByTimeAsync(30_000);
		answerAfter(2000, true);
		expect(await loadPage()).toEqual({ connected: true, waited: 2000 });

		// After a long time the last answer says nothing any more.
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		answerAfter(15_000, true);
		expect(await loadPage()).toEqual({ connected: false, waited: 3000 });
	});

	test('pages ask each cluster for its Flux version once', async () => {
		vi.useFakeTimers();
		const listDeployments = vi.fn(listDeploymentsImpl);
		listDeploymentsImpl = listDeployments;
		const { getFluxVersionForPage } = await import('#lib/server/flux/services.js');

		expect(await getFluxVersionForPage(localsFor('cluster-a'))).toBe('v2.3.0');
		expect(await getFluxVersionForPage(localsFor('cluster-a'))).toBe('v2.3.0');
		expect(listDeployments).toHaveBeenCalledTimes(1);

		listDeployments.mockRejectedValueOnce(new Error('forbidden'));
		expect(await getFluxVersionForPage(localsFor('cluster-b'))).toBe('v2.x.x');
		expect(await getFluxVersionForPage(localsFor('cluster-b'))).toBe('v2.x.x');
		expect(listDeployments).toHaveBeenCalledTimes(2);

		await vi.advanceTimersByTimeAsync(30_000);
		expect(await getFluxVersionForPage(localsFor('cluster-b'))).toBe('v2.3.0');

		// A known version stays when the cluster does not tell it any more.
		await vi.advanceTimersByTimeAsync(5 * 60_000);
		listDeployments.mockRejectedValueOnce(new Error('forbidden'));
		expect(await getFluxVersionForPage(localsFor('cluster-b'))).toBe('v2.3.0');
	});

	test('falls back to the default Flux version when Flux namespace/deployments are missing', async () => {
		listDeploymentsImpl = async () => {
			throw Object.assign(new Error('not found'), { code: 404 });
		};
		const { getFluxInstalledVersion, DEFAULT_FLUX_VERSION } =
			await import('#lib/server/flux/services.js');

		await expect(
			getFluxInstalledVersion({
				locals: { cluster: 'cluster-a', requestId: 'req-1', session: null, user: null }
			})
		).resolves.toEqual({ version: DEFAULT_FLUX_VERSION });
	});

	test('reads the Flux version in the namespace from FLUX_NAMESPACE', async () => {
		vi.stubEnv('FLUX_NAMESPACE', 'flux');
		const listDeployments = vi.fn(listDeploymentsImpl);
		listDeploymentsImpl = listDeployments;
		const { getFluxInstalledVersion } = await import('#lib/server/flux/services.js');

		await getFluxInstalledVersion({
			locals: { cluster: 'cluster-a', requestId: 'req-1', session: null, user: null }
		});
		expect(listDeployments).toHaveBeenCalledWith({ namespace: 'flux' }, expect.anything());
	});

	test('surfaces non-benign Flux version lookup failures', async () => {
		listDeploymentsImpl = async () => {
			throw new Error('boom');
		};
		const { getFluxInstalledVersion } = await import('#lib/server/flux/services.js');

		await expect(
			getFluxInstalledVersion({
				locals: { cluster: 'cluster-a', requestId: 'req-1', session: null, user: null }
			})
		).rejects.toThrow('boom');
	});

	test('reports partial overview failures while keeping successful summaries', async () => {
		const { getFluxOverviewSummary } = await import('#lib/server/flux/services.js');

		const result = await getFluxOverviewSummary({
			locals: { cluster: 'cluster-a', requestId: 'req-1', session: null, user: null }
		});

		expect(result.partialFailure).toBe(true);
		expect(result.results).toEqual([
			{
				type: 'GitRepository',
				total: 3,
				healthy: 1,
				failed: 1,
				suspended: 0,
				unknown: 1
			}
		]);
		expect(result.failures).toEqual([
			{
				kind: 'GitRepository',
				namespace: 'apps',
				name: 'failed',
				reason: 'GitOperationFailed',
				message: 'authentication required',
				since: '2026-12-23T08:00:00Z'
			}
		]);
	});

	test('counts Flux kinds that are not installed as none, without a warning', async () => {
		const { KubernetesError } = await import('#lib/server/kubernetes/errors.js');
		const { logger } = await import('#lib/server/logger.js');
		const warn = vi.spyOn(logger, 'warn');
		listFluxResourcesImpl = async () => {
			throw new KubernetesError('this resource type is not installed', 404, 'NotFound');
		};
		const { getFluxOverviewSummary } = await import('#lib/server/flux/services.js');

		const result = await getFluxOverviewSummary({
			locals: { cluster: 'cluster-a', requestId: 'req-1', session: null, user: null }
		});

		expect(result.partialFailure).toBe(false);
		expect(result.results.map(({ type, total }) => [type, total])).toEqual([
			['GitRepository', 0],
			['Kustomization', 0]
		]);
		expect(warn).not.toHaveBeenCalled();
	});

	test('lists resources with resourceVersion metadata for etag passthrough', async () => {
		listFluxResourcesImpl = async () => ({
			items: [{ metadata: { name: 'demo' } }],
			limit: 50,
			hasMore: false,
			metadata: { resourceVersion: 'rv-list' },
			offset: 0,
			total: 1
		});
		const { listFluxResourcesForType } = await import('#lib/server/flux/services.js');

		const result = await listFluxResourcesForType({
			locals: { cluster: 'cluster-a', requestId: 'req-1', session: null, user: null },
			query: { limit: 25 },
			resourceType: 'gitrepositories'
		});

		expect(result).toEqual({
			resourceType: 'GitRepository',
			result: {
				items: [{ metadata: { name: 'demo' } }],
				limit: 50,
				hasMore: false,
				metadata: { resourceVersion: 'rv-list' },
				offset: 0,
				total: 1
			}
		});
	});

	test('returns detail data for status-only lookups and preserves resourceVersion', async () => {
		const { getFluxResourceDetail } = await import('#lib/server/flux/services.js');

		const result = await getFluxResourceDetail({
			locals: { cluster: 'cluster-a', requestId: 'req-1', session: null, user: null },
			name: 'demo',
			namespace: 'flux-system',
			resourceType: 'gitrepositories',
			statusOnly: true
		});

		expect(result).toEqual({
			resourceType: 'GitRepository',
			resource: {
				metadata: { name: 'demo', namespace: 'flux-system', resourceVersion: 'rv-status' },
				status: { observedGeneration: 1 }
			}
		});
	});

	test('surfaces resource-not-found errors from detail lookups', async () => {
		getFluxResourceImpl = async () => {
			throw {
				status: 404,
				body: { message: 'GitRepository not found: flux-system/demo' }
			};
		};
		const { getFluxResourceDetail } = await import('#lib/server/flux/services.js');

		await expect(
			getFluxResourceDetail({
				locals: { cluster: 'cluster-a', requestId: 'req-1', session: null, user: null },
				name: 'demo',
				namespace: 'flux-system',
				resourceType: 'gitrepositories',
				statusOnly: false
			})
		).rejects.toEqual({
			status: 404,
			body: { message: 'GitRepository not found: flux-system/demo' }
		});
	});
});
