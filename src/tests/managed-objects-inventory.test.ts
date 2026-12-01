import { describe, expect, test } from 'vitest';
import {
	parseInventoryId,
	readInventory
} from '../lib/server/kubernetes/managed-objects/inventory.js';

describe('parseInventoryId', () => {
	test('parses a namespaced object in a named group', () => {
		expect(parseInventoryId('apps_podinfo_apps_Deployment', 'v1')).toEqual({
			id: 'apps_podinfo_apps_Deployment',
			group: 'apps',
			version: 'v1',
			kind: 'Deployment',
			namespace: 'apps',
			name: 'podinfo',
			apiVersion: 'apps/v1'
		});
	});

	test('parses a core-group object (empty group field)', () => {
		expect(parseInventoryId('default_podinfo__Service', 'v1')).toMatchObject({
			group: '',
			kind: 'Service',
			namespace: 'default',
			name: 'podinfo',
			apiVersion: 'v1'
		});
	});

	test('parses a cluster-scoped object (empty namespace field)', () => {
		expect(
			parseInventoryId('_podinfo-reader_rbac.authorization.k8s.io_ClusterRole', 'v1')
		).toMatchObject({
			namespace: '',
			name: 'podinfo-reader',
			group: 'rbac.authorization.k8s.io',
			kind: 'ClusterRole',
			apiVersion: 'rbac.authorization.k8s.io/v1'
		});
	});

	test('decodes `__` in names back to `:`', () => {
		expect(
			parseInventoryId('_system__controller__podinfo_rbac.authorization.k8s.io_ClusterRole', 'v1')
		).toMatchObject({ namespace: '', name: 'system:controller:podinfo', kind: 'ClusterRole' });
		expect(parseInventoryId('_gyre__app__Namespace', 'v1')).toMatchObject({
			name: 'gyre:app',
			group: '',
			kind: 'Namespace'
		});
	});

	test('rejects malformed ids', () => {
		expect(parseInventoryId('podinfo_apps_Deployment', 'v1')).toBeNull();
		expect(parseInventoryId('default__apps_Deployment', 'v1')).toBeNull();
		expect(parseInventoryId('default_podinfo_apps_', 'v1')).toBeNull();
		expect(parseInventoryId('default_podinfo_apps_Deployment', '')).toBeNull();
	});
});

describe('readInventory', () => {
	test('returns null when the object has no inventory yet', () => {
		expect(readInventory({})).toBeNull();
		expect(readInventory({ status: { conditions: [] } })).toBeNull();
		expect(readInventory({ status: { inventory: {} } })).toBeNull();
	});

	test('returns an empty list for an empty inventory', () => {
		expect(readInventory({ status: { inventory: { entries: [] } } })).toEqual([]);
	});

	test('skips malformed entries and keeps the order', () => {
		const entries = readInventory({
			status: {
				inventory: {
					entries: [
						{ id: 'default_a__ConfigMap', v: 'v1' },
						null,
						{ id: 'broken', v: 'v1' },
						{ id: 'default_b_apps_Deployment' },
						{ id: 'default_c_apps_Deployment', v: 'v1' }
					]
				}
			}
		});
		expect(entries?.map((entry) => `${entry.kind}/${entry.name}`)).toEqual([
			'ConfigMap/a',
			'Deployment/c'
		]);
	});
});
