import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('$app/env', () => ({ browser: false, dev: false }));
vi.mock('$app/env/public', () => ({ PUBLIC_LOG_LEVEL: undefined }));
import ManagedObjectsTab from '../lib/components/resources/tabs/ManagedObjectsTab.svelte';
import type { ManagedObject, ManagedObjectsResponse } from '../lib/types/managed-objects.js';

const mounted: Array<ReturnType<typeof mount>> = [];

afterEach(() => {
	for (const component of mounted.splice(0)) unmount(component);
	document.body.replaceChildren();
	vi.useRealTimers();
});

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
	name: 'web-abc-1',
	health: 'failed',
	message: 'app: CrashLoopBackOff',
	restarts: 4,
	phase: 'Running'
});
const deployment = object({
	kind: 'Deployment',
	group: 'apps',
	apiVersion: 'apps/v1',
	name: 'web',
	health: 'progressing',
	replicas: { desired: 2, ready: 1 },
	conditions: [{ type: 'Available', status: 'False', reason: 'MinimumReplicasUnavailable' }],
	children: [
		object({
			kind: 'ReplicaSet',
			group: 'apps',
			name: 'web-abc',
			health: 'progressing',
			children: [pod]
		})
	]
});

function response(overrides: Partial<ManagedObjectsResponse> = {}): ManagedObjectsResponse {
	const items = [
		object({ kind: 'ConfigMap', name: 'settings' }),
		object({
			kind: 'Secret',
			name: 'token',
			health: 'not-read',
			message: 'Gyre does not read Secrets'
		}),
		object({
			kind: 'HelmRelease',
			group: 'helm.toolkit.fluxcd.io',
			name: 'podinfo',
			health: 'healthy'
		}),
		deployment
	];
	return {
		resource: { kind: 'Kustomization', namespace: 'flux-system', name: 'apps' },
		inventoryAvailable: true,
		totalCount: items.length,
		truncated: false,
		items,
		timestamp: Date.UTC(2026, 11, 1, 10, 0, 0),
		...overrides
	};
}

interface RenderProps {
	data?: ManagedObjectsResponse;
	loading?: boolean;
	fetched?: boolean;
	error?: string | null;
	onRefresh?: () => void;
	pollIntervalMs?: number;
}

async function render(props: RenderProps = {}) {
	const target = document.createElement('div');
	document.body.append(target);
	mounted.push(
		mount(ManagedObjectsTab, {
			target,
			props: {
				data: response(),
				loading: false,
				fetched: true,
				error: null,
				onRefresh: () => {},
				pollIntervalMs: 0,
				...props
			}
		})
	);
	await tick();
	return target;
}

function rows(target: HTMLElement) {
	return [
		...target.querySelectorAll<HTMLTableRowElement>('[data-testid="managed-object-row"]')
	].map((row) => `${row.dataset.depth}:${row.dataset.kind}`);
}

