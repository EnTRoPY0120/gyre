import { IN_CLUSTER_ID, normalizeClusterId } from '#lib/clusters/identity.js';
import { logger } from '#lib/server/logger.js';
import { error } from '@sveltejs/kit';
import {
	getFluxResource,
	getKubeConfig,
	getKubernetesObjectApi,
	type ReqCache
} from '#lib/server/kubernetes/client.js';
import { getKubernetesErrorDetails } from '#lib/server/kubernetes/error-classification.js';
import { validateFluxArtifactUrl } from '#lib/server/kubernetes/flux/artifact-url-security.js';
import type { FluxResourceType } from '#lib/server/kubernetes/flux/resources.js';
import type { FluxResource } from '#lib/server/kubernetes/flux/types.js';
import { readInventory } from '#lib/server/kubernetes/managed-objects/inventory.js';
import { K8S_NAME_REGEX, validateK8sName, validateK8sNamespace } from '#lib/server/validation.js';
import * as k8s from '@kubernetes/client-node';
import { setHeaderOptions } from '@kubernetes/client-node';
import * as yaml from 'js-yaml';
import { execFile, type ExecFileException } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
	getDesiredResourceComparison,
	type DesiredResourceComparison
} from './resource-diff-helpers.js';
import {
	applyPostBuild,
	loadBuildVariables,
	prepareLocalBuild,
	writeFluxKustomization,
	type BuildVariables,
	type BuiltResource
} from './kustomize-source.js';

const execFileAsync = promisify(execFile);

export interface FluxDiffEntry {
	kind: string;
	name: string;
	namespace: string;
	desired: string;
	live: string | null;
	error?: string;
	/** The error is a known limit of the preview, not a failure. */
	notCompared?: true;
}

export interface FluxResourceDiffResult {
	diffs: FluxDiffEntry[];
	/** Secrets are never read, so they are only counted. */
	skippedSecrets: number;
	timestamp: number;
	revision?: string | null;
}

interface SourceRef {
	kind: string;
	name: string;
	namespace?: string;
}

const GENERATED_METADATA_FIELDS = [
	'managedFields',
	'generation',
	'resourceVersion',
	'uid',
	'creationTimestamp',
	'selfLink'
];
const GENERATED_ANNOTATION_FIELDS = [
	'kubectl.kubernetes.io/last-applied-configuration',
	'deployment.kubernetes.io/revision',
	'kustomize.toolkit.fluxcd.io/reconcile'
];
const GENERATED_LABEL_FIELDS = [
	'kustomize.toolkit.fluxcd.io/name',
	'kustomize.toolkit.fluxcd.io/namespace'
];

/** May the user read this kind? The namespace is null for a cluster-scoped kind. */
export type CanReadObject = (kind: string, namespace: string | null) => Promise<boolean>;

export interface RunFluxResourceDiffParams {
	canRead: CanReadObject;
	clusterId: string | undefined;
	fluxNamespace: string;
	name: string;
	namespace: string;
	reqCache?: ReqCache;
	resourceType: FluxResourceType;
	/** Aborted when nobody waits for the result any more, for example after a change of tab. */
	signal?: AbortSignal;
}

export function getDiffCacheControl(forceRefresh: boolean): string {
	return forceRefresh ? 'no-store, private' : 'max-age=60, private';
}

export function assertKustomizationSourceRef(resource: FluxResource): SourceRef {
	const sourceRef = resource.spec?.sourceRef;
	if (!sourceRef || typeof sourceRef !== 'object') {
		throw error(400, { message: 'Kustomization has no sourceRef', code: 'BadRequest' });
	}

	const ref = sourceRef as Partial<SourceRef>;
	if (typeof ref.kind !== 'string' || typeof ref.name !== 'string') {
		throw error(400, { message: 'Kustomization has no sourceRef', code: 'BadRequest' });
	}

	return {
		kind: ref.kind,
		name: ref.name,
		namespace: typeof ref.namespace === 'string' ? ref.namespace : undefined
	};
}

/** Such as `<hash>.tar.gz` or `sha256:<hash>.tar.gz`. Every server on the way reads it the same way. */
const PLAIN_FILE_NAME = /^\w[\w.:+-]*$/;

