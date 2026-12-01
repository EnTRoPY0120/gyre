import { describe, expect, test } from 'vitest';
import {
	COLLAPSE_THRESHOLD,
	MAX_ZOOM,
	MINIMAP_MAX_HEIGHT,
	MINIMAP_MAX_WIDTH,
	MINIMAP_MIN_SIDE,
	MIN_ZOOM,
	NODE_HEIGHT,
	NODE_WIDTH,
	ROOT_ID,
	buildGraph,
	centreOn,
	clampZoom,
	edgePath,
	fitViewport,
	layoutGraph,
	minimapFrame,
	truncateLabel,
	zoomAt
} from '../lib/components/resources/managed-objects-graph.js';
import { parseManagedObjectsView } from '../lib/components/resources/managed-objects-view.js';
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

function pods(prefix: string, count: number): ManagedObject[] {
	return Array.from({ length: count }, (_, index) =>
		object({ kind: 'Pod', name: `${prefix}-${index}` })
	);
}

const root = {
	kind: 'Kustomization',
	name: 'apps',
	namespace: 'flux-system',
	health: 'healthy' as const
};
const none = { expanded: new Set<string>(), collapsed: new Set<string>() };

const small = object({
	kind: 'Deployment',
	group: 'apps',
	name: 'web',
	children: [
		object({ kind: 'ReplicaSet', group: 'apps', name: 'web-a', children: pods('web-a', 2) })
	]
});
const big = object({
	kind: 'StatefulSet',
	group: 'apps',
	name: 'db',
	children: pods('db', COLLAPSE_THRESHOLD + 1)
});

describe('buildGraph', () => {
	test('puts the Flux object at the root and sorts children by kind and name', () => {
		const graph = buildGraph(
			root,
			[object({ kind: 'Service', name: 'web' }), small, object({ kind: 'ConfigMap', name: 'b' })],
			none
		);
		expect(graph).toMatchObject({ id: ROOT_ID, kind: 'Kustomization', object: null });
		expect(graph.children.map((child) => `${child.kind}/${child.name}`)).toEqual([
			'ConfigMap/b',
			'Deployment/web',
			'Service/web'
		]);
	});

	test(`collapses subtrees with more than ${COLLAPSE_THRESHOLD} descendants by default`, () => {
		const [deployment, statefulSet] = buildGraph(root, [small, big], none).children;
		expect(deployment).toMatchObject({ collapsed: false, expandable: true, hiddenCount: 0 });
		expect(deployment.children[0].children).toHaveLength(2);
		expect(statefulSet).toMatchObject({
			collapsed: true,
			expandable: true,
			hiddenCount: COLLAPSE_THRESHOLD + 1,
			children: []
		});
	});

	test('user choices override the default', () => {
		const state = { expanded: new Set([big.id]), collapsed: new Set([small.id]) };
		const [deployment, statefulSet] = buildGraph(root, [small, big], state).children;
		expect(deployment).toMatchObject({ collapsed: true, hiddenCount: 3, children: [] });
		expect(statefulSet.collapsed).toBe(false);
		expect(statefulSet.children).toHaveLength(COLLAPSE_THRESHOLD + 1);
	});

	test('leaves are not expandable', () => {
		const [configMap] = buildGraph(root, [object({ kind: 'ConfigMap', name: 'c' })], none).children;
		expect(configMap).toMatchObject({ expandable: false, collapsed: false });
	});
});

describe('layoutGraph', () => {
	test('one column per depth, one row per leaf, parents centred on their children', () => {
		const layout = layoutGraph(
			buildGraph(root, [small, object({ kind: 'Service', name: 'web' })], none)
		);
		const at = (name: string) => layout.nodes.find((node) => node.name === name)!;

		expect(at('apps').depth).toBe(0);
		expect(at('web-a-0').depth).toBe(3);
		expect(new Set(layout.nodes.filter((n) => n.depth === 1).map((n) => n.x)).size).toBe(1);
		expect(at('web-a').x).toBeGreaterThan(at('web').x + NODE_WIDTH);

		// Leaves: two Pods and the Service, in that order, one row each.
		const leaves = ['web-a-0', 'web-a-1']
			.map(at)
			.concat(layout.nodes.filter((n) => n.kind === 'Service'));
		expect(leaves[1].y - leaves[0].y).toBe(leaves[2].y - leaves[1].y);
		expect(leaves[1].y - leaves[0].y).toBeGreaterThanOrEqual(NODE_HEIGHT);

		expect(at('web-a').y).toBe((at('web-a-0').y + at('web-a-1').y) / 2);
		expect(at('web').y).toBe(at('web-a').y);
		expect(layout.edges).toHaveLength(layout.nodes.length - 1);
		expect(layout.width).toBeGreaterThan(at('web-a-0').x + NODE_WIDTH);
		expect(layout.height).toBeGreaterThan(leaves[2].y + NODE_HEIGHT);
	});

	test('a collapsed node is laid out as a leaf', () => {
		const layout = layoutGraph(buildGraph(root, [big], none));
		expect(layout.nodes.map((node) => node.kind)).toEqual(['Kustomization', 'StatefulSet']);
		expect(layout.nodes[0].y).toBe(layout.nodes[1].y);
	});

	test('a root with no children still has a size', () => {
		const layout = layoutGraph(buildGraph(root, [], none));
		expect(layout.nodes).toHaveLength(1);
		expect(layout.edges).toEqual([]);
		expect(layout.width).toBeGreaterThan(NODE_WIDTH);
		expect(layout.height).toBeGreaterThan(NODE_HEIGHT);
	});

	test('edges run from the right side of the parent to the left side of the child', () => {
		const layout = layoutGraph(buildGraph(root, [object({ kind: 'ConfigMap', name: 'c' })], none));
		const [edge] = layout.edges;
		expect(edgePath(edge)).toBe(
			`M ${edge.from.x + NODE_WIDTH} ${edge.from.y + NODE_HEIGHT / 2} C ${(edge.from.x + NODE_WIDTH + edge.to.x) / 2} ${edge.from.y + NODE_HEIGHT / 2}, ${(edge.from.x + NODE_WIDTH + edge.to.x) / 2} ${edge.to.y + NODE_HEIGHT / 2}, ${edge.to.x} ${edge.to.y + NODE_HEIGHT / 2}`
		);
	});
});

