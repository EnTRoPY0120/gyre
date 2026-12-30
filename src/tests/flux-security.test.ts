/**
 * Security-focused tests for FluxCD resource handling.
 *
 * These tests validate the server-side validation logic directly, covering
 * apiVersion/kind mismatch detection, namespace validation, and YAML schema
 * restrictions — without requiring full SvelteKit route infrastructure.
 */
import { describe, test, expect, vi } from 'vitest';
import { parse, stringify } from 'yaml';
import {
	AliasLimitError,
	MANIFEST_YAML_OPTIONS,
	dumpManifest,
	loadExactManifest,
	loadManifest,
	loadManifests
} from '../lib/utils/manifest-yaml.js';

vi.restoreAllMocks();
vi.resetModules();

import {
	getResourceDef,
	getResourceTypeByPlural,
	FLUX_RESOURCES
} from '../lib/server/kubernetes/flux/resources.js?sut';
import {
	K8S_NAME_REGEX,
	validateK8sNamespace,
	validateK8sName,
	validateLabelMap,
	validateSubstituteVars,
	validateFluxResourceSpec,
	LABEL_KEY_PATTERN,
	LABEL_VALUE_PATTERN,
	SUBSTITUTE_VAR_PATTERN
} from '../lib/server/validation.js?sut';

// ---------------------------------------------------------------------------
// apiVersion / kind mismatch logic (mirrors POST handler checks)
// ---------------------------------------------------------------------------

describe('POST apiVersion validation logic', () => {
	test('accepts correct apiVersion for GitRepository', () => {
		const resolvedType = getResourceTypeByPlural('gitrepositories')!;
		const resourceDef = getResourceDef(resolvedType)!;
		const bodyApiVersion = 'source.toolkit.fluxcd.io/v1';
		expect(bodyApiVersion).toBe(resourceDef.apiVersion);
	});

	test('detects apiVersion mismatch for GitRepository', () => {
		const resolvedType = getResourceTypeByPlural('gitrepositories')!;
		const resourceDef = getResourceDef(resolvedType)!;
		const wrongApiVersion = 'source.toolkit.fluxcd.io/v1beta2';
		expect(wrongApiVersion).not.toBe(resourceDef.apiVersion);
	});

	test('accepts correct apiVersion for HelmRelease', () => {
		const resolvedType = getResourceTypeByPlural('helmreleases')!;
		const resourceDef = getResourceDef(resolvedType)!;
		expect(resourceDef.apiVersion).toBe('helm.toolkit.fluxcd.io/v2');
		expect('helm.toolkit.fluxcd.io/v2').toBe(resourceDef.apiVersion);
	});

	test('detects apiVersion mismatch for HelmRelease (wrong group)', () => {
		const resolvedType = getResourceTypeByPlural('helmreleases')!;
		const resourceDef = getResourceDef(resolvedType)!;
		const wrongApiVersion = 'source.toolkit.fluxcd.io/v1';
		expect(wrongApiVersion).not.toBe(resourceDef.apiVersion);
	});

	test('all resource types have a defined apiVersion', () => {
		for (const [type, def] of Object.entries(FLUX_RESOURCES)) {
			expect(def.apiVersion).toBeTruthy();
			expect(def.apiVersion).toContain('/');
			// apiVersion should be group/version
			const [group, version] = def.apiVersion.split('/');
			expect(group).toBe(def.group);
			expect(version).toBe(def.version);
			void type;
		}
	});
});

// ---------------------------------------------------------------------------
// PUT kind validation logic (mirrors PUT handler checks)
// ---------------------------------------------------------------------------

describe('PUT kind validation logic', () => {
	test('kind matches resolved type for gitrepositories', () => {
		const resolvedType = getResourceTypeByPlural('gitrepositories')!;
		expect('GitRepository').toBe(resolvedType);
		expect('Kustomization').not.toBe(resolvedType);
	});

	test('kind matches resolved type for kustomizations', () => {
		const resolvedType = getResourceTypeByPlural('kustomizations')!;
		expect('Kustomization').toBe(resolvedType);
	});

	test('all resource definitions have kind matching their type key', () => {
		for (const [type, def] of Object.entries(FLUX_RESOURCES)) {
			expect(def.kind).toBe(type as keyof typeof FLUX_RESOURCES);
		}
	});
});

// ---------------------------------------------------------------------------
// Namespace validation (mirrors validateK8sNamespace regex)
// ---------------------------------------------------------------------------

