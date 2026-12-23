import { logger } from '../../logger.js';

export interface RollbackHistoryEntry {
	id: string;
	revision: string | null;
	specSnapshot: string | null;
}

export type RollbackPatch = Array<{ op: 'replace' | 'add'; path: string; value: unknown }>;

export function findRollbackHistoryEntry(
	history: readonly RollbackHistoryEntry[],
	revisionOrHistoryId: string
): RollbackHistoryEntry {
	const historyEntry = history.find(
		(entry) => entry.id === revisionOrHistoryId || entry.revision === revisionOrHistoryId
	);

	if (!historyEntry) {
		throw new Error(
			`No history entry found for revision/ID: ${revisionOrHistoryId}. Cannot rollback.`
		);
	}

	return historyEntry;
}

export function parseRollbackSnapshot(
	historyEntry: RollbackHistoryEntry,
	revisionOrHistoryId: string
): unknown {
	if (!historyEntry.specSnapshot) {
		throw new Error(`History entry ${revisionOrHistoryId} has no spec snapshot. Cannot rollback.`);
	}

	try {
		return JSON.parse(historyEntry.specSnapshot);
	} catch (error) {
		logger.error(
			error,
			`[Rollback] Failed to parse spec snapshot for history entry ${historyEntry.id}`
		);
		throw new Error(
			`Invalid spec snapshot in history entry ${revisionOrHistoryId}. Cannot rollback.`
		);
	}
}

/**
 * Build a JSON Patch that replaces the whole spec. A merge patch would keep every field that was
 * added after the snapshot.
 */
export function buildRollbackPatch(
	spec: unknown,
	revision: string | null,
	currentAnnotations: Record<string, string> | undefined,
	now = new Date().toISOString()
): RollbackPatch {
	return [
		{ op: 'replace', path: '/spec', value: spec },
		{
			op: 'add',
			path: '/metadata/annotations',
			value: {
				...currentAnnotations,
				'reconcile.fluxcd.io/requestedAt': now,
				'gyre.io/rolledBackFrom': revision || 'unknown',
				'gyre.io/rolledBackAt': now
			}
		}
	];
}
