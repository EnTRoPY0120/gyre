export interface ResourceTemplate {
	id: string;
	name: string;
	description: string;
	kind: string;
	group: string;
	version: string;
	yaml: string;
	fields: TemplateField[];
	sections?: TemplateSection[];
	category?: string; // Added for categorization
	plural: string; // API plural form (e.g., 'gitrepositories', 'helmcharts')
}

export interface TemplateField {
	name: string;
	label: string;
	path: string; // JSON path or similar to update the YAML
	type: 'string' | 'number' | 'boolean' | 'select' | 'duration' | 'textarea' | 'array';
	/**
	 * The text is YAML for a map and is written to the manifest as one, not as a string. In a
	 * `string-map`, such as labels, every value stays a string: `true` and `1.10` too.
	 */
	format?: 'yaml' | 'string-map';
	default?: string | number | boolean | unknown[];
	options?: { label: string; value: string }[];
	required?: boolean;
	/** For the fields of a list entry: required unless the named sibling has one of these values. */
	requiredUnless?: { field: string; value: string[] };
	description?: string;
	section?: string; // Section grouping for fields
	placeholder?: string;
	showIf?: {
		field: string; // Name of field to check
		value: string | string[]; // Value(s) that trigger visibility
	};
	validation?: {
		pattern?: string; // Regex pattern
		message?: string; // Custom error message
		min?: number; // Min value (for numbers)
		max?: number; // Max value (for numbers)
	};
	arrayItemType?: 'string' | 'object'; // For array fields
	arrayItemFields?: TemplateField[]; // For object array items
	helpText?: string; // Detailed help text for the field
	docsUrl?: string; // Link to FluxCD documentation
	virtual?: boolean; // UI-only field, do not persist to YAML
	referenceType?: string | string[]; // Resource type(s) to autocomplete from
	referenceTypeField?: string; // Field to get the reference type from
	referenceNamespaceField?: string; // Sibling field to auto-fill with selected namespace
}

export interface TemplateSection {
	id: string;
	title: string;
	description?: string;
	collapsible?: boolean;
	defaultExpanded?: boolean;
}

export const DURATION_VALIDATION = {
	pattern: '^([0-9]+(\\.[0-9]+)?(s|m|h))+$',
	message: 'Duration must use Flux time units like 30s, 5m, 1h, or combined values like 1h30m.'
};