describe('namespace validation logic', () => {
	test('accepts valid namespaces', () => {
		const valid = ['default', 'flux-system', 'my-namespace', 'a', 'ab', 'a1b2c3'];
		for (const ns of valid) {
			expect(K8S_NAME_REGEX.test(ns)).toBe(true);
		}
	});

	test('rejects invalid namespaces', () => {
		const invalid = [
			'',
			'UPPERCASE',
			'-leading-hyphen',
			'trailing-hyphen-',
			'has_underscore',
			'has.dot',
			'x'.repeat(64) // 64 chars — exceeds 63 char limit
		];
		for (const ns of invalid) {
			expect(K8S_NAME_REGEX.test(ns)).toBe(false);
		}
	});

	test('rejects namespace with slashes (path injection)', () => {
		expect(K8S_NAME_REGEX.test('flux-system/../admin')).toBe(false);
		expect(K8S_NAME_REGEX.test('ns/other')).toBe(false);
	});
});

// ---------------------------------------------------------------------------
// validateK8sNamespace / validateK8sName — verify 400 is thrown on bad input
// ---------------------------------------------------------------------------

describe('validateK8sNamespace throws 400 on invalid input', () => {
	const invalidNamespaces = [
		'',
		'UPPERCASE',
		'-leading-hyphen',
		'trailing-hyphen-',
		'has_underscore',
		'has.dot',
		'flux-system/../admin',
		'ns/other',
		'x'.repeat(64)
	];

	for (const ns of invalidNamespaces) {
		test(`rejects namespace: "${ns.length > 20 ? ns.slice(0, 20) + '…' : ns}"`, () => {
			expect(() => validateK8sNamespace(ns)).toThrow();
			try {
				validateK8sNamespace(ns);
			} catch (e) {
				expect((e as { status: number }).status).toBe(400);
			}
		});
	}

	test('does not throw for valid namespaces', () => {
		for (const ns of ['default', 'flux-system', 'my-namespace', 'a']) {
			expect(() => validateK8sNamespace(ns)).not.toThrow();
		}
	});
});

describe('validateK8sName throws 400 on invalid input', () => {
	const invalidNames = ['', '-leading', 'trailing-', 'has space', 'x'.repeat(254)];

	for (const name of invalidNames) {
		test(`rejects name: "${name.length > 20 ? name.slice(0, 20) + '…' : name}"`, () => {
			expect(() => validateK8sName(name)).toThrow();
			try {
				validateK8sName(name);
			} catch (e) {
				expect((e as { status: number }).status).toBe(400);
			}
		});
	}

	test('does not throw for valid names', () => {
		for (const name of ['my-repo', 'flux.system', 'a1b2', 'my.resource.name']) {
			expect(() => validateK8sName(name)).not.toThrow();
		}
	});
});

// ---------------------------------------------------------------------------
// YAML of resources, read and written as kubectl does
// ---------------------------------------------------------------------------

