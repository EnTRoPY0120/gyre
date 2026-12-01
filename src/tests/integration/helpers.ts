import { randomBytes } from 'node:crypto';
import * as k8s from '@kubernetes/client-node';
import { parse as parseDevalue } from 'devalue';
import { parse as parseYaml } from 'yaml';
import type { ResourceTemplate } from '#lib/templates/index.js';
import { getRuntimeAdminPassword, getRuntimeApp } from '../helpers/runtime-app';

/** Set by CI (or locally) after `node scripts/integration-clusters.mjs up`. */
export const INTEGRATION_KUBECONFIG = process.env.GYRE_INTEGRATION_KUBECONFIG ?? '';
export const integrationEnabled = INTEGRATION_KUBECONFIG !== '';

export const FLUX_CONTEXT = 'kind-gyre-int-a';
export const PARTIAL_FLUX_CONTEXT = 'kind-gyre-int-b';
export const UNREACHABLE_CONTEXT = 'gyre-int-unreachable';

/** In-cluster reconcile fixtures on FLUX_CONTEXT (keep in sync with scripts/integration-clusters.mjs). */
export const FIXTURES = {
	/** Plain-HTTP OCI registry: gyre-it/manifests:v1.0.0 and gyre-it/app:{1.0.0,1.1.0}. */
	registry: 'registry.gyre-fixtures.svc.cluster.local:5000',
	helmRepositoryUrl: 'http://charts.gyre-fixtures.svc.cluster.local',
	chart: { name: 'gyre-it-chart', version: '1.0.0' },
	/** ConfigMap, Secret, Deployment and Service named `gyre-it-workload`, at gyre-it/workload:v1.0.0. */
	workload: 'gyre-it-workload',
	/** ConfigMap inside the manifests artifact. */
	kustomizedConfigMap: 'gyre-it-kustomized',
	/** The chart renders `<release name>-chart`. */
	chartConfigMap: (releaseName: string) => `${releaseName}-chart`
} as const;

export type RuntimeApp = Awaited<ReturnType<typeof getRuntimeApp>>;

/** Start the built app against the integration kubeconfig. */
export async function startIntegrationApp(): Promise<RuntimeApp> {
	process.env.KUBECONFIG = INTEGRATION_KUBECONFIG;
	delete process.env.KUBERNETES_SERVICE_HOST;
	return await getRuntimeApp();
}

export function uniqueName(prefix: string): string {
	return `${prefix}-${randomBytes(3).toString('hex')}`.toLowerCase().slice(0, 63);
}

type RequestOptions = Omit<RequestInit, 'body'> & { json?: unknown; csrf?: boolean };

// Production cookies are Secure, so Better Auth prefixes the session cookie.
const SESSION_COOKIES = ['__Secure-gyre_session', 'gyre_session'];

/** Cookie-jar client that behaves like a signed-in browser session. */
export class GyreSession {
	private readonly cookies = new Map<string, string>();

	/** adapter-node assumes https without ORIGIN; SvelteKit's form-action origin check compares against it. */
	private readonly origin: string;

	private constructor(private readonly app: RuntimeApp) {
		this.origin = app.baseUrl.replace(/^http:/, 'https:');
	}

	static async login(app: RuntimeApp, username: string, password: string): Promise<GyreSession> {
		const session = new GyreSession(app);
		const response = await session.request('/api/v1/auth/login', {
			method: 'POST',
			json: { username, password },
			csrf: false
		});
		if (response.status !== 200) {
			throw new Error(`Login as ${username} failed: ${response.status} ${await response.text()}`);
		}
		return session;
	}

	static async loginAdmin(app: RuntimeApp): Promise<GyreSession> {
		return await GyreSession.login(app, 'admin', getRuntimeAdminPassword());
	}

	static anonymous(app: RuntimeApp): GyreSession {
		return new GyreSession(app);
	}

	/** Select a cluster the same way the cluster switcher does (gyre_cluster cookie). */
	selectCluster(clusterId: string | null): void {
		if (clusterId === null) this.cookies.delete('gyre_cluster');
		else this.cookies.set('gyre_cluster', clusterId);
	}

	async request(path: string, options: RequestOptions = {}): Promise<Response> {
		const { json, csrf = true, headers: extraHeaders, ...init } = options;
		const method = (init.method ?? 'GET').toUpperCase();
		const headers = new Headers(extraHeaders);
		headers.set('Origin', this.origin);
		if (json !== undefined) headers.set('Content-Type', 'application/json');
		if (csrf && method !== 'GET' && this.isSignedIn()) {
			headers.set('X-CSRF-Token', await this.csrfToken());
		}
		if (this.cookies.size > 0) headers.set('Cookie', this.cookieHeader());

		const response = await this.app.fetch(path, {
			...init,
			method,
			headers,
			redirect: 'manual',
			body: json === undefined ? undefined : JSON.stringify(json)
		});
		this.absorbCookies(response);
		return response;
	}

