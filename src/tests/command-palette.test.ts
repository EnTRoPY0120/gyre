import { describe, test, expect, vi } from 'vitest';
import { commandPaletteOpen } from '../lib/stores/commandPalette.js';
import { highlightText } from '../lib/components/command-palette-highlighting.js';
import {
	buildCommandPaletteSearchResult,
	createCommandSearch
} from '../lib/components/command-palette-search.js';
import {
	buildCommandItems,
	buildNamedResourceItems,
	getResourceIcon
} from '../lib/components/command-palette-items.js';
import {
	applyCommandPaletteKeyAction,
	getCommandPaletteKeyAction
} from '../lib/components/command-palette-keyboard.js';
import { resourceGroups } from '../lib/config/resources.js';

// Helper: read current store value synchronously via subscribe
function getValue(): boolean {
	let current = false;
	const unsub = commandPaletteOpen.subscribe((v) => {
		current = v;
	});
	unsub();
	return current;
}

describe('commandPaletteOpen store', () => {
	test('initial state is false (closed)', () => {
		expect(getValue()).toBe(false);
	});

	test('open() sets state to true', () => {
		commandPaletteOpen.close(); // reset
		commandPaletteOpen.open();
		expect(getValue()).toBe(true);
	});

	test('close() sets state to false', () => {
		commandPaletteOpen.open();
		commandPaletteOpen.close();
		expect(getValue()).toBe(false);
	});

	test('toggle() flips state from false to true', () => {
		commandPaletteOpen.close();
		commandPaletteOpen.toggle();
		expect(getValue()).toBe(true);
	});

	test('toggle() flips state from true to false', () => {
		commandPaletteOpen.open();
		commandPaletteOpen.toggle();
		expect(getValue()).toBe(false);
	});

	test('toggle() called twice returns to original state', () => {
		commandPaletteOpen.close();
		commandPaletteOpen.toggle();
		commandPaletteOpen.toggle();
		expect(getValue()).toBe(false);
	});

	test('subscribe() receives updates synchronously', () => {
		const received: boolean[] = [];
		const unsub = commandPaletteOpen.subscribe((v) => received.push(v));

		commandPaletteOpen.close();
		commandPaletteOpen.open();
		commandPaletteOpen.close();
		unsub();

		// First value is the initial emit on subscribe, then the changes
		expect(received).toContain(true);
		expect(received).toContain(false);
	});

	test('unsubscribed listener no longer receives updates', () => {
		const received: boolean[] = [];
		const unsub = commandPaletteOpen.subscribe((v) => received.push(v));
		unsub();

		const countBefore = received.length;
		commandPaletteOpen.open();
		commandPaletteOpen.close();

		expect(received.length).toBe(countBefore);
	});
});

describe('highlightText', () => {
	test('preserves unmatched text around ordered highlight ranges', () => {
		expect(
			highlightText('Kustomization', [
				[0, 2],
				[5, 7]
			])
		).toEqual([
			{ text: 'Kus', highlighted: true },
			{ text: 'to', highlighted: false },
			{ text: 'miz', highlighted: true },
			{ text: 'ation', highlighted: false }
		]);
	});

	test('returns one unhighlighted segment when there are no ranges', () => {
		expect(highlightText('Dashboard')).toEqual([{ text: 'Dashboard', highlighted: false }]);
	});
});

