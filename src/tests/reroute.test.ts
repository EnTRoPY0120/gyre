import { describe, expect, test } from 'vitest';
import { reroute } from '../hooks.js';

function rerouted(pathname: string) {
	return reroute({
		url: new URL(`https://gyre.example.com${pathname}`),
		fetch
	} as Parameters<typeof reroute>[0]);
}

describe('reroute', () => {
	test('maps unversioned API paths to v1', () => {
		expect(rerouted('/api/auth/login')).toBe('/api/v1/auth/login');
	});

	test('leaves versioned API and API documentation paths alone', () => {
		expect(rerouted('/api/v1/health')).toBeUndefined();
		expect(rerouted('/api/docs')).toBeUndefined();
		expect(rerouted('/api/docs/openapi.json')).toBeUndefined();
	});

	test('still versions paths that only share the docs prefix', () => {
		expect(rerouted('/api/docsearch')).toBe('/api/v1/docsearch');
	});
});
