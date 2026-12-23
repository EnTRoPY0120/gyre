import { register } from '#lib/server/metrics.js';
import { GYRE_METRICS_TOKEN } from '#lib/server/config/constants.js';
import { IS_PROD } from '#lib/server/config.js';
import { enforceMetricsRateLimit } from '#lib/server/http/guards.js';
import type { RequestHandler } from './$types';

function jsonError(message: string, status: number): Response {
	return new Response(JSON.stringify({ error: message }), {
		status,
		headers: { 'Content-Type': 'application/json' }
	});
}

function hasValidBearerToken(authHeader: string, metricsToken: string | undefined): boolean {
	return Boolean(metricsToken) && authHeader === `Bearer ${metricsToken}`;
}

function authorizeProductionMetrics(
	authHeader: string,
	metricsToken: string | undefined,
	{ user }: App.Locals
): Response | null {
	if (!metricsToken) return jsonError('Metrics token is not configured', 503);
	if (hasValidBearerToken(authHeader, metricsToken)) return null;
	if (!user) return jsonError('Unauthorized', 401);
	// The metrics cover every cluster and namespace, so a scoped admin policy is not enough.
	return user.role === 'admin' ? null : jsonError('Forbidden', 403);
}

function authorizeDevelopmentMetrics(
	authHeader: string,
	metricsToken: string | undefined
): Response | null {
	return metricsToken && !hasValidBearerToken(authHeader, metricsToken)
		? jsonError('Unauthorized', 401)
		: null;
}

export const GET: RequestHandler = async ({ request, setHeaders, getClientAddress, locals }) => {
	enforceMetricsRateLimit({ setHeaders }, getClientAddress());

	const authHeader = request.headers.get('authorization') ?? '';
	const metricsToken = GYRE_METRICS_TOKEN?.trim();
	const authResponse = IS_PROD
		? authorizeProductionMetrics(authHeader, metricsToken, locals)
		: authorizeDevelopmentMetrics(authHeader, metricsToken);
	if (authResponse) return authResponse;

	const metrics = await register.metrics();
	const contentType = register.contentType;

	return new Response(metrics, {
		headers: {
			'Content-Type': contentType
		}
	});
};
