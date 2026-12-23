import { render } from 'svelte/server';
import { describe, expect, test } from 'vitest';
import InventoryArchitecture from '../lib/components/dashboard/InventoryArchitecture.svelte';
import ResourceGroupTotals from '../lib/components/dashboard/ResourceGroupTotals.svelte';
import type { GroupCount } from '../lib/types/dashboard.js';

function counts(overrides: Partial<GroupCount>): GroupCount {
	return { total: 0, healthy: 0, failed: 0, suspended: 0, unknown: 0, error: false, ...overrides };
}

function renderInventory(groupCounts: Record<string, GroupCount>) {
	return render(InventoryArchitecture, { props: { isLoading: false, groupCounts } }).body;
}

describe('dashboard presentation', () => {
	test('leaves resources without a status out of the healthy percentage', () => {
		expect(
			renderInventory({ Notifications: counts({ total: 3, healthy: 1, unknown: 2 }) })
		).toContain('100%');
		expect(renderInventory({ Sources: counts({ total: 4, healthy: 1, failed: 3 }) })).toContain(
			'25%'
		);
	});

	test('does not present missing counts as zero resources', () => {
		expect(renderInventory({})).toContain('Counts are not available.');
		const totals = render(ResourceGroupTotals, {
			props: { isLoading: false, groupCounts: {} }
		}).body;
		expect(totals).toContain('—');
		expect(totals).not.toMatch(/>0</);
	});
});
