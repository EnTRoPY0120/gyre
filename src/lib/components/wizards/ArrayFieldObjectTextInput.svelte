<script lang="ts">
	import type { TemplateField } from '#lib/templates/index.js';
	import { getWizardValueAtPath } from './wizard-values';

	let {
		item,
		field,
		disabled = false,
		onUpdateField
	}: {
		item: { id: string; val: unknown };
		field: TemplateField;
		disabled?: boolean;
		onUpdateField: (path: string, value: unknown) => void;
	} = $props();
</script>

<input
	id="item-{item.id}-{field.name}"
	type="text"
	value={getWizardValueAtPath(item.val, field.path) ?? ''}
	oninput={(event) => onUpdateField(field.path, (event.currentTarget as HTMLInputElement).value)}
	placeholder={field.placeholder}
	{disabled}
	class="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
/>
