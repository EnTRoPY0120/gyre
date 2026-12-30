import * as dns from 'node:dns';
import http from 'node:http';
import * as k8s from '@kubernetes/client-node';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { makeApiClientWithTimeout } from '../lib/server/kubernetes/client-factory.js';
import { OPERATION_TIMEOUTS } from '../lib/server/kubernetes/timeouts.js';
import { importFresh } from './helpers/import-fresh';

interface CapturedRequest {
	method: string;
	url: string;
	headers: http.IncomingHttpHeaders;
	body: string;
}

const desiredManifest = [
	'apiVersion: v1',
	'kind: ConfigMap',
	'metadata:',
	'  name: app-config',
	'  namespace: apps',
	'data:',
	'  desired: value',
	'  region: ${REGION}',
	''
].join('\n');

const secretManifest = 'apiVersion: v1\nkind: Secret\nmetadata:\n  name: token\n';
const clusterRoleManifest =
	'apiVersion: rbac.authorization.k8s.io/v1\nkind: ClusterRole\nmetadata:\n  name: reader\n';

const discovery: Record<string, object[]> = {
	'/api/v1': [{ name: 'configmaps', kind: 'ConfigMap', namespaced: true }],
	'/apis/rbac.authorization.k8s.io/v1': [
		{ name: 'clusterroles', kind: 'ClusterRole', namespaced: false }
	]
};

let server: http.Server;
let fixtureDir = '';
let previousPath = '';
let previousFluxSourceControllerService: string | undefined;
let previousAgent: http.Agent;
let artifact = Buffer.alloc(0);
let artifactPath: string;
let artifactUrl: string;
let requests: CapturedRequest[] = [];
/** Requests for the artifact: directly to the source-controller, or through the API server. */
let downloads: { via: 'direct' | 'api'; authorization?: string }[] = [];
let directStatus = 200;
let proxyStatus = 200;
let patchStatus = 200;
let patchMessage: string;
let spec: object;
let status: object;
let selectedContexts: string[] = [];
let api: k8s.CustomObjectsApi;
let objectApi: k8s.KubernetesObjectApi;
let liveStatus = 200;
let resourceDiff: typeof import('../lib/server/flux/use-cases/resource-diff.js');

function kubeConfig(url: string): k8s.KubeConfig {
	const config = new k8s.KubeConfig();
	config.loadFromOptions({
		clusters: [{ name: 'test', server: url, skipTLSVerify: true }],
		users: [{ name: 'test', token: 'diff-token' }],
		contexts: [{ name: 'test', user: 'test', cluster: 'test' }],
		currentContext: 'test'
	});
	return config;
}