describe('command palette items', () => {
	test('builds highlighted search results and keyword flags', () => {
		const item = {
			id: 'search-1',
			label: 'Dashboard',
			description: 'View cluster overview',
			icon: 'dashboard',
			category: 'Navigation'
		};

		expect(buildCommandPaletteSearchResult(item, [[0, 2]], [[5, 7]], 'dash')).toEqual({
			item,
			labelSegments: [
				{ text: 'Das', highlighted: true },
				{ text: 'hboard', highlighted: false }
			],
			descSegments: [
				{ text: 'View ', highlighted: false },
				{ text: 'clu', highlighted: true },
				{ text: 'ster overview', highlighted: false }
			],
			labelKeyword: true,
			descKeyword: false
		});
	});

	test('includes creation and resource search metadata for editors', () => {
		const items = buildCommandItems(resourceGroups, { isAdmin: false, canCreate: true });

		expect(items.find((item) => item.id === 'nav-create')).toMatchObject({
			href: '/create',
			keywords: ['new', 'add']
		});
		expect(items.find((item) => item.id === 'resource-kustomizations')).toMatchObject({
			category: 'Resources',
			keywords: ['Kustomize', 'Kustomization']
		});
		expect(items.some((item) => item.category === 'Admin')).toBe(false);
	});

	test('adds the complete admin navigation only for admins', () => {
		const items = buildCommandItems(resourceGroups, { isAdmin: true, canCreate: true });
		const adminItems = items.filter((item) => item.category === 'Admin');

		expect(adminItems.map((item) => item.id)).toEqual([
			'admin-users',
			'admin-clusters',
			'admin-auth-providers',
			'admin-settings',
			'admin-policies'
		]);
	});

	test('omits creation for viewers and falls back for unknown resource icons', () => {
		const items = buildCommandItems(resourceGroups, { isAdmin: false, canCreate: false });

		expect(items.some((item) => item.id === 'nav-create')).toBe(false);
		expect(getResourceIcon('unknown')).toBe('file');
	});
});

describe('searching resources by name', () => {
	const commands = buildCommandItems(resourceGroups, { isAdmin: true, canCreate: true });
	const find = (names: string[], query: string) =>
		createCommandSearch(
			commands,
			buildNamedResourceItems(
				names.map((name) => ({ kind: 'Kustomization', namespace: 'apps', name }))
			)
		)(query).map(({ item }) => item.label);

	test('finds the end of a long name, and namespace/name', () => {
		const long = 'platform-observability-and-monitoring-stack-podinfo';
		expect(find(['redis', long], 'podinfo')[0]).toBe(long);
		expect(find(['redis', 'cache'], 'apps/redis')[0]).toBe('redis');
	});

	test('keeps commands first when they match better, even with many names', () => {
		const names = Array.from({ length: 50 }, (_, index) => `manage-users-${index}`);
		const labels = find(names, 'Manage Users');
		expect(labels[0]).toBe('Manage Users');
		expect(labels.filter((label) => names.includes(label)).length).toBeLessThanOrEqual(20);
	});
});

describe('command palette keyboard actions', () => {
	test('clamps navigation at both list boundaries', () => {
		expect(getCommandPaletteKeyAction('ArrowDown', 0, 3)).toEqual({
			type: 'move',
			index: 1,
			preventDefault: true
		});
		expect(getCommandPaletteKeyAction('ArrowDown', 2, 3)).toEqual({
			type: 'move',
			index: 2,
			preventDefault: true
		});
		expect(getCommandPaletteKeyAction('ArrowUp', 0, 3)).toEqual({
			type: 'move',
			index: 0,
			preventDefault: true
		});
	});

	test('selects on Enter and ignores unrelated keys', () => {
		expect(getCommandPaletteKeyAction('Enter', 1, 3)).toEqual({
			type: 'select',
			preventDefault: true
		});
		expect(getCommandPaletteKeyAction('Escape', 1, 3)).toEqual({
			type: 'none',
			preventDefault: false
		});
	});

	test('applies move and select actions while ignoring unrelated actions', () => {
		const moved: number[] = [];
		const selected = vi.fn();

		applyCommandPaletteKeyAction(
			{ type: 'move', index: 2, preventDefault: true },
			(index) => moved.push(index),
			selected
		);
		applyCommandPaletteKeyAction(
			{ type: 'select', preventDefault: true },
			(index) => moved.push(index),
			selected
		);
		applyCommandPaletteKeyAction(
			{ type: 'none', preventDefault: false },
			(index) => moved.push(index),
			selected
		);

		expect(moved).toEqual([2]);
		expect(selected).toHaveBeenCalledOnce();
	});
});
