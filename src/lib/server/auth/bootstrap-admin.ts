import { createLocalAccountIssuer } from './account-issuer.js';
import { logger } from '../logger.js';
import { getDbSync, type NewUser, type User } from '../db/index.js';
import { accounts, users } from '../db/schema.js';
import { sql } from 'drizzle-orm';
import { unlinkSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { loginAttemptsTotal } from '../metrics.js';
import {
	generateStrongPassword,
	generateUserId,
	hashPassword,
	validateAdminPasswordStrength
} from './passwords.js';
import { getUserByUsername } from './users.js';
import { verifyManagedUserPassword } from './credentials.js';
import {
	checkInClusterAdminPassword,
	isInClusterMode,
	loadOrCreateInClusterAdmin
} from './in-cluster-admin.js';

// How long startup waits for the admin Secret of an existing installation.
const ADMIN_SECRET_WAIT_MS = 5_000;

// Tracks whether a setup token file has been written and not yet consumed
let pendingSetupCleanup = false;

// Path to the local-dev setup token file; cleared after first successful login
let setupTokenFilePath: string | null = null;

export function setSetupTokenFile(filePath: string): void {
	setupTokenFilePath = filePath;
}

function clearSetupTokenState(): void {
	setupTokenFilePath = null;
	pendingSetupCleanup = false;
}

function handleSetupTokenCleanupError(error: unknown, filePath: string): void {
	if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
		clearSetupTokenState();
		return;
	}
	logger.error(
		{ err: error, filePath },
		'[Auth] Failed to remove setup token file; manual removal may be required'
	);
}

export function cleanupSetupTokenFile(): void {
	if (!pendingSetupCleanup || setupTokenFilePath === null) return;
	const filePath = setupTokenFilePath;
	try {
		unlinkSync(filePath);
		clearSetupTokenState();
	} catch (err) {
		handleSetupTokenCleanupError(err, filePath);
	}
}

// Check if any users exist (for initial setup)
async function hasUsers(): Promise<boolean> {
	try {
		const db = getDbSync();
		const result = db
			.select({ count: sql<number>`count(*)` })
			.from(users)
			.get();
		return (result?.count ?? 0) > 0;
	} catch {
		// Table doesn't exist yet - no users
		return false;
	}
}

function createAdminUser(requiresPasswordChange: boolean): NewUser {
	return {
		id: generateUserId(),
		username: 'admin',
		name: 'admin',
		role: 'admin',
		email: 'admin@gyre.local',
		active: true,
		requiresPasswordChange
	};
}

function insertAdminUser(password: string | null, requiresPasswordChange: boolean): void {
	const db = getDbSync();
	const newUser = createAdminUser(requiresPasswordChange);
	db.transaction((tx) => {
		tx.insert(users).values(newUser).run();
		tx.insert(accounts)
			.values({
				id: generateUserId(),
				providerId: 'credential',
				issuer: createLocalAccountIssuer('credential'),
				accountId: newUser.id,
				userId: newUser.id,
				password
			})
			.run();
	});
}

async function createInClusterAdmin(): Promise<string> {
	const password = await loadOrCreateInClusterAdmin();
	if (!password) {
		throw new Error(
			'Initial admin secret could not be loaded or created. Fix the in-cluster secret name, namespace, or RBAC permissions and restart Gyre.'
		);
	}

	// Keep a credential account row for symmetry with local mode while leaving
	// the Kubernetes secret as the sole password source of truth.
	insertAdminUser(null, false);
	return password;
}

function getLocalAdminPassword(): string {
	const configuredPassword = process.env.ADMIN_PASSWORD;
	if (!configuredPassword) return generateStrongPassword();

	validateAdminPasswordStrength(configuredPassword, process.env.NODE_ENV === 'production');
	return configuredPassword;
}

function persistLocalSetupToken(
	password: string,
	persistSetupToken?: (password: string) => string | void
): void {
	let persistedSetupTokenFile: string | undefined;
	try {
		persistedSetupTokenFile = persistSetupToken?.(password) ?? undefined;
	} catch (error) {
		logger.error(
			error,
			'Failed to persist local setup token before admin creation. Fix filesystem permissions for the local setup token path and restart Gyre.'
		);
		throw error;
	}

	pendingSetupCleanup = true;
	if (persistedSetupTokenFile) setSetupTokenFile(persistedSetupTokenFile);
}

async function persistLocalAdmin(password: string): Promise<void> {
	try {
		const passwordHash = await hashPassword(password);
		insertAdminUser(passwordHash, true);
	} catch (error) {
		cleanupSetupTokenFile();
		throw error;
	}
}

async function createLocalAdmin(options?: {
	persistSetupToken?: (password: string) => string | void;
}): Promise<string> {
	const password = getLocalAdminPassword();
	persistLocalSetupToken(password, options?.persistSetupToken);
	await persistLocalAdmin(password);
	return password;
}

/**
 * Create default admin if no users exist
 * - In-cluster mode: Uses K8s secret for password
 * - Local development: Uses ADMIN_PASSWORD env var or generates a password
 */
export async function createDefaultAdminIfNeeded(options?: {
	persistSetupToken?: (password: string) => string | void;
}): Promise<{
	password: string | null;
	mode: string;
}> {
	const hasAnyUsers = await hasUsers();

	if (hasAnyUsers) {
		if (isInClusterMode()) {
			// Finish before serving requests, but also start while the Kubernetes API does not answer.
			await Promise.race([
				checkInClusterAdminPassword(),
				delay(ADMIN_SECRET_WAIT_MS, undefined, { ref: false })
			]);
		}
		return { password: null, mode: isInClusterMode() ? 'in-cluster' : 'local' };
	}

	if (isInClusterMode()) {
		return { password: await createInClusterAdmin(), mode: 'in-cluster' };
	}

	return { password: await createLocalAdmin(options), mode: 'local' };
}

/**
 * Authenticate user
 * - In-cluster mode: Admin validates against K8s secret, others against SQLite
 * - Local dev mode: All users validate against SQLite
 */
export async function authenticateUser(username: string, password: string): Promise<User | null> {
	const user = await getUserByUsername(username);

	if (!user || !user.active) {
		loginAttemptsTotal.labels('failure').inc();
		return null;
	}

	const isValid = await verifyManagedUserPassword(user, password);

	if (!isValid) {
		loginAttemptsTotal.labels('failure').inc();
		return null;
	}

	loginAttemptsTotal.labels('success').inc();

	// First successful login: delete the setup token file so credentials do not
	// persist on disk beyond first use.
	cleanupSetupTokenFile();

	return user;
}
