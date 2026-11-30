#!/usr/bin/env node
/* oxlint-disable no-console -- CLI progress and diagnostics belong on stdout/stderr. */
// Disposable kind clusters for the resource-creation integration tests (issue #47).
//
//   node scripts/integration-clusters.mjs up   [kubeconfig-path]
//   node scripts/integration-clusters.mjs down [kubeconfig-path]
//
// Contexts written to the kubeconfig:
//   kind-gyre-int-a       full Flux install, including the image automation controllers
//   kind-gyre-int-b       only the source-controller CRDs (no controllers, no other Flux CRDs)
//   gyre-int-unreachable  points at a closed local port
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseAllDocuments } from 'yaml';

const KIND_NODE_IMAGE = 'kindest/node:v1.36.1';
const FLUX_CLUSTER = 'gyre-int-a';
const PARTIAL_CLUSTER = 'gyre-int-b';
const UNREACHABLE_CONTEXT = 'gyre-int-unreachable';
const DEFAULT_KUBECONFIG = join(tmpdir(), 'gyre-integration.kubeconfig');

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
	} finally {
		rmSync(workDir, { recursive: true, force: true });
	}

	const env = { ...process.env, KUBECONFIG: kubeconfig };
	const kubectl = (args, options = {}) => run('kubectl', args, { env, ...options });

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