export function assertReadySourceArtifact(
	source: FluxResource,
	sourceRef: SourceRef,
	fluxNamespace: string
) {
	const sourceReadyCondition = source.status?.conditions?.find(
		(condition) => condition.type === 'Ready'
	);
	if (!sourceReadyCondition || sourceReadyCondition.status !== 'True') {
		const reason = sourceReadyCondition?.reason || 'Unknown';
		const message = sourceReadyCondition?.message || '';
		const detail = sourceReadyCondition
			? `(${reason}: ${message})`
			: '(Ready condition not yet reported — reconciliation may be pending)';
		throw error(400, {
			message:
				`Source ${sourceRef.kind}/${sourceRef.name} is not ready ${detail}. ` +
				'Wait for the source to reconcile successfully before checking drift.',
			code: 'BadRequest'
		});
	}

	const artifactUrl = source.status?.artifact?.url;
	if (!artifactUrl) {
		throw error(400, {
			message:
				`Source ${sourceRef.kind}/${sourceRef.name} has no artifact URL. ` +
				'Ensure the source is ready and has reconciled successfully.',
			code: 'BadRequest'
		});
	}

	try {
		const artifact = validateFluxArtifactUrl(artifactUrl, fluxNamespace);
		// Flux keeps the artifacts of each source in a folder of its own.
		const { namespace, name } = source.metadata;
		const folder = `/${sourceRef.kind.toLowerCase()}/${namespace}/${name}/`;
		const isOwnFile =
			artifact.pathname.startsWith(folder) &&
			PLAIN_FILE_NAME.test(artifact.pathname.slice(folder.length));
		if (!isOwnFile) throw new Error('Artifact URL path is not the one Flux uses for this source');
		return artifact;
	} catch (artifactUrlError) {
		logger.warn(
			{ error: (artifactUrlError as Error).message, url: artifactUrl },
			'Rejected untrusted Flux artifact URL'
		);
		throw error(400, {
			message: 'Source artifact URL is not trusted',
			code: 'BadRequest'
		});
	}
}

/** Like Flux: `/apps` and `./apps` are the same folder, and `..` stops at the root of the source. */
export function resolveKustomizationPath(sourceRoot: string, specPath: unknown): string {
	return resolve(sourceRoot, `.${join('/', typeof specPath === 'string' ? specPath : '')}`);
}

function cleanMetadataAnnotations(metadata: Record<string, unknown>): void {
	const annotations = metadata.annotations;
	if (!annotations || typeof annotations !== 'object') {
		return;
	}

	for (const field of GENERATED_ANNOTATION_FIELDS) {
		delete (annotations as Record<string, unknown>)[field];
	}
	if (Object.keys(annotations).length === 0) {
		delete metadata.annotations;
	}
}

function cleanMetadataLabels(metadata: Record<string, unknown>): void {
	const labels = metadata.labels;
	if (!labels || typeof labels !== 'object') {
		return;
	}

	for (const field of GENERATED_LABEL_FIELDS) {
		delete (labels as Record<string, unknown>)[field];
	}
	if (Object.keys(labels).length === 0) {
		delete metadata.labels;
	}
}

function cleanMetadata(metadata: Record<string, unknown>): void {
	for (const field of GENERATED_METADATA_FIELDS) {
		delete metadata[field];
	}
	cleanMetadataAnnotations(metadata);
	cleanMetadataLabels(metadata);
}

export function cleanDiffObject(obj: unknown): unknown {
	if (!obj) {
		return null;
	}

	const cleaned = JSON.parse(JSON.stringify(obj));
	if (cleaned.metadata && typeof cleaned.metadata === 'object') {
		cleanMetadata(cleaned.metadata as Record<string, unknown>);
	}
	delete cleaned.status;
	return cleaned;
}

const MAX_ARTIFACT_BYTES = 100 * 1024 * 1024;
const MAX_ERROR_BYTES = 1000;
const DOWNLOAD_IDLE_TIMEOUT_MS = 15_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;

class DownloadError extends Error {
	constructor(
		readonly status: number | undefined,
		message: string
	) {
		super(message);
	}
}

