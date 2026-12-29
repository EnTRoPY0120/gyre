import {
	DUMP_SCHEMA,
	EVENT_ID,
	JSON_SCHEMA,
	NOT_RESOLVED,
	boolYaml11Tag,
	defineMappingTag,
	defineScalarTag,
	defineSequenceTag,
	dump,
	floatYaml11Tag,
	intYaml11Tag,
	load,
	loadAll,
	mapTag,
	nullYaml11Tag,
	parseEvents,
	seqTag
} from 'js-yaml';
import {
	isAlias,
	isMap,
	isSeq,
	Scalar,
	YAMLParseError,
	type ScalarTag,
	type SchemaOptions,
	type YAMLMap
} from 'yaml';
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

type JsonMap = Record<string, unknown>;

/**
 * Add the keys that `<<: *name` takes from other maps, and return why that is not possible or ''.
 * kubectl works from top to bottom, so they also replace the keys above the `<<`. That is not what
 * YAML says or what the merge tags of js-yaml and `yaml` do.
 */
function addMergedKeys(map: JsonMap, value: unknown, limit = { left: Infinity }): string {
	// The first map in a list wins.
	for (const source of Array.isArray(value) ? value.toReversed() : [value]) {
		if (typeof source !== 'object' || source === null || Array.isArray(source)) {
			return '"<<" needs a map or a list of maps';
		}
		const entries = Object.entries(source);
		limit.left -= entries.length + 1;
		if (limit.left < 0) return 'Too many keys come from "<<"';
		for (const [key, child] of entries) mapTag.addPair(map, key, child);
	}
	return '';
}

/** An unquoted `<<`. It is only special as a key, and text everywhere else. */
const MERGE = Symbol('<<');
const resolveMerge = (source: string) => (source === '<<' ? MERGE : NOT_RESOLVED);
const toValue = (value: unknown) => (value === MERGE ? '<<' : value);

/** For one call only: the limit counts the keys of the whole text. */
function createLoadSchema(parseNumber: typeof toExactNumber) {
	const resolve = (source: string) => {
		if (NOT_FINITE.test(source)) throw new Error(notFiniteMessage(source));
		return parseNumber(source) ?? NOT_RESOLVED;
	};
	// Far more than a resource needs, and still quick to read.
	const limit = { left: 100_000 };
	return JSON_SCHEMA.withTags(
		nullYaml11Tag,
		boolYaml11Tag,
		{ ...intYaml11Tag, resolve },
		{ ...floatYaml11Tag, resolve },
		defineScalarTag('tag:yaml.org,2002:kubectl-merge', {
			implicit: true,
			resolve: resolveMerge,
			identify: () => false
		}),
		// `!!merge <<`. js-yaml merges by its own rules when a tag has the full name `merge`.
		defineScalarTag('tag:yaml.org,2002:merg', {
			matchByTagPrefix: true,
			resolve: resolveMerge,
			identify: () => false
		}),
		defineSequenceTag('tag:yaml.org,2002:seq', {
			...seqTag,
			addItem: (list, item, index) => seqTag.addItem(list, toValue(item), index)
		}),
		defineMappingTag('tag:yaml.org,2002:map', {
			...mapTag,
			create: () => ({ map: {} as JsonMap, ownKeys: new Set<string>() }),
			// A key can stand below a `<<` that also has it.
			has: ({ map, ownKeys }, key) => mapTag.has(map, key) && ownKeys.has(String(key)),
			addPair({ map, ownKeys }, key, value) {
				if (key === MERGE) return addMergedKeys(map, value, limit);
				const problem = mapTag.addPair(map, key, toValue(value));
				if (!problem) ownKeys.add(String(key));
				return problem;
			},
			finalize: ({ map }) => map
		})
	);
}

// Quotes what js-yaml would leave bare but kubectl reads as a number, such as the text "0X1F".
const SAFE_DUMP_SCHEMA = DUMP_SCHEMA.withTags(
	defineScalarTag('tag:yaml.org,2002:kubectl-number', {
		implicit: true,
		resolve: (source) => toNumber(source) ?? NOT_RESOLVED,
		identify: () => false
	})
);

export class AliasLimitError extends Error {
	constructor() {
		super('Aliases (*name) stand for too many values in this YAML');
	}
}

/**
 * go-yaml refuses "excessive aliasing": aliases may add up to 99% of all values, and a smaller part
 * when there are more than 400,000. Here a long text also counts as more than one value, because it
 * is written out for every alias. js-yaml can only limit how many aliases there are.
 */
