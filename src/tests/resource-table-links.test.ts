import { mount, tick, unmount } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('$app/env', () => ({ browser: false, dev: false }));
vi.mock('$app/env/public', () => ({ PUBLIC_LOG_LEVEL: undefined }));
import { toast } from 'svelte-sonner';
import { CLUSTER_CHANGED_MESSAGE } from '../lib/clusters/identity';
import ResourceTable from '../lib/components/flux/ResourceTable.svelte';
import type { BatchResourceItem } from '../lib/components/flux/bulk-actions';
import { clusterStore } from '../lib/stores/cluster.svelte';
import type { FluxResource } from '../lib/types/flux';
import { preferences } from '../lib/stores/preferences.svelte';

class TestResizeObserver {
	observe() {}
	unobserve() {}
	disconnect() {}
}

const mounted: Array<ReturnType<typeof mount>> = [];

beforeEach(() => {
	vi.stubGlobal('ResizeObserver', TestResizeObserver);
	// jsdom has no layout; give the table deterministic row measurements for virtualization.
	vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (
		this: HTMLElement
	) {
		return this.parentElement ? Array.from(this.parentElement.children).indexOf(this) * 57 : 0;
	});
});

afterEach(() => {
	for (const component of mounted.splice(0)) unmount(component);
	preferences.resetViewPrefs();
	document.body.replaceChildren();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function makeResources(count: number): FluxResource[] {
	return Array.from({ length: count }, (_, index) => ({
		apiVersion: 'source.toolkit.fluxcd.io/v1',
		kind: 'GitRepository',
		metadata: {
			uid: `resource-${index}`,
			name: `repo-${index}`,
			namespace: 'flux-system',
			creationTimestamp: '2026-01-01T00:00:00Z'
		},
		spec: {},
		status: { conditions: [] }
	}));
}

function renderTable(
	count: number,
	onRowClick: ReturnType<typeof vi.fn>,
	list = new SvelteMap([['rows', makeResources(count)]])
) {
	const target = document.createElement('div');
	document.body.append(target);
	mounted.push(
		mount(ResourceTable, {
			target,
			props: {
				get resources() {
					return list.get('rows')!;
				},
				clusterId: 'staging',
				getResourceUrl: (resource: FluxResource) =>
					`/base/resources/gitrepositories/${resource.metadata.namespace}/${resource.metadata.name}`,
				onRowClick
			}
		})
	);
	return target;
}

describe('resource table detail links', () => {
	test('renders navigable anchors and leaves anchor, modifier, and checkbox interaction alone', async () => {
		preferences.setItemsPerPage(10);
		const onRowClick = vi.fn();
		const target = renderTable(11, onRowClick);
		await tick();

		const firstLink = target.querySelector<HTMLAnchorElement>(
			'a[href="/base/resources/gitrepositories/flux-system/repo-0"]'
		);
		expect(firstLink?.textContent?.trim()).toBe('repo-0');
		expect(firstLink?.tabIndex).toBe(0);
		const row = target.querySelector<HTMLTableRowElement>('tr.group');
		row
			?.querySelector('td:nth-child(2)')
			?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		expect(onRowClick).toHaveBeenCalledTimes(1);
		firstLink?.dispatchEvent(
			new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true })
		);
		expect(onRowClick).toHaveBeenCalledTimes(1);

		const checkbox = row?.querySelector<HTMLInputElement>('input[type="checkbox"]');
		checkbox?.click();
		await tick();
		expect(onRowClick).toHaveBeenCalledTimes(1);

		target.querySelector<HTMLButtonElement>('[aria-label="Next page"]')?.click();
		await tick();
		expect(target.querySelector('a[href$="repo-10"]')).not.toBeNull();
	});

	test('renders detail links for virtualized rows as the list scrolls', async () => {
		const target = renderTable(40, vi.fn());
		Array.from(target.querySelectorAll<HTMLButtonElement>('button'))
			.find((button) => button.textContent?.trim() === 'All')
			?.click();
		await tick();
		const scrollContainer = target.querySelector<HTMLElement>('div.scrollbar-thin');
		expect(target.querySelector('a[href$="repo-0"]')).not.toBeNull();
		expect(scrollContainer).not.toBeNull();
		if (!scrollContainer) throw new Error('Resource table scroll container did not render');
		scrollContainer.scrollTop = 1200;
		scrollContainer.dispatchEvent(new Event('scroll', { bubbles: true }));
		await tick();
		expect(target.querySelector('a[href$="repo-20"]')).not.toBeNull();
	});
});