describe('manifest YAML', () => {
	// Checked against sigs.k8s.io/yaml v1.6.0 with go.yaml.in/yaml/v2 v2.4.4, as used in kubectl.
	const values: Array<[string, unknown]> = [
		['yes', true],
		['On', true],
		['TRUE', true],
		['n', false],
		['False', false],
		['oN', 'oN'],
		['', null],
		['~', null],
		['Null', null],
		['0644', 420],
		['0o644', 420],
		['0X1F', 31],
		['-0o17', -15],
		['0b101', 5],
		['0xFFFFFFFFFFFFFFFF', 2 ** 64],
		['08', 8],
		['1_000', 1000],
		['1_0.5e3', 10500],
		['1e3', 1000],
		['+.5', 0.5],
		['._5', '._5'],
		['_1', '_1'],
		['1e400', '1e400'],
		['0x52908400098527886E0F7030069857D2E4169EE7', '0x52908400098527886E0F7030069857D2E4169EE7'],
		['22:22', '22:22'],
		['2024-01-01', '2024-01-01'],
		['5m', '5m'],
		['<<', '<<']
	];
	// What stands in `use`, and what kubectl makes of it.
	const merges: Array<[string, unknown]> = [
		['{<<: *a, k: own, 1: own}', { k: 'own', 1: 'own', mode: 420, true: 'x' }],
		['{k: own, <<: *a}', { k: 'a', 1: 'a', mode: 420, true: 'x' }],
		['{k: own, !!merge <<: *a}', { k: 'a', 1: 'a', mode: 420, true: 'x' }],
		['{<<: [*b, *a]}', { k: 'b', 1: 'a', mode: 420, true: 'x', in: { k: 0 } }],
		['{<<: *b, <<: {k: last}}', { k: 'last', 1: 'a', mode: 420, true: 'x', in: { k: 0 } }],
		['{"<<": *c, <<: *c}', { '<<': { k: 0 }, k: 0 }]
	];
	const readers: Array<[string, (text: string) => unknown, (value: unknown) => string]> = [
		['the editor', loadManifest, dumpManifest],
		[
			'the wizard',
			(text) => parse(text, MANIFEST_YAML_OPTIONS),
			(value) => stringify(value, MANIFEST_YAML_OPTIONS)
		]
	];

	test.each(readers)('%s reads values as kubectl does', (_name, read) => {
		const text = values.map(([source], index) => `v${index}: ${source}`).join('\n');
		expect(Object.values(read(text) as object)).toEqual(values.map(([, value]) => value));
		expect(() => read('limit: .inf')).toThrow('.inf is not a valid value');
		expect(() => read('a: 1\na: 2')).toThrow();
	});

	test.each(readers)('%s merges maps as kubectl does', (_name, read) => {
		const maps = `a: &a {k: a, 1: a, mode: 0644, yes: x}
c: &c {k: 0}
b: &b {<<: *a, k: b, in: {k: 1, <<: *c}}
`;
		for (const [source, value] of merges) {
			expect((read(`${maps}use: ${source}`) as { use: unknown }).use).toEqual(value);
		}

		for (const source of ['5', '', '[*a, 5]', '*self', '{<<: *self}']) {
			const text = `${maps}use: &self {k: 1, in: {<<: ${source}}}`;
			expect(() => read(text), source).toThrow(/recursive|needs a map or a list of maps/);
		}
		expect(() => read(`${maps}use: {<<: *a, k: 1, k: 2}`)).toThrow();

		const keys = Array.from({ length: 1000 }, (_, index) => `k${index}: 1`).join(', ');
		expect(() => read(`- &a {${keys}}\n${'- <<: *a\n'.repeat(100)}`)).toThrow();
	});

	test.each(readers)('%s writes text that stays text', (_name, read, write) => {
		const texts = [...values.map(([source]) => source), '.inf', 'a: b', '# c', 'two\nlines'];
		const resource = { list: texts, map: Object.fromEntries(texts.map((text) => [text, text])) };
		expect(read(write(resource))).toEqual(resource);
	});

	test.each([
		// kubectl accepts and refuses the same.
		['a list', `[${'1, '.repeat(200)}]`],
		['a long text', 'a'.repeat(20_000)]
	])('limits how often aliases can repeat %s', (_name, value) => {
		const repeat = (count: number) => `a: &a ${value}\nuse: [${'*a, '.repeat(count)}]`;
		for (const read of [loadManifest, loadExactManifest, loadManifests]) {
			expect(() => read(repeat(199))).not.toThrow();
			expect(() => read(repeat(200))).toThrow(AliasLimitError);
		}
	});

	test('the editor refuses binary and timestamp tags', () => {
		expect(() => loadManifest('data: !!binary aGVsbG8=')).toThrow('unknown scalar tag');
		expect(() => loadManifest('date: !!timestamp 2024-01-01')).toThrow('unknown scalar tag');
	});
});

// ---------------------------------------------------------------------------
// Server-side spec validation (Item 1 of Issue #308)
// ---------------------------------------------------------------------------

describe('LABEL_KEY_PATTERN validation', () => {
	test('accepts valid label keys', () => {
		const valid = ['app', 'app.kubernetes.io/name', 'my-label', 'a'.repeat(63)];
		for (const key of valid) {
			expect(LABEL_KEY_PATTERN.test(key)).toBe(true);
		}
	});

	test('rejects label keys over 63 characters', () => {
		expect(LABEL_KEY_PATTERN.test('a'.repeat(64))).toBe(false);
		expect(LABEL_KEY_PATTERN.test('prefix/a'.repeat(32))).toBe(false);
	});

	test('rejects label keys with invalid characters', () => {
		const invalid = ['has/slash/inside', 'has spaces', 'has@special', 'has//doubleslash'];
		for (const key of invalid) {
			expect(LABEL_KEY_PATTERN.test(key)).toBe(false);
		}
	});
});

describe('LABEL_VALUE_PATTERN validation', () => {
	test('accepts valid label values', () => {
		const valid = ['production', 'v1.0.0', 'my_label', 'my-label', 'a'.repeat(63), ''];
		for (const val of valid) {
			expect(LABEL_VALUE_PATTERN.test(val)).toBe(true);
		}
	});

	test('rejects label values with disallowed chars', () => {
		const invalid = ['has/slash/inside', 'has spaces', 'has@special'];
		for (const val of invalid) {
			expect(LABEL_VALUE_PATTERN.test(val)).toBe(false);
		}
	});
});