export function checkAliases(text: string): void {
	if (!text.includes('*')) return;
	const sizes = new Map<string, number>();
	const open: Array<{ name: string; start: number }> = [];
	let total = 0;
	let added = 0;
	for (const event of parseEvents(text, {})) {
		if (event.type === EVENT_ID.POP) {
			const { name, start } = open.pop()!;
			sizes.set(name, total - start);
			continue;
		}

		const start = total;
		const name = 'anchorStart' in event ? text.slice(event.anchorStart, event.anchorEnd) : '';
		total += 1;
		if (event.type === EVENT_ID.ALIAS) {
			const size = sizes.get(name) ?? 0;
			total += size;
			added += size;
			const excess = Math.min(Math.max(total - 400_000, 0) / 3_600_000, 1);
			if (added > 100 && total > 1000 && added > total * (0.99 - 0.89 * excess)) {
				throw new AliasLimitError();
			}
		} else if (event.type === EVENT_ID.SCALAR) {
			total += Math.floor((event.valueEnd - event.valueStart) / 100);
			sizes.set(name, total - start);
		} else {
			open.push({ name, start });
		}
	}
}

/** Parse the YAML of a Kubernetes resource. Throws when it is not valid. */
export function loadManifest(text: string): unknown {
	checkAliases(text);
	return load(text, { schema: createLoadSchema(toNumber) });
}

/** Parse a resource to save it. Check the result with `getInexactIntegerError`. */
export function loadExactManifest(text: string): unknown {
	checkAliases(text);
	return load(text, { schema: createLoadSchema(toExactNumber) });
}

/** Parse YAML with any number of Kubernetes resources. */
export function loadManifests(text: string): unknown[] {
	checkAliases(text);
	return loadAll(text, { schema: createLoadSchema(toNumber) });
}

/**
 * Write a Kubernetes resource as YAML that `loadManifest` and kubectl read back unchanged. An object
 * that is used several times becomes an alias.
 */
export function dumpManifest(resource: unknown): string {
	return dump(resource, { lineWidth: -1, schema: SAFE_DUMP_SCHEMA });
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

type ToJSContext = NonNullable<Parameters<YAMLMap['toJSON']>[1]>;

function addToJSMap(ctx: ToJSContext, map: JsonMap, value: unknown): void {
	const fail = (message: string) => new YAMLParseError([0, 0], 'BAD_ALIAS', message);
	const toSource = (node: unknown): unknown => {
		if (isSeq(node)) return node.items.map(toSource);
		if (!isAlias(node)) return isMap(node) ? node.toJSON(null, ctx) : null;
		const source = node.resolve(ctx.doc, ctx);
		if (!source) throw fail(`There is no "&${node.source}" above "*${node.source}"`);
		// A map is not complete yet when it merges itself.
		const isInside = source.range && node.range && source.range[1] > node.range[0];
		return isInside ? null : ctx.anchors.get(source)?.res;
	};
	const problem = addMergedKeys(map, toSource(value));
	if (problem) throw fail(problem);
}

const mergeTag: ScalarTag = {
	// With the name of its own merge tag, `yaml` would also merge a quoted "<<" that a form adds.
	tag: 'tag:yaml.org,2002:kubectl-merge',
	default: 'key',
	test: /^<<$/,
	resolve: (source) =>
		// A new symbol each time: two of these keys in one map are not a duplicate.
		source === '<<' ? Object.assign(new Scalar(Symbol('<<')), { addToJSMap }) : source
};
const MERGE_TAGS = [
	mergeTag,
	// `!!merge <<`
	{ ...mergeTag, tag: 'tag:yaml.org,2002:merge', default: false }
];

/**
 * The rules of `loadExactManifest` for the `yaml` package, which the wizard uses because it keeps
 * comments.
 */
export const MANIFEST_YAML_OPTIONS = {
	schema: 'failsafe',
	customTags: [
		'null',
		boolTag,
		{ ...floatTag, tag: 'tag:yaml.org,2002:int' },
		floatTag,
		...MERGE_TAGS
	]
} satisfies SchemaOptions;

/** The same for a map of text, such as labels, which keeps `yes` and `0644` as they were typed. */
export const TEXT_YAML_OPTIONS = {
	schema: 'failsafe',
	customTags: MERGE_TAGS
} satisfies SchemaOptions;
