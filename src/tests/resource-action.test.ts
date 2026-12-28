import { describe, expect, test, vi } from 'vitest';
import {
	executeResourceAction,
	executeOptimisticResourceAction,
	postResourceAction
} from '../lib/components/flux/resource-action.js';

const request = {
	clusterId: 'in-cluster',
	type: 'GitRepository',
	namespace: 'flux system',
	name: 'source/app',
	action: 'reconcile' as const,
	csrfToken: 'csrf-token'
};

const resource = {
	apiVersion: 'source.toolkit.fluxcd.io/v1',
	kind: 'GitRepository',
	metadata: { name: 'source', namespace: 'flux-system' },
	spec: { suspend: false }
} as never;

describe('postResourceAction', () => {
	test('encodes resource identity and sends the CSRF token', async () => {
		const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));

		await expect(postResourceAction(request, fetcher)).resolves.toBeUndefined();
		expect(fetcher).toHaveBeenCalledWith(
			'/api/v1/flux/GitRepository/flux%20system/source%2Fapp/reconcile',
			{
				method: 'POST',
				headers: { 'x-csrf-token': 'csrf-token', 'X-Gyre-Cluster': 'in-cluster' }
			}
		);
	});

	test('surfaces the endpoint message for failed requests', async () => {
		const fetcher = vi
			.fn()
			.mockResolvedValue(
				new Response(JSON.stringify({ message: 'Resource is suspended' }), { status: 409 })
			);

		await expect(postResourceAction(request, fetcher)).rejects.toThrow('Resource is suspended');
	});

	test('uses a stable fallback for non-JSON failed requests', async () => {
		const fetcher = vi.fn().mockResolvedValue(new Response('failure', { status: 500 }));

		await expect(postResourceAction(request, fetcher)).rejects.toThrow(
			'Failed to reconcile resource'
		);
	});

	test('executes mutation and refresh without scheduling a retry on success', async () => {
		const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
		const invalidate = vi.fn().mockResolvedValue(undefined);
		const scheduleRetry = vi.fn();

		await expect(
			executeResourceAction(request, 'flux:resource:key', invalidate, scheduleRetry, fetcher)
		).resolves.toEqual({ mutationError: null, invalidateError: null });
		expect(invalidate).toHaveBeenCalledWith('flux:resource:key');
		expect(scheduleRetry).not.toHaveBeenCalled();
	});

	test('returns mutation errors without refreshing', async () => {
		const fetcher = vi
			.fn()
			.mockResolvedValue(
				new Response(JSON.stringify({ message: 'Mutation failed' }), { status: 500 })
			);
		const invalidate = vi.fn();

		const result = await executeResourceAction(request, 'key', invalidate, vi.fn(), fetcher);

		expect(result.mutationError?.message).toBe('Mutation failed');
		expect(result.invalidateError).toBeNull();
		expect(invalidate).not.toHaveBeenCalled();
	});

	test('returns refresh errors and schedules a retry callback', async () => {
		const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
		const invalidate = vi.fn().mockRejectedValue(new Error('Refresh failed'));
		const scheduleRetry = vi.fn();

		const result = await executeResourceAction(request, 'key', invalidate, scheduleRetry, fetcher);

		expect(result).toMatchObject({
			mutationError: null,
			invalidateError: new Error('Refresh failed')
		});
		expect(scheduleRetry).toHaveBeenCalledWith(expect.any(Function));
	});
});

describe('executeOptimisticResourceAction', () => {
	test('drops an optimistic suspend when mutation fails, and does not put the old copy back', async () => {
		const setResource = vi.fn();
		const dropResource = vi.fn();
		const fetcher = vi
			.fn()
			.mockResolvedValue(
				new Response(JSON.stringify({ message: 'Mutation failed' }), { status: 500 })
			);

		const result = await executeOptimisticResourceAction({
			request: { ...request, action: 'suspend' },
			resource,
			cacheKey: 'key',
			invalidateResource: vi.fn(),
			scheduleRetry: vi.fn(),
			setResource,
			dropResource,
			fetcher
		});

		expect(result.feedback).toMatchObject({ rollbackOptimistic: true, tone: 'error' });
		expect(setResource.mock.calls).toEqual([
			[expect.objectContaining({ spec: { suspend: true } })]
		]);
		expect(dropResource).toHaveBeenCalledOnce();
	});

	test('does not apply an optimistic update for reconcile', async () => {
		const setResource = vi.fn();
		const invalidateResource = vi.fn().mockResolvedValue(undefined);
		const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));

		await executeOptimisticResourceAction({
			request,
			resource,
			cacheKey: 'key',
			invalidateResource,
			scheduleRetry: vi.fn(),
			setResource,
			dropResource: vi.fn(),
			fetcher
		});

		expect(setResource).not.toHaveBeenCalled();
		expect(invalidateResource).toHaveBeenCalledWith('key');
	});
});
