import { eq } from 'drizzle-orm';
import { getDbSync } from '../db/index.js';
import { appSettings, sessions, users } from '../db/schema.js';
import { logger } from '../logger.js';
import { verifyPassword } from './passwords.js';

const SETTING_KEY = 'auth.inClusterAdminPasswordHash';

/**
 * The in-cluster admin's password changes in its Kubernetes Secret, outside Gyre. Compare it with
 * the last one Gyre saw, and end the admin's sessions when it is a different one.
 */
export async function endAdminSessionsOnPasswordChange(
	password: string,
	passwordHash: string
): Promise<void> {
	const db = getDbSync();
	const readLastHash = () =>
		db
			.select({ value: appSettings.value })
			.from(appSettings)
			.where(eq(appSettings.key, SETTING_KEY))
			.get()?.value;

	const lastHash = readLastHash();
	if (lastHash && (await verifyPassword(password, lastHash))) return;

	const hasEndedSessions = db.transaction((tx) => {
		// Startup and a sign-in can both get here. Only the first may end sessions.
		if (readLastHash() !== lastHash) return false;

		const updatedAt = new Date();
		tx.insert(appSettings)
			.values({ key: SETTING_KEY, value: passwordHash, updatedAt })
			.onConflictDoUpdate({ target: appSettings.key, set: { value: passwordHash, updatedAt } })
			.run();
		if (!lastHash) return false;

		const admin = tx.select({ id: users.id }).from(users).where(eq(users.username, 'admin')).get();
		if (!admin) return false;
		return tx.delete(sessions).where(eq(sessions.userId, admin.id)).run().changes > 0;
	});
	if (hasEndedSessions) {
		logger.info('[Auth] The admin password has changed; ended the sessions of the admin user');
	}
}
