import { logger } from '../../logger.js';
import { sql, and, eq, isNotNull, lt, type SQL } from 'drizzle-orm';
import { getDbSync } from '../../db/index.js';
import { reconciliationHistory } from '../../db/schema.js';
import { MS_PER_MINUTE, getCutoffDate, getRandomJitterMs } from '../../utils/time.js';

interface CleanupStats {
	deletedSuccess: number;
	deletedFailure: number;
	totalDeleted: number;
	perResourceTrimmed: number;
}

/**
 * Cleanup policies:
 * - Delete successful entries older than 90 days
 * - Delete failed entries older than 365 days
 * - Of what is left, delete all but the newest 100 entries of each resource
 * - Never delete the current version and the last 10 that did not fail, see keptVersions()
 */
const CLEANUP_POLICIES = {
	successRetentionDays: 90,
	failureRetentionDays: 365,
	maxEntriesPerResource: 100,
	keptVersionsPerResource: 10
};

/**
 * Selects the IDs of the entries that always stay, per resource and cluster: the current version, which
 * is the newest entry with a snapshot, and the last versions that did not fail. Entries with the same
 * spec are one version, and the newest of them stays.
 *
 * Nobody tells us that a resource is gone, so these entries stay after it is deleted.
 */
export function keptVersions(resource?: SQL): SQL {
	return sql`
		SELECT id FROM (
			SELECT id, position, failed,
				ROW_NUMBER() OVER (
					PARTITION BY resource_type, namespace, name, cluster_id, failed
					ORDER BY position
				) as version
			FROM (
				SELECT id, resource_type, namespace, name, cluster_id, status = 'failure' as failed,
					ROW_NUMBER() OVER (
						PARTITION BY resource_type, namespace, name, cluster_id
						ORDER BY reconcile_completed_at DESC, created_at DESC
					) as position,
					ROW_NUMBER() OVER (
						PARTITION BY resource_type, namespace, name, cluster_id, spec_snapshot, status = 'failure'
						ORDER BY reconcile_completed_at DESC, created_at DESC
					) as position_in_version
				FROM ${reconciliationHistory}
				WHERE ${and(isNotNull(reconciliationHistory.specSnapshot), resource)}
			) entries
			WHERE position_in_version = 1
		) versions
		WHERE position = 1 OR (NOT failed AND version <= ${CLEANUP_POLICIES.keptVersionsPerResource})`;
}

/**
 * Clean up old reconciliation history entries
 * @returns Statistics about the cleanup operation
 */
