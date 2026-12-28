<script lang="ts">
	import { refreshAll } from '$app/navigation';
	import { untrack } from 'svelte';
	import type * as Monaco from 'monaco-editor';
	import { clusterStore } from '#lib/stores/cluster.svelte.js';
	import { getCsrfToken } from '#lib/utils/csrf.js';
	import { saveResourceEdit, startEditDraft, syncEditDraft, type EditDraft } from './edit-resource';
	import EditResourceModalEditor from './EditResourceModalEditor.svelte';
	import EditResourceModalError from './EditResourceModalError.svelte';
	import EditResourceModalFooter from './EditResourceModalFooter.svelte';
	import EditResourceModalHeader from './EditResourceModalHeader.svelte';

	interface Props {
		open: boolean;
		/** The cluster that `initialYaml` was loaded from. */
		clusterId: string;
		resourceType: string;
		namespace: string;
		name: string;
		initialYaml: string;
		onClose: () => void;
		onSuccess?: () => void;
	}

	let {
		open = $bindable(false),
		clusterId,
		resourceType,
		namespace,
		name,
		initialYaml,
		onClose,
		onSuccess
	}: Props = $props();

	let yamlContent = $state('');
	// The YAML the editor was started from; refreshes compare against it to tell
	// whether the user has edited anything.
	let baseline = '';
	// Edits are saved to the cluster that the editor was opened for, even if the page changed since.
	let draftClusterId = '';
	let sourceChanged = $state(false);
	let saving = $state(false);
	let error = $state<string | null>(null);
	let validationErrors = $state<Monaco.editor.IMarker[]>([]);
	let modalEl = $state<HTMLDivElement | null>(null);
	let previousActiveElement: HTMLElement | null = null;

	function applyDraft(draft: EditDraft) {
		baseline = draft.baseline;
		yamlContent = draft.content;
		sourceChanged = draft.sourceChanged;
	}

	// Opening and closing only: this must not rerun when initialYaml refreshes.
	$effect(() => {
		if (open) {
			untrack(() => {
				applyDraft(startEditDraft(initialYaml));
				draftClusterId = clusterId;
			});
			error = null;
			validationErrors = [];

			if (typeof document !== 'undefined') {
				previousActiveElement = document.activeElement as HTMLElement;
				setTimeout(() => modalEl?.focus(), 50);
			}
		} else if (previousActiveElement) {
			previousActiveElement.focus();
			previousActiveElement = null;
		}
	});

	$effect(() => {
		if (open) return clusterStore.hold();
	});

	// A live update brings a new initialYaml while the editor is open: follow it only if
	// the user hasn't edited anything.
	$effect(() => {
		const nextYaml = initialYaml;
		if (!open || clusterId !== draftClusterId) return;
		untrack(() =>
			applyDraft(
				syncEditDraft({ baseline, content: yamlContent, sourceChanged }, nextYaml)
			)
		);
	});

	function handleValidation(errors: Monaco.editor.IMarker[]) {
		validationErrors = errors.filter((e) => e.severity === 8);
	}

	async function handleSave() {
		if (saving) return;

		error = null;
		saving = true;
		try {
			error = await saveResourceEdit({
				clusterId: draftClusterId,
				resourceType,
				namespace,
				name,
				yamlContent,
				csrfToken: getCsrfToken(),
				validationErrors,
				afterSave: async () => {
					await refreshAll();
					onSuccess?.();
					open = false;
					onClose();
				}
			});
		} catch (err) {
			error = err instanceof Error ? err.message : 'Failed to update resource';
		} finally {
			saving = false;
		}
	}

	function isSaveShortcut(e: KeyboardEvent): boolean {
		return (e.ctrlKey || e.metaKey) && e.key === 's';
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			if (saving) return;
			e.preventDefault();
			open = false;
			onClose();
			return;
		}
		if (isSaveShortcut(e)) {
			e.preventDefault();
			void handleSave();
		}
	}

	function handleClose() {
		if (saving) return;
		open = false;
		onClose();
	}
</script>

{#if open}
	<div
		bind:this={modalEl}
		class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm"
		onkeydown={handleKeydown}
		role="dialog"
		aria-modal="true"
		aria-labelledby="edit-resource-title"
		tabindex="-1"
	>
		<div
			class="relative flex h-full w-full flex-col border border-zinc-700 bg-zinc-800 shadow-xl md:max-h-[90vh] md:max-w-4xl md:rounded-lg"
		>
			<EditResourceModalHeader
				{resourceType}
				{namespace}
				{name}
				{saving}
				onClose={handleClose}
			/>
			<EditResourceModalEditor
				bind:value={yamlContent}
				readonly={saving}
				onValidation={handleValidation}
			/>
			{#if sourceChanged}
				<p
					class="mx-6 mb-3 rounded-lg border border-amber-500/20 bg-amber-500/5 px-3 py-2 text-xs text-amber-300"
					role="status"
					data-testid="edit-source-changed"
				>
					{name} changed in the cluster after you started editing. Your edits are kept; close and
					reopen the editor to start from the latest version.
				</p>
			{/if}
			{#if error}
				<EditResourceModalError {error} />
			{/if}
			<EditResourceModalFooter
				validationErrorCount={validationErrors.length}
				{saving}
				onClose={handleClose}
				onSave={handleSave}
			/>
		</div>
	</div>
{/if}