/** Redirects are not followed, so only the given host is ever contacted. */
async function downloadArtifact(
	url: string,
	connection: https.RequestOptions = {}
): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		const client = new URL(url).protocol === 'https:' ? https : http;
		const chunks: Buffer[] = [];
		let totalBytes = 0;

		const request = client.get(
			url,
			{
				...connection,
				timeout: DOWNLOAD_IDLE_TIMEOUT_MS,
				headers: {
					...connection.headers,
					Accept: 'application/gzip, application/x-gzip, application/x-tar',
					'User-Agent': 'gyre-drift-detector'
				}
			},
			(response) => {
				const { statusCode, statusMessage } = response;
				const isArtifact = statusCode === 200;
				const rejectStatus = () => {
					const body = Buffer.concat(chunks).toString().slice(0, 200);
					reject(
						new DownloadError(statusCode, `HTTP ${statusCode}: ${statusMessage}. Body: ${body}`)
					);
				};

				response.on('data', (chunk: Buffer) => {
					chunks.push(chunk);
					totalBytes += chunk.length;
					if (totalBytes <= (isArtifact ? MAX_ARTIFACT_BYTES : MAX_ERROR_BYTES)) return;
					if (isArtifact) reject(new Error('Artifact too large (>100MB)'));
					else rejectStatus();
					request.destroy();
				});
				response.on('end', () => (isArtifact ? resolve(Buffer.concat(chunks)) : rejectStatus()));
				response.on('error', reject);
			}
		);

		const stop = (timeoutMs: number) => {
			const err = new Error(`Request timeout after ${timeoutMs}ms`);
			// The request itself reports nothing while a proxy has not connected it yet.
			reject(err);
			request.destroy(err);
		};
		const timer = setTimeout(stop, DOWNLOAD_TIMEOUT_MS, DOWNLOAD_TIMEOUT_MS);
		request.on('close', () => clearTimeout(timer));
		request.on('error', reject);
		request.on('timeout', () => stop(DOWNLOAD_IDLE_TIMEOUT_MS));
	});
}

/**
 * Download through the Kubernetes API server, which passes the request on to the Service of the
 * source-controller. The generated client cannot do this: it reads every answer as text.
 */
async function downloadArtifactViaApiServer(params: {
	artifactUrl: string;
	clusterId: string | undefined;
	fluxNamespace: string;
	reqCache: ReqCache;
}): Promise<Buffer> {
	const { hostname, pathname, port, protocol } = new URL(params.artifactUrl);
	const config = await getKubeConfig(params.clusterId, params.reqCache);
	const cluster = config.getCurrentCluster();
	if (!cluster) throw new Error('No active cluster!');
	const connection: https.RequestOptions = {};
	await config.applyToHTTPSOptions(connection);

	const [service] = hostname.split('.');
	const target =
		protocol === 'https:' ? `https:${service}:${port || 443}` : `${service}:${port || 80}`;
	const server = cluster.server.replace(/\/+$/, '');
	const buffer = await downloadArtifact(
		`${server}/api/v1/namespaces/${params.fluxNamespace}/services/${target}/proxy${pathname}`,
		connection
	);
	logger.info({ bytes: buffer.length }, 'Artifact download through the API server successful');
	return buffer;
}

async function fetchRemoteArtifact(params: {
	artifactUrl: string;
	clusterId: string | undefined;
	fluxNamespace: string;
	reqCache: ReqCache;
}): Promise<Buffer> {
	try {
		return await downloadArtifactViaApiServer(params);
	} catch (err) {
		if (!(err instanceof DownloadError) || err.status !== 403) throw err;
		logger.warn({ error: err.message }, 'Not allowed to download the source artifact');
		throw error(403, {
			message:
				'The kubeconfig of this cluster may not download the source from the source-controller. It needs the "get" permission for "services/proxy": see "Diff preview" in the Helm chart reference.',
			code: 'Forbidden'
		});
	}
}