async function cleanupReconciliationHistory(): Promise<CleanupStats> {
	const db = getDbSync();
	const stats: CleanupStats = {
		deletedSuccess: 0,
		deletedFailure: 0,
		totalDeleted: 0,
		perResourceTrimmed: 0
	};

	try {
		// Calculate cutoff dates
		const successCutoff = getCutoffDate(CLEANUP_POLICIES.successRetentionDays);
		const failureCutoff = getCutoffDate(CLEANUP_POLICIES.failureRetentionDays);

		// Selected once, because it reads every snapshot.
		const kept = db.all<{ id: string }>(keptVersions()).map(({ id }) => id);
		const isNotKept = sql`${reconciliationHistory.id} NOT IN (SELECT value FROM json_each(${JSON.stringify(kept)}))`;

		// 1. Delete old successful entries
		stats.deletedSuccess = db
			.delete(reconciliationHistory)
			.where(
				and(
					eq(reconciliationHistory.status, 'success'),
					lt(reconciliationHistory.createdAt, successCutoff),
					isNotKept
				)
			)
			.run().changes;

		// 2. Delete old failed entries
		stats.deletedFailure = db
			.delete(reconciliationHistory)
			.where(
				and(
					eq(reconciliationHistory.status, 'failure'),
					lt(reconciliationHistory.createdAt, failureCutoff),
					isNotKept
				)
			)
			.run().changes;

		// 3. Keep only the last N entries per resource using a window function.
		// ROW_NUMBER() OVER (PARTITION BY resource_type, namespace, name, cluster_id
		// ORDER BY reconcile_completed_at DESC, created_at DESC) assigns rank 1 to the newest entry.
		// RETURNING id lets us derive the count without a separate count query.
		const trimmed = await db
			.delete(reconciliationHistory)
			.where(
				sql`id IN (
					SELECT id FROM (
						SELECT id,
							ROW_NUMBER() OVER (
								PARTITION BY resource_type, namespace, name, cluster_id
								ORDER BY reconcile_completed_at DESC, created_at DESC
							) as rn
						FROM ${reconciliationHistory}
					) ranked
					WHERE rn > ${CLEANUP_POLICIES.maxEntriesPerResource}
				) AND ${isNotKept}`
			)
			.returning({ id: reconciliationHistory.id });
		stats.perResourceTrimmed = trimmed.length;

		stats.totalDeleted = stats.deletedSuccess + stats.deletedFailure + stats.perResourceTrimmed;

		logger.info(
			`[ReconciliationCleanup] Cleanup completed: deleted ${stats.deletedSuccess} old success entries, ${stats.deletedFailure} old failure entries, and trimmed ${stats.perResourceTrimmed} excess entries. Total: ${stats.totalDeleted} deleted.`
		);

		return stats;
	} catch (error) {
		logger.error(error, '[ReconciliationCleanup] Cleanup failed');
		throw error;
	}
}

let cleanupScheduled = false;
let cleanupInFlight: Promise<void> | null = null;

/**
 * Single-flight wrapper: if a cleanup is already running, return the existing promise.
 */
function runCleanupOnce(): Promise<void> {
	if (cleanupInFlight) {
		return cleanupInFlight;
	}
	cleanupInFlight = cleanupReconciliationHistory()
		.then(() => {})
		.catch((err) => {
			logger.error(err, '[ReconciliationCleanup] Cleanup failed:');
		})
		.finally(() => {
			cleanupInFlight = null;
		});
	return cleanupInFlight;
}

/**
 * Schedule periodic cleanup of reconciliation history
 * Runs daily at 2 AM local server time
 */
export function scheduleCleanup(): void {
	if (cleanupScheduled) {
		logger.info('[ReconciliationCleanup] Cleanup already scheduled, skipping');
		return;
	}

	// Run cleanup daily (24 hours)
	const CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

	// Calculate initial delay to run at 2 AM
	const now = new Date();
	const nextRun = new Date();
	nextRun.setHours(2, 0, 0, 0);

	// If 2 AM has already passed today, schedule for tomorrow
	if (nextRun <= now) {
		nextRun.setDate(nextRun.getDate() + 1);
	}

	const initialDelay = nextRun.getTime() - now.getTime();

	logger.info(
		`[ReconciliationCleanup] Scheduling cleanup to run at ${nextRun.toISOString()} (in ${Math.round(initialDelay / 1000 / 60)} minutes)`
	);

	// Run initial cleanup after delay
	const initialCleanupTimeout = setTimeout(() => {
		runCleanupOnce();

		// Then run every 24 hours
		const cleanupInterval = setInterval(() => {
			runCleanupOnce();
		}, CLEANUP_INTERVAL_MS);
		cleanupInterval.unref();
	}, initialDelay);
	initialCleanupTimeout.unref();

	cleanupScheduled = true;

	// Also run an initial cleanup shortly after startup
	// We add a random jitter (0-30m) to prevent multiple instances from contending.
	const startupDelayWithJitter = 5 * MS_PER_MINUTE + getRandomJitterMs(30);

	const startupCleanupTimeout = setTimeout(() => {
		logger.info('[ReconciliationCleanup] Running initial cleanup...');
		runCleanupOnce();
	}, startupDelayWithJitter);
	startupCleanupTimeout.unref();
}
