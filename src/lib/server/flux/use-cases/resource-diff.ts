import { logger } from '#lib/server/logger.js';
import { error } from '@sveltejs/kit';
import {
	getFluxResource,
	getKubeConfig,
	getKubernetesObjectApi,
	type ReqCache
} from '#lib/server/kubernetes/client.js';
import { validateFluxArtifactUrl } from '#lib/server/kubernetes/flux/artifact-url-security.js';
import type { FluxResourceType } from '#lib/server/kubernetes/flux/resources.js';
import type { FluxResource } from '#lib/server/kubernetes/flux/types.js';
import * as k8s from '@kubernetes/client-node';
import { setHeaderOptions } from '@kubernetes/client-node';
import * as yaml from 'js-yaml';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
	getDesiredResourceComparison,
	type DesiredResourceComparison
} from './resource-diff-helpers.js';
import { applyPostBuild, writeFluxKustomization } from './kustomize-source.js';
import { getSourceControllerPodName } from './source-controller-pod.js';

const execFileAsync = promisify(execFile);

export interface FluxDiffEntry {
	kind: string;
	name: string;
	namespace: string;
	desired: string;
	live: string | null;
	error?: string;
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

export interface RunFluxResourceDiffParams {
	clusterId: string | undefined;
	fluxNamespace: string;
	name: string;
	namespace: string;
	reqCache?: ReqCache;
	resourceType: FluxResourceType;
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
		return validateFluxArtifactUrl(artifactUrl, fluxNamespace);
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

export function validateKustomizationArtifactPath(tempDir: string, specPath: unknown): string {
	const path = typeof specPath === 'string' && specPath ? specPath : './';
	if (path.startsWith('/') || path.includes('..')) {
		throw new Error(`Invalid path: ${path}. Path must be relative and cannot contain ".."`);
	}

	const kustomizePath = join(tempDir, path);
	if (!kustomizePath.startsWith(tempDir)) {
		throw new Error(`Path traversal detected: ${path}`);
	}

	return kustomizePath;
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

async function downloadArtifact(url: string, timeoutMs = 15000): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		const parsedUrl = new URL(url);
		const client = parsedUrl.protocol === 'https:' ? https : http;
		const chunks: Buffer[] = [];
		let totalBytes = 0;

		const request = client.get(
			url,
			{
				timeout: timeoutMs,
				headers: {
					Accept: 'application/gzip, application/x-gzip, application/x-tar',
					'User-Agent': 'gyre-drift-detector'
				}
			},
			(response) => {
				if (response.statusCode !== 200) {
					let errorBody = '';
					response.on('data', (chunk) => {
						errorBody += chunk.toString();
					});
					response.on('end', () => {
						reject(
							new Error(
								`HTTP ${response.statusCode}: ${response.statusMessage}. Body: ${errorBody.slice(0, 200)}`
							)
						);
					});
					return;
				}

				response.on('data', (chunk: Buffer) => {
					chunks.push(chunk);
					totalBytes += chunk.length;
					if (totalBytes > 100 * 1024 * 1024) {
						request.destroy();
						reject(new Error('Artifact too large (>100MB)'));
					}
				});
				response.on('end', () => resolve(Buffer.concat(chunks)));
				response.on('error', reject);
			}
		);

		request.on('error', reject);
		request.on('timeout', () => {
			request.destroy();
			reject(new Error(`Request timeout after ${timeoutMs}ms`));
		});
	});
}

function normalizeProxyResponse(response: Buffer | string): Buffer {
	return Buffer.isBuffer(response) ? response : Buffer.from(response, 'binary');
}

async function fetchArtifactViaKubernetes(params: {
	clusterId: string | undefined;
	fluxNamespace: string;
	reqCache: ReqCache;
	trustedPathname: string;
}): Promise<Buffer> {
	const config = await getKubeConfig(params.clusterId, params.reqCache);
	const coreApi = config.makeApiClient(k8s.CoreV1Api);
	const pods = await coreApi.listNamespacedPod({
		namespace: params.fluxNamespace,
		labelSelector: 'app=source-controller'
	});
	const podName = getSourceControllerPodName(pods, params.fluxNamespace);

	logger.info({ podName }, 'Using source-controller pod');
	const proxyResponse = await coreApi.connectGetNamespacedPodProxy({
		name: `${podName}:9090`,
		namespace: params.fluxNamespace,
		path: params.trustedPathname
	});

	const buffer = normalizeProxyResponse(proxyResponse);

	logger.info({ bytes: buffer.length }, 'K8s pod proxy fetch successful');
	return buffer;
}

