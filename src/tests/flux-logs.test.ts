import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	getCoreV1Api: vi.fn(),
	handleK8sError: vi.fn((error: unknown) => error)
}));

vi.mock('../lib/server/kubernetes/client-pool.js', () => ({ getCoreV1Api: mocks.getCoreV1Api }));
vi.mock('../lib/server/kubernetes/error-handler.js', () => ({
	handleK8sError: mocks.handleK8sError
}));

import { filterResourceLogs, getControllerLogs } from '../lib/server/kubernetes/flux/logs.js';

// Lines as source-controller writes them (JSON encoder).
const reconcileLine = (kind: string, name: string, namespace = 'flux-system') =>
	JSON.stringify({
		level: 'info',
		msg: 'stored artifact',
		controller: kind.toLowerCase(),
		controllerKind: kind,
		[kind]: { name, namespace },
		namespace,
		name
	});
const eventLine = (kind: string, name: string, namespace = 'flux-system') =>
	JSON.stringify({
		level: 'info',
		logger: 'events',
		msg: 'artifact up-to-date',
		object: { kind, name, namespace, apiVersion: 'source.toolkit.fluxcd.io/v1' }
	});

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubEnv('FLUX_NAMESPACE', '');
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

describe('getControllerLogs', () => {
	test('selects a running controller pod and filters matching lines', async () => {
		const coreApi = {
			listNamespacedPod: vi.fn().mockResolvedValue({
				items: [
					{ metadata: { name: 'pending' }, status: { phase: 'Pending' } },
					{ metadata: { name: 'running' }, status: { phase: 'Running' } }
				]
			}),
			readNamespacedPodLog: vi
				.fn()
				.mockResolvedValue(`irrelevant\n${reconcileLine('GitRepository', 'app')}\n`)
		};
		mocks.getCoreV1Api.mockResolvedValue(coreApi);

		await expect(getControllerLogs('GitRepository', 'flux-system', 'app')).resolves.toBe(
			reconcileLine('GitRepository', 'app')
		);
		expect(coreApi.readNamespacedPodLog).toHaveBeenCalledWith({
			name: 'running',
			namespace: 'flux-system',
			tailLines: 1000
		});
	});

	test('falls back to the app.kubernetes.io/name selector in the namespace of Flux', async () => {
		vi.stubEnv('FLUX_NAMESPACE', 'flux');
		const listNamespacedPod = vi
			.fn()
			.mockResolvedValueOnce({ items: [] })
			.mockResolvedValueOnce({ items: [{ metadata: { name: 'fallback' } }] });
		const coreApi = {
			listNamespacedPod,
			readNamespacedPodLog: vi.fn().mockResolvedValue('')
		};
		mocks.getCoreV1Api.mockResolvedValue(coreApi);

		await expect(getControllerLogs('helmreleases', 'flux-system', 'app')).resolves.toContain(
			'No controller log lines matched'
		);
		expect(listNamespacedPod).toHaveBeenNthCalledWith(2, {
			namespace: 'flux',
			labelSelector: 'app.kubernetes.io/name=helm-controller'
		});
		expect(coreApi.readNamespacedPodLog).toHaveBeenCalledWith(
			expect.objectContaining({ namespace: 'flux' })
		);
	});

	test('maps controller lookup failures through the Kubernetes error handler', async () => {
		const failure = new Error('no pods');
		mocks.getCoreV1Api.mockResolvedValue({
			listNamespacedPod: vi.fn().mockRejectedValue(failure)
		});

		await expect(getControllerLogs('GitRepository', 'flux-system', 'app')).rejects.toBe(failure);
		expect(mocks.handleK8sError).toHaveBeenCalledWith(
			failure,
			'fetch logs for source-controller',
			expect.any(Number)
		);
	});

	test('rejects unknown resource types before contacting Kubernetes', async () => {
		await expect(getControllerLogs('unknown-resource', 'flux-system', 'app')).rejects.toThrow(
			'Unknown resource type: unknown-resource'
		);
		expect(mocks.getCoreV1Api).not.toHaveBeenCalled();
	});
});

describe('filterResourceLogs', () => {
	const gitRepository = { kind: 'GitRepository', namespace: 'flux-system', name: 'app' };

	test('drops lines about a same-named object of another kind', () => {
		const logs = [
			reconcileLine('GitRepository', 'app'),
			reconcileLine('HelmRepository', 'app'),
			eventLine('HelmRepository', 'app'),
			eventLine('GitRepository', 'app')
		].join('\n');

		expect(filterResourceLogs(logs, gitRepository).split('\n')).toEqual([
			reconcileLine('GitRepository', 'app'),
			eventLine('GitRepository', 'app')
		]);
	});

	test('finds the webhook and notification lines of notification-controller', () => {
		const webhook = JSON.stringify({
			level: 'error',
			msg: 'unable to validate payload',
			'reconciler kind': 'Receiver',
			name: 'app',
			namespace: 'flux-system'
		});
		const notification = JSON.stringify({
			level: 'error',
			msg: 'failed to send notification',
			eventInvolvedObject: { kind: 'Kustomization', name: 'web', namespace: 'apps' },
			alert: { name: 'app', namespace: 'flux-system', providerName: 'slack' }
		});
		const logs = `${webhook}\n${notification}`;

		expect(filterResourceLogs(logs, { ...gitRepository, kind: 'Receiver' })).toBe(webhook);
		expect(filterResourceLogs(logs, { ...gitRepository, kind: 'Alert' })).toBe(notification);
	});

	test('needs the name and namespace on the object, not anywhere in the line', () => {
		const elsewhere = JSON.stringify({
			controllerKind: 'GitRepository',
			GitRepository: { name: 'other', namespace: 'apps' },
			name: 'other',
			namespace: 'apps',
			msg: 'dependency "app" in "flux-system" not ready'
		});
		expect(filterResourceLogs(elsewhere, gitRepository)).toContain(
			'No controller log lines matched'
		);
		expect(
			filterResourceLogs(reconcileLine('GitRepository', 'app', 'apps'), gitRepository)
		).toContain('No controller log lines matched GitRepository flux-system/app');
	});

	test('matches lines that are not one JSON object by the same fields', () => {
		// Console-encoded and cut short, so it can't be parsed.
		const consoleLine = (kind: string) =>
			`2026-12-08T10:00:00Z\tINFO\tstored artifact\t{"controllerKind": "${kind}", "${kind}": {"name": "app", "namespace": "flux-system"}, "namespace": "flux-system", "name": "app"`;
		expect(filterResourceLogs(consoleLine('GitRepository'), gitRepository)).toBe(
			consoleLine('GitRepository')
		);
		expect(filterResourceLogs(consoleLine('HelmRepository'), gitRepository)).toContain(
			'No controller log lines matched'
		);
	});
});
