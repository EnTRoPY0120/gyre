import { flushSync, mount, tick, unmount } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import { afterEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ logError: vi.fn() }));

vi.mock('$app/env', () => ({ browser: false, dev: false }));
vi.mock('$app/env/public', () => ({ PUBLIC_LOG_LEVEL: undefined }));
vi.mock('$app/navigation', () => ({ goto: async () => {}, invalidateAll: vi.fn() }));
vi.mock('../lib/utils/logger.js', () => ({
	logger: { error: mocks.logError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() }
}));
vi.mock('../lib/components/editors/YamlEditor.svelte', async () => ({
	default: (await import('./fixtures/components/EditorStub.svelte')).default
}));
import ResourceWizard from '../lib/components/wizards/ResourceWizard.svelte';
import { clusterStore } from '../lib/stores/cluster.svelte.js';
import { templates, type ResourceTemplate } from '../lib/templates/index.js';
import { MANIFEST_YAML_OPTIONS } from '../lib/utils/manifest-yaml.js';
import { parse } from 'yaml';

const mounted: Array<ReturnType<typeof mount>> = [];

afterEach(() => {
	for (const component of mounted.splice(0)) unmount(component);
	document.body.replaceChildren();
	vi.clearAllMocks();
	vi.unstubAllGlobals();
});

function renderWizard(template: ResourceTemplate, items: unknown[] = []) {
	const posted: Array<Record<string, unknown>> = [];
	const clusters: Array<string | null> = [];
	const selected = new SvelteMap([['id', clusterStore.current]]);
	vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
		if (init?.method !== 'POST') return Response.json({ items });
		posted.push(JSON.parse(String(init.body)));
		clusters.push(new Headers(init.headers).get('X-Gyre-Cluster'));
		return Response.json({});
	});
	const target = document.createElement('div');
	document.body.append(target);
	mounted.push(
		mount(ResourceWizard, {
			target,
			props: {
				template,
				get clusterId() {
					return selected.get('id')!;
				},
				defaultNamespace: 'flux-system'
			}
		})
	);
	const selectCluster = (id: string) => {
		clusterStore.setCurrent(id);
		selected.set('id', id);
		flushSync();
	};
	return { target, posted, clusters, selectCluster };
}

const editor = '[data-testid="editor"]';

