import { beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('$app/navigation', () => ({}));
vi.mock('$app/paths', () => ({ resolve: (path: string) => path }));

import { CLUSTER_CHANGED_MESSAGE } from '../lib/clusters/identity.js';
import { updateResource } from '../lib/components/flux/edit-resource.js';
import { postResourceAction } from '../lib/components/flux/resource-action.js';
import { createResourceFromWizard } from '../lib/components/wizards/resource-submit.js';
import { fetchReferenceResources } from '../lib/components/wizards/reference-fetch.js';
import { clusterStore } from '../lib/stores/cluster.svelte.js';
import { requestResourceRollback } from '../routes/resources/[type]/[namespace]/[name]/resource-requests.js';
import { createResourceTabLoaders } from '../routes/resources/[type]/[namespace]/[name]/tab-loaders.js';

const clusterId = 'staging/ü';
const resource = { type: 'gitrepositories', namespace: 'x', name: 'app' };

const changes: Record<string, (fetcher: typeof fetch) => Promise<unknown>> = {
	'suspend, resume and reconcile': (fetcher) =>
		postResourceAction({ clusterId, ...resource, action: 'suspend', csrfToken: '' }, fetcher),
	save: (fetcher) =>
		updateResource({
			clusterId,
			resourceType: 'gitrepositories',
			namespace: 'x',
			name: 'app',
			yamlContent: '',
			csrfToken: '',
			fetcher
		}),
	create: (fetcher) => createResourceFromWizard(clusterId, 'gitrepositories', {}, '', fetcher),
	rollback: (fetcher) =>
		requestResourceRollback(clusterId, '/rollback', { historyId: '1', revision: null }, '', fetcher)
};

/** The server while another tab has selected production. */
const refuse = async () =>
	Response.json({ error: 'Conflict', message: CLUSTER_CHANGED_MESSAGE }, { status: 409 });

function getNamedClusters(fetcher: ReturnType<typeof vi.fn<typeof fetch>>) {
	return fetcher.mock.calls.map(([, init]) => new Headers(init?.headers).get('X-Gyre-Cluster'));
}

const follow = vi.spyOn(clusterStore, 'follow').mockResolvedValue();

beforeEach(() => {
	vi.unstubAllGlobals();
	follow.mockClear();
	clusterStore.setCurrent(clusterId);
});

describe('requests about a resource', () => {
	test.each(Object.entries(changes))(
		'%s names the cluster of the page and says when it was refused',
		async (_name, send) => {
			const fetcher = vi.fn<typeof fetch>(refuse);
			await expect(send(fetcher)).rejects.toThrow(CLUSTER_CHANGED_MESSAGE);
			expect(getNamedClusters(fetcher)).toEqual(['staging%2F%C3%BC']);
			expect(follow).toHaveBeenCalledTimes(1);

			// The header shows production now, and nothing is sent for the old page any more.
			clusterStore.setCurrent('production');
			await expect(send(fetcher)).rejects.toThrow(CLUSTER_CHANGED_MESSAGE);
			expect(fetcher).toHaveBeenCalledTimes(1);
			expect(follow).toHaveBeenCalledTimes(2);
		}
	);

	test('every tab of the detail page and the lists in the wizard name their cluster', async () => {
		const fetcher = vi.fn<typeof fetch>(refuse);
		vi.stubGlobal('fetch', fetcher);
		vi.stubGlobal('window', { location: { origin: 'http://gyre.test' }, fetch: fetcher });
		const loaders = createResourceTabLoaders(() => ({
			clusterId,
			resourceType: 'gitrepositories',
			namespace: 'x',
			name: 'app'
		}));
		for (const tab of ['overview', 'events', 'logs', 'history', 'diff', 'managed'] as const) {
			loaders.loadTab(tab);
		}
		await vi.waitFor(() => expect(loaders.managed.error?.message).toBe(CLUSTER_CHANGED_MESSAGE));
		await fetchReferenceResources(clusterId, ['GitRepository'], [], new AbortController().signal);

		expect(getNamedClusters(fetcher)).toEqual(Array(7).fill('staging%2F%C3%BC'));
	});
});
