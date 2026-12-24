export type { K8sInvolvedObject, K8sEvent } from './events';
export type { ReconciliationEntry } from './reconciliation';

export interface ResourceDiff {
	kind: string;
	name: string;
	namespace: string;
	desired: string;
	live: string | null;
	error?: string;
	/** The error is a known limit of the preview, not a failure. */
	notCompared?: boolean;
}

export interface DiffResponse {
	diffs: ResourceDiff[];
	skippedSecrets?: number;
	timestamp?: number;
	revision?: string | null;
}
