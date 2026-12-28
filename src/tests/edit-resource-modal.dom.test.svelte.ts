import { invalidateAll } from '$app/navigation';
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('$app/env', () => ({ browser: false, dev: false }));
vi.mock('$app/env/public', () => ({ PUBLIC_LOG_LEVEL: undefined }));
vi.mock('$app/navigation', () => ({
	goto: vi.fn(),
	invalidate: vi.fn(),
	invalidateAll: vi.fn(),
	refreshAll: async () => {}
}));
vi.mock('$app/state', () => ({
	navigating: { complete: null },
	page: { data: { user: { role: 'admin' } } }
}));
vi.mock('../lib/components/flux/EditResourceModalEditor.svelte', async () => ({
	default: (await import('./fixtures/components/EditorStub.svelte')).default
}));
import { CLUSTER_CHANGED_MESSAGE } from '../lib/clusters/identity.js';
import ActionButtons from '../lib/components/flux/ActionButtons.svelte';
import EditResourceModal from '../lib/components/flux/EditResourceModal.svelte';
import { clusterStore } from '../lib/stores/cluster.svelte.js';
import type { FluxResource } from '../lib/types/flux.js';

const mounted: Array<ReturnType<typeof mount>> = [];

afterEach(() => {
	for (const component of mounted.splice(0)) unmount(component);
	document.body.replaceChildren();
	vi.unstubAllGlobals();
});

const yamlAt = (version: string) =>
	`apiVersion: v1\nkind: GitRepository\nmetadata:\n  name: source\n  resourceVersion: "${version}"\n`;

function renderModal() {
	const props = $state({
		open: true,
		clusterId: 'staging',
		resourceType: 'gitrepositories',
		namespace: 'flux-system',
		name: 'source',
		initialYaml: yamlAt('1'),
		onClose: () => {}
	});
	const target = document.createElement('div');
	document.body.append(target);
	mounted.push(mount(EditResourceModal, { target, props }));
	flushSync();
	const editor = () => target.querySelector<HTMLTextAreaElement>('[data-testid="editor"]')!;
	const notice = () => target.querySelector('[data-testid="edit-source-changed"]');
	return { props, editor, notice };
}

function type(editor: HTMLTextAreaElement, value: string) {
	editor.value = value;
	editor.dispatchEvent(new Event('input', { bubbles: true }));
	flushSync();
}

describe('EditResourceModal refreshes', () => {
	test('loads the resource YAML when it opens', () => {
		const { editor, notice } = renderModal();
		expect(editor().value).toBe(yamlAt('1'));
		expect(notice()).toBeNull();
	});

	test('follows a refreshed resource while there are no edits', async () => {
		const { props, editor, notice } = renderModal();
		props.initialYaml = yamlAt('2');
		flushSync();
		await tick();
		expect(editor().value).toBe(yamlAt('2'));
		expect(notice()).toBeNull();
	});

	test('keeps unsaved edits when the resource refreshes, and says so', async () => {
		const { props, editor, notice } = renderModal();
		type(editor(), `${yamlAt('1')}spec:\n  interval: 5m\n`);

		props.initialYaml = yamlAt('2');
		flushSync();
		await tick();

		expect(editor().value).toBe(`${yamlAt('1')}spec:\n  interval: 5m\n`);
		expect(notice()?.textContent).toContain('source changed in the cluster');
	});

	test('reopening starts from the latest resource YAML', async () => {
		const { props, editor, notice } = renderModal();
		type(editor(), 'edited');
		props.initialYaml = yamlAt('2');
		flushSync();

		props.open = false;
		flushSync();
		props.open = true;
		flushSync();
		await tick();

		expect(editor().value).toBe(yamlAt('2'));
		expect(notice()).toBeNull();
	});
});

/** A server with a selected cluster. It keeps which cluster every change was for. */
function stubServer() {
	const server = { selected: 'staging', done: [] as string[] };
	vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
		if (!init.method) return Response.json({ currentClusterId: server.selected });
		const cluster = new Headers(init.headers).get('X-Gyre-Cluster')!;
		if (cluster !== server.selected) {
			return Response.json(
				{ error: 'Conflict', message: CLUSTER_CHANGED_MESSAGE },
				{ status: 409 }
			);
		}
		server.done.push(`${init.method} ${cluster}`);
		return Response.json({});
	});
	return server;
}