describe('ManagedObjectsTab', () => {
	test('lists objects with problems first, with health and details', async () => {
		const target = await render();
		expect(rows(target)).toEqual(['0:Deployment', '0:ConfigMap', '0:HelmRelease', '0:Secret']);

		const deploymentRow = target.querySelector('[data-kind="Deployment"]');
		expect(deploymentRow?.textContent).toContain('Progressing');
		expect(deploymentRow?.textContent).toContain('1/2 ready');
		expect(target.querySelector('[data-kind="Secret"]')?.textContent).toContain('Not read');

		const counts = [...target.querySelectorAll('[data-testid="health-count"]')].map((chip) =>
			chip.textContent?.replace(/\s+/g, ' ').trim()
		);
		expect(counts).toEqual(['1 Progressing', '1 Not read', '2 Healthy']);
	});

	test('links Flux objects to their Gyre page', async () => {
		const target = await render();
		const link = target.querySelector<HTMLAnchorElement>('[data-kind="HelmRelease"] a');
		expect(link?.getAttribute('href')).toContain('/resources/helmreleases/apps/podinfo');
		expect(target.querySelector('[data-kind="ConfigMap"] a')).toBeNull();
	});

	test('expands a Deployment into its ReplicaSet, conditions and Pods', async () => {
		const target = await render();
		const expand = target.querySelector<HTMLButtonElement>(
			'button[aria-label="Expand Deployment web"]'
		);
		expect(expand?.getAttribute('aria-expanded')).toBe('false');
		expand?.click();
		flushSync();

		expect(target.textContent).toContain('Available=False');
		expect(target.textContent).toContain('MinimumReplicasUnavailable');
		expect(rows(target)).toContain('1:ReplicaSet');
		expect(rows(target)).not.toContain('2:Pod');

		target
			.querySelector<HTMLButtonElement>('button[aria-label="Expand ReplicaSet web-abc"]')
			?.click();
		flushSync();
		expect(rows(target)).toContain('2:Pod');
		const podRow = target.querySelector('[data-kind="Pod"]');
		expect(podRow?.textContent).toContain('Failed');
		expect(podRow?.textContent).toContain('4 restarts · app: CrashLoopBackOff');
	});

	test('expands an object whose status repeats a condition type', async () => {
		const widget = object({
			kind: 'Widget',
			group: 'example.com',
			name: 'w',
			conditions: [
				{ type: 'Ready', status: 'False', message: 'first' },
				{ type: 'Ready', status: 'True', message: 'second' }
			]
		});
		const target = await render({ data: response({ items: [widget], totalCount: 1 }) });
		target.querySelector<HTMLButtonElement>('button[aria-label="Expand Widget w"]')?.click();
		flushSync();
		expect(target.textContent).toContain('first');
		expect(target.textContent).toContain('second');
	});

	test('filters by text and by problems', async () => {
		const target = await render();
		const search = target.querySelector<HTMLInputElement>('input[type="search"]');
		search!.value = 'config';
		search!.dispatchEvent(new Event('input'));
		flushSync();
		expect(rows(target)).toEqual(['0:ConfigMap']);

		search!.value = '';
		search!.dispatchEvent(new Event('input'));
		target.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click();
		flushSync();
		expect(rows(target)).toEqual(['0:Deployment']);

		search!.value = 'nothing-matches';
		search!.dispatchEvent(new Event('input'));
		flushSync();
		expect(target.textContent).toContain('No objects match the filter.');
	});

	test('shows the empty, no-inventory, truncated and loading states', async () => {
		expect((await render({ data: response({ items: [], totalCount: 0 }) })).textContent).toContain(
			'This resource does not manage any objects.'
		);
		expect(
			(await render({ data: response({ items: [], inventoryAvailable: false }) })).textContent
		).toContain('This resource has no inventory yet.');
		expect(
			(await render({ data: response({ truncated: true, totalCount: 812 }) })).textContent
		).toContain('Showing the first 4 of 812 objects.');
		const loading = await render({ fetched: false, loading: true });
		expect(loading.querySelector('[aria-busy="true"]')).not.toBeNull();
	});

	test('a first-load error replaces the table; a later one keeps it', async () => {
		const onRefresh = vi.fn();
		const failed = await render({ fetched: false, error: 'Permission denied', onRefresh });
		expect(failed.querySelector('[role="alert"]')?.textContent).toContain('Permission denied');
		expect(rows(failed)).toEqual([]);

		const stale = await render({ error: 'Cluster unavailable' });
		expect(stale.textContent).toContain('The last refresh failed (Cluster unavailable)');
		expect(rows(stale)).toHaveLength(4);
	});

	test('the Refresh button reloads', async () => {
		const onRefresh = vi.fn();
		const target = await render({ onRefresh });
		target
			.querySelector<HTMLButtonElement>('button[aria-label="Refresh managed objects"]')
			?.click();
		expect(onRefresh).toHaveBeenCalledTimes(1);
	});

	test('polls while the page is visible and stops when unmounted', async () => {
		vi.useFakeTimers();
		const onRefresh = vi.fn();
		const target = await render({ onRefresh, pollIntervalMs: 15_000 });
		expect(target.textContent).toContain('refreshes every 15s');

		vi.advanceTimersByTime(15_000);
		expect(onRefresh).toHaveBeenCalledTimes(1);

		const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
		vi.advanceTimersByTime(15_000);
		expect(onRefresh).toHaveBeenCalledTimes(1);
		visibility.mockRestore();

		for (const component of mounted.splice(0)) unmount(component);
		vi.advanceTimersByTime(60_000);
		expect(onRefresh).toHaveBeenCalledTimes(1);
	});

	test('does not start another poll while a load is in flight', async () => {
		vi.useFakeTimers();
		const onRefresh = vi.fn();
		await render({ onRefresh, pollIntervalMs: 15_000, loading: true });
		vi.advanceTimersByTime(45_000);
		expect(onRefresh).not.toHaveBeenCalled();
	});
});