function getControls(target: HTMLElement) {
	const press = (text: string) => {
		[...target.querySelectorAll('button')]
			.find((button) => button.textContent?.trim() === text)!
			.click();
		flushSync();
		for (const header of target.querySelectorAll<HTMLElement>('[aria-expanded="false"]')) {
			header.click();
		}
		flushSync();
	};
	const change = (selector: string, update: (value: string) => string) => {
		const field = target.querySelector<HTMLTextAreaElement>(selector)!;
		field.value = update(field.value);
		field.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
	};
	return { press, change };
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

	test('creates in the cluster it was filled in for, or in another one after a click', async () => {
		const template = templates.find(({ kind }) => kind === 'GitRepository')!;
		const { target, posted, clusters, selectCluster } = renderWizard(template);
		await tick();
		const { press, change } = getControls(target);
		// Nothing is filled in yet, so this needs no question.
		selectCluster('staging');
		expect(target.textContent).not.toContain('You filled in this form');
		change('#field-name', () => 'my-source');

		selectCluster('production');
		expect(target.textContent).toContain('You filled in this form for staging');
		press('Create GitRepository');
		await tick();
		expect(posted).toHaveLength(0);

		press('Use production instead');
		press('Create GitRepository');
		await vi.waitFor(() => expect(posted).toHaveLength(1));
		expect(posted[0]).toMatchObject({ metadata: { name: 'my-source' } });
		expect(clusters).toEqual(['production']);
		selectCluster('in-cluster');
	});

	test('keeps what was typed as YAML when the form is used in between', async () => {
		const template = templates.find(({ kind }) => kind === 'HelmRelease')!;
		const { target, posted } = renderWizard(template);
		await tick();
		const { press, change } = getControls(target);
		const values = `
  values:
    # From the chart
    mode: 0644 # octal
    id: 1234567890123456789
    # Of one pod
    resources:
      limits:
        cpu: 100m # low
    same: { 1: a, "1": b }
    hosts:
      - a # first
`;
		change('#field-name', () => 'my-release');
		press('Edit as YAML');
		change(editor, (yaml) =>
			yaml.replace(
				'\nspec:\n',
				`
spec:
  commonMetadata:
    annotations: ~
    labels:
      # The owner
      team: web # not api
      yes: on
      mode: 0644
      version: 1.10
      id: 1234567890123456789
      empty:${values}`
			)
		);

		press('Form');
		change('#field-commonMetadataLabels', (text) => `${text}tier: 1\n`);
		change('#field-values', (text) => `${text}  - b\nlimit: 1e17\n`);
		press('Edit as YAML');

		const yaml = target.querySelector<HTMLTextAreaElement>(editor)!.value;
		expect(yaml).toContain('      # The owner\n      team: web # not api\n');
		expect(yaml).toContain(`${values}      - b\n    limit: 1e+17\n`);

		change(editor, (text) => text.replace('    labels:\n', '    annotations: none\n    labels:\n'));
		press('Form');
		expect(target.textContent).toContain('Annotations must be YAML');
		press('Create HelmRelease');
		await vi.waitFor(() => expect(target.textContent).toContain('spec.values.id is too large'));
		expect(posted).toEqual([]);

		change(editor, (text) => text.replace('id: 1234567890123456789', 'id: "1234567890123456789"'));
		press('Create HelmRelease');
		await vi.waitFor(() => expect(posted).toHaveLength(1));
		expect(posted[0].spec).toMatchObject({
			commonMetadata: {
				labels: {
					team: 'web',
					yes: 'on',
					mode: '0644',
					version: '1.10',
					id: '1234567890123456789',
					empty: '',
					tier: '1'
				}
			},
			values: { mode: 420, id: '1234567890123456789', hosts: ['a', 'b'], limit: 1e17 }
		});
	});

	test('writes changes in the form to YAML with anchors, or says that it cannot', async () => {
		const template = templates.find(({ kind }) => kind === 'HelmRelease')!;
		const { target } = renderWizard(template);
		await tick();
		const { press, change } = getControls(target);
		press('Edit as YAML');
		change(editor, (yaml) =>
			yaml.replace(
				'  interval: 5m\n',
				`  interval: &time 5m
  timeout: *time
  values:
    resources: &res
      limits: { cpu: 100m }
    worker: *res
    modes: { "420": a, 0644: b }
    hosts:
      # The public API
      - name: api
`
			)
		);

		press('Form');
		change('#field-interval', () => '10m');
		change('#field-values', (text) =>
			text.replace('"420": b', '"420": c').replace('hosts:\n', 'hosts:\n  - name: internal\n')
		);
		press('Edit as YAML');
		const yaml = target.querySelector<HTMLTextAreaElement>(editor)!.value;
		const limits = { cpu: '100m' };
		expect(parse(yaml, MANIFEST_YAML_OPTIONS).spec).toMatchObject({
			interval: '10m',
			timeout: '5m',
			values: {
				resources: { limits },
				worker: { limits },
				modes: { 420: 'c' },
				hosts: [{ name: 'internal' }, { name: 'api' }]
			}
		});
		// It is not certain which entry it belongs to now.
		expect(yaml).not.toContain('# The public API');

		press('Form');
		change('#field-values', () => 'hosts: [');
		press('Edit as YAML');
		expect(target.querySelector(editor)).toBeNull();
		expect(target.textContent).toContain('The form could not be written as YAML: Values must be');
	});

	test('changes values that come from merge keys only where they are used', async () => {
		const template = templates.find(({ kind }) => kind === 'HelmRelease')!;
		const { target, posted } = renderWizard(template);
		await tick();
		const { press, change } = getControls(target);
		change('#field-name', () => 'my-release');
		press('Edit as YAML');
		change(editor, (yaml) =>
			yaml.replace(
				'  interval: 5m\n',
				`  interval: 5m
  upgrade: &action
    force: false
    cleanupOnFail: true
    timeout: 3m
  rollback:
    timeout: 1m

    # As for upgrades
    <<: *action
    force: true # own
  commonMetadata:
    annotations: &text
      team: web
      tier: api
    labels:
      <<: *text
      app: shop
  values:
    small: &small
      limits: { cpu: 100m, memory: 64Mi }
    resources:
      limits: { memory: 1Gi, cpu: 1 }
      <<: *small
`
			)
		);
		const text = target.querySelector<HTMLTextAreaElement>(editor)!.value;

		press('Form');
		const value = (selector: string) => target.querySelector<HTMLInputElement>(selector)!.value;
		expect(value('#field-commonMetadataLabels')).toBe('team: web\ntier: api\napp: shop\n');
		expect(value('#field-resourceLimitsCpu')).toBe('100m');
		press('Edit as YAML');
		expect(target.querySelector<HTMLTextAreaElement>(editor)!.value).toBe(text);

		press('Form');
		target.querySelector<HTMLElement>('#field-rollbackCleanupOnFail')!.click();
		change('#field-commonMetadataLabels', (labels) => labels.replace('tier: api\n', ''));
		change('#field-resourceLimitsCpu', () => '200m');
		change('#field-resourceLimitsMemory', () => '');
		press('Edit as YAML');
		const yaml = target.querySelector<HTMLTextAreaElement>(editor)!.value;
		expect(yaml).toContain(`  rollback:
    timeout: 3m
    force: true # own

    # As for upgrades
    cleanupOnFail: false
`);

		press('Create HelmRelease');
		await vi.waitFor(() => expect(posted).toHaveLength(1));
		expect(posted[0]).toEqual(parse(yaml, MANIFEST_YAML_OPTIONS));
		expect(posted[0].spec).toMatchObject({
			upgrade: { cleanupOnFail: true, timeout: '3m' },
			commonMetadata: {
				annotations: { team: 'web', tier: 'api' },
				labels: { team: 'web', app: 'shop' }
			},
			values: {
				small: { limits: { cpu: '100m', memory: '64Mi' } },
				resources: { limits: { cpu: '200m' } }
			}
		});
		expect(yaml).not.toContain('<<');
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
		type('#field-values', 'replicaCount: 3\nmode: 0644\nresources:\n  limits:\n    cpu: 500m');
		type('#field-commonMetadataLabels', 'tier: 1\nbeta: yes');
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
				values: { replicaCount: 3, mode: 420, resources: { limits: { cpu: '500m' } } },
				valuesFrom: [{ name: 'app-values', optional: true }],
				commonMetadata: { labels: { tier: '1', beta: 'yes' } }
			}
		});
	});
});
