import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('$app/env', () => ({ browser: false, dev: false }));
vi.mock('$app/env/public', () => ({ PUBLIC_LOG_LEVEL: undefined }));
import ManagedObjectsGraph from '../lib/components/resources/tabs/ManagedObjectsGraph.svelte';
import ManagedObjectsTab from '../lib/components/resources/tabs/ManagedObjectsTab.svelte';
import type { ManagedObject, ManagedObjectsResponse } from '../lib/types/managed-objects.js';

const mounted: Array<ReturnType<typeof mount>> = [];

afterEach(() => {
	for (const component of mounted.splice(0)) unmount(component);
	document.body.replaceChildren();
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

const statefulSet = object({
	kind: 'StatefulSet',
	group: 'apps',
	name: 'db',
	health: 'progressing',
	conditions: [{ type: 'Ready', status: 'False', message: '2 of 8 ready' }],
	children: Array.from({ length: 8 }, (_, index) =>
		object({ kind: 'Pod', name: `db-${index}`, health: index < 2 ? 'healthy' : 'failed' })
	)
});
const items = [
	object({ kind: 'ConfigMap', name: 'settings' }),
	object({ kind: 'Secret', name: 'token', health: 'not-read' }),
	statefulSet
];
const root = {
	kind: 'Kustomization',
	name: 'apps',
	namespace: 'flux-system',
	health: 'healthy' as const
};

async function renderGraph(graphItems = items) {
	const target = document.createElement('div');
	document.body.append(target);
	mounted.push(mount(ManagedObjectsGraph, { target, props: { root, items: graphItems } }));
	await tick();
	return target;
}

const nodeKinds = (target: HTMLElement) =>
	[...target.querySelectorAll<SVGGElement>('[data-node]')].map((node) => node.dataset.kind);
const transform = (target: HTMLElement) =>
	target.querySelector('[data-testid="graph-viewport"]')?.getAttribute('transform');
const button = (target: HTMLElement, label: string) =>
	target.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);

function click(element: Element | null): void {
	element?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
	flushSync();
}

function key(element: Element | null, keyName: string): void {
	element?.dispatchEvent(new KeyboardEvent('keydown', { key: keyName, bubbles: true }));
	flushSync();
}

describe('ManagedObjectsGraph', () => {
	test('draws the Flux object as the root, its objects, and collapses big subtrees', async () => {
		const target = await renderGraph();
		expect(nodeKinds(target)).toEqual(['Kustomization', 'ConfigMap', 'Secret', 'StatefulSet']);
		expect(target.querySelectorAll('path[data-edge]')).toHaveLength(3);

		const toggle = button(target, 'Expand StatefulSet db');
		expect(toggle?.textContent).toContain('+8');
		click(toggle);
		expect(nodeKinds(target).filter((kind) => kind === 'Pod')).toHaveLength(8);
		expect(button(target, 'Collapse StatefulSet db')).not.toBeNull();

		click(button(target, 'Collapse StatefulSet db'));
		expect(nodeKinds(target)).not.toContain('Pod');
	});

	test('colours nodes by health', async () => {
		const target = await renderGraph();
		const dot = (kind: string) =>
			target.querySelector(`[data-kind="${kind}"] [data-health]`)?.getAttribute('data-health');
		expect(dot('ConfigMap')).toBe('healthy');
		expect(dot('StatefulSet')).toBe('progressing');
		expect(dot('Secret')).toBe('not-read');
	});

	test('marks the path to a failure and lists the health states in the legend', async () => {
		const target = await renderGraph();
		const failing = [...target.querySelectorAll('path[data-failing]')].map((edge) =>
			edge.getAttribute('data-edge')
		);
		expect(failing).toEqual([`__root__->${statefulSet.id}`]);
		const legend = target.querySelector('[data-testid="graph-legend"]')?.textContent ?? '';
		expect(legend).toContain('Healthy');
		expect(legend).toContain('Progressing');
		expect(legend).toContain('Not read');
		expect(legend).toContain('Path to a failure');
		expect(legend).not.toContain('Missing');
	});

	test('hovering or selecting a node dims everything outside its branch', async () => {
		const target = await renderGraph();
		const opacity = (kind: string) =>
			target.querySelector(`[data-kind="${kind}"]`)?.getAttribute('opacity');
		expect(opacity('ConfigMap')).toBe('1');

		const configMap = button(target, 'ConfigMap settings: Healthy');
		configMap?.dispatchEvent(new PointerEvent('pointerenter'));
		flushSync();
		expect(opacity('ConfigMap')).toBe('1');
		expect(opacity('Kustomization')).toBe('1');
		expect(opacity('StatefulSet')).toBe('0.35');

		configMap?.dispatchEvent(new PointerEvent('pointerleave'));
		flushSync();
		expect(opacity('StatefulSet')).toBe('1');

		click(button(target, 'StatefulSet db: Progressing'));
		expect(opacity('ConfigMap')).toBe('0.35');
		expect(opacity('StatefulSet')).toBe('1');
	});

	test('clicking a node opens its details; Escape and Close dismiss them', async () => {
		const target = await renderGraph();
		click(button(target, 'StatefulSet db: Progressing'));
		const details = target.querySelector('[data-testid="managed-object-details"]');
		expect(details?.textContent).toContain('db');
		expect(details?.textContent).toContain('Ready=False');
		expect(details?.textContent).toContain('2 of 8 ready');

		key(target.querySelector('[data-testid="managed-objects-graph"]'), 'Escape');
		expect(target.querySelector('[data-testid="managed-object-details"]')).toBeNull();

		key(button(target, 'ConfigMap settings: Healthy'), 'Enter');
		expect(target.querySelector('[data-testid="managed-object-details"]')?.textContent).toContain(
			'settings'
		);
		click(button(target, 'Close details'));
		expect(target.querySelector('[data-testid="managed-object-details"]')).toBeNull();

		// The root is the page itself, so it opens nothing.
		click(button(target, 'Kustomization apps: Healthy'));
		expect(target.querySelector('[data-testid="managed-object-details"]')).toBeNull();
	});

	test('the canvas captures drags but not pointers on its controls', async () => {
		const target = await renderGraph();
		const canvas = target.querySelector<HTMLElement>('[data-testid="managed-objects-graph"]')!;
		const capture = vi.fn();
		canvas.setPointerCapture = capture;
		const press = (element: Element | null) =>
			element?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));

		// A captured pointer retargets the button's click to the canvas in browsers.
		press(button(target, 'Zoom in'));
		press(button(target, 'Fit to view'));
		expect(capture).not.toHaveBeenCalled();

		press(canvas.querySelector('svg'));
		expect(capture).toHaveBeenCalledTimes(1);
	});

	test('zoom buttons, keyboard and fit change the view', async () => {
		const target = await renderGraph();
		const canvas = target.querySelector('[data-testid="managed-objects-graph"]');
		const fitted = transform(target);
		const percent = () => target.textContent?.match(/(\d+)%/)?.[1];
		const start = Number(percent());

		click(button(target, 'Zoom in'));
		expect(Number(percent())).toBeGreaterThan(start);
		click(button(target, 'Zoom out'));
		click(button(target, 'Zoom out'));
		expect(Number(percent())).toBeLessThan(start);

		key(canvas, '0');
		expect(transform(target)).toBe(fitted);

		key(canvas, '+');
		expect(Number(percent())).toBeGreaterThan(start);
		click(button(target, 'Fit to view'));
		expect(transform(target)).toBe(fitted);

		key(canvas, 'ArrowRight');
		expect(transform(target)).not.toBe(fitted);
	});

	test('shows a minimap with the visible area', async () => {
		const target = await renderGraph();
		const minimap = target.querySelector('[data-testid="graph-minimap"]');
		expect(minimap?.querySelectorAll('rect').length).toBe(4 + 1);
		expect(minimap?.querySelector('[data-testid="minimap-viewport"]')).not.toBeNull();
	});

	test('sizes the minimap to the graph instead of a fixed box', async () => {
		// Two columns by three rows: wider than the 3:2 box, so the height shrinks.
		const target = await renderGraph();
		const minimap = target.querySelector('[data-testid="graph-minimap"]');
		const width = Number(minimap?.getAttribute('width'));
		const height = Number(minimap?.getAttribute('height'));
		expect(width).toBe(180);
		expect(height).toBeLessThan(120);
		expect(height).toBeGreaterThan(36);
	});

	test('keeps expanded nodes and the view when the data refreshes', async () => {
		const target = document.createElement('div');
		document.body.append(target);
		const props = $state({ root, items });
		mounted.push(mount(ManagedObjectsGraph, { target, props }));
		await tick();

		click(button(target, 'Expand StatefulSet db'));
		click(button(target, 'Zoom in'));
		const view = transform(target);

		props.items = items.map((item) => ({ ...item }));
		flushSync();
		expect(nodeKinds(target).filter((kind) => kind === 'Pod')).toHaveLength(8);
		expect(transform(target)).toBe(view);
	});
});

