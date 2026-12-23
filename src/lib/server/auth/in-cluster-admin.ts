import { logger } from '../logger.js';
import * as k8s from '@kubernetes/client-node';
import type { User } from '../db/index.js';
import {
	generateStrongPassword,
	hashPassword,
	normalizeUsername,
	validateAdminPasswordStrength,
	verifyPassword
} from './passwords.js';
import { getCurrentNamespace } from '../kubernetes/namespace.js';
import { endAdminSessionsOnPasswordChange } from './admin-password-change.js';
import { ADMIN_SECRET_NAME } from './constants.js';

let inClusterAdminPasswordHash: string | null = null;
let inClusterFirstLoginDone = false;

export function isInClusterMode(): boolean {
	return !!process.env.KUBERNETES_SERVICE_HOST;
}

export function isInClusterAdmin(user: User): boolean {
	return normalizeUsername(user.username) === 'admin' && isInClusterMode();
}

// Create Kubernetes Core API client (works both in-cluster and locally)
async function createK8sClient(): Promise<k8s.CoreV1Api> {
	const { loadKubeConfig } = await import('../kubernetes/config.js');
	const kc = loadKubeConfig();
	return kc.makeApiClient(k8s.CoreV1Api);
}

/**
 * Check if the initial admin secret has been marked as consumed
 */
async function isSecretConsumed(api: k8s.CoreV1Api, namespace: string): Promise<boolean> {
	try {
		const result = await api.readNamespacedSecret({
			name: ADMIN_SECRET_NAME,
			namespace
		});
		const labels = result.metadata?.labels || {};
		return labels['gyre.io/initial-password-consumed'] === 'true';
	} catch {
		// If secret doesn't exist, it's not consumed
		return false;
	}
}

/**
 * Mark the initial admin secret as consumed after first login
 */
async function markSecretConsumed(api: k8s.CoreV1Api, namespace: string): Promise<void> {
	// Merge the label so externally managed Secrets without labels are supported.
	await api.patchNamespacedSecret(
		{
			name: ADMIN_SECRET_NAME,
			namespace,
			body: {
				metadata: {
					labels: { 'gyre.io/initial-password-consumed': 'true' }
				}
			}
		},
		k8s.setHeaderOptions('Content-Type', k8s.PatchStrategy.MergePatch)
	);
}

function isNotFoundError(error: unknown): boolean {
	return (error as { code?: number }).code === 404;
}

async function loadExistingAdminPassword(
	api: k8s.CoreV1Api,
	namespace: string
): Promise<string | null> {
	try {
		const result = await api.readNamespacedSecret({
			name: ADMIN_SECRET_NAME,
			namespace
		});
		const passwordBase64 = result.data?.['password'];

		if (!passwordBase64) {
			return null;
		}

		const password = Buffer.from(passwordBase64, 'base64').toString('utf-8');
		const passwordHash = await hashPassword(password);
		await endAdminSessionsOnPasswordChange(password, passwordHash);
		inClusterAdminPasswordHash = passwordHash;
		inClusterFirstLoginDone = await isSecretConsumed(api, namespace);
		return password;
	} catch (error: unknown) {
		if (isNotFoundError(error)) {
			return null;
		}
		throw error;
	}
}

async function createInitialAdminPassword(api: k8s.CoreV1Api, namespace: string): Promise<string> {
	const password = process.env.ADMIN_PASSWORD || generateStrongPassword();
	if (process.env.ADMIN_PASSWORD) {
		validateAdminPasswordStrength(process.env.ADMIN_PASSWORD, true);
	}

	const passwordHash = await hashPassword(password);

	const secret: k8s.V1Secret = {
		apiVersion: 'v1',
		kind: 'Secret',
		metadata: {
			name: ADMIN_SECRET_NAME,
			namespace,
			labels: {
				'app.kubernetes.io/managed-by': 'gyre',
				'gyre.io/secret-type': 'initial-admin-password'
			}
		},
		stringData: {
			password
		}
	};

	await api.createNamespacedSecret({
		namespace,
		body: secret
	});
	logger.info(`Created initial admin secret in namespace "${namespace}"`);
	await endAdminSessionsOnPasswordChange(password, passwordHash);
	inClusterAdminPasswordHash = passwordHash;

	return password;
}

/**
 * Load or create in-cluster admin password from Kubernetes secret
 * - If secret exists and has password: load it
 * - If secret doesn't exist: generate password and create secret
 * - Returns the plaintext password (for initial display only)
 */
export async function loadOrCreateInClusterAdmin(): Promise<string | null> {
	try {
		const api = await createK8sClient();
		const namespace = getCurrentNamespace();

		return (
			(await loadExistingAdminPassword(api, namespace)) ??
			(await createInitialAdminPassword(api, namespace))
		);
	} catch (error) {
		logger.error(
			error,
			`Failed to setup in-cluster admin. Fix the ${ADMIN_SECRET_NAME} secret name, namespace, or Kubernetes RBAC permissions and restart Gyre:`
		);
		throw error;
	}
}

/**
 * Read the Secret at startup, so that a changed password takes effect for existing sessions too.
 * When that fails, the admin's next sign-in reads it.
 */
export async function checkInClusterAdminPassword(): Promise<void> {
	try {
		await loadExistingAdminPassword(await createK8sClient(), getCurrentNamespace());
	} catch (error) {
		logger.warn(
			error,
			`Could not read the ${ADMIN_SECRET_NAME} secret. If its password has changed, existing admin sessions stay active until the next admin sign-in or restart.`
		);
	}
}

async function ensureInClusterAdminPasswordHash(): Promise<string | null> {
	if (!inClusterAdminPasswordHash) {
		// Try to load from secret if not already loaded
		await loadOrCreateInClusterAdmin();
	}

	return inClusterAdminPasswordHash;
}

async function markInClusterAdminFirstLogin(): Promise<void> {
	try {
		const api = await createK8sClient();
		const namespace = getCurrentNamespace();
		await markSecretConsumed(api, namespace);
		inClusterFirstLoginDone = true;
	} catch (error) {
		logger.error(error, 'Failed to mark secret as consumed:');
	}
}

/**
 * Validate admin login for in-cluster mode
 * - Checks against the K8s secret password
 * - After first successful login, marks secret as consumed
 */
export async function validateInClusterAdmin(password: string): Promise<boolean> {
	const passwordHash = await ensureInClusterAdminPasswordHash();
	if (!passwordHash) {
		return false;
	}

	const isValid = await verifyPassword(password, passwordHash);

	if (isValid && !inClusterFirstLoginDone) {
		await markInClusterAdminFirstLogin();
	}

	return isValid;
}
