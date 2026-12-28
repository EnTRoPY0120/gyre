import type { PageServerLoad } from './$types';
import { IN_CLUSTER_ID, normalizeClusterId } from '#lib/clusters/identity.js';
import { resourceGroups } from '#lib/config/resources.js';
import { getAdminReadinessSummary } from '#lib/server/admin-readiness.js';
import { DASHBOARD_CACHE_TTL_MS } from '#lib/server/config/constants.js';
import {
	getDashboardCache,
	getDashboardCacheKey,
	setDashboardCache
} from '#lib/server/dashboard-cache.js';
import { getFluxOverviewSummary } from '#lib/server/flux/services.js';
import { requireClusterWideRead } from '#lib/server/http/guards.js';
import { isPermissionErrorLike } from '#lib/server/http/permission-errors.js';
import type { DashboardOverview, GroupCount, GroupCounts } from '#lib/types/dashboard.js';
import type { AdminReadinessSummary } from '#lib/types/admin-readiness.js';
import { setPrivateCacheHeaders } from '#lib/server/http/transport.js';

const EMPTY_OVERVIEW: DashboardOverview = { groupCounts: {}, failures: [] };
type OverviewResult = { type: string } & Omit<GroupCount, 'error'>;

function aggregateOverviewResults(overviewResults: OverviewResult[]) {
	const countsByKind = new Map<string, Omit<GroupCount, 'error'>>();

	for (const result of overviewResults) {
		const existing = countsByKind.get(result.type);
		if (existing) {
			existing.total += result.total;
			existing.healthy += result.healthy;
			existing.failed += result.failed;
			existing.suspended += result.suspended;
			existing.unknown += result.unknown;
			continue;
		}

		countsByKind.set(result.type, {
			total: result.total,
			healthy: result.healthy,
			failed: result.failed,
			suspended: result.suspended,
			unknown: result.unknown
		});
	}

	return countsByKind;
}

function buildGroupCounts(overviewData: {
	results?: unknown;
	partialFailure?: boolean;
}): GroupCounts {
	const overviewResults = (overviewData.results ?? []) as OverviewResult[];
	const countsByKind = aggregateOverviewResults(overviewResults);
	const successfulTypes = new Set(countsByKind.keys());
	const groupCounts: GroupCounts = {};

	for (const group of resourceGroups) {
		const groupCount = group.resources.reduce(
			(counts, resource) => {
				const resourceCount = countsByKind.get(resource.kind);
				if (!resourceCount) {
					return counts;
				}

				counts.total += resourceCount.total;
				counts.healthy += resourceCount.healthy;
				counts.failed += resourceCount.failed;
				counts.suspended += resourceCount.suspended;
				counts.unknown += resourceCount.unknown;
				return counts;
			},
			{ total: 0, healthy: 0, failed: 0, suspended: 0, unknown: 0 }
		);

		groupCounts[group.name] = {
			...groupCount,
			error:
				overviewData.partialFailure === true &&
				group.resources.some((resource) => !successfulTypes.has(resource.kind))
		};
	}

	return groupCounts;
}

async function fetchOverview(
	locals: App.Locals,
	requestedCluster: string
): Promise<DashboardOverview> {
	try {
		await requireClusterWideRead(locals);
	} catch (error) {
		if (!isPermissionErrorLike(error)) {
			throw error;
		}
		return EMPTY_OVERVIEW;
	}

	const user = locals.user;
	if (!user) {
		return EMPTY_OVERVIEW;
	}

	const cacheKey = getDashboardCacheKey({
		userId: user.id,
		role: user.role,
		clusterId: requestedCluster
	});
	const cached = getDashboardCache(cacheKey);
	if (cached !== null) {
		return cached as DashboardOverview;
	}

	let overviewData;
	try {
		overviewData = await getFluxOverviewSummary({ locals });
	} catch (error) {
		if (!isPermissionErrorLike(error)) {
			throw error;
		}
		return EMPTY_OVERVIEW;
	}

	const overview = {
		groupCounts: buildGroupCounts(overviewData),
		failures: overviewData.failures
	};
	setDashboardCache(cacheKey, overview);
	return overview;
}

export const load: PageServerLoad = async ({ locals, parent, setHeaders }) => {
	// Get health data from parent layout
	const parentData = await parent();
	const requestedCluster = locals.cluster ?? IN_CLUSTER_ID;
	const isAdmin = locals.user?.role === 'admin';

	setPrivateCacheHeaders(
		setHeaders,
		`private, max-age=${Math.floor(DASHBOARD_CACHE_TTL_MS / 1000)}`
	);

	let adminReadiness: AdminReadinessSummary | undefined;
	if (isAdmin) {
		adminReadiness = await getAdminReadinessSummary({
			clusterConnected: parentData.health.connected
		});
	}

	return {
		clusterId: normalizeClusterId(requestedCluster),
		health: parentData.health,
		adminReadiness,
		streamed: {
			overview: fetchOverview(locals, requestedCluster)
		}
	};
};