async function fetchArtifactWithFallback(params: {
	artifactUrl: string;
	clusterId: string | undefined;
	fluxNamespace: string;
	reqCache: ReqCache;
	sourceNamespace: string;
	sourceRef: SourceRef;
}): Promise<Buffer> {
	try {
		const buffer = await downloadArtifact(params.artifactUrl);
		logger.info({ bytes: buffer.length }, 'Artifact download successful');
		return buffer;
	} catch (downloadErr) {
		logger.info({ error: (downloadErr as Error).message }, 'HTTP download failed, trying fallback');

		try {
			return await downloadArtifactViaApiServer(params);
		} catch (proxyErr) {
			const { hostname, pathname } = new URL(params.artifactUrl);
			const service = `svc/${hostname.split('.')[0]}`;
			throw new Error(
				`All fetch methods failed. ` +
					`Direct HTTP: ${(downloadErr as Error).message}. ` +
					`Kubernetes API server: ${(proxyErr as Error).message}. ` +
					`The second way needs a permission for services/proxy that the Helm chart does not grant, so look at the first error.` +
					`\n\nTroubleshooting:\n` +
					`1. Check source-controller is running: kubectl get pod -n ${params.fluxNamespace} -l app=source-controller\n` +
					`2. Check that network policies let Gyre reach ${service} in ${params.fluxNamespace}\n` +
					`3. Verify artifact exists: kubectl get gitrepo -n ${params.sourceNamespace} ${params.sourceRef.name} -o jsonpath='{.status.artifact.url}'\n` +
					`4. Test artifact URL manually: kubectl port-forward -n ${params.fluxNamespace} ${service} 9090:80 && curl http://localhost:9090${pathname}`
			);
		}
	}
}

export function validateGzipArtifact(buffer: Buffer): void {
	if (buffer.length < 2) {
		throw new Error(`Downloaded content too small (${buffer.length} bytes)`);
	}

	if (buffer[0] !== 0x1f || buffer[1] !== 0x8b) {
		const text = buffer.toString('utf-8', 0, Math.min(500, buffer.length));
		throw new Error(
			`Downloaded content is not a gzip archive (magic bytes: 0x${buffer[0]?.toString(16)} 0x${buffer[1]?.toString(16)}). ` +
				`Content preview: ${text}`
		);
	}
}

async function validateTarArchive(artifactPath: string): Promise<void> {
	const { stdout } = await execFileAsync('tar', ['-tvzf', artifactPath], {
		timeout: 5000,
		maxBuffer: 50 * 1024 * 1024
	}).catch((tarCheckErr: Error) => {
		throw new Error(`Downloaded file is not a valid tar.gz archive: ${tarCheckErr.message}`);
	});

	// GNU tar and BusyBox start each line with the mode, and show where a link points to.
	const isPlainEntry = (line: string) => /^[-d]/.test(line) && !/ (?:->|link to) /.test(line);
	if (!stdout.split('\n').filter(Boolean).every(isPlainEntry)) {
		throw error(400, {
			message: 'The source contains links or special files, so Gyre cannot preview it.',
			code: 'BadRequest'
		});
	}
	logger.info('✓ Tarball validation passed');
}

async function extractArtifact(tempDir: string, buffer: Buffer): Promise<void> {
	validateGzipArtifact(buffer);

	const artifactPath = join(tempDir, 'artifact.tar.gz');
	await writeFile(artifactPath, buffer);

	await validateTarArchive(artifactPath);

	await execFileAsync('tar', ['-C', tempDir, '-xzf', artifactPath], {
		timeout: 30000,
		maxBuffer: 50 * 1024 * 1024
	});
	logger.info('✓ Source artifact extracted successfully');
}

let lastBuild: Promise<void> = Promise.resolve();

/** One source and its build at a time: each can need a large part of the memory of the pod. */
function queueBuild<T>(build: () => Promise<T>): Promise<T> {
	const result = lastBuild.then(build);
	const ignore = () => {};
	lastBuild = result.then(ignore, ignore);
	return result;
}

function assertNotCancelled(signal: AbortSignal | undefined): void {
	if (signal?.aborted) throw error(499, { message: 'The request was cancelled' });
}

/**
 * Keeps the memory of a build well below that of the pod. 384 MiB are enough for 10 MB of resources,
 * the most that Gyre reads. `ulimit -v` would also count what Go only reserves.
 */
const LIMITED_KUSTOMIZE = 'ulimit -d 393216 && exec kustomize build "$1"';

