import { describe, expect, test, vi } from 'vitest';
import {
	createResourceFromWizard,
	getWizardResourceRedirect
} from '../lib/components/wizards/resource-submit.js';

describe('getWizardResourceRedirect', () => {
	test('navigates to a validated created resource', () => {
		expect(
			getWizardResourceRedirect('gitrepositories', {
				metadata: { namespace: 'flux-system', name: 'source-prod' }
			})
		).toBe('/resources/gitrepositories/flux-system/source-prod');
	});

	test('falls back to the collection for missing or unsafe metadata', () => {
		expect(getWizardResourceRedirect('gitrepositories', {})).toBe('/resources/gitrepositories');
		expect(
			getWizardResourceRedirect('gitrepositories', {
				metadata: { namespace: 'flux-system', name: '../secrets' }
			})
		).toBe('/resources/gitrepositories');
	});
});

describe('createResourceFromWizard', () => {
	test('sends the manifest and CSRF token and returns created metadata', async () => {
		const fetcher = vi.fn().mockResolvedValue(
			new Response(JSON.stringify({ metadata: { namespace: 'apps', name: 'demo' } }), {
				status: 201
			})
		);
		const manifest = { apiVersion: 'v1', kind: 'Demo' };

		await expect(
			createResourceFromWizard('in-cluster', 'demos', manifest, 'csrf-token', fetcher)
		).resolves.toEqual({
			metadata: { namespace: 'apps', name: 'demo' }
		});
		expect(fetcher).toHaveBeenCalledWith('/api/v1/flux/demos', {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-csrf-token': 'csrf-token',
				'X-Gyre-Cluster': 'in-cluster'
			},
			body: JSON.stringify(manifest)
		});
	});

	test('uses the API message and a stable fallback for failed responses', async () => {
		await expect(
			createResourceFromWizard(
				'in-cluster',
				'demos',
				{},
				'csrf-token',
				vi
					.fn()
					.mockResolvedValue(
						new Response(JSON.stringify({ message: 'Name already exists' }), { status: 409 })
					)
			)
		).rejects.toThrow('Name already exists');

		await expect(
			createResourceFromWizard(
				'in-cluster',
				'demos',
				{},
				'csrf-token',
				vi.fn().mockResolvedValue(new Response('failure', { status: 500 }))
			)
		).rejects.toThrow('Failed to create resource');
	});
});