async function fetchArtifactWithFallback(params: {
	artifactUrl: string;
	clusterId: string | undefined;
	fluxNamespace: string;
	reqCache: ReqCache;
	sourceNamespace: string;
	sourceRef: SourceRef;
	trustedPathname: string;
}): Promise<Buffer> {
	try {
		const buffer = await downloadArtifact(params.artifactUrl);
		logger.info({ bytes: buffer.length }, 'Artifact download successful');
		return buffer;
	} catch (downloadErr) {
		logger.info({ error: (downloadErr as Error).message }, 'HTTP download failed, trying fallback');

		try {
			return await fetchArtifactViaKubernetes(params);
		} catch (execErr) {
			throw new Error(
				`All fetch methods failed. ` +
					`Direct HTTP: ${(downloadErr as Error).message}. ` +
					`K8s proxy: ${(execErr as Error).message}. ` +
					`\n\nTroubleshooting:\n` +
					`1. Check source-controller is running: kubectl get pod -n ${params.fluxNamespace} -l app=source-controller\n` +
					`2. Verify artifact exists: kubectl get gitrepo -n ${params.sourceNamespace} ${params.sourceRef.name} -o jsonpath='{.status.artifact.url}'\n` +
					`3. Test artifact URL manually: kubectl port-forward -n ${params.fluxNamespace} svc/source-controller 9090:80 && curl http://localhost:9090${params.trustedPathname}`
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
	try {
		await execFileAsync('tar', ['-tzf', artifactPath], {
			timeout: 5000,
			maxBuffer: 50 * 1024 * 1024
		});
		logger.info('✓ Tarball validation passed');
	} catch (tarCheckErr) {
		throw new Error(
			`Downloaded file is not a valid tar.gz archive: ${(tarCheckErr as Error).message}`
		);
	}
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

async function buildKustomization(
	tempDir: string,
	spec: Record<string, unknown>
): Promise<Array<Record<string, unknown>>> {
	const kustomizePath = validateKustomizationArtifactPath(tempDir, spec.path);
	await writeFluxKustomization(kustomizePath, spec);
	logger.info({ path: kustomizePath }, 'Running kustomize build');
	const { stdout } = await execFileAsync('kustomize', ['build', kustomizePath], {
		timeout: 30000,
		maxBuffer: 10 * 1024 * 1024
	});
	logger.info({ bytes: stdout.length }, 'Kustomize build completed');
	return applyPostBuild(stdout, spec);
}

interface KubernetesClients {
	/** For the core group, which the other client can't reach. */
	core: k8s.KubernetesObjectApi;
	/** For every other group. It sends and returns objects exactly as they are. */
	grouped: k8s.CustomObjectsApi;
	/** What the cluster knows about a group, looked up once for each group version. */
	discover: (group: string, version: string) => Promise<k8s.V1APIResourceList>;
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
	desiredResources: Array<Record<string, unknown>>;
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
		discover: createDiscovery(grouped)
	};

	const diffs = await Promise.all(
		params.desiredResources.map((desired) => compareDesiredResource(desired, params, clients))
	);

	return diffs.filter((diff): diff is FluxDiffEntry => diff !== null);
}

const PREVIEW = { dryRun: 'All', fieldManager: 'gyre-drift-check', force: true };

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

function readCoreResource(
	{ core }: KubernetesClients,
	{ apiVersion, kind, name, namespace }: DesiredResourceComparison,
	desired: Record<string, unknown>
): Promise<[live: unknown, preview: unknown]> {
	const isNamespaced = !CORE_CLUSTER_KINDS.has(kind);
	const header = { apiVersion, kind, metadata: { name, namespace: isNamespaced ? namespace : '' } };
	const body = isNamespaced ? withNamespace(desired, namespace) : desired;
	return Promise.all([
		nullWhenMissing(core.read(header)),
		core.patch(
			body as k8s.KubernetesObject,
			undefined,
			PREVIEW.dryRun,
			PREVIEW.fieldManager,
			PREVIEW.force,
			k8s.PatchStrategy.ServerSideApply
		)
	]);
}

async function readGroupedResource(
	{ grouped, discover }: KubernetesClients,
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

	const target = { group, version, plural: resource.name, name };
	const options = setHeaderOptions('Content-Type', 'application/apply-patch+yaml');
	if (!resource.namespaced) {
		return Promise.all([
			nullWhenMissing(grouped.getClusterCustomObject(target)),
			grouped.patchClusterCustomObject({ ...target, ...PREVIEW, body: desired }, options)
		]);
	}
	return Promise.all([
		nullWhenMissing(grouped.getNamespacedCustomObject({ ...target, namespace })),
		grouped.patchNamespacedCustomObject(
			{ ...target, ...PREVIEW, namespace, body: withNamespace(desired, namespace) },
			options
		)
	]);
}

function getPreviewErrorMessage(err: unknown, { kind }: DesiredResourceComparison): string {
	if (err instanceof k8s.ApiException && err.code === 403) {
		return `Gyre is not allowed to preview changes to ${kind} resources. Its Kubernetes identity needs the "get" and "patch" permissions for them: see "Diff preview" in the Helm chart reference. A preview never changes the cluster.`;
	}
	return err instanceof Error ? err.message : String(err);
}

/** Server-side apply asks for "create", on top of "patch", only when the resource does not exist. */
function isMissingWithoutCreatePermission(err: unknown): boolean {
	return (
		err instanceof k8s.ApiException &&
		err.code === 403 &&
		err.message.includes('cannot create resource')
	);
}

async function compareDesiredResource(
	desired: Record<string, unknown>,
	params: { namespace: string; spec: Record<string, unknown> },
	clients: KubernetesClients
): Promise<FluxDiffEntry | null> {
	const comparison = getDesiredResourceComparison(desired, params);
	if (!comparison) return null;

	const { kind, name, namespace } = comparison;
	try {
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
		if (isMissingWithoutCreatePermission(err)) {
			return { kind, name, namespace, desired: yaml.dump(desired), live: null };
		}
		logger.error(err, 'Error diffing resource', { kind, name });
		return {
			kind,
			name,
			namespace,
			desired: yaml.dump(desired),
			live: null,
			error: getPreviewErrorMessage(err, comparison)
		};
	}
}

const isSecret = ({ apiVersion, kind }: Record<string, unknown>) =>
	apiVersion === 'v1' && kind === 'Secret';

export async function runFluxResourceDiff({
	clusterId,
	fluxNamespace,
	name,
	namespace,
	reqCache = new Map(),
	resourceType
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
	const currentRevision = kustomization.status?.lastAppliedRevision;
	const sourceNamespace = sourceRef.namespace || namespace;

	const source = (await getFluxResource(
		sourceRef.kind as FluxResourceType,
		sourceNamespace,
		sourceRef.name,
		clusterId,
		reqCache
	)) as FluxResource;
	const trustedArtifactUrl = assertReadySourceArtifact(source, sourceRef, fluxNamespace);
	const tempDir = await mkdtemp(join(tmpdir(), 'gyre-diff-'));

	try {
		logger.info({ url: trustedArtifactUrl.url }, 'Fetching artifact');
		const buffer = await fetchArtifactWithFallback({
			artifactUrl: trustedArtifactUrl.url,
			clusterId,
			fluxNamespace,
			reqCache,
			sourceNamespace,
			sourceRef,
			trustedPathname: trustedArtifactUrl.pathname
		});
		await extractArtifact(tempDir, buffer);
		const built = await buildKustomization(tempDir, spec);
		const desiredResources = built.filter((resource) => !isSecret(resource));
		const diffs = await compareDesiredResources({
			desiredResources,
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
	} finally {
		await rm(tempDir, { recursive: true, force: true }).catch((cleanupErr) => {
			logger.warn({ error: String(cleanupErr) }, 'Failed to cleanup temp dir');
		});
	}
}
