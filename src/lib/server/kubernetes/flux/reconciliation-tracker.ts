import { and, desc, eq, gte, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { logger } from '../../logger.js';
import { getDbSync, type NewReconciliationHistory } from '../../db/index.js';
import { reconciliationHistory } from '../../db/schema.js';
import { keptVersions } from './reconciliation-cleanup.js';
import { buildOutcomeEntry, buildTriggerEntry } from './reconciliation-entry.js';
import type { CaptureReconciliationOptions } from './reconciliation-entry.js';
import type { FluxResourceType } from './resources.js';

export type { CaptureReconciliationOptions } from './reconciliation-entry.js';

type ReconciliationDb = ReturnType<typeof getDbSync>;

/**
 * An outcome is recorded once, and again when the latest entry has another spec or status, for example
 * after a rollback or a recovery. Without an outcome, only a new spec is recorded.
 */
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

	if (entry.status === 'unknown') {
		return (await findLatest())?.specSnapshot === entry.specSnapshot;
	}

	// Receivers, image policies and others have no revision, so only a repeat of the last outcome is known.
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

	const latest = await findLatest();
	return !latest || (latest.specSnapshot === entry.specSnapshot && latest.status === entry.status);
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

const DEFAULT_HISTORY_LIMIT = 100;

export interface GetReconciliationHistoryOptions {
	/** Default: the newest 100, and after them the versions that a rollback may need. */
	limit?: number;
	status?: 'success' | 'failure' | 'unknown';
	since?: Date;
	/** Only the entry with this ID, or the entries with this revision. */
	idOrRevision?: string;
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

	const sameResource = and(
		eq(reconciliationHistory.resourceType, resourceType),
		eq(reconciliationHistory.namespace, namespace),
		eq(reconciliationHistory.name, name),
		eq(reconciliationHistory.clusterId, clusterId)
	);
	const conditions = [sameResource];

	if (options.status) {
		conditions.push(eq(reconciliationHistory.status, options.status));
	}

	if (options.since) {
		conditions.push(gte(reconciliationHistory.reconcileCompletedAt, options.since));
	}

	if (options.idOrRevision) {
		conditions.push(
			or(
				eq(reconciliationHistory.id, options.idOrRevision),
				eq(reconciliationHistory.revision, options.idOrRevision)
			)
		);
	}

	// Editing a source keeps its artifact, and with it the completion time.
	const orderBy = [
		desc(reconciliationHistory.reconcileCompletedAt),
		desc(reconciliationHistory.createdAt)
	];
	const history = await db.query.reconciliationHistory.findMany({
		where: and(...conditions),
		orderBy,
		limit: options.limit || DEFAULT_HISTORY_LIMIT
	});

	const isFiltered = conditions.length > 1;
	if (options.limit || isFiltered || history.length < DEFAULT_HISTORY_LIMIT) return history;

	// Not with db.query: it renames the table, also inside the subquery.
	const kept = db
		.select()
		.from(reconciliationHistory)
		.where(sql`${reconciliationHistory.id} IN (${keptVersions(sameResource)})`)
		.orderBy(...orderBy)
		.all();
	const shown = new Set(history.map(({ id }) => id));
	return [...history, ...kept.filter(({ id }) => !shown.has(id))];
}
