import type { TemplateField } from '#lib/templates/index.js';
import { getWizardValueAtPath, isEmptyWizardValue, toManifestValue } from './wizard-values';

function validatePattern(field: TemplateField, value: string): string | null {
	const pattern = field.validation?.pattern;
	if (!pattern) return null;

	// Patterns are constants from the built-in templates, so they need no ReDoS screening. A
	// heuristic check rejects valid ones, such as the Kubernetes name pattern.
	try {
		if (!new RegExp(pattern).test(value)) {
			return field.validation?.message || `Invalid format for ${field.label}`;
		}
	} catch {
		return `Invalid validation pattern for ${field.label}`;
	}

	return null;
}

function validateNumberRange(field: TemplateField, value: number): string | null {
	const validation = field.validation;
	if (validation?.min !== undefined && value < validation.min) {
		return `${field.label} must be at least ${validation.min}`;
	}
	if (validation?.max !== undefined && value > validation.max) {
		return `${field.label} must be at most ${validation.max}`;
	}
	return null;
}

function validateYaml(field: TemplateField, value: unknown): string | null {
	try {
		toManifestValue(field, value);
		return null;
	} catch {
		return `${field.label} must be YAML with one "key: value" per line`;
	}
}

function isItemFieldRequired(
	{ required, requiredUnless }: TemplateField,
	item: unknown,
	itemFields: TemplateField[]
): boolean | undefined {
	if (!requiredUnless) return required;
	const sibling = itemFields.find(({ name }) => name === requiredUnless.field);
	const value = sibling && getWizardValueAtPath(item, sibling.path);
	return !requiredUnless.value.includes(String(value));
}

function validateItems(field: TemplateField, items: unknown[]): string | null {
	const itemFields = field.arrayItemFields ?? [];
	for (const [index, item] of items.entries()) {
		// An entry that was added but not filled in is left out of the manifest.
		if (isEmptyWizardValue(item)) continue;
		for (const itemField of itemFields) {
			const value = getWizardValueAtPath(item, itemField.path);
			const required = isItemFieldRequired(itemField, item, itemFields);
			const error = validateWizardField({ ...itemField, required }, value, true);
			if (error) return `Entry ${index + 1}: ${error}`;
		}
	}
	return null;
}

export function validateWizardField(
	field: TemplateField,
	value: unknown,
	visible: boolean
): string | null {
	if (!visible) return null;
	if (field.required && (value === undefined || value === null || value === '')) {
		return `${field.label} is required`;
	}
	if (!value) return null;
	if (field.format) return validateYaml(field, value);
	if (field.arrayItemFields && Array.isArray(value)) return validateItems(field, value);

	if (field.validation?.pattern && typeof value === 'string') {
		const patternError = validatePattern(field, value);
		if (patternError) return patternError;
	}

	if (field.type === 'number' && typeof value === 'number') {
		return validateNumberRange(field, value);
	}

	return null;
}
