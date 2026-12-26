import { ApiException } from '@kubernetes/client-node';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const logger = vi.hoisted(() => ({ debug: vi.fn(), error: vi.fn() }));
vi.mock('#lib/server/logger.js', () => ({ logger }));
beforeEach(() => vi.clearAllMocks());

import {
	mapKubernetesStatus,
	parseKubernetesStatusBody
} from '../lib/server/kubernetes/error-classification.js';
import { handleK8sError } from '../lib/server/kubernetes/error-handler.js';
import {
	AuthorizationError,
	ClusterUnavailableError,
	KubernetesError,
	ResourceNotFoundError,
	errorToHttpResponse
} from '../lib/server/kubernetes/errors.js';

/** The error @kubernetes/client-node v2 throws: the response body is the raw Status JSON text. */
function apiException(code: number, status: Record<string, unknown>): ApiException<string> {
	return new ApiException(
		code,
		'Unknown API Status Code!',
		JSON.stringify({ kind: 'Status', apiVersion: 'v1', status: 'Failure', code, ...status }),
		{}
	);
}

const CREATE = 'create GitRepository in apps';

describe('parseKubernetesStatusBody', () => {
	test('parses the raw JSON text from ApiException.body', () => {
		expect(
			parseKubernetesStatusBody(
				'{"message":"x already exists","reason":"AlreadyExists","details":{"name":"x","kind":"gitrepositories"}}'
			)
		).toEqual({
			message: 'x already exists',
			reason: 'AlreadyExists',
			details: { name: 'x', kind: 'gitrepositories' }
		});
	});

	test('accepts an already-parsed object', () => {
		expect(parseKubernetesStatusBody({ message: 'boom' })).toMatchObject({ message: 'boom' });
	});

	test.each([undefined, null, '', 'not json', '42', 42])('ignores %j', (body) => {
		expect(parseKubernetesStatusBody(body)?.message).toBeUndefined();
	});

	test('drops non-string fields and reasons that are not a single word', () => {
		expect(
			parseKubernetesStatusBody({ message: 7, reason: 'Not Found; drop', details: 'x' })
		).toEqual({ message: undefined, reason: undefined, details: undefined });
	});
});

