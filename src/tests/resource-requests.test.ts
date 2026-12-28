import { describe, expect, test, vi } from 'vitest';
import { validateRollbackRequestBody } from '../lib/server/flux/use-cases/rollback-validation.js';
import {
	loadManagedObjects,
	loadResourceEvents,
	loadResourceHistory,
	loadResourceLogs,
	requestResourceRollback
} from '../routes/resources/[type]/[namespace]/[name]/resource-requests.js';

describe('resource detail loaders', () => {
	test('loads events and history with the abort signal', async () => {
		const fetcher = vi
			.fn()
			.mockResolvedValueOnce(new Response(JSON.stringify({ events: [] }), { status: 200 }))
			.mockResolvedValueOnce(new Response(JSON.stringify({ timeline: [] }), { status: 200 }));
		const signal = new AbortController().signal;

		await expect(loadResourceEvents('/events', signal, fetcher)).resolves.toEqual({
			response: { events: [] }
		});
		await expect(loadResourceHistory('/history', signal, fetcher)).resolves.toEqual({
			response: { timeline: [] }
		});
		expect(fetcher).toHaveBeenNthCalledWith(1, '/events', { signal });
		expect(fetcher).toHaveBeenNthCalledWith(2, '/history', { signal });
	});

	test('normalizes event and history failures', async () => {
		const fetcher = vi
			.fn()
			.mockResolvedValueOnce(
				new Response('<html>Error page of a proxy</html>', {
					status: 503,
					statusText: 'Unavailable',
					headers: { 'content-type': 'text/html' }
				})
			)
			.mockRejectedValueOnce(new Error('Network unavailable'));

		await expect(
			loadResourceEvents('/events', new AbortController().signal, fetcher)
		).resolves.toEqual({ error: { message: 'Failed to fetch events: Unavailable' } });
		await expect(
			loadResourceHistory('/history', new AbortController().signal, fetcher)
		).resolves.toEqual({ error: { message: 'Network unavailable' } });
	});
});

describe('loadResourceLogs', () => {
	test('passes the abort signal and returns normalized logs', async () => {
		const fetcher = vi
			.fn()
			.mockResolvedValue(new Response(JSON.stringify({ logs: 'line 1\nline 2' }), { status: 200 }));
		const signal = new AbortController().signal;

		await expect(loadResourceLogs('/logs', signal, fetcher)).resolves.toEqual({
			response: { logs: 'line 1\nline 2' }
		});
		expect(fetcher).toHaveBeenCalledWith('/logs', { signal });
	});

	test('returns API messages for failed JSON responses', async () => {
		const fetcher = vi.fn().mockResolvedValue(
			new Response(JSON.stringify({ message: 'Controller is unavailable' }), {
				status: 503,
				headers: { 'content-type': 'application/json' }
			})
		);

		await expect(loadResourceLogs('/logs', new AbortController().signal, fetcher)).resolves.toEqual(
			{
				error: { message: 'Controller is unavailable' }
			}
		);
	});

	test('uses a stable fallback for non-JSON failures', async () => {
		const fetcher = vi
			.fn()
			.mockResolvedValue(new Response('', { status: 500, statusText: 'Server Error' }));

		await expect(loadResourceLogs('/logs', new AbortController().signal, fetcher)).resolves.toEqual(
			{
				error: { message: 'Failed to fetch logs: Server Error' }
			}
		);
	});

	test('identifies aborted and network failures separately', async () => {
		const abortError = new Error('aborted');
		abortError.name = 'AbortError';
		await expect(
			loadResourceLogs('/logs', new AbortController().signal, vi.fn().mockRejectedValue(abortError))
		).resolves.toEqual({ aborted: true });

		await expect(
			loadResourceLogs(
				'/logs',
				new AbortController().signal,
				vi.fn().mockRejectedValue(new Error('Network unavailable'))
			)
		).resolves.toEqual({ error: { message: 'Network unavailable' } });
	});
});

describe('requestResourceRollback', () => {
	test('sends the rollback body and CSRF token', async () => {
		const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
		const request = { historyId: 'history-1', revision: 'main@sha1:abc' };

		await expect(
			requestResourceRollback('in-cluster', '/rollback', request, 'csrf-token', fetcher)
		).resolves.toBeUndefined();
		expect(fetcher).toHaveBeenCalledWith('/rollback', {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-csrf-token': 'csrf-token',
				'X-Gyre-Cluster': 'in-cluster'
			},
			body: JSON.stringify(request)
		});
	});

	test('the API accepts the rollback of an entry without a revision', async () => {
		const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));

		await requestResourceRollback(
			'in-cluster',
			'/rollback',
			{ historyId: 'history-1', revision: null },
			'csrf-token',
			fetcher
		);
		const { body } = fetcher.mock.calls[0][1];
		expect(validateRollbackRequestBody(JSON.parse(body)).target).toBe('history-1');
	});

	test('surfaces rollback API errors', async () => {
		const fetcher = vi.fn().mockResolvedValue(
			new Response(JSON.stringify({ message: 'Revision no longer exists' }), {
				status: 409,
				headers: { 'content-type': 'application/json' }
			})
		);

		await expect(
			requestResourceRollback(
				'in-cluster',
				'/rollback',
				{ historyId: 'history-1', revision: null },
				'csrf-token',
				fetcher
			)
		).rejects.toThrow('Revision no longer exists');
	});
});

describe('loadManagedObjects', () => {
	test('passes the abort signal and fills in missing fields', async () => {
		const fetcher = vi.fn().mockResolvedValue(
			new Response(
				JSON.stringify({
					resource: { kind: 'Kustomization', namespace: 'flux-system', name: 'apps' },
					inventoryAvailable: true,
					totalCount: 1,
					truncated: false,
					items: [{ id: 'a', kind: 'ConfigMap', name: 'a', health: 'healthy' }],
					timestamp: 5
				}),
				{ status: 200 }
			)
		);
		const signal = new AbortController().signal;

		const result = await loadManagedObjects('/managed', signal, fetcher);
		expect(fetcher).toHaveBeenCalledWith('/managed', { signal });
		expect(result).toMatchObject({
			response: { inventoryAvailable: true, totalCount: 1, timestamp: 5, items: [{ id: 'a' }] }
		});

		fetcher.mockResolvedValue(new Response(JSON.stringify({ items: 'nope' }), { status: 200 }));
		expect(await loadManagedObjects('/managed', signal, fetcher)).toMatchObject({
			response: { items: [], inventoryAvailable: true, truncated: false }
		});
	});

	test('rejects a 200 response whose body is not an object', async () => {
		const fetcher = vi.fn().mockResolvedValue(new Response('null', { status: 200 }));
		await expect(
			loadManagedObjects('/managed', new AbortController().signal, fetcher)
		).resolves.toEqual({
			error: { message: 'Failed to fetch managed objects: unexpected response' }
		});
	});

	test('returns the API message, and keeps aborts apart from errors', async () => {
		const fetcher = vi
			.fn()
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ message: 'Permission denied' }), {
					status: 403,
					headers: { 'content-type': 'application/json' }
				})
			)
			.mockRejectedValueOnce(Object.assign(new Error('aborted'), { name: 'AbortError' }));
		const signal = new AbortController().signal;

		await expect(loadManagedObjects('/managed', signal, fetcher)).resolves.toEqual({
			error: { message: 'Permission denied' }
		});
		await expect(loadManagedObjects('/managed', signal, fetcher)).resolves.toEqual({
			aborted: true
		});
	});
});
