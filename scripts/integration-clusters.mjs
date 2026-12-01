#!/usr/bin/env node
/* oxlint-disable no-console -- CLI progress and diagnostics belong on stdout/stderr. */
// Disposable kind clusters for the resource-creation integration tests (issue #47).
//
//   node scripts/integration-clusters.mjs up   [kubeconfig-path]
//   node scripts/integration-clusters.mjs down [kubeconfig-path]
//
// Contexts written to the kubeconfig:
//   kind-gyre-int-a       full Flux install, including the image automation controllers, plus
//                         reconcile fixtures in the gyre-fixtures namespace: a plain-HTTP OCI
//                         registry (manifests artifact, app image tags) and an HTTP Helm repository
//   kind-gyre-int-b       only the source-controller CRDs (no controllers, no other Flux CRDs)
//   gyre-int-unreachable  points at a closed local port
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseAllDocuments, stringify } from 'yaml';

const KIND_NODE_IMAGE = 'kindest/node:v1.36.1';
const FLUX_CLUSTER = 'gyre-int-a';
const PARTIAL_CLUSTER = 'gyre-int-b';
const UNREACHABLE_CONTEXT = 'gyre-int-unreachable';
const DEFAULT_KUBECONFIG = join(tmpdir(), 'gyre-integration.kubeconfig');

// Keep in sync with src/tests/integration/helpers.ts.
const FIXTURE_NAMESPACE = 'gyre-fixtures';
const REGISTRY_IMAGE = 'registry:2.8.3';
const CHART_SERVER_IMAGE = 'nginx:1.27.5-alpine';
const CHART = { name: 'gyre-it-chart', version: '1.0.0' };
const APP_IMAGE_TAGS = ['1.0.0', '1.1.0'];
const CONFIGMAP_YAML = (name) =>
	`apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: ${name}\ndata:\n  source: gyre-integration\n`;
// Applied by the managed-objects test: a workload whose ReplicaSet and Pods Gyre should find.
// It reuses the chart server image, which the cluster has already pulled.
const WORKLOAD_MANIFESTS = [
	CONFIGMAP_YAML('gyre-it-workload'),
	`apiVersion: v1
kind: Secret
metadata:
  name: gyre-it-workload
stringData:
  token: not-for-gyre-to-read
`,
	// The Kustomization's targetNamespace replaces the fixture namespace.
	...fixtureWorkload('gyre-it-workload', CHART_SERVER_IMAGE, 80).map((item) => stringify(item))
];

function run(command, args, { env = process.env, input, capture = false, timeout = 600_000 } = {}) {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, {
			env,
			stdio: [input === undefined ? 'ignore' : 'pipe', capture ? 'pipe' : 'inherit', 'inherit']
		});
		const chunks = [];
		const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
		if (capture) child.stdout.on('data', (chunk) => chunks.push(chunk));
		if (input !== undefined) child.stdin.end(input);
		child.once('error', reject);
		child.once('exit', (code, signal) => {
			clearTimeout(timer);
			if (code === 0) resolve(Buffer.concat(chunks).toString('utf8'));
			else reject(new Error(`${command} ${args.join(' ')} failed (${signal ?? code})`));
		});
	});
}

/** Run `fn` with a local port forwarded to a Service in the fixture namespace. */
async function withPortForward(env, service, remotePort, fn) {
	const child = spawn(
		'kubectl',
		[
			'--context',
			`kind-${FLUX_CLUSTER}`,
			'-n',
			FIXTURE_NAMESPACE,
			'port-forward',
			`svc/${service}`,
			`:${remotePort}`
		],
		{ env, stdio: ['ignore', 'pipe', 'inherit'] }
	);
	try {
		const port = await new Promise((resolve, reject) => {
			let output = '';
			const timer = setTimeout(
				() => reject(new Error('kubectl port-forward did not start')),
				30_000
			);
			child.stdout.on('data', (chunk) => {
				output += chunk;
				const match = /Forwarding from 127\.0\.0\.1:(\d+)/.exec(output);
				if (match) {
					clearTimeout(timer);
					resolve(Number(match[1]));
				}
			});
			child.once('exit', (code) => {
				clearTimeout(timer);
				reject(new Error(`kubectl port-forward exited (${code})`));
			});
		});
		return await fn(port);
	} finally {
		child.kill();
	}
}