describe('viewport maths', () => {
	const layout = { nodes: [], edges: [], width: 1000, height: 400 };

	test('fit scales the graph into the box, centred, never above 100%', () => {
		expect(fitViewport(layout, 500, 400)).toEqual({ k: 0.5, x: 0, y: 100 });
		expect(fitViewport({ ...layout, width: 200, height: 100 }, 800, 600)).toEqual({
			k: 1,
			x: 300,
			y: 250
		});
		expect(fitViewport({ ...layout, height: 100_000 }, 800, 600).k).toBe(MIN_ZOOM);
	});

	test('zoomAt keeps the point under the cursor in place and clamps', () => {
		const view = { x: 10, y: 20, k: 1 };
		const zoomed = zoomAt(view, 2, 110, 120);
		expect(zoomed.k).toBe(2);
		// Graph point (100, 100) was at screen (110, 120) and still is.
		expect(zoomed.x + 100 * zoomed.k).toBeCloseTo(110);
		expect(zoomed.y + 100 * zoomed.k).toBeCloseTo(120);
		expect(zoomAt(view, 100, 0, 0).k).toBe(MAX_ZOOM);
		expect(clampZoom(0)).toBe(MIN_ZOOM);
	});

	test('centreOn puts a graph point in the middle of the box', () => {
		const view = centreOn({ x: 0, y: 0, k: 0.5 }, 400, 200, 800, 600);
		expect(view.x + 400 * view.k).toBe(400);
		expect(view.y + 200 * view.k).toBe(300);
	});
});

describe('minimapFrame', () => {
	test('a wide graph gets a short minimap with no empty band', () => {
		// The podinfo demo: 4 columns, 4 rows.
		const frame = minimapFrame({ width: 1168, height: 314 });
		expect(frame.width).toBe(MINIMAP_MAX_WIDTH);
		expect(frame.height).toBe(Math.ceil(314 * frame.scale));
		expect(frame.height).toBeLessThan(MINIMAP_MAX_HEIGHT);
		expect(frame.offsetX).toBe(0);
		expect(frame.offsetY).toBeLessThan(1);
	});

	test('a tall graph gets a narrow minimap', () => {
		const frame = minimapFrame({ width: 900, height: 1800 });
		expect(frame.height).toBe(MINIMAP_MAX_HEIGHT);
		expect(frame.width).toBe(Math.ceil(900 * frame.scale));
		expect(frame.width).toBeLessThan(MINIMAP_MAX_WIDTH);
	});

	test('very wide or tall graphs keep a minimum side, centred', () => {
		const wide = minimapFrame({ width: 10_000, height: 300 });
		expect(wide.height).toBe(MINIMAP_MIN_SIDE);
		expect(wide.offsetY).toBeCloseTo((MINIMAP_MIN_SIDE - 300 * wide.scale) / 2);

		const tall = minimapFrame({ width: 300, height: 10_000 });
		expect(tall.width).toBe(MINIMAP_MIN_SIDE);
		expect(tall.offsetX).toBeCloseTo((MINIMAP_MIN_SIDE - 300 * tall.scale) / 2);
	});

	test('the scaled graph always fits inside the frame', () => {
		for (const [width, height] of [
			[576, 244],
			[1168, 314],
			[296, 104],
			[10_000, 50],
			[50, 10_000]
		]) {
			const frame = minimapFrame({ width, height });
			expect(frame.offsetX * 2 + width * frame.scale).toBeCloseTo(frame.width);
			expect(frame.offsetY * 2 + height * frame.scale).toBeCloseTo(frame.height);
			expect(frame.width).toBeLessThanOrEqual(MINIMAP_MAX_WIDTH);
			expect(frame.height).toBeLessThanOrEqual(MINIMAP_MAX_HEIGHT);
		}
	});
});

describe('labels and view parsing', () => {
	test('truncateLabel shortens long names with an ellipsis', () => {
		expect(truncateLabel('short')).toBe('short');
		expect(truncateLabel('a'.repeat(40))).toBe(`${'a'.repeat(27)}…`);
	});

	test('parseManagedObjectsView only accepts graph, else table', () => {
		expect(parseManagedObjectsView('graph')).toBe('graph');
		expect(parseManagedObjectsView('table')).toBe('table');
		expect(parseManagedObjectsView(null)).toBe('table');
		expect(parseManagedObjectsView('tree')).toBe('table');
	});
});
