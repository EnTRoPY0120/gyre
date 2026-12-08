import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('$app/env', () => ({ browser: false, dev: false }));
vi.mock('$app/env/public', () => ({ PUBLIC_LOG_LEVEL: undefined }));
vi.mock('$app/navigation', () => ({ refreshAll: async () => {} }));
vi.mock('../lib/components/flux/EditResourceModalEditor.svelte', async () => ({
	default: (await import('./fixtures/components/EditorStub.svelte')).default
}));
import EditResourceModal from '../lib/components/flux/EditResourceModal.svelte';

const mounted: Array<ReturnType<typeof mount>> = [];

afterEach(() => {
	for (const component of mounted.splice(0)) unmount(component);
	document.body.replaceChildren();
});

const yamlAt = (version: string) =>
	`apiVersion: v1\nkind: GitRepository\nmetadata:\n  name: source\n  resourceVersion: "${version}"\n`;

function renderModal() {
	const props = $state({
		open: true,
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
