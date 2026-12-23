<script lang="ts">
	import * as Select from '#lib/components/ui/select/index.js';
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

	const value = $derived(String(getWizardValueAtPath(item.val, field.path) ?? ''));
</script>

<Select.Root
	type="single"
	{value}
	onValueChange={(nextValue) => onUpdateField(field.path, nextValue)}
	{disabled}
>
	<Select.Trigger
		id="item-{item.id}-{field.name}"
		class="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
	>
		<Select.Value placeholder="Select {field.label}">
			{field.options?.find((option) => option.value === value)?.label ??
				(value || `Select ${field.label}`)}
		</Select.Value>
	</Select.Trigger>
	<Select.Content>
		{#each field.options || [] as option}
			<Select.Item value={option.value}>{option.label}</Select.Item>
		{/each}
	</Select.Content>
</Select.Root>
