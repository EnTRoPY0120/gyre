<script lang="ts">
	import { untrack } from 'svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Plus, Trash2 } from '@lucide/svelte';
	import { cn } from '#lib/utils.js';
	import { toComparableJson } from '#lib/utils/exact-integers.js';
	import type { ReferenceOption } from './reference-fetch';
	import ArrayFieldObjectItem from './ArrayFieldObjectItem.svelte';
	import type { TemplateField } from '#lib/templates/index.js';
	import { withWizardValueAtPath } from './wizard-values';
	import { synchronizeArrayFieldItems, type ArrayFieldItem } from './array-field-items';

	let {
		value = $bindable([]),
		itemType = 'string',
		itemFields = [],
		placeholder = '',
		disabled = false,
		error = ''
	}: {
		value: unknown[];
		itemType: 'string' | 'object';
		itemFields?: TemplateField[];
		placeholder?: string;
		disabled?: boolean;
		error?: string;
	} = $props();

	const createId = () => Math.random().toString(36).substring(2, 11);
	const toValues = (list: ArrayFieldItem[]) => list.map((item) => item.val);

	// The value with stable IDs for the each loop
	let items = $state<ArrayFieldItem[]>([]);

	// Follow changes from outside. Edits here go through `setItems`, which updates both sides at
	// once: with an effect in each direction, this one used to undo every edit.
	$effect.pre(() => {
		const incoming = value;
		untrack(() => {
			if (toComparableJson(incoming) === toComparableJson(toValues(items))) return;
			items = synchronizeArrayFieldItems(incoming, items, createId);
		});
	});

	function setItems(nextItems: ArrayFieldItem[]) {
		items = nextItems;
		value = toValues(nextItems);
	}

	function addItem() {
		const id = createId();
		if (itemType === 'string') {
			setItems([...items, { id, val: '' }]);
		} else {
			let newItem: Record<string, unknown> = {};
			itemFields.forEach((field) => {
				if (field.default !== undefined) {
					newItem = withWizardValueAtPath(newItem, field.path, field.default);
				}
			});
			setItems([...items, { id, val: newItem }]);
		}
	}

	function removeItem(id: string) {
		setItems(items.filter((i) => i.id !== id));
	}

	function updateItem(id: string, newValue: unknown) {
		setItems(items.map((i) => (i.id === id ? { ...i, val: newValue } : i)));
	}

	function updateObjectItem(id: string, path: string, newValue: unknown) {
		const item = items.find((candidate) => candidate.id === id);
		if (item) updateItem(id, withWizardValueAtPath(item.val, path, newValue));
	}

	function handleReferenceValueChange(
		id: string,
		field: TemplateField,
		nextValue: string,
		selection?: ReferenceOption
	) {
		updateObjectItem(id, field.path, nextValue);
		if (field.referenceNamespaceField && selection?.namespace !== undefined) {
			const namespaceField = itemFields.find(({ name }) => name === field.referenceNamespaceField);
			if (namespaceField) updateObjectItem(id, namespaceField.path, selection.namespace);
		}
	}
</script>

<div class="flex flex-col gap-4">
	{#each items as item (item.id)}
		<div class="flex items-start gap-2">
			{#if itemType === 'string'}
				<input
					type="text"
					value={item.val as string}
					oninput={(e) => updateItem(item.id, (e.target as HTMLInputElement).value)}
					{placeholder}
					{disabled}
					class={cn(
						'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50',
						error && 'border-red-500'
					)}
				/>
			{:else}
				<ArrayFieldObjectItem
					{item}
					{itemFields}
					{disabled}
					onUpdateField={(path, newValue) => updateObjectItem(item.id, path, newValue)}
					onReferenceValueChange={(field, nextValue, selection) =>
						handleReferenceValueChange(item.id, field, nextValue, selection)}
				/>
			{/if}

			<Button
				variant="ghost"
				size="icon"
				onclick={() => removeItem(item.id)}
				{disabled}
				class="mt-1 shrink-0 text-muted-foreground hover:text-red-500"
			>
				<Trash2 size={16} />
			</Button>
		</div>
	{/each}

	<Button variant="outline" size="sm" onclick={addItem} {disabled} class="w-fit">
		<Plus size={16} class="mr-2" />
		Add {itemType === 'string' ? 'Item' : 'Entry'}
	</Button>

	{#if error}
		<p class="text-xs text-red-500">{error}</p>
	{/if}
</div>
