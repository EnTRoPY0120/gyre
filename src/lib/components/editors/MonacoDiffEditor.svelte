<script lang="ts">
import { onMount } from 'svelte';
import { browser } from '$app/env';
import { theme } from '#lib/stores/theme.svelte.js';
import { logger } from '#lib/utils/logger.js';
import type * as Monaco from 'monaco-editor';
import { defineMonacoThemes } from './monacoTheme';
import { getMonacoWorker } from './monaco-workers';

	// Props
	interface Props {
		original: string;
		modified: string;
		language?: 'yaml' | 'json';
		readonly?: boolean;
		height?: string;
		minimap?: boolean;
		lineNumbers?: 'on' | 'off';
		className?: string;
	}

	let {
		original = '',
		modified = '',
		language = 'yaml',
		readonly = true,
		height = '400px',
		minimap = false,
		lineNumbers = 'on',
		className = ''
	}: Props = $props();

	// State
	let containerEl: HTMLDivElement | undefined = $state();
	let diffEditor: Monaco.editor.IStandaloneDiffEditor | undefined = $state();
	let monaco: typeof Monaco | undefined = $state();
	let originalModel: Monaco.editor.ITextModel | undefined = $state();
	let modifiedModel: Monaco.editor.ITextModel | undefined = $state();
	let loading = $state(true);
	let error = $state<string | null>(null);

	function createDiffEditorInstance(
		monacoModule: typeof Monaco,
		container: HTMLDivElement
	): Monaco.editor.IStandaloneDiffEditor {
		return monacoModule.editor.createDiffEditor(container, {
			theme: theme.resolvedTheme === 'dark' ? 'gyre-dark' : 'gyre-light',
			readOnly: readonly,
			automaticLayout: true,
			minimap: { enabled: minimap },
			lineNumbers,
			scrollBeyondLastLine: false,
			fontSize: 14,
			lineHeight: 22,
			fontFamily:
				"'JetBrains Mono', 'Fira Code', 'Source Code Pro', 'Menlo', 'Monaco', 'Consolas', 'Courier New', monospace",
			fontLigatures: true,
			wordWrap: 'on',
			wrappingIndent: 'indent',
			renderLineHighlight: 'all',
			scrollbar: {
				vertical: 'visible',
				horizontal: 'visible',
				useShadows: false,
				verticalScrollbarSize: 10,
				horizontalScrollbarSize: 10
			},
			originalEditable: false,
			renderSideBySide: true
		});
	}

	function configureMonacoEnvironment(): void {
		if (!self.MonacoEnvironment) {
			self.MonacoEnvironment = { getWorker: getMonacoWorker };
		}
	}

	function createDiffModels(monacoModule: typeof Monaco): void {
		originalModel = monacoModule.editor.createModel(original, language);
		modifiedModel = monacoModule.editor.createModel(modified, language);

		diffEditor?.setModel({
			original: originalModel,
			modified: modifiedModel
		});
	}

	async function initializeDiffEditor(container: HTMLDivElement): Promise<void> {
		try {
			const monacoModule = await import('monaco-editor');
			monaco = monacoModule;
			defineMonacoThemes(monacoModule);
			configureMonacoEnvironment();
			diffEditor = createDiffEditorInstance(monacoModule, container);
			createDiffModels(monacoModule);
			loading = false;
		} catch (err) {
			logger.error(err, 'Failed to load Monaco Diff Editor:');
			error = err instanceof Error ? err.message : 'Failed to load diff editor';
			loading = false;
		}
	}

	function disposeDiffEditor(): void {
		diffEditor?.setModel(null);
		diffEditor?.dispose();
		originalModel?.dispose();
		modifiedModel?.dispose();
	}

	type DiffEditorModel = NonNullable<
		ReturnType<Monaco.editor.IStandaloneDiffEditor['getModel']>
	>;

	function updateDiffModels(models: DiffEditorModel): void {
		if (original !== models.original.getValue()) {
			models.original.setValue(original);
		}
		if (modified !== models.modified.getValue()) {
			models.modified.setValue(modified);
		}
	}

	// Initialize Monaco Diff Editor
	onMount(() => {
		if (!browser || !containerEl) return;

		void initializeDiffEditor(containerEl);
		return disposeDiffEditor;
	});

	// Update models when props change
	$effect(() => {
		if (!diffEditor || !monaco) return;

		const models = diffEditor.getModel();
		if (models) updateDiffModels(models);
	});

	// Update theme when it changes
	$effect(() => {
		if (!monaco || !diffEditor) return;
		const monacoTheme = theme.resolvedTheme === 'dark' ? 'gyre-dark' : 'gyre-light';
		monaco.editor.setTheme(monacoTheme);
	});

	// Update readonly state when it changes
	$effect(() => {
		if (!diffEditor) return;
		diffEditor.updateOptions({ readOnly: readonly });
	});
</script>

<div class="monaco-diff-editor-wrapper {className}" style="height: {height}">
	{#if loading}
		<div
			class="absolute inset-0 z-10 flex items-center justify-center rounded-lg bg-sidebar/50 backdrop-blur-[2px]"
		>
			<div class="flex flex-col items-center gap-3">
				<div
					class="h-8 w-8 animate-spin rounded-full border-2 border-border border-t-amber-500"
				></div>
				<p class="text-xs font-medium tracking-widest text-zinc-500 uppercase">
					Initialising Diff Editor
				</p>
			</div>
		</div>
	{:else if error}
		<div
			class="flex h-full items-center justify-center rounded-lg border border-red-500/20 bg-red-500/5 p-8 text-center"
		>
			<div class="max-w-md space-y-2">
				<p class="text-sm font-semibold text-red-700 dark:text-red-400">Failed to load diff editor</p>
				<p class="text-xs text-red-700 dark:text-red-300/70">{error}</p>
			</div>
		</div>
	{/if}

	<div
		bind:this={containerEl}
		class="monaco-container h-full overflow-hidden rounded-lg"
		class:hidden={loading || error}
	></div>
</div>

<style>
	.monaco-diff-editor-wrapper {
		position: relative;
		width: 100%;
	}

	.monaco-container {
		width: 100%;
		height: 100%;
	}

	:global(.monaco-diff-editor .monaco-editor) {
		--vscode-editor-background: transparent !important;
		--vscode-editorGutter-background: transparent !important;
	}
</style>
