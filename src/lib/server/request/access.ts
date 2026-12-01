import { ADMIN_ROUTE_PREFIXES } from '#lib/server/config.js';
import { resolveClusterSelectionFromCookie } from '#lib/server/clusters/selection.js';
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
 * Block Kubernetes writes while the user's selected cluster no longer exists. Reads fall back
 * to the default cluster, but a change meant for the missing cluster must never land there.
 */
export function enforceStaleClusterWriteGate(
	event: Pick<RequestEvent, 'locals' | 'request' | 'url'>
): Response | null {
	if (
		!event.locals.staleClusterSelection ||
		SAFE_METHODS.has(event.request.method) ||
		!event.url.pathname.startsWith('/api/v1/flux/')
	) {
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

export function enforceAdminRouteGate(
	event: Pick<RequestEvent, 'locals' | 'url'>
): Response | null {
	const path = event.url.pathname;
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
