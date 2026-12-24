import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { User } from '../lib/server/db/schema.js';

const { listFluxResources, canRead } = vi.hoisted(() => ({
	listFluxResources: vi.fn(),
	canRead: vi.fn()
}));

vi.mock('#lib/server/kubernetes/client.js', () => ({ listFluxResources }));
vi.mock('#lib/server/rbac.js', () => ({
	checkPermission: async (_user: User, _action: string, kind: string, namespace?: string) =>
		canRead(kind, namespace)
}));

import { getResourceNames } from '../lib/server/flux/resource-names.js';
import { KubernetesError } from '../lib/server/kubernetes/errors.js';

const viewer = { id: 'user-1', role: 'viewer' } as User;

describe('getResourceNames', () => {
	beforeEach(() => {
		canRead.mockReset().mockReturnValue(true);
		listFluxResources.mockReset().mockResolvedValue({ items: [] });
	});

	test('returns only the names that the user may read', async () => {
		canRead.mockImplementation(
			(kind: string, namespace?: string) =>
				kind === 'Kustomization' && (namespace === undefined || namespace === 'team-a')
		);
		listFluxResources.mockResolvedValue({
			items: [
				{ metadata: { namespace: 'team-a', name: 'web' }, spec: { path: './web' } },
				{ metadata: { namespace: 'team-b', name: 'billing' } }
			]
		});

		await expect(getResourceNames(viewer, 'cluster-a')).resolves.toEqual({
			items: [{ kind: 'Kustomization', namespace: 'team-a', name: 'web' }],
			incomplete: false
		});
		expect(listFluxResources.mock.calls.map(([kind]) => kind)).toEqual(['Kustomization']);
	});

	test('reports kinds that failed, but not kinds that are not installed', async () => {
		listFluxResources.mockRejectedValue(new KubernetesError('not found', 404));
		await expect(getResourceNames(viewer, 'cluster-a')).resolves.toMatchObject({
			incomplete: false
		});

		listFluxResources.mockRejectedValue(new KubernetesError('forbidden', 403));
		await expect(getResourceNames(viewer, 'cluster-a')).resolves.toMatchObject({
			incomplete: true
		});
	});
});
