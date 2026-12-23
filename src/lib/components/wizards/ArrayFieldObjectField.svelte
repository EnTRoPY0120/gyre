<script lang="ts">
	import type { TemplateField } from '#lib/templates/index.js';
	import ArrayFieldObjectReference from './ArrayFieldObjectReference.svelte';
	import ArrayFieldObjectSelect from './ArrayFieldObjectSelect.svelte';
	import ArrayFieldObjectTextInput from './ArrayFieldObjectTextInput.svelte';
	import type { ReferenceOption } from './reference-fetch';
	import WizardFieldBoolean from './WizardFieldBoolean.svelte';
	import WizardFieldTextarea from './WizardFieldTextarea.svelte';
	import { getWizardValueAtPath } from './wizard-values';

	let {
		item,
		field,
		disabled = false,
		onUpdateField,
		onReferenceValueChange
	}: {
		item: { id: string; val: unknown };
		field: TemplateField;
		disabled?: boolean;
		onUpdateField: (path: string, value: unknown) => void;
		onReferenceValueChange: (
		field: TemplateField,
		nextValue: string,
		selection?: ReferenceOption
		) => void;
	} = $props();
</script>

<div class="flex flex-col gap-1.5">
	<label class="text-xs font-medium text-muted-foreground" for="item-{item.id}-{field.name}">
		{field.label}
		{#if field.required}<span class="text-red-500">*</span>{/if}
	</label>
	{#if field.referenceType || field.referenceTypeField}
		<ArrayFieldObjectReference
			{item}
			{field}
			{disabled}
			onReferenceValueChange={onReferenceValueChange}
		/>
	{:else if field.type === 'select'}
		<ArrayFieldObjectSelect {item} {field} {disabled} onUpdateField={onUpdateField} />
	{:else if field.type === 'textarea' || field.type === 'boolean'}
		{@const Field = field.type === 'boolean' ? WizardFieldBoolean : WizardFieldTextarea}
		<Field
			id="item-{item.id}-{field.name}"
			{field}
			value={getWizardValueAtPath(item.val, field.path)}
			onValueChange={(value: string | boolean) => onUpdateField(field.path, value)}
		/>
	{:else}
		<ArrayFieldObjectTextInput {item} {field} {disabled} onUpdateField={onUpdateField} />
	{/if}
</div>
