import { normalizeClusterId } from '#lib/clusters/identity.js';

/**
 * Private responses depend on the request's cookies: the session, and the cluster
 * selection cookie in particular. Without `Vary: Cookie` a browser reuses a cached
 * response after the user switches cluster, showing the previous cluster's data.
 */
export const PRIVATE_CACHE_VARY = 'Cookie';

export function setPrivateCacheHeaders(
	setHeaders: (headers: Record<string, string>) => void,
	cacheControl: string
): void {
	setHeaders({ 'Cache-Control': cacheControl, Vary: PRIVATE_CACHE_VARY });
}

/**
 * A weak ETag for a Kubernetes resourceVersion. resourceVersions are only unique
 * within one cluster, so the cluster is part of the tag.
 */
export function computeWeakEtag(
	resourceVersion: string | null | undefined,
	clusterId: string | null | undefined
): string | null {
	if (!resourceVersion) return null;
	return `W/"${encodeURIComponent(normalizeClusterId(clusterId))}:${resourceVersion}"`;
}

function normalizeEtagValue(value: string): string {
	const withoutWeakPrefix = value.trim().replace(/^W\/\s*/i, '');
	return withoutWeakPrefix.replace(/^"(.*)"$/, '$1');
}

export function respondNotModified(request: Request, etag: string | null): Response | null {
	const ifNoneMatch = request.headers.get('if-none-match');
	if (!etag || !ifNoneMatch) {
		return null;
	}

	if (ifNoneMatch.trim() === '*') {
		return new Response(null, { status: 304, headers: { ETag: etag, Vary: PRIVATE_CACHE_VARY } });
	}

	const normalizedEtag = normalizeEtagValue(etag);
	const matches = ifNoneMatch
		.split(',')
		.some((token) => normalizeEtagValue(token) === normalizedEtag);
	if (!matches) {
		return null;
	}

	return new Response(null, { status: 304, headers: { ETag: etag, Vary: PRIVATE_CACHE_VARY } });
}
