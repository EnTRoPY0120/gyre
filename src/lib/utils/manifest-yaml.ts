import {
	DUMP_SCHEMA,
	JSON_SCHEMA,
	NOT_RESOLVED,
	boolYaml11Tag,
	defineScalarTag,
	dump,
	floatYaml11Tag,
	intYaml11Tag,
	load,
	loadAll,
	nullYaml11Tag
} from 'js-yaml';
import type { ScalarTag, SchemaOptions } from 'yaml';
import { isInexactInteger } from './exact-integers.js';

/*
 * Reads the YAML of Kubernetes resources as kubectl does. kubectl uses sigs.k8s.io/yaml, which is
 * built on go-yaml v2. That is mostly YAML 1.1, but not js-yaml's YAML 1.1 schema: in go-yaml,
 * `22:22` and dates stay text, and `08` and `0o644` are numbers.
 */

const PREFIXED_INTEGER = /^0(?:x[\da-f]+|b[01]+|o?[0-7]+)$/i;
const DECIMAL = /^(?:\.\d+|\d+(?:\.\d*)?)(?:e[-+]?\d+)?$/i;
const NOT_FINITE = /^(?:[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/;

/** The number an unquoted value stands for, or undefined when it is text. */
function toNumber(source: string): number | undefined {
	// go-yaml ignores every `_` in a number, but after a leading dot only those between digits.
	if (source.startsWith('_')) return undefined;
	if (source.startsWith('.') && /\D_|_\D|_$/.test(source)) return undefined;
	const text = source.replaceAll('_', '');
	const digits = text.replace(/^[-+]/, '');

	let value = DECIMAL.test(digits) ? Number(digits) : Number.NaN;
	if (PREFIXED_INTEGER.test(digits)) {
		const integer = BigInt(digits.replace(/^0(?=[0-7])/, '0o'));
		// Go integers have 64 bits, one of them for a sign. A long 0x address stays text.
		const isInRange = text.startsWith('-')
			? integer <= 2n ** 63n
			: integer < 2n ** (digits === text ? 64n : 63n);
		if (isInRange) value = Number(integer);
	}
	if (!Number.isFinite(value)) return undefined;
	return text.startsWith('-') ? -value : value;
}

/** Like `toNumber`, with a BigInt for an integer that JavaScript cannot hold exactly. */
function toExactNumber(source: string): number | bigint | undefined {
	const value = toNumber(source);
	// A float has a point or an exponent, and `e` is a digit after `0x`.
	const isFloat = /^[^x]*[.e]/i.test(source);
	// Digits that JavaScript would show the same can still be the rounded ones of another integer.
	if (value === undefined || isFloat || !isInexactInteger(value)) return value;
	const digits = source.replace(/[-+_]/g, '').replace(/^0(?=[0-7]+$)/, '0o');
	return source.startsWith('-') ? -BigInt(digits) : BigInt(digits);
}

/** JSON has no infinity or NaN. kubectl refuses them too. */
function notFiniteMessage(source: string): string {
	return `${source} is not a valid value in a Kubernetes resource`;
}

function createLoadSchema(parseNumber: typeof toExactNumber) {
	const resolve = (source: string) => {
		if (NOT_FINITE.test(source)) throw new Error(notFiniteMessage(source));
		return parseNumber(source) ?? NOT_RESOLVED;
	};
	return JSON_SCHEMA.withTags(
		nullYaml11Tag,
		boolYaml11Tag,
		{ ...intYaml11Tag, resolve },
		{ ...floatYaml11Tag, resolve }
	);
}

const LOAD_SCHEMA = createLoadSchema(toNumber);
const EXACT_LOAD_SCHEMA = createLoadSchema(toExactNumber);

// Quotes what js-yaml would leave bare but kubectl reads as a number, such as the text "0X1F".
const SAFE_DUMP_SCHEMA = DUMP_SCHEMA.withTags(
	defineScalarTag('tag:yaml.org,2002:kubectl-number', {
		implicit: true,
		resolve: (source) => toNumber(source) ?? NOT_RESOLVED,
		identify: () => false
	})
);

/** Parse the YAML of a Kubernetes resource. Throws when it is not valid. */
export function loadManifest(text: string): unknown {
	return load(text, { schema: LOAD_SCHEMA });
}

/** Parse a resource to save it. Check the result with `getInexactIntegerError`. */
export function loadExactManifest(text: string): unknown {
	return load(text, { schema: EXACT_LOAD_SCHEMA });
}

/** Parse YAML with any number of Kubernetes resources. */
export function loadManifests(text: string): unknown[] {
	return loadAll(text, { schema: LOAD_SCHEMA });
}

/** Write a Kubernetes resource as YAML that `loadManifest` and kubectl read back unchanged. */
export function dumpManifest(resource: unknown): string {
	return dump(resource, { noRefs: true, lineWidth: -1, schema: SAFE_DUMP_SCHEMA });
}

// Keep a value that is already in the document as it was written, such as 0644. A large number that
// is not a BigInt was a float, so it needs its exponent.
const stringify: ScalarTag['stringify'] = ({ source, value }) =>
	source ??
	(typeof value === 'number' && isInexactInteger(value) ? value.toExponential() : String(value));

const boolTag: ScalarTag = {
	tag: 'tag:yaml.org,2002:bool',
	default: true,
	identify: (value) => typeof value === 'boolean',
	test: /^(?:y|Y|yes|Yes|YES|true|True|TRUE|on|On|ON|n|N|no|No|NO|false|False|FALSE|off|Off|OFF)$/,
	resolve: (source) => /^(?:y|t|on)/i.test(source),
	stringify
};

const floatTag: ScalarTag = {
	tag: 'tag:yaml.org,2002:float',
	default: true,
	identify: (value) => typeof value === 'number' || typeof value === 'bigint',
	// Only `test()` is ever called on it.
	test: {
		test: (source: string) => toNumber(source) !== undefined || NOT_FINITE.test(source)
	} as RegExp,
	resolve: (source, onError) => {
		if (NOT_FINITE.test(source)) onError(notFiniteMessage(source));
		return toExactNumber(source);
	},
	stringify
};

/**
 * The rules of `loadExactManifest` for the `yaml` package, which the wizard uses because it keeps
 * comments.
 */
export const MANIFEST_YAML_OPTIONS = {
	schema: 'failsafe',
	customTags: ['null', boolTag, { ...floatTag, tag: 'tag:yaml.org,2002:int' }, floatTag]
} satisfies SchemaOptions;