async function buildKustomization(
	tempDir: string,
	spec: Record<string, unknown>,
	variables: BuildVariables,
	signal?: AbortSignal
): Promise<BuiltResource[]> {
	const kustomizePath = resolveKustomizationPath(tempDir, spec.path);
	await writeFluxKustomization(kustomizePath, spec);
	await prepareLocalBuild(tempDir, kustomizePath);
	logger.info({ path: kustomizePath }, 'Running kustomize build');
	const { stdout } = await execFileAsync('sh', ['-c', LIMITED_KUSTOMIZE, 'sh', kustomizePath], {
		// A build needs no network and none of Gyre's settings: these proxies lead nowhere.
		env: {
			PATH: process.env.PATH,
			HTTP_PROXY: 'http://127.0.0.1:9',
			HTTPS_PROXY: 'http://127.0.0.1:9'
		},
		signal,
		timeout: 30000,
		maxBuffer: 10 * 1024 * 1024
	}).catch((err: ExecFileException) => {
		assertNotCancelled(signal);
		// The original error repeats everything that kustomize wrote.
		const reason = err.signal ?? err.code;
		throw new Error(`kustomize build failed (${reason}): ${err.stderr?.slice(0, 2000)}`);
	});
	logger.info({ bytes: stdout.length }, 'Kustomize build completed');
	return applyPostBuild(stdout, spec, variables);
}

interface KubernetesClients {
	/** For the core group, which the other client can't reach. */
	core: k8s.KubernetesObjectApi;
	/** For every other group. It sends and returns objects exactly as they are. */
	grouped: k8s.CustomObjectsApi;
	/** What the cluster knows about a group, looked up once for each group version. */
	discover: (group: string, version: string) => Promise<k8s.V1APIResourceList>;
	assertReadable: (object: ObjectIdentity) => Promise<void>;
}

interface ObjectIdentity {
	group: string;
	kind: string;
	/** Empty for a cluster-scoped object. */
	namespace: string;
	name: string;
}

/** Gyre leaves this resource out on purpose, and the message says why. */
class NotComparedError extends Error {}

/**
 * Live content is for objects that Flux applied for this Kustomization, which everyone who can see
 * the Kustomization may see, and for objects the user may read.
 */
function createReadCheck(
	kustomization: FluxResource,
	canRead: CanReadObject
): KubernetesClients['assertReadable'] {
	const toKey = ({ group, kind, namespace, name }: ObjectIdentity) =>
		JSON.stringify([group, kind, namespace, name]);
	const applied = new Set((readInventory(kustomization) ?? []).map(toKey));
	const decisions = new Map<string, Promise<boolean>>();

	return async (object) => {
		if (applied.has(toKey(object))) return;
		const { kind, namespace } = object;
		const key = JSON.stringify([kind, namespace]);
		const decision = decisions.get(key) ?? canRead(kind, namespace || null);
		decisions.set(key, decision);
		if (await decision) return;
		throw new NotComparedError(
			`Flux has not applied this resource for this Kustomization yet, and you may not read ${kind} resources ${namespace ? `in namespace "${namespace}"` : 'of the whole cluster'}. Only the Git version is shown.`
		);
	};
}

const CORE_CLUSTER_KINDS = new Set(['Namespace', 'Node', 'PersistentVolume']);

function createDiscovery(api: k8s.CustomObjectsApi): KubernetesClients['discover'] {
	const lists = new Map<string, Promise<k8s.V1APIResourceList>>();
	return (group, version) => {
		const key = `${group}/${version}`;
		const list = lists.get(key) ?? api.getAPIResources({ group, version });
		lists.set(key, list);
		return list;
	};
}

async function compareDesiredResources(params: {
	desiredResources: BuiltResource[];
	/** Secrets that the Kustomization takes variables from. */
	variableSecrets: string[];
	assertReadable: KubernetesClients['assertReadable'];
	clusterId: string | undefined;
	namespace: string;
	reqCache: ReqCache;
	spec: Record<string, unknown>;
}): Promise<FluxDiffEntry[]> {
	const config = await getKubeConfig(params.clusterId, params.reqCache);
	const grouped = config.makeApiClient(k8s.CustomObjectsApi);
	const clients: KubernetesClients = {
		core: await getKubernetesObjectApi(params.clusterId, params.reqCache),
		grouped,
		discover: createDiscovery(grouped),
		assertReadable: params.assertReadable
	};

	const diffs = await Promise.all(
		params.desiredResources.map((desired) => compareDesiredResource(desired, params, clients))
	);

	return diffs.filter((diff): diff is FluxDiffEntry => diff !== null);
}