	createFluxResource(plural: string, manifest: Record<string, unknown>): Promise<Response> {
		return this.request(`/api/v1/flux/${plural}`, { method: 'POST', json: manifest });
	}

	/** Submit a SvelteKit form action and decode its devalue-encoded result. */
	async formAction(
		path: string,
		fields: Record<string, string>
	): Promise<{ type: string; status: number; data: Record<string, unknown> }> {
		const form = new FormData();
		for (const [key, value] of Object.entries(fields)) form.set(key, value);
		const headers = new Headers({
			Origin: this.origin,
			Accept: 'application/json',
			'x-sveltekit-action': 'true',
			'X-CSRF-Token': await this.csrfToken(),
			Cookie: this.cookieHeader()
		});
		const response = await this.app.fetch(path, { method: 'POST', headers, body: form });
		this.absorbCookies(response);
		const result = (await response.json()) as { type: string; status: number; data?: string };
		return {
			type: result.type,
			status: result.status,
			data: (result.data ? parseDevalue(result.data) : {}) as Record<string, unknown>
		};
	}

	private isSignedIn(): boolean {
		return SESSION_COOKIES.some((name) => this.cookies.has(name));
	}

	private async csrfToken(): Promise<string> {
		if (!this.cookies.has('gyre_csrf')) {
			// Any request with a session issues the per-session CSRF cookie.
			await this.request('/api/v1/health');
		}
		const token = this.cookies.get('gyre_csrf');
		if (!token) throw new Error('Session did not receive a gyre_csrf cookie');
		return decodeURIComponent(token);
	}

	private cookieHeader(): string {
		return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
	}

	private absorbCookies(response: Response): void {
		for (const setCookie of response.headers.getSetCookie()) {
			const [pair, ...attributes] = setCookie.split(';');
			const separator = pair.indexOf('=');
			const name = pair.slice(0, separator).trim();
			const value = pair.slice(separator + 1).trim();
			const expired = attributes.some((attribute) => /^\s*max-age=0\s*$/i.test(attribute));
			if (!value || expired) this.cookies.delete(name);
			else this.cookies.set(name, value);
		}
	}
}

export async function createUser(
	admin: GyreSession,
	username: string,
	password: string,
	role: 'admin' | 'editor' | 'viewer'
): Promise<string> {
	const result = await admin.formAction('/admin/users?/create', {
		username,
		email: `${username}@example.test`,
		password,
		role
	});
	const user = result.data.user as { id?: string } | undefined;
	if (result.type !== 'success' || !user?.id) {
		throw new Error(`Creating user ${username} failed: ${JSON.stringify(result)}`);
	}
	return user.id;
}

export async function grantPolicy(
	admin: GyreSession,
	userId: string,
	policy: {
		name: string;
		role: 'editor' | 'viewer';
		action: 'read' | 'write';
		namespacePattern: string;
	}
): Promise<void> {
	const created = await admin.formAction('/admin/policies?/create', {
		name: policy.name,
		description: 'integration test policy',
		role: policy.role,
		action: policy.action,
		resourceType: '',
		namespacePattern: policy.namespacePattern
	});
	const policyId = created.data.policyId;
	if (created.type !== 'success' || typeof policyId !== 'string') {
		throw new Error(`Creating policy ${policy.name} failed: ${JSON.stringify(created)}`);
	}
	const bound = await admin.formAction('/admin/policies?/bind', {
		userId,
		policyId,
		policyName: policy.name
	});
	if (bound.type !== 'success') {
		throw new Error(`Binding policy ${policy.name} failed: ${JSON.stringify(bound)}`);
	}
}

/** "Viewer: Read All Resources", bound to every new viewer (src/lib/server/rbac-defaults.ts). */
export const VIEWER_READ_ALL_POLICY_ID = '00000000-0000-0000-0000-000000000001';

/** "Editor: Write All Resources", bound to every new editor (src/lib/server/rbac-defaults.ts). */
export const EDITOR_WRITE_ALL_POLICY_ID = '00000000-0000-0000-0000-000000000003';

export async function revokePolicy(
	admin: GyreSession,
	userId: string,
	policyId: string
): Promise<void> {
	const result = await admin.formAction('/admin/policies?/unbind', {
		userId,
		policyId,
		policyName: policyId
	});
	if (result.type !== 'success') {
		throw new Error(`Unbinding policy ${policyId} failed: ${JSON.stringify(result)}`);
	}
}

