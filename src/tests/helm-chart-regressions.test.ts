import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAll } from 'js-yaml';
import { describe, expect, test } from 'vitest';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const CHART_DIR = resolve(TEST_DIR, '../../charts/gyre');

interface EnvironmentVariable {
	name: string;
	value?: string;
	valueFrom?: {
		configMapKeyRef?: { name: string; key: string };
		secretKeyRef?: { name: string; key: string; optional?: boolean };
	};
}

interface RenderedManifest {
	kind?: string;
	metadata?: { name?: string; annotations?: Record<string, string> };
	data?: Record<string, string>;
	stringData?: Record<string, string>;
	rules?: Array<{
		apiGroups?: string[];
		resources?: string[];
		verbs?: string[];
		resourceNames?: string[];
	}>;
	spec?: {
		template?: {
			metadata?: { annotations?: Record<string, string> };
			spec?: { containers?: Array<{ env?: EnvironmentVariable[] }> };
		};
	};
}

function renderChart(overrides: string[] = []): RenderedManifest[] {
	const args = ['template', 'gyre', CHART_DIR, '--namespace', 'gyre'];
	for (const override of overrides) args.push('--set', override);

	const output = execFileSync('helm', args, { encoding: 'utf8' });
	return loadAll(output).filter((document): document is RenderedManifest => {
		return document !== null && typeof document === 'object';
	});
}

function findManifest(manifests: RenderedManifest[], kind: string, name?: string) {
	const manifest = manifests.find(
		(candidate) =>
			candidate.kind === kind && (name === undefined || candidate.metadata?.name === name)
	);
	expect(manifest, `Expected rendered ${kind}${name ? ` ${name}` : ''}`).toBeDefined();
	return manifest!;
}

function getContainerEnv(manifests: RenderedManifest[]): EnvironmentVariable[] {
	const deployment = findManifest(manifests, 'Deployment', 'gyre');
	const env = deployment.spec?.template?.spec?.containers?.[0]?.env;
	expect(env, 'Expected rendered deployment container environment').toBeDefined();
	return env!;
}

function readTemplate(relativePath: string): string {
	return readFileSync(resolve(CHART_DIR, relativePath), 'utf8');
}

function expectTemplateFailure(overrides: string[], message: string): void {
	try {
		renderChart(overrides);
	} catch (error) {
		const detail = error as Error & { stderr?: Buffer | string };
		const output = `${detail.message}\n${detail.stderr?.toString() ?? ''}`;
		expect(output).toContain(message);
		return;
	}

	throw new Error(`Expected helm template to fail with: ${message}`);
}

