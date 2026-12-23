#!/usr/bin/env node
/* oxlint-disable no-console -- CLI progress and diagnostics belong on stdout/stderr. */
// Install charts/gyre with default values and follow the documented quick start: read the
// admin Secret, `kubectl port-forward svc/gyre 3000:80`, sign in at http://localhost:3000,
// then use the Kubernetes-backed API and an admin form action through that same origin.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const NAMESPACE = 'flux-system';
const BASE_URL = 'http://localhost:3000';
const KIND_NODE_IMAGE = 'kindest/node:v1.36.1';

function parseArgs(argv) {
	const index = argv.indexOf('--image');
	const image = index === -1 ? undefined : argv[index + 1];
	if (!image || !image.includes(':')) {
		console.error(
			'Usage: pnpm smoke:chart --image <repository:tag already in the local Docker daemon>'
		);
		process.exit(2);
	}
	const separator = image.lastIndexOf(':');
	return { image, repository: image.slice(0, separator), tag: image.slice(separator + 1) };
}

const { image, repository, tag } = parseArgs(process.argv.slice(2));
const cluster = `gyre-chart-${process.pid}`;
const workDir = mkdtempSync(join(tmpdir(), 'gyre-chart-smoke-'));
const kubeconfig = join(workDir, 'kubeconfig');
const env = { ...process.env, KUBECONFIG: kubeconfig };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function run(command, args, { input, timeout = 300_000, allowFailure = false } = {}) {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
		let stdout = '';
		let stderr = '';
		const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
		child.stdout.on('data', (chunk) => (stdout += chunk));
		child.stderr.on('data', (chunk) => (stderr += chunk));
		child.on('error', reject);
		child.on('close', (code) => {
			clearTimeout(timer);
			if (code === 0 || allowFailure) resolve({ code, stdout, stderr });
			else reject(new Error(`${command} ${args.join(' ')} exited ${code}: ${stderr || stdout}`));
		});
		child.stdin.end(input ?? '');
	});
}

const kubectl = (args, options) => run('kubectl', args, options);

function assert(condition, message) {
	if (!condition) throw new Error(message);
}

async function waitFor(check, message, timeout = 120_000) {
	const deadline = Date.now() + timeout;
	while (Date.now() < deadline) {
		if (await check().catch(() => false)) return;
		await sleep(1_000);
	}
	throw new Error(message);
}

async function createCluster() {
	console.log(`Creating Kind cluster ${cluster}.`);
	await run(
		'kind',
		[
			'create',
			'cluster',
			'--name',
			cluster,
			'--image',
			KIND_NODE_IMAGE,
			'--wait',
			'180s',
			'--kubeconfig',
			kubeconfig
		],
		{ timeout: 360_000 }
	);
	await run('kind', ['load', 'docker-image', image, '--name', cluster], { timeout: 360_000 });
	// Without Flux's own policies, whose allow-egress rule covers every pod in flux-system,
	// only Gyre's NetworkPolicy decides what the Gyre pod may reach.
	await run(
		'flux',
		[
			'install',
			'--components=source-controller,kustomize-controller,helm-controller',
			'--network-policy=false'
		],
		{ timeout: 360_000 }
	);
}

async function installChart() {
	console.log('Installing charts/gyre with default values and the tested image.');
	const { stdout } = await run(
		'helm',
		[
			'install',
			'gyre',
			'charts/gyre',
			'--namespace',
			NAMESPACE,
			'--create-namespace',
			'--set',
			`image.repository=${repository}`,
			'--set',
			`image.tag=${tag}`,
			'--set',
			'image.pullPolicy=Never',
			'--wait',
			'--timeout',
			'5m'
		],
		{ timeout: 420_000 }
	);
	assert(
		stdout.includes(`kubectl port-forward -n ${NAMESPACE} svc/gyre 3000:80`),
		`Chart NOTES do not show the documented port-forward:\n${stdout}`
	);
	assert(!stdout.includes('github.com/username'), 'Chart NOTES still contain placeholder links');
}

