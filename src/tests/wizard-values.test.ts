import { describe, expect, test, vi } from 'vitest';
import {
	buildWizardFormValues,
	getWizardValueAtPath,
	inferVirtualFieldValue,
	mergeWizardFormValues,
	toManifestValue
} from '../lib/components/wizards/wizard-values.js';
import {
	getWizardYamlError,
	removeEmptyWizardFieldValue
} from '../lib/components/wizards/wizard-yaml.js';
import { templates } from '../lib/templates/index.js';
import type { ResourceTemplate, TemplateField } from '../lib/templates/types.js';
import { MANIFEST_YAML_OPTIONS, TEXT_YAML_OPTIONS } from '../lib/utils/manifest-yaml.js';
import { parse, parseDocument } from 'yaml';

const fields: TemplateField[] = [
	{
		name: 'gitBranch',
		label: 'Git branch',
		path: 'spec.ref.branch',
		type: 'string',
		showIf: { field: 'refType', value: 'branch' }
	},
	{
		name: 'gitTag',
		label: 'Git tag',
		path: 'spec.ref.tag',
		type: 'string',
		showIf: { field: 'refType', value: 'tag' }
	},
	{
		name: 'refType',
		label: 'Reference type',
		path: 'spec.refType',
		type: 'string',
		virtual: true
	}
];

const template: ResourceTemplate = {
	id: 'wizard-values-test',
	name: 'Wizard values test',
	description: '',
	kind: 'TestResource',
	group: 'test.example.io',
	version: 'v1',
	plural: 'testresources',
	yaml: '',
	fields: [
		{
			name: 'namespace',
			label: 'Namespace',
			path: 'metadata.namespace',
			type: 'string'
		},
		...fields,
		{
			name: 'fallback',
			label: 'Fallback',
			path: 'spec.fallback',
			type: 'string',
			virtual: true,
			default: 'default-value'
		}
	]
};

describe('getWizardValueAtPath', () => {
	test('walks nested values and returns undefined for missing branches', () => {
		const source = { spec: { ref: { branch: 'main' } } };
		expect(getWizardValueAtPath(source, 'spec.ref.branch')).toBe('main');
		expect(getWizardValueAtPath(source, 'spec.ref.tag')).toBeUndefined();
		expect(getWizardValueAtPath({ spec: null }, 'spec.ref.branch')).toBeUndefined();
	});
});

describe('inferVirtualFieldValue', () => {
	test('selects the controlling option with a populated manifest value', () => {
		expect(inferVirtualFieldValue(fields[2], fields, { spec: { ref: { tag: 'v1.2.3' } } })).toBe(
			'tag'
		);
	});

	test('returns undefined when no conditional field is populated', () => {
		expect(inferVirtualFieldValue(fields[2], fields, { spec: { ref: {} } })).toBeUndefined();
	});
});

describe('buildWizardFormValues', () => {
	test('applies namespace defaults and infers virtual fields from the manifest', () => {
		const values = buildWizardFormValues(
			template,
			{ metadata: {}, spec: { ref: { tag: 'v1.2.3' } } },
			'flux-system'
		);

		expect(values).toMatchObject({
			namespace: 'flux-system',
			refType: 'tag',
			fallback: 'default-value'
		});
	});
});

describe('mergeWizardFormValues', () => {
	test('updates concrete values and preserves virtual defaults', () => {
		const values = mergeWizardFormValues(
			template,
			{ metadata: {}, spec: { ref: { branch: 'main' } } },
			{ fallback: undefined, untouched: 'keep' }
		);

		expect(values).toMatchObject({
			gitBranch: 'main',
			refType: 'branch',
			fallback: 'default-value'
		});
		expect(values.untouched).toBe('keep');
	});
});