function fixtureWorkload(name, image, port, { container = {}, pod = {} } = {}) {
	const labels = { app: name };
	return [
		{
			apiVersion: 'apps/v1',
			kind: 'Deployment',
			metadata: { name, namespace: FIXTURE_NAMESPACE },
			spec: {
				selector: { matchLabels: labels },
				template: {
					metadata: { labels },
					spec: {
						containers: [{ name, image, ports: [{ containerPort: port }], ...container }],
						...pod
					}
				}
			}
		},
		{
			apiVersion: 'v1',
			kind: 'Service',
			metadata: { name, namespace: FIXTURE_NAMESPACE },
			spec: { selector: labels, ports: [{ port, targetPort: port }] }
		}
	];
}

/** Package the test chart and write the index.yaml the HTTP Helm repository serves. */
async function writeChartRepository(dir) {
	const chartDir = join(dir, 'src', CHART.name);
	mkdirSync(join(chartDir, 'templates'), { recursive: true });
	writeFileSync(
		join(chartDir, 'Chart.yaml'),
		stringify({ apiVersion: 'v2', name: CHART.name, version: CHART.version })
	);
	writeFileSync(
		join(chartDir, 'templates', 'configmap.yaml'),
		CONFIGMAP_YAML('{{ .Release.Name }}-chart')
	);

	const repoDir = join(dir, 'repo');
	mkdirSync(repoDir);
	const packageName = `${CHART.name}-${CHART.version}.tgz`;
	await run('tar', ['-czf', join(repoDir, packageName), '-C', join(dir, 'src'), CHART.name]);

	const created = '2026-01-01T00:00:00Z';
	const digest = createHash('sha256')
		.update(readFileSync(join(repoDir, packageName)))
		.digest('hex');
	writeFileSync(
		join(repoDir, 'index.yaml'),
		stringify({
			apiVersion: 'v1',
			entries: {
				[CHART.name]: [{ apiVersion: 'v2', ...CHART, created, digest, urls: [packageName] }]
			},
			generated: created
		})
	);
	return repoDir;
}

/** In-cluster sources so Flux objects can reconcile to Ready without network access. */
async function deployFixtures(env, workDir) {
	const kubectl = (args, options = {}) =>
		run('kubectl', ['--context', `kind-${FLUX_CLUSTER}`, ...args], { env, ...options });

	const repoDir = await writeChartRepository(join(workDir, 'chart'));
	await kubectl(['create', 'namespace', FIXTURE_NAMESPACE]);
	await kubectl([
		'-n',
		FIXTURE_NAMESPACE,
		'create',
		'configmap',
		'charts',
		`--from-file=${repoDir}`
	]);
	const items = [
		...fixtureWorkload('registry', REGISTRY_IMAGE, 5000),
		...fixtureWorkload('charts', CHART_SERVER_IMAGE, 80, {
			container: { volumeMounts: [{ name: 'repo', mountPath: '/usr/share/nginx/html' }] },
			pod: { volumes: [{ name: 'repo', configMap: { name: 'charts' } }] }
		})
	];
	await kubectl(['apply', '-f', '-'], {
		input: JSON.stringify({ apiVersion: 'v1', kind: 'List', items })
	});
	await kubectl([
		'-n',
		FIXTURE_NAMESPACE,
		'wait',
		'--for=condition=Available',
		'deployment',
		'--all',
		'--timeout=180s'
	]);

	const manifests = join(workDir, 'manifests');
	mkdirSync(manifests);
	writeFileSync(join(manifests, 'configmap.yaml'), CONFIGMAP_YAML('gyre-it-kustomized'));
	const workload = join(workDir, 'workload');
	mkdirSync(workload);
	writeFileSync(join(workload, 'workload.yaml'), WORKLOAD_MANIFESTS.join('---\n'));
	await withPortForward(env, 'registry', 5000, async (port) => {
		const push = (repository, tag, path = manifests) =>
			run('flux', [
				'push',
				'artifact',
				`oci://127.0.0.1:${port}/gyre-it/${repository}:${tag}`,
				`--path=${path}`,
				'--source=gyre-integration',
				`--revision=${tag}`,
				'--insecure-registry'
			]);
		await push('manifests', 'v1.0.0');
		await push('workload', 'v1.0.0', workload);
		for (const tag of APP_IMAGE_TAGS) await push('app', tag);
	});
}