async function checkIngressIsDenied() {
	// Proves the CNI enforces NetworkPolicy, so the in-cluster API calls below really exercise
	// the chart's egress rules: a pod outside Gyre's allowed sources must not reach it.
	const { code, stdout, stderr } = await kubectl(
		[
			'run',
			'gyre-netpol-probe',
			'--namespace',
			'default',
			'--image=busybox:1.37',
			'--restart=Never',
			'--rm',
			'-i',
			'--command',
			'--',
			'wget',
			'-q',
			'-T',
			'5',
			'-O',
			'-',
			`http://gyre.${NAMESPACE}.svc/api/v1/health`
		],
		{ timeout: 180_000, allowFailure: true }
	);
	assert(
		code !== 0,
		`Default NetworkPolicy allowed ingress from another namespace: ${stdout}${stderr}`
	);
	assert(
		`${stdout}${stderr}`.includes('timed out'),
		`NetworkPolicy probe failed for another reason: ${stdout}${stderr}`
	);
}

/** Ask the API server what Gyre's ServiceAccount may do, cluster-wide. */
async function gyreCan(verb, resource) {
	// `can-i` exits 1 for "no"; anything other than a plain yes/no is an error, so a broken
	// check cannot pass the negative assertions below.
	const { code, stdout, stderr } = await kubectl(
		[
			'auth',
			'can-i',
			verb,
			resource,
			'--all-namespaces',
			`--as=system:serviceaccount:${NAMESPACE}:gyre`
		],
		{ allowFailure: true }
	);
	const answer = stdout.trim();
	if (code === 0 && answer === 'yes') return true;
	// An authorizer may append a reason: "no - <reason>".
	if (code === 1 && /^no\b/.test(answer)) return false;
	throw new Error(`kubectl auth can-i ${verb} ${resource} failed (${code}): ${answer}${stderr}`);
}

async function checkManagedObjectsAccess() {
	assert(await gyreCan('list', 'pods'), 'Default ClusterRole cannot list Pods');
	assert(!(await gyreCan('list', 'jobs.batch')), 'Default ClusterRole can list Jobs');
	assert(!(await gyreCan('get', 'secrets')), 'Default ClusterRole can read Secrets');

	console.log('Enabling rbac.clusterRole.managedObjects and checking the ClusterRole.');
	await run('helm', [
		'upgrade',
		'gyre',
		'charts/gyre',
		'--namespace',
		NAMESPACE,
		'--reuse-values',
		'--set',
		'rbac.clusterRole.managedObjects.enabled=true'
	]);
	await waitFor(() => gyreCan('list', 'jobs.batch'), 'managedObjects did not grant Jobs', 30_000);
	assert(
		await gyreCan('get', 'ingresses.networking.k8s.io'),
		'managedObjects did not grant Ingresses'
	);
	assert(!(await gyreCan('get', 'secrets')), 'managedObjects granted Secrets');
	assert(!(await gyreCan('delete', 'jobs.batch')), 'managedObjects granted writes');
}

async function checkDiffPreviewAccess() {
	assert(
		!(await gyreCan('patch', 'deployments.apps')),
		'Default ClusterRole can patch Deployments'
	);

	console.log('Enabling rbac.clusterRole.diffPreview and checking the ClusterRole.');
	await run('helm', [
		'upgrade',
		'gyre',
		'charts/gyre',
		'--namespace',
		NAMESPACE,
		'--reuse-values',
		'--set',
		'rbac.clusterRole.diffPreview.enabled=true'
	]);
	await waitFor(
		() => gyreCan('patch', 'deployments.apps'),
		'diffPreview did not grant patch on Deployments',
		30_000
	);
	assert(await gyreCan('patch', 'configmaps'), 'diffPreview did not grant patch on ConfigMaps');
	assert(!(await gyreCan('create', 'deployments.apps')), 'diffPreview granted create');
	assert(!(await gyreCan('patch', 'secrets')), 'diffPreview granted Secrets');
}

