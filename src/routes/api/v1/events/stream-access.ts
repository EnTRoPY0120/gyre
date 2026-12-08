import { getUserById, isSessionActive } from '#lib/server/auth.js';
import type { User } from '#lib/server/db/schema.js';
import { checkClusterWideReadPermission } from '#lib/server/rbac.js';

export interface EventStreamIdentity {
	/** The session the stream was opened with, when there is one. */
	sessionId: string | undefined;
	userId: string;
	clusterId: string | undefined;
}

export interface EventStreamAccessDependencies {
	isSessionActive: (sessionId: string, userId: string) => Promise<boolean>;
	getUserById: (id: string) => Promise<User | null>;
	checkClusterWideReadPermission: (user: User, clusterId?: string) => Promise<boolean>;
}

const defaultDependencies: EventStreamAccessDependencies = {
	isSessionActive,
	getUserById,
	checkClusterWideReadPermission
};

/**
 * Whether an open event stream may keep receiving events: the stream is only
 * authorized when it connects, so this re-checks what that check relied on. The
 * session must not be revoked or expired, and the user, reloaded so a role change
 * counts, must still be active with cluster-wide read on the stream's cluster.
 */
export async function hasEventStreamAccess(
	identity: EventStreamIdentity,
	dependencies: EventStreamAccessDependencies = defaultDependencies
): Promise<boolean> {
	if (
		identity.sessionId &&
		!(await dependencies.isSessionActive(identity.sessionId, identity.userId))
	) {
		return false;
	}

	const user = await dependencies.getUserById(identity.userId);
	if (!user || !user.active) return false;

	return dependencies.checkClusterWideReadPermission(user, identity.clusterId);
}

/**
 * Re-check a stream's access every `intervalMs` and call `onRevoked` once it is
 * gone. A failed check (say, a database error) keeps the stream open; the next
 * check tries again. Returns a function that stops the checks.
 */
export function watchEventStreamAccess(options: {
	intervalMs: number;
	check: () => Promise<boolean>;
	onRevoked: () => void;
	onError: (error: unknown) => void;
}): () => void {
	let stopped = false;
	let checking = false;

	const timer = setInterval(async () => {
		if (stopped || checking) return;
		checking = true;
		try {
			const allowed = await options.check();
			if (!allowed && !stopped) {
				stopped = true;
				clearInterval(timer);
				options.onRevoked();
			}
		} catch (error) {
			options.onError(error);
		} finally {
			checking = false;
		}
	}, options.intervalMs);

	return () => {
		stopped = true;
		clearInterval(timer);
	};
}
