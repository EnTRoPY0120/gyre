import { isMap, YAMLError, type Document } from 'yaml';
import type { TemplateField } from '#lib/templates/index.js';

export type WizardYamlDocument = Pick<Document, 'deleteIn' | 'getIn' | 'hasIn'>;

export function getWizardYamlError(error: unknown): string {
	return error instanceof YAMLError ? `YAML Syntax Error: ${error.message}` : 'Invalid YAML syntax';
}

/**
 * Delete a path and any parent maps left empty by it, up to the top-level section. Does nothing
 * when the path is absent: `deleteIn` throws if a parent key is missing.
 */
export function deleteWizardYamlPath(doc: WizardYamlDocument, path: string[]): void {
	if (!doc.hasIn(path)) return;
	doc.deleteIn(path);

	for (let parent = path.slice(0, -1); parent.length > 1; parent = parent.slice(0, -1)) {
		const node = doc.getIn(parent, true);
		if (!isMap(node) || node.items.length > 0) return;
		doc.deleteIn(parent);
	}
}

function isEmptyFieldValue(value: unknown): boolean {
	return (
		value === undefined ||
		value === null ||
		value === '' ||
		(Array.isArray(value) && value.length === 0)
	);
}

/**
 * Leave unset fields out of the manifest. Writing them as `null` or as an empty parent such as
 * `secretRef: {}` makes the API server reject the resource.
 */
export function removeEmptyWizardFieldValue(
	doc: WizardYamlDocument,
	field: TemplateField,
	value: unknown
): boolean {
	const path = field.path.split('.');
	if (field.name === 'verifyMode' && value === '') {
		deleteWizardYamlPath(doc, path.slice(0, -1));
		return true;
	}
	if (!isEmptyFieldValue(value)) return false;
	// Keep a cleared required field in place; validation blocks submitting it.
	if (field.required && value !== undefined) return false;

	deleteWizardYamlPath(doc, path);
	return true;
}