const openDialog = '[role="alertdialog"][data-state="open"]';

const press = async (label: string) => {
	[...(document.querySelector(openDialog) ?? document).querySelectorAll('button')]
		.find((button) => button.textContent?.trim() === label || button.ariaLabel === label)!
		.click();
	flushSync();
	await tick();
};

describe('when the page changes to another cluster', () => {
	test('edits stay, and are only saved to the cluster they were made for', async () => {
		const server = stubServer();
		clusterStore.setCurrent('staging');
		const { props, editor } = renderModal();
		const edited = `${yamlAt('1')}spec:\n  interval: 5m\n`;
		type(editor(), edited);
		expect(clusterStore.isHeld).toBe(true);

		server.selected = 'production';
		clusterStore.setCurrent('production');
		props.clusterId = 'production';
		props.initialYaml = yamlAt('77');
		flushSync();
		await press('Save Changes');
		await vi.waitFor(() => expect(document.body.textContent).toContain(CLUSTER_CHANGED_MESSAGE));
		expect(editor().value).toBe(edited);
		expect(server.done).toEqual([]);

		// Selected again in another tab. This one does not know, and still shows production.
		server.selected = 'staging';
		await press('Save Changes');
		await vi.waitFor(() => expect(props.open).toBe(false));
		expect(server.done).toEqual(['PUT staging']);
		expect(clusterStore.isHeld).toBe(false);
	});

	test('an untouched editor does not take over the text of another cluster', () => {
		const { props, editor } = renderModal();
		props.clusterId = 'production';
		props.initialYaml = yamlAt('77');
		flushSync();
		expect(editor().value).toBe(yamlAt('1'));
	});

	test('a confirmation that was opened before closes, and a new one names the new cluster', async () => {
		const server = stubServer();
		clusterStore.setCurrent('staging');
		/** What SvelteKit does: every load of the page hands over a new object. */
		const load = (clusterId: string) => {
			data = {
				resource: {
					apiVersion: 'helm.toolkit.fluxcd.io/v2',
					kind: 'HelmRelease',
					metadata: { name: 'app', namespace: 'x' },
					spec: {}
				},
				clusterId
			};
			flushSync();
		};
		let data = $state.raw<{ resource: FluxResource; clusterId: string }>()!;
		load('staging');
		const props = {
			get resource() {
				return data.resource;
			},
			get clusterId() {
				return data.clusterId;
			},
			type: 'helmreleases',
			namespace: 'x',
			name: 'app'
		};
		mounted.push(mount(ActionButtons, { target: document.body, props }));
		flushSync();

		for (const action of ['Suspend', 'Delete']) {
			load('staging');
			await press(action);
			await vi.waitFor(() => expect(document.querySelector(openDialog)).not.toBeNull());
			load('staging');
			await tick();
			expect(document.querySelector(openDialog)).not.toBeNull();
			load('production');
			await vi.waitFor(() => expect(document.querySelector(openDialog)).toBeNull());
		}

		// The header does not show this cluster yet: the text of an editor would be lost.
		vi.mocked(invalidateAll).mockClear();
		server.selected = 'production';
		await press('Edit');
		expect(document.querySelector('[role="dialog"]')).toBeNull();
		await vi.waitFor(() => expect(invalidateAll).toHaveBeenCalled());

		clusterStore.setCurrent('production');
		await press('Delete');
		await vi.waitFor(() => expect(document.querySelector(openDialog)).not.toBeNull());
		const name = document.querySelector<HTMLInputElement>('#confirm-name')!;
		name.value = 'app';
		name.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		await press('Delete');
		await vi.waitFor(() => expect(server.done).toEqual(['DELETE production']));

		// A key press on the button behind an open editor.
		await press('Edit');
		clusterStore.setCurrent('staging');
		await press('Edit');
		expect(document.querySelector('[role="dialog"]')).not.toBeNull();
	});
});
