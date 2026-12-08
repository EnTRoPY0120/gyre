import { and, eq, gt, lte } from 'drizzle-orm';
import { logger } from '../logger.js';
import { getDb } from '../db/index.js';
import { sessions } from '../db/schema.js';
import { sessionsCleanedUpTotal } from '../metrics.js';

export async function deleteUserSessions(userId: string): Promise<void> {
	const db = await getDb();
	await db.delete(sessions).where(eq(sessions.userId, userId));
}

/** Whether the user's session still exists and hasn't expired (it is gone once revoked). */
export async function isSessionActive(
	sessionId: string,
	userId: string,
	now: Date = new Date()
): Promise<boolean> {
	const db = await getDb();
	const rows = await db
		.select({ id: sessions.id })
		.from(sessions)
		.where(
			and(eq(sessions.id, sessionId), eq(sessions.userId, userId), gt(sessions.expiresAt, now))
		)
		.limit(1);
	return rows.length > 0;
}

export async function cleanupExpiredSessions(): Promise<number> {
	const db = await getDb();
	const now = new Date();
	const result = await db
		.delete(sessions)
		.where(lte(sessions.expiresAt, now))
		.returning({ id: sessions.id });

	const count = result.length;
	if (count > 0) {
		sessionsCleanedUpTotal.inc(count);
		logger.info(`[Auth] Cleaned up ${count} expired session(s)`);
	}
	return count;
}