describe('Helm chart rendered regressions', () => {
	test('default values render core configuration, Flux read access, and generated secrets', () => {
		const manifests = renderChart();
		const configMap = findManifest(manifests, 'ConfigMap', 'gyre-config');
		const clusterRole = findManifest(manifests, 'ClusterRole', 'gyre');
		const adminSecret = findManifest(manifests, 'Secret', 'gyre-initial-admin-secret');
		const encryptionSecret = findManifest(manifests, 'Secret', 'gyre-encryption');
		const metricsSecret = findManifest(manifests, 'Secret', 'gyre-metrics');
		const env = getContainerEnv(manifests);

		expect(configMap.data).toMatchObject({
			BODY_SIZE_LIMIT: '500M',
			GYRE_POLL_INTERVAL_MS: '5000'
		});
		expect(clusterRole.rules).toContainEqual(
			expect.objectContaining({
				apiGroups: ['image.toolkit.fluxcd.io'],
				resources: expect.arrayContaining([
					'imagerepositories/status',
					'imagepolicies/status',
					'imageupdateautomations/status'
				]),
				verbs: ['get', 'list', 'watch']
			})
		);
		expect(adminSecret.stringData?.password).toBeTruthy();
		expect(adminSecret.metadata?.annotations?.['helm.sh/resource-policy']).toBeUndefined();
		expect(adminSecret.metadata?.annotations?.['helm.sh/hook']).toBeUndefined();
		expect(encryptionSecret.metadata?.annotations?.['helm.sh/resource-policy']).toBe('keep');
		expect(encryptionSecret.data).toEqual(
			expect.objectContaining({
				GYRE_ENCRYPTION_KEY: expect.any(String),
				AUTH_ENCRYPTION_KEY: expect.any(String),
				BACKUP_ENCRYPTION_KEY: expect.any(String),
				BETTER_AUTH_SECRET: expect.any(String)
			})
		);
		expect(metricsSecret.metadata?.annotations?.['helm.sh/resource-policy']).toBe('keep');
		expect(metricsSecret.data?.GYRE_METRICS_TOKEN).toBeTruthy();
		expect(
			env.find((entry) => entry.name === 'GYRE_ENCRYPTION_KEY')?.valueFrom?.secretKeyRef
		).toEqual({ name: 'gyre-encryption', key: 'GYRE_ENCRYPTION_KEY', optional: false });
		expect(
			env.find((entry) => entry.name === 'GYRE_METRICS_TOKEN')?.valueFrom?.secretKeyRef
		).toEqual({ name: 'gyre-metrics', key: 'GYRE_METRICS_TOKEN', optional: false });
	});

	test('a changed setting changes the pod template, so an upgrade restarts the pod', () => {
		const annotations = (overrides: string[]) =>
			findManifest(renderChart(overrides), 'Deployment').spec?.template?.metadata?.annotations;
		const checksum = annotations([])?.['checksum/gyre-config'];

		expect(checksum).toBeTruthy();
		expect(annotations(['podAnnotations.checksum/config=mine'])).toEqual({
			'checksum/gyre-config': checksum,
			'checksum/config': 'mine'
		});
		expect(
			annotations(['config.additionalConfig.LOG_LEVEL=debug'])?.['checksum/gyre-config']
		).not.toBe(checksum);
		expect(annotations(['config.create=false'])).toBeUndefined();
	});

	test('external secrets and custom admin secret names are wired into rendered resources', () => {
		const manifests = renderChart([
			'encryption.existingSecret=external-encryption',
			'encryption.autoGenerate=false',
			'metrics.existingSecret=external-metrics',
			'metrics.autoGenerate=false',
			'admin.secretName=custom-admin-secret'
		]);
		const role = findManifest(manifests, 'Role', 'gyre-secrets');
		const env = getContainerEnv(manifests);

		expect(env.find((entry) => entry.name === 'GYRE_ADMIN_SECRET_NAME')?.value).toBe(
			'custom-admin-secret'
		);
		expect(
			findManifest(manifests, 'Secret', 'custom-admin-secret').stringData?.password
		).toBeTruthy();
		expect(
			manifests.some(
				(manifest) =>
					manifest.kind === 'Secret' &&
					['external-encryption', 'external-metrics'].includes(manifest.metadata?.name ?? '')
			)
		).toBe(false);
		expect(role.rules?.flatMap((rule) => rule.resourceNames ?? [])).toEqual([
			'custom-admin-secret'
		]);
		expect(
			env.find((entry) => entry.name === 'GYRE_ENCRYPTION_KEY')?.valueFrom?.secretKeyRef?.name
		).toBe('external-encryption');
		expect(
			env.find((entry) => entry.name === 'GYRE_METRICS_TOKEN')?.valueFrom?.secretKeyRef?.name
		).toBe('external-metrics');
	});

	test('config.create=false omits the ConfigMap and its environment references', () => {
		const manifests = renderChart(['config.create=false', 'admin.secretName=custom-admin-secret']);
		const env = getContainerEnv(manifests);

		expect(env.find((entry) => entry.name === 'GYRE_ADMIN_SECRET_NAME')?.value).toBe(
			'custom-admin-secret'
		);
		expect(manifests.some((manifest) => manifest.kind === 'ConfigMap')).toBe(false);
		expect(env.some((entry) => entry.valueFrom?.configMapKeyRef !== undefined)).toBe(false);
	});

	test.each([
		[
			['config.additionalConfig.GYRE_ADMIN_SECRET_NAME=shadow-admin'],
			'GYRE_ADMIN_SECRET_NAME is reserved'
		],
		[
			['config.additionalConfig.BETTER_AUTH_SECRET=shadow-secret'],
			'BETTER_AUTH_SECRET is reserved'
		],
		[['config.additionalConfig.GYRE_AUTH_PROVIDER_SSO_CLIENT_SECRET=secret'], 'is reserved'],
		[['encryption.allowInline=true', 'encryption.gyreKey=invalid'], 'encryption'],
		[
			['metrics.existingSecret=', 'metrics.autoGenerate=false'],
			'metrics.existingSecret is required'
		],
		[
			[
				'auth.providers[0].name=sso',
				'auth.providers[0].type=oidc',
				'auth.providers[0].clientId=client'
			],
			'providersExistingSecret'
		],
		[
			[
				'auth.providersExistingSecret=oauth',
				'auth.providers[0].name=sso',
				'auth.providers[0].type=oidc',
				'auth.providers[0].clientId=client',
				'auth.providers[0].clientSecret=inline-secret'
			],
			'clientSecret'
		],
		[
			[
				'auth.providersExistingSecret=oauth',
				'auth.providers[0].name=enterprise-sso',
				'auth.providers[0].type=oidc',
				'auth.providers[0].clientId=client',
				'auth.providers[1].name=enterprise.sso',
				'auth.providers[1].type=oidc',
				'auth.providers[1].clientId=client'
			],
			'collides'
		]
	] as const)('rejects unsafe chart configuration %j', (overrides, message) => {
		expectTemplateFailure([...overrides], message);
	});

	test('provider credentials come from sanitized Secret keys and preserve the configured origin', () => {
		const env = getContainerEnv(
			renderChart([
				'origin=https://gyre.example.com',
				'auth.providersExistingSecret=oauth',
				'auth.providers[0].name=enterprise-sso',
				'auth.providers[0].type=oidc',
				'auth.providers[0].clientId=client'
			])
		);
		expect(env.find((entry) => entry.name === 'ORIGIN')?.value).toBe('https://gyre.example.com');
		expect(
			env.find((entry) => entry.name === 'GYRE_AUTH_PROVIDER_ENTERPRISE_SSO_CLIENT_SECRET')
				?.valueFrom?.secretKeyRef
		).toEqual({
			name: 'oauth',
			key: 'PROVIDER_ENTERPRISE_SSO_CLIENT_SECRET',
			optional: false
		});
		const providers = JSON.parse(env.find((entry) => entry.name === 'GYRE_AUTH_PROVIDERS')!.value!);
		expect(providers).toEqual([{ name: 'enterprise-sso', type: 'oidc', clientId: 'client' }]);
	});

	test('generated Secret templates look up existing Secret names before rendering replacements', () => {
		expect(readTemplate('templates/secret-admin.yaml')).toContain(
			'lookup "v1" "Secret" .Release.Namespace .Values.admin.secretName'
		);
		expect(readTemplate('templates/secret-encryption.yaml')).toContain(
			'lookup "v1" "Secret" .Release.Namespace $encryptionSecretName'
		);
		expect(readTemplate('templates/secret-metrics.yaml')).toContain(
			'lookup "v1" "Secret" .Release.Namespace $metricsSecretName'
		);
	});
});

