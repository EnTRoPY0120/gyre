import { error } from '@sveltejs/kit';
import * as yaml from 'js-yaml';
import { access, copyFile, mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
	AliasLimitError,
	checkAliases,
	dumpManifest,
	loadManifest,
	loadManifests
} from '#lib/utils/manifest-yaml.js';

type JsonMap = Record<string, unknown>;

const KUSTOMIZATION_FILES = ['kustomization.yaml', 'kustomization.yml', 'Kustomization'];

/*
 * Parsed YAML takes far more memory than its text, most of all when it has many short values. A file
 * with 4 MB of ordinary CRDs has 140,000 values.
 */
const MAX_KUSTOMIZATION_MIB = 0.5;
const MAX_FILE_MIB = 10;
const MAX_FILE_VALUES = 500_000;

const SUBSTITUTE_KEY = 'kustomize.toolkit.fluxcd.io/substitute';

function isMap(value: unknown): value is JsonMap {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function list(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

/** The preview would show drift that isn't there, so it says why it can't be made instead. */
function unsupported(message: string): never {
	throw error(400, { message, code: 'BadRequest' });
}

async function exists(path: string): Promise<boolean> {
	return access(path).then(
		() => true,
		() => false
	);
}

async function findKustomizationFile(directory: string): Promise<string | undefined> {
	for (const file of KUSTOMIZATION_FILES) {
		if (await exists(join(directory, file))) return join(directory, file);
	}
	return undefined;
}

async function assertSize(path: string, maxMiB: number, root = dirname(path)): Promise<void> {
	const file = await stat(path).catch(() => null);
	if (file && file.size > maxMiB * 1024 * 1024) {
		unsupported(
			`"${relative(root, path)}" is larger than ${maxMiB} MiB, so Gyre cannot preview it.`
		);
	}
}

/** Every manifest below the directory. A folder with a kustomization of its own is one resource. */
async function scanManifests(root: string, directory = root): Promise<string[]> {
	const paths: string[] = [];
	const entries = await readdir(directory, { withFileTypes: true });
	for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
		const path = join(directory, entry.name);
		if (entry.isDirectory()) {
			if (await findKustomizationFile(path)) paths.push(relative(root, path));
			else paths.push(...(await scanManifests(root, path)));
		} else if (entry.isFile() && /\.ya?ml$/.test(entry.name)) {
			paths.push(relative(root, path));
		}
	}
	return paths;
}

/** Override images by name, as Flux does. A tag and a digest replace each other. */
function mergeImages(images: unknown[], overrides: unknown[]): unknown[] {
	const merged = images.filter(isMap).map((image) => ({ ...image }));
	for (const override of overrides.filter(isMap)) {
		const { name, newName, newTag, digest } = override;
		let image = merged.find((candidate) => candidate.name === name);
		if (!image) merged.push((image = { name }));
		if (newName) image.newName = newName;
		if (newTag || digest) {
			delete image.newTag;
			delete image.digest;
			if (newTag) image.newTag = newTag;
			if (digest) image.digest = digest;
		}
	}
	return merged;
}

/**
 * Prepare a source folder the way kustomize-controller does before building it: generate the
 * kustomization when there is none, and add what the Flux Kustomization overrides.
 * See `GenerateManifest` in https://github.com/fluxcd/pkg/tree/main/kustomize.
 */
export async function writeFluxKustomization(directory: string, spec: JsonMap): Promise<void> {
	const existing = await findKustomizationFile(directory);
	if (existing) await assertSize(existing, MAX_KUSTOMIZATION_MIB);
	const loaded = existing ? loadManifest(await readFile(existing, 'utf8')) : null;
	const kustomization: JsonMap = isMap(loaded)
		? loaded
		: {
				apiVersion: 'kustomize.config.k8s.io/v1beta1',
				kind: 'Kustomization',
				resources: existing ? [] : await scanManifests(directory)
			};

	if (spec.targetNamespace) kustomization.namespace = spec.targetNamespace;
	if (spec.namePrefix) kustomization.namePrefix = spec.namePrefix;
	if (spec.nameSuffix) kustomization.nameSuffix = spec.nameSuffix;

	const patches = [...list(kustomization.patches), ...list(spec.patches)];
	if (patches.length > 0) kustomization.patches = patches;

	const components = [...list(kustomization.components)];
	for (const component of list(spec.components).map(String)) {
		if (component.startsWith('/') || component.includes('://')) {
			unsupported(`Component path "${component}" must be local and relative`);
		}
		if (spec.ignoreMissingComponents === true && !(await exists(join(directory, component)))) {
			continue;
		}
		components.push(component);
	}
	if (components.length > 0) kustomization.components = components;

	const images = mergeImages(list(kustomization.images), list(spec.images));
	if (images.length > 0) kustomization.images = images;

	await writeFile(existing ?? join(directory, 'kustomization.yaml'), dumpManifest(kustomization));
}

const REMOTE_FILE = /^\s*https?:|^[^=\n]*=\s*https?:/i;
/** Text that can hold the configuration of a built-in generator or transformer, also escaped. */
const BUILTIN_CONFIG = /builtin|\\(?:[xuU]|\r?\n)/;
/** Fields whose text is content, never a file to load. */
const CONTENT_FIELDS = new Set([
	'annotations',
	'commonAnnotations',
	'commonLabels',
	'labels',
	'literals',
	'metadata',
	'options',
	'patch',
	'sourceValue'
]);

/** Each text once: YAML aliases can repeat the same value many times. */
function collectStrings(value: unknown, seen = new Set<unknown>()): string[] {
	if (seen.has(value)) return [];
	seen.add(value);
	if (typeof value === 'string') return [value];
	if (Array.isArray(value)) return value.flatMap((child) => collectStrings(child, seen));
	if (!isMap(value)) return [];
	return Object.entries(value).flatMap(([key, child]) =>
		CONTENT_FIELDS.has(key) ? [] : collectStrings(child, seen)
	);
}

function parseBuiltinConfigs(text: string): unknown[] {
	try {
		checkAliases(text);
		if (!BUILTIN_CONFIG.test(text)) return [];
		return yaml.loadAll(text).filter((config) => isMap(config) && config.apiVersion === 'builtin');
	} catch (err) {
		// Kustomize would still use the file, so do not skip it.
		if (err instanceof AliasLimitError) throw err;
		// Kustomize can only use it as plain content.
		return [];
	}
}

/** The text of a file, null for a folder, or undefined when there is nothing. */
async function readText(path: string): Promise<string | null | undefined> {
	return readFile(path, 'utf8').catch((err: NodeJS.ErrnoException) =>
		err.code === 'EISDIR' ? null : undefined
	);
}

const isInside = (folder: string, path: string) => path === folder || path.startsWith(folder + sep);

/**
 * Kustomize only loads files from the folder of a kustomization, while Flux loads any file of the
 * source. Copy the others into the folder: lifting the restriction would open the whole disk.
 */
async function bringFilesIn(
	root: string,
	kustomizationFile: string,
	kustomization: unknown
): Promise<void> {
	const folder = dirname(kustomizationFile);
	let isRewritten = false;

	// An alias is the same object as its anchor, and stays that way.
	const rewritten = new Map<unknown, Promise<unknown>>();
	function rewrite(value: unknown): Promise<unknown> {
		const result = rewritten.get(value) ?? rewriteValue(value);
		rewritten.set(value, result);
		return result;
	}

	async function rewriteValue(value: unknown): Promise<unknown> {
		if (Array.isArray(value)) return Promise.all(value.map(rewrite));
		if (isMap(value)) {
			const entries = Object.entries(value).map(async ([key, child]) => [
				key,
				CONTENT_FIELDS.has(key) ? child : await rewrite(child)
			]);
			return Object.fromEntries(await Promise.all(entries));
		}
		if (typeof value !== 'string' || !value.includes('..')) return value;

		// A name can contain "=", which also separates a key from its file.
		for (const pathStart of new Set([0, value.indexOf('=') + 1])) {
			const source = resolve(folder, value.slice(pathStart));
			if (isInside(folder, source) || !isInside(root, source)) continue;
			if (!(await stat(source).catch(() => null))?.isFile()) continue;
			// Generators use the name of the file as its key, so only the folder is new.
			const copy = join(await mkdtemp(join(folder, '.gyre-')), basename(source));
			await copyFile(source, copy);
			isRewritten = true;
			return value.slice(0, pathStart) + relative(folder, copy);
		}
		return value;
	}

	const result = await rewrite(kustomization);
	if (isRewritten) await writeFile(kustomizationFile, dumpManifest(result));
}

/**
 * Refuse a build that needs anything but the files of its source, and make those files available to
 * it. Follows every reference from the folder to build, so the rest of a shared repository does not
 * matter.
 */
export async function prepareLocalBuild(root: string, directory: string): Promise<void> {
	const visited = new Set<string>();

	async function visitConfig(config: unknown, base: string): Promise<void> {
		for (const text of collectStrings(config)) {
			if (REMOTE_FILE.test(text)) {
				unsupported(
					`This Kustomization loads "${text.trim()}". Gyre does not fetch remote files, so it cannot preview it.`
				);
			}
			for (const inline of parseBuiltinConfigs(text)) await visitConfig(inline, base);
			// Generators can name their files: `config.json=files/prod.json`.
			for (const path of new Set([text, text.slice(text.indexOf('=') + 1)])) {
				// Kustomize refuses absolute paths itself, and "/" can also be a separator.
				if (isAbsolute(path)) continue;
				const target = resolve(base, path);
				if (isInside(root, target)) await visitPath(target, base);
				else if (!path.includes('\n')) {
					unsupported(
						'This Kustomization uses files outside its source, so Gyre cannot preview it.'
					);
				}
			}
		}
	}

	async function visitPath(path: string, base: string): Promise<void> {
		const key = JSON.stringify([base, path]);
		if (visited.has(key)) return;
		visited.add(key);

		await assertSize(path, MAX_FILE_MIB, root);
		const text = await readText(path);
		if (text === null) {
			const file = await findKustomizationFile(path);
			if (!file) return;
			await assertSize(file, MAX_KUSTOMIZATION_MIB, root);
			const configs = loadManifests(await readFile(file, 'utf8'));
			await visitConfig(configs, path);
			if (configs.length === 1) await bringFilesIn(root, file, configs[0]);
		} else if (text !== undefined) {
			// One of these characters stands before or after every value.
			if (text.split(/[-,:?[{\n]/, MAX_FILE_VALUES + 1).length > MAX_FILE_VALUES) {
				unsupported(
					`"${relative(root, path)}" has more than ${MAX_FILE_VALUES.toLocaleString('en')} values, so Gyre cannot preview it.`
				);
			}
			for (const config of parseBuiltinConfigs(text)) await visitConfig(config, base);
		}
	}

	await visitPath(resolve(directory), resolve(directory));
}

export interface BuildVariables {
	/** The values that are certain. */
	values: Map<string, string>;
	/** Secrets that the Kustomization takes variables from. Gyre never reads those. */
	secrets: string[];
}

/**
 * The variables of `spec.postBuild`. A later entry of `substituteFrom` replaces an earlier one, so
 * nothing before a Secret is certain. Flux adds the inline variables last.
 */
export async function loadBuildVariables(
	spec: JsonMap,
	readConfigMap: (name: string) => Promise<Record<string, string> | null>
): Promise<BuildVariables> {
	const postBuild = isMap(spec.postBuild) ? spec.postBuild : {};
	const values = new Map<string, string>();
	const secrets: string[] = [];
	const add = (entries: JsonMap, source: string) => {
		for (const [key, value] of Object.entries(entries)) {
			if (!/^[A-Za-z_]\w*$/.test(key)) {
				unsupported(`Flux does not accept "${key}" from ${source} as the name of a variable`);
			}
			values.set(key, String(value).replaceAll('\n', ''));
		}
	};

	for (const { kind, name, optional } of list(postBuild.substituteFrom).filter(isMap)) {
		if (kind === 'Secret') {
			secrets.push(String(name));
			values.clear();
			continue;
		}
		const data = await readConfigMap(String(name));
		if (data) add(data, `ConfigMap "${name}"`);
		else if (optional !== true) {
			unsupported(`The ConfigMap "${name}" in substituteFrom does not exist`);
		}
	}
	add(isMap(postBuild.substitute) ? postBuild.substitute : {}, 'postBuild.substitute');

	return { values, secrets };
}

/** For all variables of one build together: as much as one ConfigMap can hold. */
const MAX_INSERTED_TEXT = 1024 * 1024;

/** Leaves the variables that a Secret can define too as they are, and returns their names. */
function substitute(
	text: string,
	{ values, secrets }: BuildVariables,
	limit: { left: number }
): { text: string; uncertain: string[] } {
	const uncertain = new Set<string>();
	// Behind the last `}`, every `${` would make the search read the rest of the text again.
	const end = text.lastIndexOf('}') + 1;
	const start = text.slice(0, end).replace(/\$?\$\{([^}]*)\}/g, (match, expression: string) => {
		// `$${VAR}` is an escaped `${VAR}`.
		if (match.startsWith('$$')) return match.slice(1);
		const parts = /^([A-Za-z_]\w*)(?::?[-=]([^$]*))?$/.exec(expression);
		if (!parts) {
			unsupported(`The preview does not support the substitution "${match}"`);
		}
		const [, name, fallback] = parts;
		if (secrets.length > 0 && !values.has(name)) {
			uncertain.add(name);
			return match;
		}
		const value = values.get(name) || fallback || '';
		limit.left -= value.length;
		if (limit.left < 0) {
			unsupported('The variables add too much text to this source, so Gyre cannot preview it.');
		}
		return value;
	});
	return { text: start + text.slice(end), uncertain: [...uncertain] };
}

function addCommonMetadata(resource: JsonMap, commonMetadata: unknown): void {
	if (!isMap(commonMetadata)) return;
	const metadata = isMap(resource.metadata) ? resource.metadata : (resource.metadata = {});
	for (const key of ['labels', 'annotations']) {
		const common = commonMetadata[key];
		if (!isMap(common)) continue;
		(metadata as JsonMap)[key] = { ...((metadata as JsonMap)[key] as JsonMap), ...common };
	}
}

export interface BuiltResource {
	resource: JsonMap;
	/** Variables in this resource that a Secret can define. Their values are unknown. */
	uncertain: string[];
}

/** Parse the output of kustomize and apply what Flux changes after the build. */
export function applyPostBuild(
	buildOutput: string,
	spec: JsonMap,
	variables: BuildVariables
): BuiltResource[] {
	const hasVariables = variables.values.size > 0 || variables.secrets.length > 0;
	const limit = { left: MAX_INSERTED_TEXT };
	const resources = loadManifests(buildOutput).filter(isMap);
	const metadataSize = JSON.stringify(spec.commonMetadata ?? '').length * resources.length;
	if (metadataSize > 10 * 1024 * 1024) {
		unsupported('commonMetadata adds too much text to this source, so Gyre cannot preview it.');
	}
	return resources.map((loaded) => {
		let resource = loaded;
		let uncertain: string[] = [];
		const metadata = isMap(resource.metadata) ? resource.metadata : {};
		const isDisabled = [metadata.labels, metadata.annotations].some(
			(values) => isMap(values) && values[SUBSTITUTE_KEY] === 'disabled'
		);
		if (hasVariables && !isDisabled) {
			const substituted = substitute(dumpManifest(resource), variables, limit);
			resource = loadManifest(substituted.text) as JsonMap;
			uncertain = substituted.uncertain;
		}
		addCommonMetadata(resource, spec.commonMetadata);
		return { resource, uncertain };
	});
}
