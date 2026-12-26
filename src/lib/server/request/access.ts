import { ADMIN_ROUTE_PREFIXES } from '#lib/server/config.js';
import { resolveClusterSelectionFromCookie } from '#lib/server/clusters/selection.js';
import {
	CLUSTER_CHANGED_MESSAGE,
	CLUSTER_HEADER,
	normalizeClusterId
} from '#lib/clusters/identity.js';
import { isPublicRoute } from '#lib/isPublicRoute.js';
import type { RequestEvent } from '@sveltejs/kit';

export function enforceAuthenticationGate(
	event: Pick<RequestEvent, 'locals' | 'url'>
): Response | null {
	const path = event.url.pathname;
	if (event.locals.user || isPublicRoute(path)) {
		return null;
	}

	if (path.startsWith('/api/')) {
		return new Response(
			JSON.stringify({ error: 'Unauthorized', message: 'Authentication required' }),
			{
				status: 401,
				headers: { 'Content-Type': 'application/json' }
			}
		);
	}

	let safeReturnTo = '/';
	try {
		const parsed = new URL(path + event.url.search, event.url.origin);
		if (parsed.origin === event.url.origin) {
			safeReturnTo = parsed.pathname + parsed.search;
		}
	} catch {
		// malformed value — fall back to '/'
	}

	return new Response(null, {
		status: 302,
		headers: { Location: `/login?returnTo=${encodeURIComponent(safeReturnTo)}` }
	});
}

export async function resolveClusterContext(
	event: Pick<RequestEvent, 'cookies' | 'locals'>
): Promise<void> {
	const { clusterId, staleSelection } = await resolveClusterSelectionFromCookie(event.cookies);
	event.locals.cluster = clusterId;
	event.locals.staleClusterSelection = staleSelection;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * The pathname as SvelteKit's router sees it: percent-decoded (keeping %25, like
 * `decode_pathname`), so `/api/v1/%66lux` cannot slip past a prefix check. Null if malformed.
 */
export function getRoutedPathname(url: URL): string | null {
	try {
		return url.pathname.split('%25').map(decodeURI).join('%25');
	} catch {
		return null;
	}
}

// Unversioned `/api/flux/...` is rerouted to `/api/v1/flux/...` by src/hooks.ts.
const FLUX_API_PATH = /^\/api\/(?:v1\/)?flux\//;

/**
 * Block Kubernetes writes while the user's selected cluster no longer exists. Reads fall back
 * to the default cluster, but a change meant for the missing cluster must never land there.
 */
export function enforceStaleClusterWriteGate(
	event: Pick<RequestEvent, 'locals' | 'request' | 'url'>
): Response | null {
	if (!event.locals.staleClusterSelection || SAFE_METHODS.has(event.request.method)) {
		return null;
	}

	// A path that cannot be decoded cannot be routed safely, so it is blocked too.
	const path = getRoutedPathname(event.url);
	if (path !== null && !FLUX_API_PATH.test(path)) {
		return null;
	}

	return new Response(
		JSON.stringify({
			error: 'Conflict',
			message:
				'The selected cluster is no longer available. Choose a cluster from the cluster menu and try again.'
		}),
		{ status: 409, headers: { 'Content-Type': 'application/json' } }
	);
}

function isSameCluster(encodedId: string, clusterId?: string): boolean {
	try {
		return normalizeClusterId(decodeURIComponent(encodedId)) === normalizeClusterId(clusterId);
	} catch {
		return false;
	}
}

/**
 * Refuse a request that names another cluster than the one it would run against. The selection is
 * a cookie, so another tab can change it after a page was loaded or while a bulk action runs.
 */
export function enforceExpectedClusterGate(
	event: Pick<RequestEvent, 'locals' | 'request'>
): Response | null {
	const expected = event.request.headers.get(CLUSTER_HEADER);
	if (expected === null || isSameCluster(expected, event.locals.cluster)) return null;

	return new Response(
		JSON.stringify({
			error: 'Conflict',
			message: CLUSTER_CHANGED_MESSAGE
		}),
		{ status: 409, headers: { 'Content-Type': 'application/json' } }
	);
}

export function enforceAdminRouteGate(
	event: Pick<RequestEvent, 'locals' | 'route' | 'url'>
): Response | null {
	// Pages are checked here, not only in the admin layout: SvelteKit can run a page's load
	// function without running the layout's.
	const isAdminPage = event.route.id === '/admin' || event.route.id?.startsWith('/admin/');
	if (isAdminPage && event.locals.user?.role !== 'admin') {
		return new Response(null, { status: 302, headers: { Location: '/?error=not-admin' } });
	}

	const path = getRoutedPathname(event.url) ?? event.url.pathname;
	const isAdminRoute = ADMIN_ROUTE_PREFIXES.some(
		(prefix) => path === prefix || path.startsWith(prefix + '/')
	);

	if (!isAdminRoute || event.locals.user?.role === 'admin') {
		return null;
	}

	return new Response(JSON.stringify({ error: 'Forbidden', message: 'Admin access required' }), {
		status: 403,
		headers: { 'Content-Type': 'application/json' }
	});
}