describe('ManagedObjectsTab view switch', () => {
	const data: ManagedObjectsResponse = {
		resource: { kind: 'Kustomization', namespace: 'flux-system', name: 'apps' },
		inventoryAvailable: true,
		totalCount: items.length,
		truncated: false,
		items,
		timestamp: Date.now()
	};

	async function renderTab(view: 'table' | 'graph', onViewChange = vi.fn()) {
		const target = document.createElement('div');
		document.body.append(target);
		mounted.push(
			mount(ManagedObjectsTab, {
				target,
				props: {
					data,
					loading: false,
					fetched: true,
					error: null,
					onRefresh: () => {},
					pollIntervalMs: 0,
					view,
					onViewChange,
					rootHealth: 'failed'
				}
			})
		);
		await tick();
		return { target, onViewChange };
	}

	test('table is the default; Graph asks the page to switch', async () => {
		const { target, onViewChange } = await renderTab('table');
		expect(target.querySelector('table')).not.toBeNull();
		expect(target.querySelector('[data-testid="managed-objects-graph"]')).toBeNull();

		const graphButton = [...target.querySelectorAll('button')].find(
			(b) => b.textContent === 'Graph'
		);
		expect(graphButton?.getAttribute('aria-pressed')).toBe('false');
		click(graphButton ?? null);
		expect(onViewChange).toHaveBeenCalledWith('graph');
	});

	test('the graph view uses the root health and the same filters', async () => {
		const { target } = await renderTab('graph');
		expect(target.querySelector('table')).toBeNull();
		expect(button(target, 'Kustomization apps: Failed')).not.toBeNull();

		target.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click();
		flushSync();
		expect(nodeKinds(target)).toEqual(['Kustomization', 'StatefulSet']);
	});
});