beforeEach(async () => {
	requests = [];
	downloads = [];
	directStatus = 200;
	proxyStatus = 200;
	patchStatus = 200;
	patchMessage = 'server-side apply rejected';
	spec = {};
	artifactPath = '/gitrepository/flux-system/source/abc.tar.gz';
	status = {};
	liveStatus = 200;
	selectedContexts = [];
	fixtureDir = await mkdtemp(join(tmpdir(), 'gyre-diff-http-test-'));
	const repositoryDir = join(fixtureDir, 'repository');
	const binDir = join(fixtureDir, 'bin');
	await mkdir(repositoryDir);
	await mkdir(binDir);
	await writeFile(join(repositoryDir, 'kustomization.yaml'), 'resources:\n  - resource.yaml\n');
	await writeFile(join(repositoryDir, 'resource.yaml'), desiredManifest);
	const tarPath = join(fixtureDir, 'artifact.tar.gz');
	execFileSync('tar', ['-czf', tarPath, '-C', repositoryDir, '.']);
	artifact = await readFile(tarPath);
	const kustomizeScript = join(binDir, 'kustomize');
	const builtPath = join(fixtureDir, 'built.yaml');
	await writeFile(kustomizeScript, `#!/bin/sh\ncat ${builtPath}\n`);
	await writeFile(builtPath, [desiredManifest, secretManifest, clusterRoleManifest].join('---\n'));
	await chmod(kustomizeScript, 0o755);
	previousPath = process.env.PATH ?? '';
	process.env.PATH = `${binDir}${delimiter}${previousPath}`;
	previousFluxSourceControllerService = process.env.FLUX_SOURCE_CONTROLLER_SERVICE;
	process.env.FLUX_SOURCE_CONTROLLER_SERVICE = 'source-controller';
	const serviceHost = 'source-controller.flux-system.svc';
	previousAgent = http.globalAgent;
	const localAgent = new http.Agent({
		keepAlive: false,
		lookup(hostname, options, callback) {
			if (hostname === serviceHost) {
				if (typeof options === 'function') options(null, '127.0.0.1', 4);
				else if (options.all) callback(null, [{ address: '127.0.0.1', family: 4 }]);
				else callback(null, '127.0.0.1', 4);
				return;
			}
			if (typeof options === 'function') dns.lookup(hostname, options);
			else dns.lookup(hostname, options, callback);
		}
	});
	http.globalAgent = localAgent;
	server = http.createServer((request, response) => {
		const apiPath = `/api/v1/namespaces/flux-system/services/source-controller:${request.socket.localPort}/proxy`;
		const via = request.headers.host?.startsWith(serviceHost) ? 'direct' : 'api';
		if (request.url === (via === 'direct' ? artifactPath : apiPath + artifactPath)) {
			downloads.push({ via, authorization: request.headers.authorization });
			const status = via === 'direct' ? directStatus : proxyStatus;
			response.writeHead(status, { 'Content-Type': 'application/gzip', Location: artifactUrl });
			response.end(status === 200 ? artifact : 'no artifact');
			return;
		}
		const chunks: Buffer[] = [];
		request.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
		request.on('end', () => {
			requests.push({
				method: request.method ?? '',
				url: request.url ?? '',
				headers: request.headers,
				body: Buffer.concat(chunks).toString('utf8')
			});
			const path = new URL(request.url ?? '', 'http://localhost').pathname;
			if (path in discovery) {
				response.writeHead(200, { 'Content-Type': 'application/json' });
				response.end(JSON.stringify({ kind: 'APIResourceList', resources: discovery[path] }));
				return;
			}
			const status = request.method === 'PATCH' ? patchStatus : liveStatus;
			response.writeHead(status, { 'Content-Type': 'application/json' });
			response.end(
				JSON.stringify(
					status === 200
						? {
								apiVersion: 'v1',
								kind: 'ConfigMap',
								metadata: { name: 'app-config', namespace: 'apps' },
								data: { live: 'state' }
							}
						: {
								kind: 'Status',
								status: 'Failure',
								message: patchMessage,
								code: status
							}
				)
			);
		});
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const address = server.address();
	if (!address || typeof address === 'string') throw new Error('HTTP server did not bind');
	const serverUrl = `http://127.0.0.1:${address.port}`;
	api = await makeApiClientWithTimeout(
		kubeConfig(serverUrl),
		k8s.CustomObjectsApi,
		OPERATION_TIMEOUTS.list
	);
	objectApi = await makeApiClientWithTimeout(
		kubeConfig(serverUrl),
		k8s.KubernetesObjectApi,
		OPERATION_TIMEOUTS.list
	);
	artifactUrl = `http://${serviceHost}:${address.port}${artifactPath}`;
	vi.doMock('../lib/server/kubernetes/client.js', () => ({
		getFluxResource: async (type: string, namespace: string) =>
			type === 'Kustomization'
				? {
						apiVersion: 'kustomize.toolkit.fluxcd.io/v1',
						kind: 'Kustomization',
						metadata: { name: 'app', namespace: 'flux-system', generation: 2 },
						spec: { sourceRef: { kind: 'GitRepository', name: 'source' }, path: './', ...spec },
						status: { lastAppliedRevision: 'main@sha1:abc', ...status }
					}
				: {
						apiVersion: 'source.toolkit.fluxcd.io/v1',
						kind: type,
						metadata: { name: 'source', namespace },
						status: {
							conditions: [{ type: 'Ready', status: 'True' }],
							artifact: {
								url: artifactUrl,
								revision: 'main@sha1:abc',
								path: 'gitrepository/flux-system/source/abc.tar.gz'
							}
						}
					},
		getKubeConfig: async (context?: string) => {
			selectedContexts.push(context ?? '');
			return Object.assign(kubeConfig(serverUrl), { makeApiClient: () => api });
		},
		getKubernetesObjectApi: async () => objectApi
	}));
	resourceDiff = await importFresh<typeof resourceDiff>(
		'../lib/server/flux/use-cases/resource-diff.ts'
	);
});

afterEach(async () => {
	vi.resetModules();
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	process.env.PATH = previousPath;
	if (previousFluxSourceControllerService === undefined) {
		delete process.env.FLUX_SOURCE_CONTROLLER_SERVICE;
	} else {
		process.env.FLUX_SOURCE_CONTROLLER_SERVICE = previousFluxSourceControllerService;
	}
	http.globalAgent.destroy();
	http.globalAgent = previousAgent;
	await new Promise<void>((resolve, reject) =>
		server.close((error) => (error ? reject(error) : resolve()))
	);
	await rm(fixtureDir, { recursive: true, force: true });
});

describe('runFluxResourceDiff SDK dry-run requests', () => {
	const canRead = vi.fn<(kind: string, namespace: string | null) => Promise<boolean>>();
	beforeEach(() => canRead.mockReset().mockResolvedValue(true));

	async function runDiff(clusterId = 'cluster-diff') {
		return resourceDiff.runFluxResourceDiff({
			canRead,
			clusterId,
			fluxNamespace: 'flux-system',
			name: 'app',
			namespace: 'flux-system',
			resourceType: 'Kustomization'
		});
	}

	function usePath(path: string) {
		artifactUrl = artifactUrl.replace(artifactPath, path);
		artifactPath = path;
	}

	test('previews core and cluster-scoped resources, and only counts Secrets', async () => {
		const result = await runDiff();
		const previews = requests.filter(({ method }) => method === 'PATCH');

		expect(new Set(selectedContexts)).toEqual(new Set(['cluster-diff']));
		expect(result.skippedSecrets).toBe(1);
		expect(result.diffs.map(({ kind, error }) => [kind, error])).toEqual([
			['ConfigMap', undefined],
			['ClusterRole', undefined]
		]);
		expect(previews.map(({ url }) => new URL(url, 'http://localhost').pathname)).toEqual(
			expect.arrayContaining([
				'/api/v1/namespaces/apps/configmaps/app-config',
				'/apis/rbac.authorization.k8s.io/v1/clusterroles/reader'
			])
		);
		for (const { url, headers } of previews) {
			expect(headers.authorization).toBe('Bearer diff-token');
			expect(headers['content-type']).toContain('application/apply-patch+yaml');
			expect(url).toContain('dryRun=All');
			expect(url).toContain('fieldManager=kustomize-controller');
			expect(url).toContain('force=true');
		}
		expect(requests.some(({ url }) => url.includes('secrets'))).toBe(false);
		expect(result.diffs[0].desired).toContain('live: state');
	});

	test('unpacks and builds one source after the other, also after a build that failed', async () => {
		vi.stubEnv('TMPDIR', fixtureDir);
		await writeFile(
			join(fixtureDir, 'bin', 'kustomize'),
			`#!/bin/sh\nsleep 0.1\nset -- ${fixtureDir}/gyre-diff-*\n[ $# = 1 ]\n`
		);
		const other = join(fixtureDir, 'gyre-diff-other');
		await mkdir(other);
		await expect(runDiff()).rejects.toThrow('kustomize build failed (1)');
		await rm(other, { recursive: true });

		const results = await Promise.all([runDiff(), runDiff()]);
		expect(results.map(({ diffs }) => diffs)).toEqual([[], []]);
	});

	test('downloads the source of another cluster only through its API server', async () => {
		expect((await runDiff()).diffs).toHaveLength(2);
		expect(downloads).toEqual([{ via: 'api', authorization: 'Bearer diff-token' }]);

		proxyStatus = 302;
		await expect(runDiff()).rejects.toThrow('HTTP 302');
		proxyStatus = 403;
		await expect(runDiff()).rejects.toMatchObject({
			status: 403,
			body: { message: expect.stringContaining('services/proxy') }
		});
		expect(downloads.map(({ via }) => via)).toEqual(['api', 'api', 'api']);
	});

	test.each(['cluster-diff', 'in-cluster'])(
		'only downloads the artifact of the source itself (%s)',
		async (clusterId) => {
			for (const path of [
				'/gitrepository/flux-system/other/abc.tar.gz',
				'/gitrepository/team-b/source/abc.tar.gz',
				'/bucket/flux-system/source/abc.tar.gz',
				'/gitrepository/flux-system/source/a%2Fabc.tar.gz'
			]) {
				usePath(path);
				await expect(runDiff(clusterId)).rejects.toMatchObject({ status: 400 });
			}
			expect(downloads).toEqual([]);

			// Flux names OCI artifacts after their digest, with the algorithm.
			spec = { sourceRef: { kind: 'OCIRepository', name: 'source' } };
			usePath('/ocirepository/flux-system/source/sha256:abc.tar.gz');
			expect((await runDiff(clusterId)).diffs).toHaveLength(2);
		}
	);

	test('uses the API server of its own cluster only when the direct download fails', async () => {
		expect((await runDiff('in-cluster')).diffs).toHaveLength(2);
		expect(downloads).toEqual([{ via: 'direct', authorization: undefined }]);

		directStatus = 500;
		expect((await runDiff('in-cluster')).diffs).toHaveLength(2);
		expect(downloads.map(({ via }) => via)).toEqual(['direct', 'direct', 'api']);

		proxyStatus = 403;
		await expect(runDiff('in-cluster')).rejects.toThrow(/Direct HTTP: HTTP 500.*services\/proxy/);
	});

	test('tells a missing resource from one that cannot be read or previewed', async () => {
		liveStatus = 404;
		const missing = await runDiff();
		expect(missing.diffs[0]).toMatchObject({ live: null });
		expect(missing.diffs[0].error).toBeUndefined();

		patchStatus = 403;
		patchMessage = 'configmaps "app-config" is forbidden: User "gyre" cannot patch resource';
		expect((await runDiff()).diffs[0].error).toContain('needs the "get" and "patch" permissions');

		patchMessage = 'admission webhook "policy" denied the request: no owner label';
		expect((await runDiff()).diffs[0].error).toBe(patchMessage);

		// Only a missing resource needs "create". Kubernetes 1.31 and older do not name it.
		for (const reason of [' User "gyre" cannot create resource "configmaps"', ' ']) {
			patchMessage = `configmaps "app-config" is forbidden:${reason}`;
			const [created] = (await runDiff()).diffs;
			expect(created).toMatchObject({ live: null });
			expect(created.error).toBeUndefined();
			expect(created.desired).toContain('name: app-config');
		}

		patchStatus = 422;
		patchMessage = 'server-side apply rejected';
		const rejected = await runDiff();
		expect(rejected.diffs[0].error).toContain('server-side apply rejected');
		expect(rejected.diffs[0].desired).toContain('name: app-config');
	});

	test('shows live content only for applied objects and those the user may read', async () => {
		canRead.mockResolvedValue(false);
		const hidden = await runDiff();
		expect(
			hidden.diffs.map(({ live, error }) => [live, error?.includes('you may not read')])
		).toEqual([
			[null, true],
			[null, true]
		]);
		expect(hidden.diffs[0].desired).toContain('desired: value');
		expect(canRead.mock.calls).toEqual([
			['ConfigMap', 'apps'],
			['ClusterRole', null]
		]);
		expect(requests.some(({ url }) => /app-config|reader/.test(url))).toBe(false);

		status = { inventory: { entries: [{ id: 'apps_app-config__ConfigMap', v: 'v1' }] } };
		const [applied, notApplied] = (await runDiff()).diffs;
		expect(applied.live).toContain('live: state');
		expect(notApplied.live).toBeNull();
	});

	test('reads ConfigMaps for variables, but never Secrets or what depends on them', async () => {
		spec = {
			postBuild: {
				substituteFrom: [
					{ kind: 'Secret', name: 'secret-vars' },
					{ kind: 'ConfigMap', name: 'vars' }
				]
			}
		};
		const [configMap, clusterRole] = (await runDiff()).diffs;
		expect(configMap).toMatchObject({
			live: null,
			error: expect.stringContaining('${REGION}'),
			notCompared: true
		});
		expect(clusterRole.error).toBeUndefined();
		const paths = requests.map(({ url }) => url);
		expect(paths).toContain('/api/v1/namespaces/flux-system/configmaps/vars');
		expect(paths.some((path) => /app-config|secret/.test(path))).toBe(false);

		canRead.mockImplementation(async (kind) => kind !== 'ConfigMap');
		await expect(runDiff()).rejects.toMatchObject({ status: 403 });
	});

	test('needs read access to a source in another namespace until Flux applied it', async () => {
		canRead.mockImplementation(async (_kind, namespace) => namespace !== 'team-b');
		spec = { sourceRef: { kind: 'GitRepository', name: 'source', namespace: 'team-b' } };
		usePath('/gitrepository/team-b/source/abc.tar.gz');
		const ready = { type: 'Ready', status: 'True', observedGeneration: 1 };
		status = { conditions: [ready] };
		await expect(runDiff()).rejects.toMatchObject({ status: 403 });
		expect(canRead).toHaveBeenCalledWith('GitRepository', 'team-b');

		status = { conditions: [{ ...ready, observedGeneration: 2 }] };
		await expect(runDiff()).resolves.toMatchObject({ skippedSecrets: 1 });

		status = { ...status, lastAppliedRevision: 'main@sha1:older' };
		await expect(runDiff()).rejects.toMatchObject({ status: 403 });

		spec = { sourceRef: { kind: 'GitRepository', name: 'source', namespace: 'team-b/x-dev' } };
		await expect(runDiff()).rejects.toMatchObject({ status: 400 });
	});

	test('refuses other target clusters and links in the source', async () => {
		spec = { kubeConfig: { secretRef: { name: 'remote' } } };
		await expect(runDiff()).rejects.toMatchObject({ status: 400 });

		spec = {};
		const linked = join(fixtureDir, 'linked');
		await mkdir(linked);
		await symlink('/etc/hostname', join(linked, 'kustomization.yaml'));
		artifact = execFileSync('tar', ['-czf', '-', '-C', linked, '.']);
		await expect(runDiff()).rejects.toMatchObject({
			status: 400,
			body: { message: expect.stringContaining('links') }
		});
	});
});
