import { describe, expect, test } from 'vitest';
import { parseExactJson } from '../lib/utils/exact-integers.js';
import {
	validateCreateFluxResourceRequest,
	type CreateFluxResourceBody
} from '../routes/api/v1/flux/[resourceType]/create-route-helpers.js';

function gitRepositoryBody(
	overrides: Partial<CreateFluxResourceBody> = {}
): CreateFluxResourceBody {
	return {
		apiVersion: 'source.toolkit.fluxcd.io/v1',
		kind: 'GitRepository',
		metadata: { name: 'demo' },
		spec: { interval: '1m' },
		...overrides
	};
}

function captureError(callback: () => unknown): unknown {
	try {
		callback();
		return undefined;
	} catch (error) {
		return error;
	}
}

describe('validateCreateFluxResourceRequest', () => {
	test('resolves the plural route and supplies the default namespace', () => {
		expect(validateCreateFluxResourceRequest(gitRepositoryBody(), 'gitrepositories')).toMatchObject(
			{
				namespace: 'default',
				resolvedType: 'GitRepository',
				body: { metadata: { namespace: 'default' } }
			}
		);
	});

	test('rejects an unknown resource type before permission checks can run', () => {
		const thrown = captureError(() =>
			validateCreateFluxResourceRequest(gitRepositoryBody(), 'unknownresources')
		);

		expect(thrown).toMatchObject({
			status: 400,
			body: { message: expect.stringContaining('Invalid resource type: unknownresources') }
		});
	});

	test('rejects kind and apiVersion mismatches against the endpoint resource', () => {
		const kindError = captureError(() =>
			validateCreateFluxResourceRequest(
				gitRepositoryBody({ kind: 'Kustomization' }),
				'gitrepositories'
			)
		);
		const versionError = captureError(() =>
			validateCreateFluxResourceRequest(
				gitRepositoryBody({ apiVersion: 'kustomize.toolkit.fluxcd.io/v1' }),
				'gitrepositories'
			)
		);

		expect(kindError).toMatchObject({
			status: 400,
			body: { message: expect.stringContaining('kind mismatch') }
		});
		expect(versionError).toMatchObject({
			status: 400,
			body: { message: expect.stringContaining('apiVersion mismatch') }
		});
	});

	test('rejects an integer that would be created as another one', () => {
		const create = (value: string) => {
			const body = JSON.stringify(gitRepositoryBody({ spec: { limits: ['VALUE'] } }));
			return validateCreateFluxResourceRequest(
				parseExactJson(body.replace('"VALUE"', value)),
				'gitrepositories'
			).body.spec;
		};
		expect(captureError(() => create('100000000000000001'))).toMatchObject({
			status: 422,
			body: { message: expect.stringContaining('spec.limits.0 is too large') }
		});
		// The wizard sends 1e17 as the first of these.
		for (const value of ['100000000000000000', '1e17', '1.5e300', '"100000000000000001"']) {
			expect(create(value)).toEqual({ limits: [JSON.parse(value)] });
		}
	});

	test('rejects empty Kustomization expressions with the validation status', () => {
		const thrown = captureError(() =>
			validateCreateFluxResourceRequest(
				{
					apiVersion: 'kustomize.toolkit.fluxcd.io/v1',
					kind: 'Kustomization',
					metadata: { name: 'demo', namespace: 'team-a' },
					spec: { healthCheckExprs: [{ current: '' }] }
				},
				'kustomizations'
			)
		);

		expect(thrown).toMatchObject({
			status: 422,
			body: { message: 'healthCheckExprs.current must not be empty' }
		});
	});
});