/**
 * The dry run acts as Flux, which owns the fields it applied. Any other manager would only add
 * fields, and the preview would not show what was removed in Git.
 */
const PREVIEW = { dryRun: 'All', fieldManager: 'kustomize-controller', force: true };

function getApiMessage(err: k8s.ApiException<unknown>): string {
	return getKubernetesErrorDetails(err).statusBody?.message ?? err.message;
}

/** Kubernetes 1.31 and older leave out what is missing: `configmaps "app" is forbidden:`. */
function lacksCreatePermission(err: unknown): boolean {
	if (!(err instanceof k8s.ApiException) || err.code !== 403) return false;
	const message = getApiMessage(err);
	return message.includes('cannot create resource') || message.endsWith('is forbidden:');
}

async function nullWhenMissing<T>(live: Promise<T>): Promise<T | null> {
	try {
		return await live;
	} catch (err) {
		if (err instanceof k8s.ApiException && err.code === 404) return null;
		throw err;
	}
}

function withNamespace(desired: Record<string, unknown>, namespace: string) {
	return { ...desired, metadata: { ...(desired.metadata as object), namespace } };
}

/**
 * Pair the live object with the dry run. When the resource does not exist, a dry run also needs the
 * "create" permission. Gyre does without: the Git version is all there is to show.
 */
async function pairWithPreview(
	desired: Record<string, unknown>,
	liveRequest: Promise<unknown>,
	previewRequest: Promise<unknown>
): Promise<[live: unknown, preview: unknown]> {
	const [live, preview] = await Promise.allSettled([nullWhenMissing(liveRequest), previewRequest]);
	if (live.status === 'rejected') throw live.reason;
	if (preview.status === 'fulfilled') return [live.value, preview.value];
	if (live.value === null && lacksCreatePermission(preview.reason)) return [null, desired];
	throw preview.reason;
}

async function readCoreResource(
	{ core, assertReadable }: KubernetesClients,
	{ apiVersion, kind, name, namespace }: DesiredResourceComparison,
	desired: Record<string, unknown>
): Promise<[live: unknown, preview: unknown]> {
	const isNamespaced = !CORE_CLUSTER_KINDS.has(kind);
	const header = { apiVersion, kind, metadata: { name, namespace: isNamespaced ? namespace : '' } };
	const body = isNamespaced ? withNamespace(desired, namespace) : desired;
	await assertReadable({ group: '', kind, ...header.metadata });
	return pairWithPreview(
		desired,
		core.read(header),
		core.patch(
			body as k8s.KubernetesObject,
			undefined,
			PREVIEW.dryRun,
			PREVIEW.fieldManager,
			PREVIEW.force,
			k8s.PatchStrategy.ServerSideApply
		)
	);
}

async function readGroupedResource(
	{ grouped, discover, assertReadable }: KubernetesClients,
	{ apiVersion, kind, name, namespace }: DesiredResourceComparison,
	desired: Record<string, unknown>
): Promise<[live: unknown, preview: unknown]> {
	const [group, version] = apiVersion.split('/');
	const { resources } = await nullWhenMissing(discover(group, version)).then(
		(list) => list ?? { resources: [] }
	);
	// Subresources, such as `deployments/scale`, can have a kind of their own.
	const resource = resources.find((entry) => entry.kind === kind && !entry.name.includes('/'));
	if (!resource) throw new Error(`The cluster has no kind ${kind} in ${apiVersion}`);

	await assertReadable({ group, kind, namespace: resource.namespaced ? namespace : '', name });

	const target = { group, version, plural: resource.name, name };
	const options = setHeaderOptions('Content-Type', 'application/apply-patch+yaml');
	if (!resource.namespaced) {
		return pairWithPreview(
			desired,
			grouped.getClusterCustomObject(target),
			grouped.patchClusterCustomObject({ ...target, ...PREVIEW, body: desired }, options)
		);
	}
	return pairWithPreview(
		desired,
		grouped.getNamespacedCustomObject({ ...target, namespace }),
		grouped.patchNamespacedCustomObject(
			{ ...target, ...PREVIEW, namespace, body: withNamespace(desired, namespace) },
			options
		)
	);
}

