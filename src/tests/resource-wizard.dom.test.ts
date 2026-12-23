import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ logError: vi.fn() }));

vi.mock('$app/env', () => ({ browser: false, dev: false }));
vi.mock('$app/env/public', () => ({ PUBLIC_LOG_LEVEL: undefined }));
vi.mock('$app/navigation', () => ({ goto: async () => {} }));
vi.mock('../lib/utils/logger.js', () => ({
	logger: { error: mocks.logError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() }
}));
vi.mock('../lib/components/editors/YamlEditor.svelte', async () => ({
	default: (await import('./fixtures/components/EditorStub.svelte')).default
}));
import ResourceWizard from '../lib/components/wizards/ResourceWizard.svelte';
import { templates, type ResourceTemplate } from '../lib/templates/index.js';

const mounted: Array<ReturnType<typeof mount>> = [];

afterEach(() => {
	for (const component of mounted.splice(0)) unmount(component);
	document.body.replaceChildren();
	vi.clearAllMocks();
	vi.unstubAllGlobals();
});

function renderWizard(template: ResourceTemplate, items: unknown[] = []) {
	const posted: Array<Record<string, unknown>> = [];
	vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
		if (init?.method !== 'POST') return Response.json({ items });
		posted.push(JSON.parse(String(init.body)));
		return Response.json({});
	});
	const target = document.createElement('div');
	document.body.append(target);
	mounted.push(
		mount(ResourceWizard, { target, props: { template, defaultNamespace: 'flux-system' } })
	);
	return { target, posted };
}

/** Paths of null values and empty objects or arrays, which the API server rejects or ignores. */
function emptyPaths(value: unknown, path = ''): string[] {
	if (value === null || value === undefined) return [path];
	if (typeof value !== 'object') return [];
	const entries = Object.entries(value);
	if (entries.length === 0) return [path];
	return entries.flatMap(([key, child]) => emptyPaths(child, `${path}.${key}`));
}

describe('ResourceWizard', () => {
	test.each(templates.map((template) => [template.id, template] as const))(
		'renders every field of %s',
		async (_id, template) => {
			const { target } = renderWizard(template);
			await tick();

			// Collapsed sections only create their fields once opened.
			for (const header of target.querySelectorAll<HTMLElement>('[aria-expanded="false"]')) {
				header.click();
			}
			await tick();

			expect(target.querySelector('#field-name')).not.toBeNull();
			expect(mocks.logError.mock.calls.map(([error]) => String(error))).toEqual([]);
		}
	);

	test.each(templates.map((template) => [template.id, template] as const))(
		'creates what was typed into %s',
		async (_id, template) => {
			const { target, posted } = renderWizard(template);
			await tick();

			const name = target.querySelector<HTMLInputElement>('#field-name')!;
			name.value = 'my-resource';
			name.dispatchEvent(new Event('input', { bubbles: true }));
			flushSync();

			const create = [...target.querySelectorAll('button')].find(
				(button) => button.textContent?.trim() === `Create ${template.kind}`
			)!;
			expect(create.disabled).toBe(false);
			create.click();
			await vi.waitFor(() => expect(posted).toHaveLength(1));

			expect(posted[0]).toMatchObject({
				kind: template.kind,
				metadata: { name: 'my-resource', namespace: 'flux-system' }
			});
			expect(emptyPaths(posted[0])).toEqual([]);
		}
	);

	test('refers to a picked resource in its namespace, and to a typed name', async () => {
		const template = templates.find(({ kind }) => kind === 'Alert')!;
		const { target, posted } = renderWizard(template, [
			{ kind: 'Kustomization', metadata: { name: 'webapp', namespace: 'apps' } }
		]);
		await tick();
		const fields = <T extends HTMLElement>(name: string) => [
			...target.querySelectorAll<T>(`[id^="item-"][id$="-${name}"]`)
		];
		const type = (field: HTMLInputElement, value: string) => {
			field.value = value;
			field.dispatchEvent(new Event('input', { bubbles: true }));
			flushSync();
		};
		const button = (text: string) =>
			[...target.querySelectorAll('button')].find((candidate) =>
				candidate.textContent?.includes(text)
			)!;
		const pick = async (index: number, search: string, option: string) => {
			button('Add Entry').click();
			flushSync();
			type(fields<HTMLInputElement>('kind')[index], 'Kustomization');
			fields('name')[index].click();
			flushSync();
			type(target.querySelector<HTMLInputElement>('#resource-listbox input')!, search);
			await vi.waitFor(() => expect(button(option)).toBeDefined());
			button(option).click();
			flushSync();
		};

		type(target.querySelector<HTMLInputElement>('#field-name')!, 'my-alert');
		await pick(0, 'web', 'webapp (apps)');
		await pick(1, '*', 'Use "*"');
		button('Create Alert').click();
		await vi.waitFor(() => expect(posted).toHaveLength(1));

		expect(posted[0]).toMatchObject({
			spec: {
				eventSources: [
					{ kind: 'Kustomization', name: 'webapp', namespace: 'apps' },
					{ kind: 'Kustomization', name: '*' }
				]
			}
		});
		expect(emptyPaths(posted[0])).toEqual([]);
	});

	test('creates structured values from the form', async () => {
		const template = templates.find(({ kind }) => kind === 'HelmRelease')!;
		const { target, posted } = renderWizard(template);
		await tick();
		for (const header of target.querySelectorAll<HTMLElement>('[aria-expanded="false"]')) {
			header.click();
		}
		await tick();

		const type = (selector: string, value: string) => {
			const field = target.querySelector<HTMLInputElement>(selector)!;
			field.value = value;
			field.dispatchEvent(new Event('input', { bubbles: true }));
			flushSync();
		};
		type('#field-name', 'my-release');
		// Its limit has a field of its own, which is empty and must not remove this one.
		type('#field-values', 'replicaCount: 3\nresources:\n  limits:\n    cpu: 500m');
		type('#field-commonMetadataLabels', 'tier: 1');
		const addEntry = [...target.querySelectorAll('button')].find((button) =>
			button.textContent?.includes('Add Entry')
		)!;
		addEntry.click();
		flushSync();
		type('[id^="item-"][id$="-name"]', 'app-values');
		target.querySelector<HTMLInputElement>('[id^="item-"][id$="-optional"]')!.click();
		flushSync();

		const create = [...target.querySelectorAll('button')].find(
			(button) => button.textContent?.trim() === 'Create HelmRelease'
		)!;
		create.click();
		await vi.waitFor(() => expect(posted).toHaveLength(1));
		expect(posted[0]).toMatchObject({
			spec: {
				values: { replicaCount: 3, resources: { limits: { cpu: '500m' } } },
				valuesFrom: [{ name: 'app-values', optional: true }],
				commonMetadata: { labels: { tier: '1' } }
			}
		});
	});
});