describe('handleK8sError with Kubernetes Status bodies', () => {
	test('409 uses the API server message and reason', () => {
		const err = handleK8sError(
			apiException(409, {
				reason: 'AlreadyExists',
				message: 'gitrepositories.source.toolkit.fluxcd.io "podinfo" already exists',
				details: { name: 'podinfo', group: 'source.toolkit.fluxcd.io', kind: 'gitrepositories' }
			}),
			CREATE
		);
		expect(err).toBeInstanceOf(KubernetesError);
		expect(err).toMatchObject({
			code: 409,
			reason: 'AlreadyExists',
			message: 'gitrepositories.source.toolkit.fluxcd.io "podinfo" already exists'
		});
	});

	test('422 keeps the field-level validation detail', () => {
		const message =
			'GitRepository.source.toolkit.fluxcd.io "podinfo" is invalid: spec.interval: Invalid value: "every-five-minutes": spec.interval in body should match \'^([0-9]+(\\.[0-9]+)?(ms|s|m|h))+$\'';
		const err = handleK8sError(apiException(422, { reason: 'Invalid', message }), CREATE);
		expect(err).toMatchObject({ code: 422, reason: 'Invalid', message });
		expect(errorToHttpResponse(err).body.error).toContain('spec.interval: Invalid value');
	});

	test('404 for a missing namespace names the namespace', () => {
		const err = handleK8sError(
			apiException(404, {
				reason: 'NotFound',
				message: 'namespaces "apps" not found',
				details: { name: 'apps', kind: 'namespaces' }
			}),
			CREATE
		);
		expect(err).toBeInstanceOf(ResourceNotFoundError);
		expect(err).toMatchObject({
			code: 404,
			reason: 'NotFound',
			message: 'Namespace "apps" not found'
		});
	});

	test('404 for an unknown API path says the resource type is not installed', () => {
		const err = handleK8sError(
			apiException(404, {
				reason: 'NotFound',
				message: 'the server could not find the requested resource',
				details: { causes: [{ reason: 'UnexpectedServerResponse', message: '404 page not found' }] }
			}),
			'create Kustomization in apps'
		);
		expect(err).toBeInstanceOf(ResourceNotFoundError);
		expect(err.message).toBe(
			'Failed to create Kustomization in apps: this resource type is not installed on the cluster'
		);
	});

	test('plain-text 404 for an API group the server does not serve says the type is not installed', () => {
		const err = handleK8sError(
			new ApiException(404, 'Unknown API Status Code!', '404 page not found\n', {}),
			'create Kustomization in apps'
		);
		expect(err).toBeInstanceOf(ResourceNotFoundError);
		expect(err.message).toBe(
			'Failed to create Kustomization in apps: this resource type is not installed on the cluster'
		);
		expect(logger.error).not.toHaveBeenCalled();
	});

	test('404 for a missing object uses the API server message', () => {
		const err = handleK8sError(
			apiException(404, {
				reason: 'NotFound',
				message: 'gitrepositories.source.toolkit.fluxcd.io "podinfo" not found',
				details: { name: 'podinfo', kind: 'gitrepositories' }
			}),
			'get GitRepository apps/podinfo'
		);
		expect(err).toBeInstanceOf(ResourceNotFoundError);
		expect(err.message).toBe('gitrepositories.source.toolkit.fluxcd.io "podinfo" not found');
		expect(logger.error).toHaveBeenCalledOnce();
	});

	test('other statuses append the API server message', () => {
		const err = handleK8sError(
			apiException(400, { reason: 'BadRequest', message: 'the object provided is unrecognized' }),
			CREATE
		);
		expect(err).toMatchObject({
			code: 400,
			reason: 'ApiError',
			message: 'Kubernetes API error (400): the object provided is unrecognized'
		});
	});

	test('the API server message is still sanitized on the way out', () => {
		const err = handleK8sError(
			apiException(500, {
				reason: 'InternalError',
				message:
					'Internal error occurred: failed calling webhook "x": Post "https://webhook.flux-system.svc:443/validate": dial tcp 10.96.0.12:443: connect: connection refused'
			}),
			CREATE
		);
		const { body } = errorToHttpResponse(err);
		expect(body.error).toContain('failed calling webhook');
		expect(body.error).not.toContain('10.96.0.12');
		expect(body.error).not.toContain('webhook.flux-system.svc');
	});

	test('very long API messages are truncated', () => {
		const err = handleK8sError(
			apiException(422, { reason: 'Invalid', message: `invalid: ${'x'.repeat(5000)}` }),
			CREATE
		);
		expect(err.message.length).toBeLessThanOrEqual(1001);
		expect(err.message.endsWith('…')).toBe(true);
	});

	test('401, 403 and 503 keep their own messages and do not echo the API server', () => {
		const forbidden = handleK8sError(
			apiException(403, {
				reason: 'Forbidden',
				message:
					'gitrepositories.source.toolkit.fluxcd.io is forbidden: User "system:serviceaccount:flux-system:gyre" cannot create resource'
			}),
			CREATE
		);
		expect(forbidden).toBeInstanceOf(AuthorizationError);
		expect(forbidden.message).toBe(`Permission denied: ${CREATE}`);

		const unavailable = handleK8sError(
			apiException(503, { message: 'etcd leader changed' }),
			CREATE
		);
		expect(unavailable).toBeInstanceOf(ClusterUnavailableError);
		expect(unavailable.message).toBe('Kubernetes cluster is unavailable (503)');
	});

	test('reads the legacy response.body object shape', () => {
		const err = Object.assign(new Error('Conflict'), {
			response: {
				statusCode: 409,
				body: { reason: 'AlreadyExists', message: 'configmaps "x" already exists' }
			}
		});
		expect(handleK8sError(err, CREATE)).toMatchObject({
			code: 409,
			reason: 'AlreadyExists',
			message: 'configmaps "x" already exists'
		});
	});
});

describe('mapKubernetesStatus without a Status body', () => {
	test.each([
		[404, 'create GitRepository in apps not found: resources', 'NotFound'],
		[409, 'Kubernetes API error (409)', 'Conflict'],
		[422, 'Kubernetes API error (422)', 'Invalid'],
		[400, 'Kubernetes API error (400)', 'ApiError']
	])('%i falls back to a generic message', (status, message, reason) => {
		expect(mapKubernetesStatus(status, CREATE)).toMatchObject({ code: status, message, reason });
	});
});