function getPreviewErrorMessage(err: unknown, { kind }: DesiredResourceComparison): string {
	if (!(err instanceof k8s.ApiException)) return err instanceof Error ? err.message : String(err);
	const message = getApiMessage(err);
	if (err.code === 403 && /cannot (?:get|patch) resource/.test(message)) {
		return `Gyre is not allowed to preview changes to ${kind} resources. Its Kubernetes identity needs the "get" and "patch" permissions for them: see "Diff preview" in the Helm chart reference. A preview never changes the cluster.`;
	}
	return message;
}

/** Only plain Kubernetes names and versions can be looked up. */
function assertPlainIdentity({ apiVersion, name, namespace }: DesiredResourceComparison): void {
	const isPlain =
		/^(?:[a-z0-9.-]+\/[a-z0-9]+|v1)$/.test(apiVersion) &&
		K8S_NAME_REGEX.test(namespace) &&
		!/[/%]/.test(name);
	if (!isPlain) throw new Error('The apiVersion, name or namespace of this resource is not valid.');
}

/** Without the value of a variable, a comparison would show drift that isn't there. */
function assertCertain(variables: string[], secrets: string[]): void {
	if (variables.length === 0) return;
	const names = variables.map((name) => `\${${name}}`).join(', ');
	const sources = secrets.map((name) => `"${name}"`).join(' or ');
	throw new NotComparedError(
		`This resource uses ${names}. The value can come from the Secret ${sources}, and Gyre never reads Secrets. If it comes from a ConfigMap, list that ConfigMap after the Secret in substituteFrom.`
	);
}

async function compareDesiredResource(
	{ resource: desired, uncertain }: BuiltResource,
	params: { namespace: string; spec: Record<string, unknown>; variableSecrets: string[] },
	clients: KubernetesClients
): Promise<FluxDiffEntry | null> {
	const comparison = getDesiredResourceComparison(desired, params);
	if (!comparison) return null;

	const { kind, name, namespace } = comparison;
	try {
		assertCertain(uncertain, params.variableSecrets);
		assertPlainIdentity(comparison);
		const read = comparison.apiVersion.includes('/') ? readGroupedResource : readCoreResource;
		const [live, preview] = await read(clients, comparison, desired);
		return {
			kind,
			name,
			namespace,
			desired: yaml.dump(cleanDiffObject(preview)),
			live: live ? yaml.dump(cleanDiffObject(live)) : null
		};
	} catch (err) {
		const notCompared = err instanceof NotComparedError;
		if (!notCompared) {
			logger.error(err, 'Error diffing resource', { kind, name });
		}
		return {
			kind,
			name,
			namespace,
			desired: yaml.dump(desired),
			live: null,
			error: getPreviewErrorMessage(err, comparison),
			...(notCompared && { notCompared })
		};
	}
}

const isSecret = ({ apiVersion, kind }: Record<string, unknown>) =>
	apiVersion === 'v1' && kind === 'Secret';

/** Did Flux accept and apply the Kustomization as it is now? */
function isApplied({ metadata, status }: FluxResource): boolean {
	const ready = status?.conditions?.find(({ type }) => type === 'Ready');
	const generation = ready?.observedGeneration ?? status?.observedGeneration;
	return ready?.status === 'True' && generation !== undefined && generation === metadata.generation;
}

/**
 * A source in another namespace needs read access there. The version that Flux applied for this
 * Kustomization is the exception: everyone who can see the Kustomization sees its content anyway.
 */
async function readSource(
	kustomization: FluxResource,
	{ kind, name }: SourceRef,
	sourceNamespace: string,
	canRead: CanReadObject,
	getSource: () => Promise<FluxResource>
): Promise<FluxResource> {
	validateK8sName(name);
	validateK8sNamespace(sourceNamespace);
	const isReadable =
		sourceNamespace === kustomization.metadata.namespace || (await canRead(kind, sourceNamespace));
	if (isReadable) return getSource();

	const appliedRevision = kustomization.status?.lastAppliedRevision;
	if (appliedRevision && isApplied(kustomization)) {
		const source = await getSource();
		if (source.status?.artifact?.revision === appliedRevision) return source;
	}
	throw error(403, {
		message: `This Kustomization uses ${kind} "${name}" from namespace "${sourceNamespace}". Flux has not applied its current version, and you may not read that namespace.`,
		code: 'Forbidden'
	});
}