describe('Helm chart install-path regressions', () => {
	type Container = {
		env?: EnvironmentVariable[];
		ports?: Array<{ name: string; containerPort: number }>;
		livenessProbe?: { httpGet?: { port?: string | number } };
		readinessProbe?: { httpGet?: { port?: string | number } };
	};
	type Policy = { spec?: { ingress?: unknown[]; egress?: unknown[] } };

	function getContainer(manifests: RenderedManifest[]): Container {
		const deployment = findManifest(manifests, 'Deployment', 'gyre');
		return (deployment.spec?.template?.spec?.containers?.[0] ?? {}) as Container;
	}

	test('config.additionalConfig renders as ConfigMap-backed environment variables', () => {
		const env = getContainerEnv(renderChart(['config.additionalConfig.GYRE_MAX_LOCAL_BACKUPS=10']));
		expect(env.find((entry) => entry.name === 'GYRE_MAX_LOCAL_BACKUPS')?.valueFrom).toEqual({
			configMapKeyRef: { name: 'gyre-config', key: 'GYRE_MAX_LOCAL_BACKUPS' }
		});
		expectTemplateFailure(
			['config.additionalConfig.PORT=8080'],
			'config.additionalConfig.PORT is reserved'
		);
	});

	test('without a public hostname the origin matches the documented port-forward', () => {
		const env = getContainerEnv(renderChart());
		expect(env.find((entry) => entry.name === 'ORIGIN')?.value).toBe('http://localhost:3000');
		expect(env.find((entry) => entry.name === 'BETTER_AUTH_URL')?.value).toBe(
			'http://localhost:3000'
		);
	});

	test('service.targetPort drives the container port, PORT and the probes', () => {
		const container = getContainer(renderChart(['service.targetPort=8080']));
		expect(container.ports).toEqual([
			expect.objectContaining({ name: 'http', containerPort: 8080 })
		]);
		expect(container.env?.find((entry) => entry.name === 'PORT')?.value).toBe('8080');
		expect(container.livenessProbe?.httpGet?.port).toBe('http');
		expect(container.readinessProbe?.httpGet?.port).toBe('http');
	});

	test('service annotations and the authenticated ServiceMonitor render', () => {
		const manifests = renderChart([
			'service.annotations.example\\.com/lb=internal',
			'metrics.serviceMonitor.enabled=true'
		]);
		expect(findManifest(manifests, 'Service', 'gyre').metadata?.annotations).toEqual({
			'example.com/lb': 'internal'
		});
		const monitor = findManifest(manifests, 'ServiceMonitor', 'gyre') as {
			spec?: { endpoints?: Array<Record<string, unknown>> };
		};
		expect(monitor.spec?.endpoints?.[0]?.authorization).toEqual({
			type: 'Bearer',
			credentials: { name: 'gyre-metrics', key: 'GYRE_METRICS_TOKEN' }
		});
	});

	test('NetworkPolicy allows namespace-only ingress and Flux source-controller egress', () => {
		const defaults = findManifest(renderChart(), 'NetworkPolicy', 'gyre') as Policy;
		expect(defaults.spec?.ingress ?? []).toEqual([]);
		expect(defaults.spec?.egress).toContainEqual({
			to: [
				{
					namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'flux-system' } },
					podSelector: { matchLabels: { app: 'source-controller' } }
				}
			],
			ports: [{ protocol: 'TCP', port: 9090 }]
		});

		const namespaceOnly = findManifest(
			renderChart(['networkPolicy.ingress.namespaceSelector.matchLabels.team=ingress']),
			'NetworkPolicy',
			'gyre'
		) as Policy;
		expect(namespaceOnly.spec?.ingress).toEqual([
			{
				from: [{ namespaceSelector: { matchLabels: { team: 'ingress' } } }],
				ports: [{ protocol: 'TCP', port: 3000 }]
			}
		]);
	});

	test('inline encryption values are validated before they seed a generated Secret', () => {
		expectTemplateFailure(
			['encryption.gyreKey=not-hex'],
			'encryption.gyreKey must be 64 hexadecimal characters'
		);
		expectTemplateFailure(
			['encryption.betterAuthSecret=too-short'],
			'encryption.betterAuthSecret must be at least 32 characters'
		);
	});
});

