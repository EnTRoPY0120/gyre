import { describe, expect, test } from 'vitest';
import {
	countByHealth,
	describeManagedObject,
	filterManagedObjects,
	fluxResourceRoute,
	isProblem,
	sortManagedObjects
} from '../lib/components/resources/managed-objects-view.js';
import { getResourceTabs } from '../lib/config/tabs.js';
import type { ManagedObject } from '../lib/types/managed-objects.js';

function object(
	overrides: Partial<ManagedObject> & Pick<ManagedObject, 'kind' | 'name'>
): ManagedObject {
	return {
		id: `apps_${overrides.name}_${overrides.group ?? ''}_${overrides.kind}`,
		apiVersion: 'v1',
		group: '',
		namespace: 'apps',
		health: 'healthy',
		...overrides
	};
}

const pod = object({
	kind: 'Pod',
	name: 'web-1',
	health: 'failed',
	message: 'app: CrashLoopBackOff'
});
const deployment = object({
	kind: 'Deployment',
	group: 'apps',
	name: 'web',
	health: 'healthy',
	children: [object({ kind: 'ReplicaSet', group: 'apps', name: 'web-abc', children: [pod] })]
});
const items = [
	object({ kind: 'ConfigMap', name: 'settings' }),
	object({ kind: 'Secret', name: 'token', health: 'not-read' }),
	object({ kind: 'Service', name: 'web' }),
	object({ kind: 'ClusterRole', name: 'reader', namespace: '', health: 'no-access' }),
	object({ kind: 'ConfigMap', name: 'gone', health: 'missing' }),
	deployment
];

describe('managed objects view helpers', () => {
	test('isProblem covers failed, missing, progressing and unknown only', () => {
		expect(
			['failed', 'missing', 'progressing', 'unknown'].every((h) => isProblem(h as never))
		).toBe(true);
		expect(
			['healthy', 'suspended', 'no-access', 'not-read'].some((h) => isProblem(h as never))
		).toBe(false);
	});

	test('countByHealth counts top-level objects, worst first', () => {
		expect(countByHealth(items)).toEqual([
			{ health: 'missing', count: 1 },
			{ health: 'no-access', count: 1 },
			{ health: 'not-read', count: 1 },
			{ health: 'healthy', count: 3 }
		]);
	});

	test('sort puts the worst problem first, counting a failing Pod of a workload', () => {
		expect(sortManagedObjects(items).map((item) => `${item.kind}/${item.name}`)).toEqual([
			'Deployment/web',
			'ConfigMap/gone',
			'ClusterRole/reader',
			'ConfigMap/settings',
			'Secret/token',
			'Service/web'
		]);
	});

	test('a failed object sorts above many progressing ones whose kinds come first', () => {
		const progressing = Array.from({ length: 3 }, (_, index) =>
			object({ kind: 'AConfig', name: `p-${index}`, health: 'progressing' })
		);
		const failed = object({ kind: 'StatefulSet', group: 'apps', name: 'db', health: 'failed' });
		const suspendedWithUnknownChild = object({
			kind: 'Job',
			group: 'batch',
			name: 'nightly',
			health: 'suspended',
			children: [object({ kind: 'Pod', name: 'nightly-1', health: 'unknown' })]
		});
		expect(
			sortManagedObjects([...progressing, suspendedWithUnknownChild, failed]).map(
				(item) => item.name
			)
		).toEqual(['db', 'p-0', 'p-1', 'p-2', 'nightly']);
	});

	test('problems only keeps problem objects and workloads with problem Pods', () => {
		expect(
			filterManagedObjects(items, { query: '', problemsOnly: true }).map((item) => item.name)
		).toEqual(['gone', 'web']);
	});

	test('the text filter matches kind, name or namespace, including children', () => {
		const names = (query: string) =>
			filterManagedObjects(items, { query, problemsOnly: false }).map((i) => `${i.kind}/${i.name}`);
		expect(names('configmap')).toEqual(['ConfigMap/settings', 'ConfigMap/gone']);
		expect(names('  WEB-1 ')).toEqual(['Deployment/web']);
		expect(names('nothing')).toEqual([]);
		expect(names('')).toHaveLength(items.length);
	});

	test('describe shows replicas, Pod restarts and node, and the health message', () => {
		expect(
			describeManagedObject(
				object({ kind: 'Deployment', group: 'apps', name: 'w', replicas: { desired: 3, ready: 2 } })
			)
		).toBe('2/3 ready');
		expect(describeManagedObject({ ...pod, restarts: 1, nodeName: 'node-a' })).toBe(
			'1 restart · on node-a · app: CrashLoopBackOff'
		);
		expect(describeManagedObject({ ...pod, restarts: 0, message: undefined })).toBe('');
	});

	test('Flux objects of this cluster link to their Gyre page; others do not', () => {
		const release = object({
			kind: 'HelmRelease',
			group: 'helm.toolkit.fluxcd.io',
			name: 'podinfo'
		});
		expect(fluxResourceRoute(release)).toEqual({
			type: 'helmreleases',
			namespace: 'apps',
			name: 'podinfo'
		});
		expect(fluxResourceRoute({ ...release, health: 'not-read' })).toBeNull();
		expect(fluxResourceRoute(deployment)).toBeNull();
		expect(
			fluxResourceRoute(object({ kind: 'Widget', group: 'example.toolkit.fluxcd.io', name: 'x' }))
		).toBeNull();
	});
});

describe('getResourceTabs', () => {
	const ids = (type: string) => getResourceTabs(type).map((tab) => tab.id);

	test('Kustomizations get Managed objects after Overview, and Drift at the end', () => {
		expect(ids('kustomizations')).toEqual([
			'overview',
			'managed',
			'spec',
			'status',
			'events',
			'logs',
			'history',
			'diff'
		]);
	});

	test('HelmReleases get Managed objects; other kinds do not', () => {
		expect(ids('helmreleases')).toContain('managed');
		expect(ids('helmreleases')).not.toContain('diff');
		expect(ids('gitrepositories')).not.toContain('managed');
	});
});