async function configureContexts(env) {
	const kubectl = (args) => run('kubectl', args, { env });
	await kubectl(['config', 'set-cluster', UNREACHABLE_CONTEXT, '--server=https://127.0.0.1:1']);
	await kubectl(['config', 'set-credentials', UNREACHABLE_CONTEXT, '--token=unused']);
	await kubectl([
		'config',
		'set-context',
		UNREACHABLE_CONTEXT,
		`--cluster=${UNREACHABLE_CONTEXT}`,
		`--user=${UNREACHABLE_CONTEXT}`
	]);
	await kubectl(['config', 'use-context', `kind-${FLUX_CLUSTER}`]);
}

async function installFlux(env) {
	const kubectl = (args, options = {}) => run('kubectl', args, { env, ...options });

	await run(
		'flux',
		[
			'install',
			`--context=kind-${FLUX_CLUSTER}`,
			'--components-extra=image-reflector-controller,image-automation-controller',
			'--network-policy=false',
			'--timeout=5m'
		],
		{ env }
	);

	const exported = await run(
		'flux',
		['install', '--export', '--components=source-controller', '--network-policy=false'],
		{ env, capture: true }
	);
	const sourceCrds = parseAllDocuments(exported)
		.map((document) => document.toJSON())
		.filter((resource) => resource?.kind === 'CustomResourceDefinition');
	if (sourceCrds.length === 0) throw new Error('flux install --export contained no CRDs');
	await kubectl(['--context', `kind-${PARTIAL_CLUSTER}`, 'apply', '--server-side', '-f', '-'], {
		input: sourceCrds.map((crd) => JSON.stringify(crd)).join('\n---\n')
	});
	await kubectl([
		'--context',
		`kind-${PARTIAL_CLUSTER}`,
		'wait',
		'--for=condition=Established',
		'crd/gitrepositories.source.toolkit.fluxcd.io',
		'--timeout=120s'
	]);
}

async function up(kubeconfig) {
	const workDir = mkdtempSync(join(tmpdir(), 'gyre-int-'));
	try {
		const configs = [FLUX_CLUSTER, PARTIAL_CLUSTER].map((name) => join(workDir, name));
		await Promise.all(
			[FLUX_CLUSTER, PARTIAL_CLUSTER].map((name, index) =>
				run('kind', [
					'create',
					'cluster',
					'--name',
					name,
					'--image',
					KIND_NODE_IMAGE,
					'--wait',
					'180s',
					'--kubeconfig',
					configs[index]
				])
			)
		);
		const merged = await run('kubectl', ['config', 'view', '--flatten'], {
			env: { ...process.env, KUBECONFIG: configs.join(':') },
			capture: true
		});
		writeFileSync(kubeconfig, merged, { mode: 0o600 });

		const env = { ...process.env, KUBECONFIG: kubeconfig };
		// Finish editing the kubeconfig before anything reads it concurrently.
		await configureContexts(env);
		await Promise.all([installFlux(env), deployFixtures(env, workDir)]);
	} finally {
		rmSync(workDir, { recursive: true, force: true });
	}

	console.log(`Integration clusters ready. KUBECONFIG=${kubeconfig}`);
}

async function down(kubeconfig) {
	for (const name of [FLUX_CLUSTER, PARTIAL_CLUSTER]) {
		await run('kind', ['delete', 'cluster', '--name', name]).catch((error) =>
			console.error(error.message)
		);
	}
	rmSync(kubeconfig, { force: true });
}

const [command, kubeconfig = process.env.GYRE_INTEGRATION_KUBECONFIG || DEFAULT_KUBECONFIG] =
	process.argv.slice(2);
if (command === 'up') await up(kubeconfig);
else if (command === 'down') await down(kubeconfig);
else {
	console.error('Usage: node scripts/integration-clusters.mjs up|down [kubeconfig-path]');
	process.exit(2);
}