describe('resource table bulk actions', () => {
	test('stay in the cluster of the rows and keep what was refused for a retry', async () => {
		preferences.setItemsPerPage(0);
		const parts: BatchResourceItem[][] = [];
		let isClusterChanged = false;
		vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
			if (isClusterChanged) {
				return Response.json({ message: CLUSTER_CHANGED_MESSAGE }, { status: 409 });
			}
			const { resources } = JSON.parse(String(init.body)) as { resources: BatchResourceItem[] };
			parts.push(resources);
			// Another tab picks another cluster after the first part.
			isClusterChanged = parts.length === 1;
			return Response.json({
				results: resources.map((resource) => ({ resource, success: true, message: '' }))
			});
		});
		const error = vi.spyOn(toast, 'error');
		const warning = vi.spyOn(toast, 'warning');
		const isLeavingConfirmed = () =>
			!window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

		const target = renderTable(250, vi.fn());
		await tick();
		target.querySelector<HTMLInputElement>('thead input[type="checkbox"]')!.click();
		await tick();
		const press = (text: string) =>
			[...target.querySelectorAll('button')]
				.find((button) => button.textContent?.trim() === text)!
				.click();

		// The header already names another cluster than the one these rows came from.
		clusterStore.setCurrent('production');
		press('Suspend');
		await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(1));
		expect(parts).toHaveLength(0);

		clusterStore.setCurrent('staging');
		press('Suspend');
		await tick();
		expect(target.textContent).toContain('0 of 250 processed');
		expect(isLeavingConfirmed()).toBe(true);
		await vi.waitFor(() => expect(target.textContent).toContain('Retry 150 failed'));
		expect(warning.mock.calls[0][1]?.description).toBe(
			`100 succeeded, 150 failed. ${CLUSTER_CHANGED_MESSAGE}`
		);
		expect(isLeavingConfirmed()).toBe(false);

		isClusterChanged = false;
		clusterStore.setCurrent('production');
		press('Retry Failed');
		await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(2));

		clusterStore.setCurrent('staging');
		press('Retry Failed');
		await vi.waitFor(() => expect(target.textContent).not.toContain('selected'));
		expect(parts.map((part) => part.length)).toEqual([100, 100, 50]);
		expect(new Set(parts.flat().map(({ name }) => name)).size).toBe(250);
	});

	test('follow the list when a resource that failed disappears from it', async () => {
		preferences.setItemsPerPage(0);
		const messages: Record<string, string> = { 'repo-1': 'Permission denied', 'repo-2': 'Gone' };
		const sent: string[][] = [];
		vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
			const { resources } = JSON.parse(String(init.body)) as { resources: BatchResourceItem[] };
			sent.push(resources.map(({ name }) => name));
			return Response.json({
				results: resources.map((resource) => ({
					resource,
					success: !messages[resource.name],
					message: messages[resource.name] ?? ''
				}))
			});
		});
		clusterStore.setCurrent('staging');
		const list = new SvelteMap([['rows', makeResources(3)]]);
		const target = renderTable(3, vi.fn(), list);
		await tick();
		target.querySelector<HTMLInputElement>('thead input[type="checkbox"]')!.click();
		await tick();
		target.querySelector<HTMLElement>('[aria-label="Suspend selected resources"]')!.click();
		await vi.waitFor(() => expect(target.textContent).toContain('Retry 2 failed'));

		list.set('rows', makeResources(2));
		await tick();
		expect(target.textContent).toContain('Retry 1 failed');
		expect(target.textContent).toContain('Permission denied');
		expect(target.textContent).not.toContain('Gone');

		[...target.querySelectorAll('button')]
			.find((button) => button.textContent?.trim() === 'Retry Failed')!
			.click();
		await vi.waitFor(() => expect(sent).toHaveLength(2));
		expect(sent[1]).toEqual(['repo-1']);
	});
});
