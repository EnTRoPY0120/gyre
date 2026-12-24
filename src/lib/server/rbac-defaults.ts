/**
 * Default RBAC Policies
 * Auto-creates standard policies for viewer, editor, and admin roles
 */

import { logger } from './logger.js';
import { getDbSync } from './db/index.js';
import { rbacPolicies, rbacBindings, type User } from './db/schema.js';
import { eq, and } from 'drizzle-orm';

type Tx = Parameters<Parameters<ReturnType<typeof getDbSync>['transaction']>[0]>[0];

/**
 * Default policy IDs (deterministic UUIDs for idempotency)
 */
const DEFAULT_POLICY_IDS = {
	VIEWER_READ_ALL: '00000000-0000-0000-0000-000000000001',
	EDITOR_READ_ALL: '00000000-0000-0000-0000-000000000002',
	EDITOR_WRITE_ALL: '00000000-0000-0000-0000-000000000003'
	// Admin role doesn't need policies (has full access by role)
};

export function isDefaultPolicy(policyId: string): boolean {
	return Object.values(DEFAULT_POLICY_IDS).includes(policyId);
}

/**
 * Initialize default RBAC policies if they don't exist
 * Called on application startup
 */
export async function initializeDefaultPolicies(): Promise<void> {
	const db = getDbSync();

	const defaultPolicies = [
		{
			id: DEFAULT_POLICY_IDS.VIEWER_READ_ALL,
			name: 'Viewer: Read All Resources',
			description: 'Default policy for viewer role - read access to all FluxCD resources',
			role: 'viewer' as const,
			action: 'read' as const,
			resourceType: null, // null = all resource types
			namespacePattern: null, // null = all namespaces
			clusterId: null, // null = all clusters
			isActive: true
		},
		{
			id: DEFAULT_POLICY_IDS.EDITOR_READ_ALL,
			name: 'Editor: Read All Resources',
			description: 'Default policy for editor role - read access to all FluxCD resources',
			role: 'editor' as const,
			action: 'read' as const,
			resourceType: null,
			namespacePattern: null,
			clusterId: null,
			isActive: true
		},
		{
			id: DEFAULT_POLICY_IDS.EDITOR_WRITE_ALL,
			name: 'Editor: Write All Resources',
			description:
				'Default policy for editor role - write access (suspend, resume, reconcile) to all FluxCD resources',
			role: 'editor' as const,
			action: 'write' as const,
			resourceType: null,
			namespacePattern: null,
			clusterId: null,
			isActive: true
		}
	];

	// Skips a policy that exists, and one whose name an admin has given to another policy
	for (const policy of defaultPolicies) {
		const { changes } = await db.insert(rbacPolicies).values(policy).onConflictDoNothing();
		if (changes > 0) logger.info(`   ✓ Created default policy: ${policy.name}`);
	}
}

function getDefaultPolicyIdsForRole(role: User['role']): readonly string[] {
	switch (role) {
		case 'viewer':
			return [DEFAULT_POLICY_IDS.VIEWER_READ_ALL];
		case 'editor':
			return [DEFAULT_POLICY_IDS.EDITOR_READ_ALL, DEFAULT_POLICY_IDS.EDITOR_WRITE_ALL];
		case 'admin':
			return [];
	}
}

function ensurePolicyBinding(tx: Tx, userId: string, policyId: string): void {
	const policy = tx
		.select({ id: rbacPolicies.id })
		.from(rbacPolicies)
		.where(eq(rbacPolicies.id, policyId))
		.get();
	if (!policy) {
		// An admin deleted it. The user gets the access that the admin gives them.
		logger.warn({ userId, policyId }, 'Default policy was deleted, not assigning it');
		return;
	}

	const existing = tx
		.select({ userId: rbacBindings.userId })
		.from(rbacBindings)
		.where(and(eq(rbacBindings.userId, userId), eq(rbacBindings.policyId, policyId)))
		.get();

	if (!existing) {
		tx.insert(rbacBindings).values({ userId, policyId }).run();
	}
}

/**
 * Give a user the default policies of their role. Only for a new user or a new role: at any other
 * time a missing binding is one that an admin removed.
 */
export function bindUserToDefaultPoliciesInTx(tx: Tx, user: Pick<User, 'id' | 'role'>): void {
	// Admin role doesn't need policy bindings (has full access by role)
	for (const policyId of getDefaultPolicyIdsForRole(user.role)) {
		ensurePolicyBinding(tx, user.id, policyId);
	}
}

export function syncUserPolicyBindingsInTx(tx: Tx, user: User): void {
	// Admin doesn't need policy bindings
	if (user.role === 'admin') {
		// Remove all bindings for admin users
		tx.delete(rbacBindings).where(eq(rbacBindings.userId, user.id)).run();
		return;
	}

	// Remove all existing bindings first
	tx.delete(rbacBindings).where(eq(rbacBindings.userId, user.id)).run();

	// Add correct bindings for current role
	bindUserToDefaultPoliciesInTx(tx, user);
}
