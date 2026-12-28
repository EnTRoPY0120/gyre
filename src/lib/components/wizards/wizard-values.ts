import { parse, stringify } from 'yaml';
import type { ResourceTemplate, TemplateField } from '#lib/templates/index.js';
import { MANIFEST_YAML_OPTIONS, TEXT_YAML_OPTIONS } from '#lib/utils/manifest-yaml.js';

export function coerceWizardFieldValue(field: TemplateField, value: unknown): unknown {
	if (field.type !== 'number') return value;
	if (value === '' || value === null || value === undefined) return undefined;
	if (typeof value === 'bigint') return value;
	if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
	if (typeof value === 'string') {
		const parsedValue = Number(value);
		return Number.isFinite(parsedValue) ? parsedValue : undefined;
	}
	return undefined;
}

export function getWizardValueAtPath(source: unknown, path: string): unknown {
	let current: unknown = source;
	for (const segment of path.split('.')) {
		if (!current || typeof current !== 'object') return undefined;
		current = (current as Record<string, unknown>)[segment];
	}
	return current;
}

type JsonMap = Record<string, unknown>;

export function isMap(value: unknown): value is JsonMap {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether a value has nothing to write to the manifest. */
export function isEmptyWizardValue(value: unknown): boolean {
	if (Array.isArray(value)) return value.length === 0;
	if (isMap(value)) return Object.keys(value).length === 0;
	return value === undefined || value === null || value === '';
}

/** Copy a map with one value changed. An empty value is removed, along with maps it leaves empty. */
export function withWizardValueAtPath(source: unknown, path: string, value: unknown): JsonMap {
	const [key, ...rest] = path.split('.');
	const copy = isMap(source) ? { ...source } : {};
	const next = rest.length > 0 ? withWizardValueAtPath(copy[key], rest.join('.'), value) : value;
	if (isEmptyWizardValue(next)) delete copy[key];
	else copy[key] = next;
	return copy;
}

/** The text to show for a value. Maps come from a manifest that was edited as YAML. */
export function toWizardFieldText(value: unknown): string {
	return isMap(value) ? stringify(value, MANIFEST_YAML_OPTIONS) : String(value ?? '');
}

/**
 * Convert what the form holds to what belongs in the manifest: YAML text becomes a map, and blank
 * list entries are dropped. Throws when the text is not YAML for a map.
 */
export function toManifestValue(field: TemplateField, value: unknown): unknown {
	if (field.format && typeof value === 'string') {
		if (value.trim() === '') return undefined;
		const map = parse(
			value,
			field.format === 'string-map' ? TEXT_YAML_OPTIONS : MANIFEST_YAML_OPTIONS
		);
		if (!isMap(map)) throw new Error(`${field.label} must be YAML with one "key: value" per line`);
		return map;
	}
	if (field.type === 'array' && Array.isArray(value)) {
		return value
			.map((item) => {
				if (!isMap(item)) return item;
				return (field.arrayItemFields ?? []).reduce(
					(result, itemField) =>
						withWizardValueAtPath(
							result,
							itemField.path,
							toManifestValue(itemField, getWizardValueAtPath(item, itemField.path))
						),
					item
				);
			})
			.filter((item) => !isEmptyWizardValue(item));
	}
	return value;
}

/**
 * Whether the field sets a single value inside another field's YAML, such as the CPU limit inside
 * the Helm values.
 */
export function isInsideYamlField(field: TemplateField, fields: TemplateField[]): boolean {
	return fields.some(({ format, path }) => format && field.path.startsWith(`${path}.`));
}

/** Read a field from the manifest. A value that has a field of its own is only shown there. */
function readFieldValue(field: TemplateField, fields: TemplateField[], source: JsonMap): unknown {
	const value = coerceWizardFieldValue(field, getWizardValueAtPath(source, field.path));
	if (!field.format || !isMap(value)) return value;

	const prefix = `${field.path}.`;
	const rest = fields
		.filter(({ path }) => path.startsWith(prefix))
		.map(({ path }) => path.slice(prefix.length))
		.filter((path) => !isEmptyWizardValue(getWizardValueAtPath(value, path)))
		.reduce((map, path) => withWizardValueAtPath(map, path, undefined), value);
	return isEmptyWizardValue(rest) ? undefined : rest;
}

/** Put the fields inside another field's YAML back into its value, the reverse of reading them. */
export function withInnerFieldValues(
	field: TemplateField,
	fields: TemplateField[],
	value: unknown,
	formValues: Record<string, unknown>
): unknown {
	const prefix = `${field.path}.`;
	return fields
		.filter(({ path }) => path.startsWith(prefix))
		.reduce((map, inner) => {
			const innerValue = coerceWizardFieldValue(inner, formValues[inner.name]);
			if (isEmptyWizardValue(innerValue)) return map;
			return withWizardValueAtPath(map, inner.path.slice(prefix.length), innerValue);
		}, value);
}

function getInitialFieldValue(
	field: TemplateField,
	fields: TemplateField[],
	source: Record<string, unknown>,
	defaultNamespace?: string
): unknown {
	let value = readFieldValue(field, fields, source);

	if (field.name === 'namespace' && defaultNamespace) {
		value = defaultNamespace;
	}

	if (!field.virtual) {
		return value;
	}

	const manifestValue = inferVirtualFieldValue(field, fields, source);
	if (manifestValue !== undefined) {
		return manifestValue;
	}

	return value === undefined ? field.default : value;
}

/** Build the wizard's initial form state from the template manifest. */
export function buildWizardFormValues(
	template: ResourceTemplate,
	source: Record<string, unknown>,
	defaultNamespace?: string
): Record<string, unknown> {
	const values: Record<string, unknown> = {};

	for (const field of template.fields) {
		values[field.name] = getInitialFieldValue(field, template.fields, source, defaultNamespace);
	}

	return values;
}

/** Take the text maps inside list entries from the YAML that keeps every value as it was written. */
function readTextMaps(field: TemplateField, value: unknown, textSource: JsonMap): unknown {
	const maps = field.arrayItemFields?.filter(({ format }) => format === 'string-map') ?? [];
	if (maps.length === 0 || !Array.isArray(value)) return value;

	return value.map((item, index) =>
		maps.reduce<unknown>((result, { path }) => {
			const map = getWizardValueAtPath(textSource, `${field.path}.${index}.${path}`);
			return isMap(map) ? withWizardValueAtPath(result, path, map) : result;
		}, item)
	);
}

/**
 * Merge values parsed from edited YAML into the current wizard form state. `textSource` is the same
 * YAML with every value as it was written, for the maps whose values are all text.
 */
export function mergeWizardFormValues(
	template: ResourceTemplate,
	source: Record<string, unknown>,
	currentValues: Record<string, unknown>,
	textSource: Record<string, unknown> = source
): Record<string, unknown> {
	const values: Record<string, unknown> = { ...currentValues };

	for (const field of template.fields) {
		if (field.virtual) {
			const manifestValue = inferVirtualFieldValue(field, template.fields, source);
			if (manifestValue !== undefined) {
				values[field.name] = manifestValue;
			} else if (values[field.name] === undefined && field.default !== undefined) {
				values[field.name] = field.default;
			}
			continue;
		}

		// `labels: ~` has no value. Read as text, it would be the word "~".
		const isTextMap =
			field.format === 'string-map' && getWizardValueAtPath(source, field.path) !== null;
		values[field.name] = isTextMap
			? readFieldValue(field, template.fields, textSource)
			: readTextMaps(field, readFieldValue(field, template.fields, source), textSource);
	}

	return values;
}

/** Infer a virtual selector from the first populated field that controls it. */
export function inferVirtualFieldValue(
	field: TemplateField,
	fields: TemplateField[],
	source: Record<string, unknown>
): string | undefined {
	for (const candidate of fields) {
		if (candidate.virtual || candidate.showIf?.field !== field.name) continue;
		if (isEmptyWizardValue(getWizardValueAtPath(source, candidate.path))) continue;

		const showIfValue = candidate.showIf.value;
		return Array.isArray(showIfValue) ? showIfValue[0] : showIfValue;
	}

	return undefined;
}