describe('wizard YAML policies', () => {
	test('formats YAML parser errors for the editor', () => {
		const document = parseDocument('[');
		const yamlError = document.errors[0];
		expect(getWizardYamlError(yamlError)).toMatch(/^YAML Syntax Error:/);
		expect(getWizardYamlError(new Error('other'))).toBe('Invalid YAML syntax');
	});

	test('leaves unset fields out of the manifest', () => {
		const doc = parseDocument(
			'spec:\n  verify:\n    mode: HEAD\n    secretRef:\n      name: keys\n  auth:\n    secretRef:\n      name: token\n  interval: 5m\n'
		);
		const field = (name: string, path: string, extra: Partial<TemplateField> = {}) =>
			({ name, path, type: 'string', ...extra }) as TemplateField;

		expect(removeEmptyWizardFieldValue(doc, field('verifyMode', 'spec.verify.mode'), '')).toBe(
			true
		);
		// The parents go too once they are empty.
		expect(removeEmptyWizardFieldValue(doc, field('secret', 'spec.auth.secretRef.name'), '')).toBe(
			true
		);
		// A missing parent is not created, and is not an error.
		expect(removeEmptyWizardFieldValue(doc, field('tag', 'spec.ref.tag'), undefined)).toBe(true);
		expect(removeEmptyWizardFieldValue(doc, field('include', 'spec.include'), [])).toBe(true);
		expect(doc.toJS()).toEqual({ spec: { interval: '5m' } });

		expect(removeEmptyWizardFieldValue(doc, field('replicas', 'spec.replicas'), 0)).toBe(false);
		expect(removeEmptyWizardFieldValue(doc, field('suspend', 'spec.suspend'), false)).toBe(false);
		expect(
			removeEmptyWizardFieldValue(doc, field('name', 'metadata.name', { required: true }), '')
		).toBe(false);
	});
});

describe('structured fields', () => {
	const values: TemplateField = {
		name: 'values',
		label: 'Values',
		path: 'spec.values',
		type: 'textarea',
		format: 'yaml'
	};

	test('turns YAML text into a map, and keeps every value of a string map a string', () => {
		expect(toManifestValue(values, 'replicas: 3\nimage:\n  tag: v1')).toEqual({
			replicas: 3,
			image: { tag: 'v1' }
		});
		expect(toManifestValue({ ...values, format: 'string-map' }, 'on: true\n<<: {v: 1.10}')).toEqual(
			{ on: 'true', v: '1.10' }
		);
		expect(toManifestValue(values, ' ')).toBeUndefined();
		expect(() => toManifestValue(values, 'just text')).toThrow('must be YAML');
	});

	test('writes list entries to their paths and drops what was left blank', () => {
		const include: TemplateField = {
			name: 'include',
			label: 'Include',
			path: 'spec.include',
			type: 'array',
			arrayItemType: 'object',
			arrayItemFields: [
				{ name: 'repository', label: 'Repository', path: 'repository.name', type: 'string' },
				{ name: 'target', label: 'Target', path: 'target', type: 'textarea', format: 'yaml' }
			]
		};
		expect(
			toManifestValue(include, [
				{ repository: { name: 'shared' }, target: 'kind: Deployment', fromPath: './kept' },
				{ repository: { name: '' } },
				{}
			])
		).toEqual([
			{ repository: { name: 'shared' }, target: { kind: 'Deployment' }, fromPath: './kept' }
		]);
	});

	test('keeps the text maps of list entries as they were typed', () => {
		const patches = templates
			.find(({ kind }) => kind === 'Kustomization')!
			.fields.find(({ name }) => name === 'patches')!;
		const yaml =
			'spec: {patches: [{patch: "a: 1", target: {<<: {name: 0644}, kind: yes}}, {patch: "b: 1"}]}';
		expect(
			mergeWizardFormValues(
				{ ...template, fields: [patches] },
				parse(yaml, MANIFEST_YAML_OPTIONS),
				{},
				parse(yaml, TEXT_YAML_OPTIONS)
			)
		).toEqual({
			patches: [{ patch: 'a: 1', target: { name: '0644', kind: 'yes' } }, { patch: 'b: 1' }]
		});
	});

	test('shows a value that has its own field only there', () => {
		const cpu: TemplateField = {
			name: 'cpu',
			label: 'CPU',
			path: 'spec.values.resources.limits.cpu',
			type: 'string'
		};
		const source = { spec: { values: { replicas: 3, resources: { limits: { cpu: '1' } } } } };
		expect(mergeWizardFormValues({ ...template, fields: [values, cpu] }, source, {})).toEqual({
			values: { replicas: 3 },
			cpu: '1'
		});
	});
});
