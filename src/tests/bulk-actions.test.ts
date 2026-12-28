import { afterAll, describe, expect, test, vi } from 'vitest';
import type { FluxResource } from '../lib/types/flux.js';
import type {
	BatchOperationResponse,
	BatchResourceItem
} from '../lib/components/flux/bulk-actions.js';

vi.mock('$app/env', () => ({ dev: false }));
vi.mock('$app/env/public', () => ({ PUBLIC_LOG_LEVEL: undefined }));

const { clusterStore } = await import('../lib/stores/cluster.svelte.js');
const { buildRetryPayload, partitionBatchOperationResult, runBatchOperation } =
	await import('../lib/components/flux/bulk-actions.js');

function createResource(name: string, namespace: string): FluxResource {
	return {
		kind: 'Kustomization',
		metadata: {
			name,
			namespace,
			uid: `${namespace}-${name}`
		}
	} as FluxResource;
}

describe('partitionBatchOperationResult', () => {
	test('all-success clears selection', () => {
		const selectedResources = [createResource('app-a', 'flux-system')];
		const response: BatchOperationResponse = {
			results: [
				{
					resource: { type: 'Kustomization', namespace: 'flux-system', name: 'app-a' },
					success: true,
					message: 'ok'
				}
			],
			summary: { total: 1, successful: 1, failed: 0 }
		};

		const result = partitionBatchOperationResult(selectedResources, response);

		expect(result.allSucceeded).toBe(true);
		expect(result.nextSelectedResources).toEqual([]);
	});

	test('partial failure keeps only failed resources selected', () => {
		const selectedResources = [
			createResource('app-a', 'flux-system'),
			createResource('app-b', 'default')
		];
		const response: BatchOperationResponse = {
			results: [
				{
					resource: { type: 'Kustomization', namespace: 'flux-system', name: 'app-a' },
					success: true,
					message: 'ok'
				},
				{
					resource: { type: 'Kustomization', namespace: 'default', name: 'app-b' },
					success: false,
					message: 'permission denied'
				}
			],
			summary: { total: 2, successful: 1, failed: 1 }
		};

		const result = partitionBatchOperationResult(selectedResources, response);

		expect(result.allSucceeded).toBe(false);
		expect(result.allFailed).toBe(false);
		expect(result.nextSelectedResources.map((resource) => resource.metadata.name)).toEqual([
			'app-b'
		]);
		expect(result.failedResources[0]?.message).toBe('permission denied');
	});

	test('matches failed resource by namespace and name when names overlap', () => {
		const selectedResources = [
			createResource('app-x', 'flux-system'),
			createResource('app-x', 'default')
		];
		const response: BatchOperationResponse = {
			results: [
				{
					resource: { type: 'Kustomization', namespace: 'flux-system', name: 'app-x' },
					success: true,
					message: 'ok'
				},
				{
					resource: { type: 'Kustomization', namespace: 'default', name: 'app-x' },
					success: false,
					message: 'rbac denied'
				}
			],
			summary: { total: 2, successful: 1, failed: 1 }
		};

		const result = partitionBatchOperationResult(selectedResources, response);

		expect(result.nextSelectedResources).toEqual([selectedResources[1]]);
		expect(result.failedResources).toHaveLength(1);
		expect(result.failedResources[0]?.resource.namespace).toBe('default');
		expect(result.failedResources[0]?.resource.name).toBe('app-x');
	});

	test('derives aggregate flags from per-resource results instead of summary', () => {
		const selectedResources = [createResource('app-a', 'flux-system')];
		const response: BatchOperationResponse = {
			results: [
				{
					resource: { type: 'Kustomization', namespace: 'flux-system', name: 'app-a' },
					success: true,
					message: 'ok'
				}
			],
			summary: { total: 1, successful: 0, failed: 1 }
		};

		const result = partitionBatchOperationResult(selectedResources, response);

		expect(result.allSucceeded).toBe(true);
		expect(result.allFailed).toBe(false);
	});

	test('all-failure keeps the full original selection', () => {
		const selectedResources = [
			createResource('app-a', 'flux-system'),
			createResource('app-b', 'default')
		];
		const response: BatchOperationResponse = {
			results: [
				{
					resource: { type: 'Kustomization', namespace: 'flux-system', name: 'app-a' },
					success: false,
					message: 'timeout'
				},
				{
					resource: { type: 'Kustomization', namespace: 'default', name: 'app-b' },
					success: false,
					message: 'permission denied'
				}
			],
			summary: { total: 2, successful: 0, failed: 2 }
		};

		const result = partitionBatchOperationResult(selectedResources, response);

		expect(result.allFailed).toBe(true);
		expect(result.nextSelectedResources.map((resource) => resource.metadata.name)).toEqual([
			'app-a',
			'app-b'
		]);
	});

	test('retry payload includes only failed resources', () => {
		const selectedResources = [
			createResource('app-a', 'flux-system'),
			createResource('app-b', 'default')
		];
		const response: BatchOperationResponse = {
			results: [
				{
					resource: { type: 'Kustomization', namespace: 'flux-system', name: 'app-a' },
					success: true,
					message: 'ok'
				},
				{
					resource: { type: 'Kustomization', namespace: 'default', name: 'app-b' },
					success: false,
					message: 'still failing'
				}
			],
			summary: { total: 2, successful: 1, failed: 1 }
		};

		const result = partitionBatchOperationResult(selectedResources, response);

		expect(buildRetryPayload(result.failedResources)).toEqual([
			{ type: 'Kustomization', namespace: 'default', name: 'app-b' }
		]);
	});
});

test('runs a large selection in parts and keeps a refused part for a retry', async () => {
	const selection = Array.from({ length: 250 }, (_, index) => createResource(`app-${index}`, 'x'));
	const parts: number[] = [];
	const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
		const { resources } = JSON.parse(String(init?.body)) as { resources: BatchResourceItem[] };
		parts.push(resources.length);
		if (parts.length === 2) return Response.json({ message: 'Too many requests' }, { status: 429 });
		return Response.json({
			results: resources.map((resource) => ({ resource, success: true, message: 'ok' }))
		});
	});

	clusterStore.setCurrent('prod/ü');
	const onProgress = vi.fn();
	const response = await runBatchOperation('suspend', selection, {
		clusterId: 'prod/ü',
		csrfToken: 'csrf-token',
		onProgress,
		fetcher
	});

	expect(parts).toEqual([100, 100, 50]);
	expect(onProgress.mock.calls).toEqual([[100], [200], [250]]);
	const clusters = fetcher.mock.calls.map(([, init]) =>
		new Headers(init?.headers).get('X-Gyre-Cluster')
	);
	expect(clusters).toEqual(Array(3).fill('prod%2F%C3%BC'));
	expect(response.summary).toEqual({ total: 250, successful: 150, failed: 100 });
	expect(response.refusal).toBe('Too many requests');
	const { failedResources, nextSelectedResources } = partitionBatchOperationResult(
		selection,
		response
	);
	expect(nextSelectedResources).toEqual(selection.slice(100, 200));
	expect(failedResources[0].message).toBe('Too many requests');
});

afterAll(() => {
	vi.restoreAllMocks();
	vi.resetModules();
});
