import { and, desc, eq, gte, isNotNull, isNull } from 'drizzle-orm';
import { logger } from '../../logger.js';
import { getDbSync, type NewReconciliationHistory } from '../../db/index.js';
import { reconciliationHistory } from '../../db/schema.js';
import { buildOutcomeEntry, buildTriggerEntry } from './reconciliation-entry.js';
import type { CaptureReconciliationOptions } from './reconciliation-entry.js';
import type { FluxResourceType } from './resources.js';

export type { CaptureReconciliationOptions } from './reconciliation-entry.js';

type ReconciliationDb = ReturnType<typeof getDbSync>;

/** An outcome is recorded once, but again when the spec has changed since the last one. */
async function isDuplicateOutcome(
	db: ReconciliationDb,
	options: CaptureReconciliationOptions,
	entry: NewReconciliationHistory
): Promise<boolean> {
	if (!options.resource) return false;

	const sameResource = and(
		eq(reconciliationHistory.resourceType, options.resourceType),
		eq(reconciliationHistory.namespace, options.namespace),
		eq(reconciliationHistory.name, options.name),
		eq(reconciliationHistory.clusterId, options.clusterId)
	);
	const findLatest = () =>
		db.query.reconciliationHistory.findFirst({
			where: and(sameResource, isNotNull(reconciliationHistory.specSnapshot)),
			orderBy: [
				desc(reconciliationHistory.createdAt),
				desc(reconciliationHistory.reconcileCompletedAt)
			]
		});

	// Alerts, Providers and others have no revision, so only a repeat of the last outcome is known.
	if (!entry.revision) {
		const latest = await findLatest();
		return (
			!!latest &&
			latest.status === entry.status &&
			latest.specSnapshot === entry.specSnapshot &&
			latest.readyReason === entry.readyReason &&
			latest.readyMessage === entry.readyMessage &&
			latest.reconcileStartedAt?.getTime() === entry.reconcileStartedAt?.getTime()
		);
	}

	const equalsOrNull = <T extends string>(
		column: typeof reconciliationHistory.readyReason | typeof reconciliationHistory.specSnapshot,
		value: T | null | undefined
	) => (value ? eq(column, value) : isNull(column));

	const existing = await db.query.reconciliationHistory.findFirst({
		where: and(
			sameResource,
			eq(reconciliationHistory.revision, entry.revision),
			eq(reconciliationHistory.status, entry.status),
			equalsOrNull(reconciliationHistory.readyReason, entry.readyReason),
			equalsOrNull(reconciliationHistory.specSnapshot, entry.specSnapshot)
		)
	});
	if (!existing) return false;

	// Going back to an earlier spec, for example with a rollback, is a new version too.
	const latest = await findLatest();
	return !latest || latest.specSnapshot === entry.specSnapshot;
}

/**
 * Capture a reconciliation event to the database.
 * Called either when a FluxCD resource completes a reconciliation (resource
 * provided) or when a reconciliation is manually triggered (no resource) to
 * record the trigger event without stale status/revision data.
 */
export async function captureReconciliation(options: CaptureReconciliationOptions): Promise<void> {
	try {
		const db = getDbSync();
		const entry = options.resource
			? buildOutcomeEntry({ ...options, resource: options.resource })
			: buildTriggerEntry(options);

		if (await isDuplicateOutcome(db, options, entry)) return;
		await db.insert(reconciliationHistory).values(entry);
	} catch (error) {
		// Don't throw - history capture should never break the main flow
		logger.error(error, '[ReconciliationTracker] Failed to capture reconciliation');
	}
}

export interface GetReconciliationHistoryOptions {
	limit?: number;
	status?: 'success' | 'failure' | 'unknown';
	since?: Date;
}

/**
 * Get reconciliation history for a specific resource
 * @param resourceType - FluxCD resource type (e.g., 'GitRepository')
 * @param namespace - Kubernetes namespace
 * @param name - Resource name
 * @param clusterId - Cluster identifier
 * @param options - Query filters
 * @returns Array of reconciliation history entries
 */
export async function getReconciliationHistory(
	resourceType: FluxResourceType,
	namespace: string,
	name: string,
	clusterId: string = 'in-cluster',
	options: GetReconciliationHistoryOptions = {}
): Promise<(typeof reconciliationHistory.$inferSelect)[]> {
	const db = getDbSync();

	const conditions = [
		eq(reconciliationHistory.resourceType, resourceType),
		eq(reconciliationHistory.namespace, namespace),
		eq(reconciliationHistory.name, name),
		eq(reconciliationHistory.clusterId, clusterId)
	];

	if (options.status) {
		conditions.push(eq(reconciliationHistory.status, options.status));
	}

	if (options.since) {
		conditions.push(gte(reconciliationHistory.reconcileCompletedAt, options.since));
	}

	const history = await db.query.reconciliationHistory.findMany({
		where: and(...conditions),
		// Editing a source keeps its artifact, and with it the completion time.
		orderBy: [
			desc(reconciliationHistory.reconcileCompletedAt),
			desc(reconciliationHistory.createdAt)
		],
		limit: options.limit || 100
	});

	return history;
}
