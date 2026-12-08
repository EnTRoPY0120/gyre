import { describe, expect, test } from 'vitest';
import {
	computeWeakEtag,
	respondNotModified,
	setPrivateCacheHeaders
} from '../lib/server/http/transport.js';

describe('private cache headers', () => {
	test('vary on cookies, which carry the session and the selected cluster', () => {
		const headers: Record<string, string> = {};
		setPrivateCacheHeaders((next) => Object.assign(headers, next), 'private, max-age=15');
		expect(headers).toEqual({ 'Cache-Control': 'private, max-age=15', Vary: 'Cookie' });
	});
});

describe('computeWeakEtag', () => {
	test('scopes the resourceVersion to the cluster', () => {
		expect(computeWeakEtag('42', 'cluster-a')).toBe('W/"cluster-a:42"');
		expect(computeWeakEtag('42', 'cluster-b')).not.toBe(computeWeakEtag('42', 'cluster-a'));
	});

	test('treats a missing cluster as the in-cluster one', () => {
		expect(computeWeakEtag('42', undefined)).toBe('W/"in-cluster:42"');
		expect(computeWeakEtag('42', 'default')).toBe('W/"in-cluster:42"');
	});

	test('keeps the tag valid for any cluster id', () => {
		expect(computeWeakEtag('42', 'my "odd" cluster')).toBe('W/"my%20%22odd%22%20cluster:42"');
	});

	test('has no tag without a resourceVersion', () => {
		expect(computeWeakEtag(undefined, 'cluster-a')).toBeNull();
	});
});

describe('respondNotModified', () => {
	const request = (ifNoneMatch: string) =>
		new Request('http://localhost/', { headers: { 'if-none-match': ifNoneMatch } });

	test('answers 304 for the same cluster and version', () => {
		const etag = computeWeakEtag('42', 'cluster-a');
		const response = respondNotModified(request('W/"cluster-a:42"'), etag);
		expect(response?.status).toBe(304);
		expect(response?.headers.get('Vary')).toBe('Cookie');
	});

	test('does not match a tag from another cluster', () => {
		expect(
			respondNotModified(request('W/"cluster-b:42"'), computeWeakEtag('42', 'cluster-a'))
		).toBeNull();
	});
});