async function readAdminPassword() {
	const { stdout } = await kubectl([
		'get',
		'secret',
		'gyre-initial-admin-secret',
		'-n',
		NAMESPACE,
		'-o',
		'jsonpath={.data.password}'
	]);
	const password = Buffer.from(stdout.trim(), 'base64').toString('utf8');
	assert(password.length >= 16, 'Initial admin password Secret is empty');
	return password;
}

function startPortForward() {
	const child = spawn('kubectl', ['port-forward', '-n', NAMESPACE, 'svc/gyre', '3000:80'], {
		env,
		stdio: 'ignore'
	});
	return child;
}

async function useGyreLikeANewUser(password) {
	await waitFor(
		async () => (await fetch(`${BASE_URL}/login`)).status === 200,
		'Login page did not load through the port-forward'
	);
	const browser = await chromium.launch();
	try {
		const page = await browser.newPage();
		await page.goto(`${BASE_URL}/login`, { waitUntil: 'networkidle' });
		await page.locator('#username').fill('admin');
		await page.locator('#password').fill(password);
		await page.getByRole('button', { name: 'Sign In' }).click();
		await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 });
		assert(
			!page.url().includes('/change-password'),
			'In-cluster admin was asked to change a Kubernetes-managed password'
		);

		const list = await page.evaluate(async () => {
			const response = await fetch('/api/v1/flux/gitrepositories');
			return { status: response.status, body: await response.text() };
		});
		assert(
			list.status === 200,
			`Listing GitRepositories through the in-cluster API failed (HTTP ${list.status}): ${list.body.slice(0, 300)}`
		);

		// SvelteKit rejects form actions whose Origin differs from ORIGIN. A deliberately invalid
		// create must reach the action and fail validation, not the cross-site check.
		const action = await page.evaluate(async () => {
			const csrf =
				document.cookie
					.split('; ')
					.find((cookie) => cookie.startsWith('gyre_csrf='))
					?.slice('gyre_csrf='.length) ?? '';
			const form = new FormData();
			form.set('_csrf', csrf);
			form.set('username', '');
			const response = await fetch('/admin/users?/create', {
				method: 'POST',
				body: form,
				headers: { accept: 'application/json', 'x-sveltekit-action': 'true', 'x-csrf-token': csrf }
			});
			return { status: response.status, body: await response.text() };
		});
		assert(
			!action.body.includes('Cross-site'),
			`Admin form action was rejected as cross-site: ${action.body}`
		);
		const result = JSON.parse(action.body);
		assert(
			result.type === 'failure' && result.status === 400,
			`Admin form action did not run its validation (HTTP ${action.status}): ${action.body.slice(0, 300)}`
		);
	} finally {
		await browser.close();
	}
}

async function diagnostics() {
	for (const args of [
		['get', 'pods,svc,networkpolicy', '-n', NAMESPACE, '-o', 'wide'],
		['get', 'events', '-n', NAMESPACE, '--sort-by=.lastTimestamp'],
		['logs', '-n', NAMESPACE, 'deploy/gyre', '--tail=200']
	]) {
		const { stdout, stderr } = await kubectl(args, { allowFailure: true, timeout: 60_000 });
		console.error(`\n$ kubectl ${args.join(' ')}\n${stdout}${stderr}`);
	}
}

let portForward;
let exitCode = 0;
try {
	await createCluster();
	await installChart();
	await checkIngressIsDenied();
	const password = await readAdminPassword();
	portForward = startPortForward();
	await useGyreLikeANewUser(password);
	await checkManagedObjectsAccess();
	await checkDiffPreviewAccess();
	console.log(
		'Chart quick start passed: install, admin Secret, port-forward, sign-in, API, form action and opt-in RBAC.'
	);
} catch (error) {
	exitCode = 1;
	console.error(
		`Chart quick-start smoke failed: ${error instanceof Error ? error.message : String(error)}`
	);
	await diagnostics().catch(() => {});
} finally {
	portForward?.kill();
	await run('kind', ['delete', 'cluster', '--name', cluster], {
		allowFailure: true,
		timeout: 180_000
	});
	rmSync(workDir, { recursive: true, force: true });
}
process.exit(exitCode);