describe('SUBSTITUTE_VAR_PATTERN validation', () => {
	test('accepts valid variable names', () => {
		const valid = ['CLUSTER_NAME', 'cluster_name', 'a', '_private', 'var123'];
		for (const v of valid) {
			expect(SUBSTITUTE_VAR_PATTERN.test(v)).toBe(true);
		}
	});

	test('rejects variable names starting with a digit', () => {
		expect(SUBSTITUTE_VAR_PATTERN.test('123var')).toBe(false);
		expect(SUBSTITUTE_VAR_PATTERN.test('1')).toBe(false);
	});

	test('rejects variable names with hyphens', () => {
		expect(SUBSTITUTE_VAR_PATTERN.test('cluster-name')).toBe(false);
	});
});

describe('validateLabelMap', () => {
	test('returns null for valid label maps', () => {
		expect(validateLabelMap({})).toBeNull();
		expect(validateLabelMap({ app: 'myapp' })).toBeNull();
		expect(validateLabelMap({ app: 'myapp', 'app.kubernetes.io/version': 'v1' })).toBeNull();
	});

	test('rejects label keys over 63 chars', () => {
		const result = validateLabelMap({ [('a' as string).repeat(64)]: 'value' });
		expect(result).not.toBeNull();
	});

	test('rejects label values with disallowed chars', () => {
		const result = validateLabelMap({ app: 'has spaces' });
		expect(result).not.toBeNull();
	});

	test('rejects non-object input', () => {
		expect(validateLabelMap('string')).not.toBeNull();
		expect(validateLabelMap([1, 2, 3])).not.toBeNull();
	});
});

describe('validateSubstituteVars', () => {
	test('returns null for valid substitute variables', () => {
		expect(validateSubstituteVars({})).toBeNull();
		expect(validateSubstituteVars({ CLUSTER_NAME: 'prod' })).toBeNull();
	});

	test('rejects variable names starting with a digit', () => {
		const result = validateSubstituteVars({ '123var': 'value' });
		expect(result).not.toBeNull();
	});

	test('accepts long values', () => {
		expect(validateSubstituteVars({ CA_BUNDLE: 'a'.repeat(5000) })).toBeNull();
	});

	test('rejects non-object input', () => {
		expect(validateSubstituteVars('string')).not.toBeNull();
	});
});

describe('validateFluxResourceSpec', () => {
	test('Kustomization: leaves the syntax of CEL expressions to Flux', () => {
		const ready = `status.conditions.exists(c, c.type == 'Ready' && c.reason.matches("^\\w{2,}$"))`;
		const spec = {
			healthCheckExprs: [
				{ inProgress: '', failed: null, current: Array(10).fill(ready).join(' || ') }
			]
		};
		expect(validateFluxResourceSpec('Kustomization', spec)).toBeNull();
	});

	test.each([' ', 5])('Kustomization: rejects %j as a CEL expression', (current) => {
		const spec = { healthCheckExprs: [{ current }] };
		expect(validateFluxResourceSpec('Kustomization', spec)).toContain('healthCheckExprs.current');
	});

	test('Kustomization: accepts valid commonMetadata labels', () => {
		const spec = {
			commonMetadata: { labels: { app: 'myapp' } }
		};
		expect(validateFluxResourceSpec('Kustomization', spec)).toBeNull();
	});

	test('Kustomization: rejects invalid commonMetadata labels', () => {
		const spec = {
			commonMetadata: { labels: { invalid_key_: 'value' } }
		};
		const result = validateFluxResourceSpec('Kustomization', spec);
		expect(result).not.toBeNull();
	});

	test('Kustomization: accepts valid substitute variables', () => {
		const spec = {
			postBuild: { substitute: { CLUSTER_NAME: 'prod' } }
		};
		expect(validateFluxResourceSpec('Kustomization', spec)).toBeNull();
	});

	test('Kustomization: rejects invalid substitute variables', () => {
		const spec = {
			postBuild: { substitute: { '123invalid': 'value' } }
		};
		const result = validateFluxResourceSpec('Kustomization', spec);
		expect(result).not.toBeNull();
	});

	test('HelmRelease: accepts valid commonMetadata labels', () => {
		const spec = {
			commonMetadata: { labels: { app: 'myapp' } }
		};
		expect(validateFluxResourceSpec('HelmRelease', spec)).toBeNull();
	});

	test('HelmRelease: rejects invalid commonMetadata labels', () => {
		const spec = {
			commonMetadata: { labels: { 'Invalid Key': 'value' } }
		};
		const result = validateFluxResourceSpec('HelmRelease', spec);
		expect(result).not.toBeNull();
	});

	test('unknown resource type returns null', () => {
		expect(validateFluxResourceSpec('UnknownType', {})).toBeNull();
	});

	test('null/undefined spec returns null', () => {
		expect(
			validateFluxResourceSpec('Kustomization', null as unknown as Record<string, unknown>)
		).toBeNull();
		expect(
			validateFluxResourceSpec('Kustomization', undefined as unknown as Record<string, unknown>)
		).toBeNull();
	});
});
