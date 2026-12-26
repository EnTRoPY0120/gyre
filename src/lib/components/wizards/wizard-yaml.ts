import {
	isMap,
	isNode,
	isScalar,
	isSeq,
	visit,
	YAMLError,
	type CreateNodeOptions,
	type Document,
	type Pair
} from 'yaml';
import type { TemplateField } from '#lib/templates/index.js';
import { toComparableJson } from '#lib/utils/exact-integers.js';
import { isEmptyWizardValue, isMap as isWizardMap } from './wizard-values';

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

/** Without this, a value that occurs twice is written with an anchor. */
const PLAIN: CreateNodeOptions = { aliasDuplicateObjects: false };

/** Give every alias a copy of its value, so that a change stays in the place it was made. */
export function replaceYamlAliases(doc: Document): void {
	visit(doc, { Alias: (_key, alias) => doc.createNode(alias.toJS(doc), PLAIN) });
}

const getKey = ({ key }: Pair) => (isScalar(key) ? String(key.value ?? '') : '');

/**
 * Keep the user's node, with its comments, where nothing changed. Write the value anew where it is
 * not certain what a comment or a key belongs to.
 */
function updateNode(doc: Document, node: unknown, value: unknown): unknown {
	const isSame = (child: unknown, next: unknown) =>
		isNode(child) && toComparableJson(child.toJS(doc)) === toComparableJson(next);
	if (isSame(node, value)) return node;

	if (
		isSeq(node) &&
		Array.isArray(value) &&
		node.items.every((item, i) => isSame(item, value[i]))
	) {
		for (const child of value.slice(node.items.length))
			node.items.push(doc.createNode(child, PLAIN));
		return node;
	}

	if (isMap(node) && isWizardMap(value)) {
		const keys = node.items.map(getKey);
		// The comment above the first key is kept on the map. Keys such as 1 and "1" mean the same.
		if (Object.hasOwn(value, keys[0]) && new Set(keys).size === keys.length) {
			node.items = node.items.filter((pair) => Object.hasOwn(value, getKey(pair)));
			for (const [key, child] of Object.entries(value)) {
				const pair = node.items.find((item) => getKey(item) === key);
				if (pair) pair.value = updateNode(doc, pair.value, child);
				else node.items.push(doc.createPair(key, child, PLAIN));
			}
			return node;
		}
	}
	return doc.createNode(value, PLAIN);
}

/** Write a value, but leave what does not change as the user wrote it. */
export function setWizardYamlValue(doc: Document, path: string[], value: unknown): void {
	const node = doc.getIn(path, true);
	const updated = updateNode(doc, node, value);
	if (updated === node) return;

	// A parent without a value, such as `postBuild:`, is null and takes no keys.
	for (let length = 1; length < path.length; length++) {
		const parent = path.slice(0, length);
		if (doc.getIn(parent) === null) doc.deleteIn(parent);
	}
	doc.setIn(path, updated);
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
	if (!isEmptyWizardValue(value)) return false;
	// Keep a cleared required field in place; validation blocks submitting it.
	if (field.required && value !== undefined) return false;

	deleteWizardYamlPath(doc, path);
	return true;
}
