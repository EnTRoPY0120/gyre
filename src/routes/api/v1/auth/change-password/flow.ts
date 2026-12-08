import { error, type Cookies } from '@sveltejs/kit';
import type { User } from '#lib/server/db/schema.js';
import {
	addPasswordHistory,
	clearRequiresPasswordChange,
	deleteOtherUserSessions,
	isPasswordInHistory,
	verifyPassword
} from '#lib/server/auth.js';
import { applyBetterAuthCookies, getBetterAuth } from '#lib/server/auth/better-auth.js';
import { logAudit } from '#lib/server/audit.js';
import { assertPasswordStrength } from '#lib/server/auth/password-validation.js';
import { logger } from '#lib/server/logger.js';
import { requireCredentialPasswordHash } from './credential-password';

async function ensureCurrentPasswordValid(
	user: User,
	currentPassword: string,
	currentCredentialHash: string,
	ipAddress?: string
): Promise<void> {
	const isCurrentValid = await verifyPassword(currentPassword, currentCredentialHash);
	if (isCurrentValid) return;

	await logAudit(user, 'password_change_failed', {
		success: false,
		ipAddress,
		details: { reason: 'invalid_current_password' }
	});
	throw error(401, { message: 'Current password is incorrect' });
}

async function ensurePasswordIsNotReused(
	user: User,
	newPassword: string,
	currentCredentialHash: string,
	ipAddress?: string
): Promise<void> {
	const isSamePassword = await verifyPassword(newPassword, currentCredentialHash);
	if (isSamePassword) {
		throw error(400, { message: 'New password must be different from current password' });
	}

	const isReused = await isPasswordInHistory(user.id, newPassword);
	if (!isReused) return;

	await logAudit(user, 'password_change_failed', {
		success: false,
		ipAddress,
		details: { reason: 'password_reuse_attempt' }
	});
	throw error(400, {
		message: 'New password cannot be the same as a recently used password'
	});
}

export interface ChangePasswordFlowInput {
	user: User;
	request: Request;
	cookies: Cookies;
	currentPassword: string;
	newPassword: string;
	/** The session making the request: it stays signed in, every other one is revoked. */
	sessionId: string;
	ipAddress?: string;
}

/**
 * Run the password rotation sequence after the route has validated its HTTP input.
 * The order is security-sensitive: retain the old hash before rotating it, then
 * record success and clear the first-login flag only after Better Auth succeeds.
 * Every other session of the user is then signed out, so a session opened with the
 * old password (or a stolen cookie) stops working.
 */
export async function executePasswordChange({
	user,
	request,
	cookies,
	currentPassword,
	newPassword,
	sessionId,
	ipAddress
}: ChangePasswordFlowInput): Promise<void> {
	const currentCredentialHash = await requireCredentialPasswordHash(user);

	assertPasswordStrength(newPassword);
	await ensureCurrentPasswordValid(user, currentPassword, currentCredentialHash, ipAddress);
	await ensurePasswordIsNotReused(user, newPassword, currentCredentialHash, ipAddress);

	await addPasswordHistory(user.id, currentCredentialHash);

	const auth = getBetterAuth();
	const changePasswordResult = await auth.api.changePassword({
		headers: request.headers,
		body: {
			currentPassword,
			newPassword,
			revokeOtherSessions: false
		},
		returnHeaders: true
	});
	applyBetterAuthCookies(cookies, changePasswordResult.headers);

	// Better Auth's own revokeOtherSessions also replaces the current session, which
	// would invalidate the CSRF token bound to its id; revoke the others here instead.
	let otherSessionsRevoked: number | null = null;
	try {
		otherSessionsRevoked = await deleteOtherUserSessions(user.id, sessionId);
	} catch (revokeError) {
		logger.error(revokeError, 'Failed to revoke other sessions after a password change:');
	}

	await logAudit(user, 'password_changed', {
		success: true,
		ipAddress,
		details: { userId: user.id, otherSessionsRevoked }
	});

	await clearRequiresPasswordChange(user.id);

	if (otherSessionsRevoked === null) {
		throw error(500, {
			message:
				'Your password was changed, but your other sessions could not be signed out. Contact your administrator.'
		});
	}
}