/** ConfigMaps in `substituteFrom` are always in the namespace of the Kustomization. */
function createConfigMapReader(
	namespace: string,
	canRead: CanReadObject,
	clusterId: string | undefined,
	reqCache: ReqCache
) {
	return async (name: string): Promise<Record<string, string> | null> => {
		validateK8sName(name);
		if (!(await canRead('ConfigMap', namespace))) {
			throw error(403, {
				message: `This Kustomization takes variables from ConfigMaps, and you may not read those in namespace "${namespace}".`,
				code: 'Forbidden'
			});
		}
		const api = await getKubernetesObjectApi(clusterId, reqCache);
		const header = { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name, namespace } };
		try {
			const configMap = await nullWhenMissing<k8s.V1ConfigMap>(api.read(header));
			return configMap && (configMap.data ?? {});
		} catch (err) {
			if (!(err instanceof k8s.ApiException) || err.code !== 403) throw err;
			throw error(403, {
				message: `Gyre is not allowed to read the ConfigMap "${name}", which this Kustomization takes variables from.`,
				code: 'Forbidden'
			});
		}
	};
}

export async function runFluxResourceDiff({
	canRead,
	clusterId,
	fluxNamespace,
	name,
	namespace,
	reqCache = new Map(),
	resourceType,
	signal
}: RunFluxResourceDiffParams): Promise<FluxResourceDiffResult> {
	const kustomization = (await getFluxResource(
		resourceType,
		namespace,
		name,
		clusterId,
		reqCache
	)) as FluxResource;
	const sourceRef = assertKustomizationSourceRef(kustomization);
	const spec = kustomization.spec ?? {};
	if (spec.kubeConfig) {
		throw error(400, {
			message:
				'This Kustomization deploys to another cluster (spec.kubeConfig). Gyre would compare it with the wrong one, so it cannot preview it.',
			code: 'BadRequest'
		});
	}
	const currentRevision = kustomization.status?.lastAppliedRevision;
	const sourceNamespace = sourceRef.namespace || namespace;
	const source = await readSource(
		kustomization,
		sourceRef,
		sourceNamespace,
		canRead,
		async () =>
			(await getFluxResource(
				sourceRef.kind as FluxResourceType,
				sourceNamespace,
				sourceRef.name,
				clusterId,
				reqCache
			)) as FluxResource
	);
	const trustedArtifactUrl = assertReadySourceArtifact(source, sourceRef, fluxNamespace);
	const variables = await loadBuildVariables(
		spec,
		createConfigMapReader(namespace, canRead, clusterId, reqCache)
	);
	// For another cluster, the host name in the URL would lead to Gyre's own source-controller.
	const isOwnCluster = normalizeClusterId(clusterId) === IN_CLUSTER_ID;
	const fetchArtifact = isOwnCluster ? fetchArtifactWithFallback : fetchRemoteArtifact;
	const built = await queueBuild(async () => {
		assertNotCancelled(signal);
		const tempDir = await mkdtemp(join(tmpdir(), 'gyre-diff-'));
		try {
			logger.info({ url: trustedArtifactUrl.url }, 'Fetching artifact');
			const buffer = await fetchArtifact({
				artifactUrl: trustedArtifactUrl.url,
				clusterId,
				fluxNamespace,
				reqCache,
				sourceNamespace,
				sourceRef
			});
			await extractArtifact(tempDir, buffer);
			return await buildKustomization(tempDir, spec, variables, signal);
		} finally {
			await rm(tempDir, { recursive: true, force: true }).catch((cleanupErr) => {
				logger.warn({ error: String(cleanupErr) }, 'Failed to cleanup temp dir');
			});
		}
	});
	const desiredResources = built.filter(({ resource }) => !isSecret(resource));
	const diffs = await compareDesiredResources({
		desiredResources,
		variableSecrets: variables.secrets,
		assertReadable: createReadCheck(kustomization, canRead),
		clusterId,
		namespace,
		reqCache,
		spec
	});

	return {
		diffs,
		skippedSecrets: built.length - desiredResources.length,
		timestamp: Date.now(),
		revision: currentRevision
	};
}