describe('Helm chart managed-objects read access', () => {
	const MANAGED_KINDS = ['jobs', 'ingresses', 'customresourcedefinitions', 'serviceaccounts'];
	const extra = 'rbac.clusterRole.managedObjects.extraResources[0]';

	function clusterRoleRules(overrides: string[] = []) {
		return findManifest(renderChart(overrides), 'ClusterRole', 'gyre').rules ?? [];
	}

	function grantedResources(rules: NonNullable<RenderedManifest['rules']>): string[] {
		return rules.flatMap((rule) => rule.resources ?? []);
	}

	test('is off by default', () => {
		const resources = grantedResources(clusterRoleRules());
		for (const kind of MANAGED_KINDS) expect(resources).not.toContain(kind);
		// Always readable, so the endpoint can expand workloads without the opt-in.
		expect(resources).toEqual(
			expect.arrayContaining(['pods', 'services', 'configmaps', 'deployments', 'replicasets'])
		);
	});

	test('enabled adds read-only rules for the managed kinds and never Secrets', () => {
		const defaults = clusterRoleRules();
		const rules = clusterRoleRules(['rbac.clusterRole.managedObjects.enabled=true']);
		expect(grantedResources(rules)).toEqual(expect.arrayContaining(MANAGED_KINDS));

		const added = rules.slice(defaults.length);
		expect(added.length).toBeGreaterThan(0);
		for (const rule of added) expect(rule.verbs).toEqual(['get', 'list', 'watch']);
		for (const rule of rules) {
			expect(rule.resources).not.toContain('secrets');
			expect(rule.resources).not.toContain('*');
			expect(rule.apiGroups).not.toContain('*');
		}
	});

	test('enabled with readOnly=false still grants the managed kinds read-only', () => {
		const rules = clusterRoleRules([
			'rbac.clusterRole.managedObjects.enabled=true',
			'rbac.clusterRole.readOnly=false'
		]);
		const jobs = rules.find((rule) => rule.resources?.includes('jobs'));
		expect(jobs?.verbs).toEqual(['get', 'list', 'watch']);
	});

	test('extraResources add read-only rules, and fail the render without enabled', () => {
		const extraValues = [
			`${extra}.apiGroups[0]=cert-manager.io`,
			`${extra}.resources[0]=certificates`,
			`${extra}.resources[1]=issuers`
		];
		const schemaError = "values don't meet the specifications of the schema";
		expectTemplateFailure(extraValues, schemaError);
		// The schema enforces it even when the ClusterRole template is not rendered.
		expectTemplateFailure(['rbac.clusterRole.create=false', ...extraValues], schemaError);
		expectTemplateFailure(['rbac.create=false', ...extraValues], schemaError);
		expect(
			clusterRoleRules(['rbac.clusterRole.managedObjects.enabled=true', ...extraValues])
		).toContainEqual({
			apiGroups: ['cert-manager.io'],
			resources: ['certificates', 'issuers'],
			verbs: ['get', 'list', 'watch']
		});
	});

	test('the schema rejects Secrets, wildcards, sub-resources and unknown keys', () => {
		const schemaError = "values don't meet the specifications of the schema";
		expectTemplateFailure([`${extra}.apiGroups[0]=`, `${extra}.resources[0]=secrets`], schemaError);
		expectTemplateFailure([`${extra}.apiGroups[0]=`, `${extra}.resources[0]=*`], schemaError);
		expectTemplateFailure([`${extra}.apiGroups[0]=*`, `${extra}.resources[0]=jobs`], schemaError);
		expectTemplateFailure([`${extra}.apiGroups[0]=batch`], schemaError);
		for (const subresource of ['pods/exec', 'nodes/proxy', 'pods/portforward', 'Jobs']) {
			expectTemplateFailure(
				[`${extra}.apiGroups[0]=`, `${extra}.resources[0]=${subresource}`],
				schemaError
			);
		}
		expectTemplateFailure(['rbac.clusterRole.managedObjects.everything=true'], schemaError);
	});
});