/** Wizard payload: the template's default YAML with a test name and namespace. */
export function templateManifest(
	template: ResourceTemplate,
	namespace: string,
	name: string
): Record<string, unknown> & { metadata: Record<string, unknown>; spec: Record<string, unknown> } {
	const manifest = parseYaml(template.yaml) as Record<string, unknown> & {
		metadata: Record<string, unknown>;
		spec: Record<string, unknown>;
	};
	manifest.metadata = { ...manifest.metadata, name, namespace };
	return manifest;
}

function kubeConfigFor(context: string): k8s.KubeConfig {
	const config = new k8s.KubeConfig();
	config.loadFromFile(INTEGRATION_KUBECONFIG);
	config.setCurrentContext(context);
	return config;
}

function isNotFound(error: unknown): boolean {
	return (error as { code?: number })?.code === 404;
}

export async function createNamespace(context: string, name: string): Promise<void> {
	await kubeConfigFor(context)
		.makeApiClient(k8s.CoreV1Api)
		.createNamespace({ body: { metadata: { name } } });
}

export async function deleteNamespace(context: string, name: string): Promise<void> {
	try {
		await kubeConfigFor(context).makeApiClient(k8s.CoreV1Api).deleteNamespace({ name });
	} catch (error) {
		if (!isNotFound(error)) throw error;
	}
}

export async function createSecret(
	context: string,
	namespace: string,
	name: string,
	stringData: Record<string, string>
): Promise<void> {
	await kubeConfigFor(context)
		.makeApiClient(k8s.CoreV1Api)
		.createNamespacedSecret({ namespace, body: { metadata: { name }, stringData } });
}

export async function deleteConfigMap(
	context: string,
	namespace: string,
	name: string
): Promise<void> {
	await kubeConfigFor(context)
		.makeApiClient(k8s.CoreV1Api)
		.deleteNamespacedConfigMap({ namespace, name });
}

export async function getConfigMap(
	context: string,
	namespace: string,
	name: string
): Promise<k8s.V1ConfigMap | null> {
	try {
		return await kubeConfigFor(context)
			.makeApiClient(k8s.CoreV1Api)
			.readNamespacedConfigMap({ namespace, name });
	} catch (error) {
		if (isNotFound(error)) return null;
		throw error;
	}
}

export type ClusterObject = {
	metadata: { name: string; namespace: string; generation?: number };
	spec?: Record<string, unknown>;
	status?: {
		observedGeneration?: number;
		conditions?: Array<{ type: string; status: string; reason?: string; message?: string }>;
		artifact?: { revision?: string };
		latestRef?: { name?: string; tag?: string };
	};
};

/** Read a Flux object straight from the cluster, bypassing Gyre. */
export async function getClusterObject(
	context: string,
	template: Pick<ResourceTemplate, 'group' | 'version' | 'plural'>,
	namespace: string,
	name: string
): Promise<ClusterObject | null> {
	try {
		return (await kubeConfigFor(context)
			.makeApiClient(k8s.CustomObjectsApi)
			.getNamespacedCustomObject({
				group: template.group,
				version: template.version,
				plural: template.plural,
				namespace,
				name
			})) as ClusterObject;
	} catch (error) {
		if (isNotFound(error)) return null;
		throw error;
	}
}

export async function waitFor<T>(
	description: string,
	probe: () => Promise<T | null | undefined | false>,
	{ timeoutMs = 90_000, intervalMs = 2_000 } = {}
): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	let lastError: unknown;
	while (Date.now() < deadline) {
		try {
			const value = await probe();
			if (value) return value;
		} catch (error) {
			lastError = error;
		}
		await new Promise((resolve) => setTimeout(resolve, intervalMs));
	}
	throw new Error(`Timed out waiting for ${description}`, { cause: lastError });
}

/** Create through Gyre from the wizard template, then wait for Ready=True on this generation. */
export async function createReadyFluxResource(
	session: GyreSession,
	template: ResourceTemplate,
	namespace: string,
	name: string,
	spec: Record<string, unknown>,
	{ context = FLUX_CONTEXT, timeoutMs = 180_000 } = {}
): Promise<ClusterObject> {
	const manifest = templateManifest(template, namespace, name);
	manifest.spec = spec;
	const response = await session.createFluxResource(template.plural, manifest);
	if (response.status !== 201) {
		throw new Error(
			`Creating ${template.kind} ${name} failed: ${response.status} ${await response.text()}`
		);
	}

	let last: ClusterObject | null = null;
	try {
		return await waitFor(
			`${template.kind} ${name} to become Ready`,
			async () => {
				last = await getClusterObject(context, template, namespace, name);
				const ready = last?.status?.conditions?.find((condition) => condition.type === 'Ready');
				const current = last?.status?.observedGeneration === last?.metadata.generation;
				return ready?.status === 'True' && current ? last : null;
			},
			{ timeoutMs }
		);
	} catch (error) {
		throw new Error(`${(error as Error).message}; last status: ${JSON.stringify(last?.status)}`, {
			cause: error
		});
	}
}
