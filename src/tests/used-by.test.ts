import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { User } from '../lib/server/db/schema.js';

const { lists, canRead } = vi.hoisted(() => ({
	lists: new Map<string, unknown[]>(),
	canRead: vi.fn((_kind: string, _namespace: string) => true)
}));

vi.mock('#lib/server/kubernetes/client.js', () => ({
	getFluxResource: async (_kind: string, namespace: string, name: string) => ({
		metadata: { namespace, name, labels: { team: 'payments' } }
	}),
	listFluxResources: async (kind: string) => ({ items: lists.get(kind) ?? [] })
}));
vi.mock('#lib/server/rbac.js', () => ({
	checkPermission: async (_user: User, _action: string, kind: string, namespace: string) =>
		canRead(kind, namespace)
}));

import { getUsedBy } from '../lib/server/flux/used-by.js';

const item = (namespace: string, name: string, spec: object, labels = {}) => ({
	metadata: { namespace, name, labels },
	spec
});
const repo = { kind: 'GitRepository', name: 'app' };
const createdByHelm = {
	'helm.toolkit.fluxcd.io/name': 'app',
	'helm.toolkit.fluxcd.io/namespace': 'apps'
};

async function findUsers() {
	const result = await getUsedBy({
		user: { id: 'user-1', role: 'viewer' } as User,
		clusterId: 'cluster-a',
		resourceType: 'GitRepository',
		namespace: 'apps',
		name: 'app'
	});
	return result.items.map(({ relation, kind, namespace, name }) =>
		[relation, kind, `${namespace}/${name}`].join(' ')
	);
}

describe('getUsedBy', () => {
	beforeEach(() => {
		canRead.mockReset().mockReturnValue(true);
		lists.clear();
		lists.set('Kustomization', [
			item('apps', 'same-namespace', { sourceRef: repo }),
			item('other', 'default-namespace-differs', { sourceRef: repo }),
			item('other', 'cross-namespace', { sourceRef: { ...repo, namespace: 'apps' } }),
			item('apps', 'installed-by-helm', { sourceRef: repo }, createdByHelm)
		]);
		lists.set('GitRepository', [
			item('apps', 'umbrella', { include: [{ repository: { name: 'app' } }] })
		]);
		lists.set('HelmRelease', [item('apps', 'app', { chart: { spec: { sourceRef: repo } } })]);
		lists.set('HelmChart', [item('apps', 'apps-app', { sourceRef: repo }, createdByHelm)]);
		lists.set('Alert', [
			item('apps', 'all', { eventSources: [{ kind: 'GitRepository', name: '*' }] }),
			item('apps', 'other-team', {
				eventSources: [{ ...repo, matchLabels: { team: 'platform' } }]
			})
		]);
	});

	test('follows default namespaces, wildcards and labels', async () => {
		expect(await findUsers()).toEqual([
			'event-source Alert apps/all',
			'include GitRepository apps/umbrella',
			'source HelmRelease apps/app',
			'source Kustomization apps/installed-by-helm',
			'source Kustomization apps/same-namespace',
			'source Kustomization other/cross-namespace'
		]);
	});

	test('leaves out resources that the user may not read', async () => {
		canRead.mockImplementation((kind, namespace) => kind !== 'Alert' && namespace === 'apps');
		expect(await findUsers()).toEqual([
			'include GitRepository apps/umbrella',
			'source HelmRelease apps/app',
			'source Kustomization apps/installed-by-helm',
			'source Kustomization apps/same-namespace'
		]);
	});
});
