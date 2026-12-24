import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { importFresh } from './helpers/import-fresh';
import { createAuthCryptoModuleStub, createLoggerModuleStub } from './helpers/module-stubs';

type SSOModule = typeof import('../lib/server/auth/sso.js');

function flattenSqlParts(value: unknown): string[] {
	if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
		return [String(value)];
	}

	if (Array.isArray(value)) {
		return value.flatMap((entry) => flattenSqlParts(entry));
	}

	if (!value || typeof value !== 'object') {
		return [];
	}

	if ('queryChunks' in value && Array.isArray(value.queryChunks)) {
		return value.queryChunks.flatMap((chunk) => flattenSqlParts(chunk));
	}

	if ('name' in value && typeof value.name === 'string') {
		return [`column:${value.name}`];
	}

	if ('value' in value) {
		return flattenSqlParts(value.value);
	}

	return [];
}

function whereParts(args: { where?: unknown } | undefined): string[] {
	return flattenSqlParts(args?.where);
}

function createDbState() {
	return {
		existingLink: null as { userId: string } | null,
		userLookups: [] as Array<unknown>,
		disabledUserByUsername: { id: 'user-disabled', active: false } as Record<
			string,
			unknown
		> | null,
		disabledUserByEmail: null as Record<string, unknown> | null,
		accountFindFirstArgs: [] as Array<unknown>,
		userFindFirstArgs: [] as Array<unknown>,
		updatedUserSets: [] as Array<Record<string, unknown>>,
		roleUpdates: [] as Array<unknown>,
		insertedRows: [] as Array<Record<string, unknown>>
	};
}

const dbState = createDbState();
let createOrUpdateSSOUser: SSOModule['createOrUpdateSSOUser'];

function createProviderConfig(emailClaim = 'email') {
	return {
		id: 'oidc-provider',
		name: 'OIDC',
		type: 'oidc' as const,
		enabled: true,
		clientId: 'client-id',
		clientSecretEncrypted: 'secret',
		issuerUrl: 'https://issuer.example.com',
		authorizationUrl: null,
		tokenUrl: null,
		userInfoUrl: null,
		jwksUrl: null,
		autoProvision: true,
		defaultRole: 'viewer',
		roleMapping: null,
		roleClaim: 'groups',
		usernameClaim: 'preferred_username',
		emailClaim,
		scopes: 'openid profile email',
		createdAt: new Date(),
		updatedAt: new Date()
	};
}

beforeEach(async () => {
	Object.assign(dbState, createDbState());

	vi.doMock('#lib/server/db/index.js', () => ({
		getDb: async () => ({
			query: {
				accounts: {
					findFirst: async (args: unknown) => {
						dbState.accountFindFirstArgs.push(args);
						return dbState.existingLink;
					}
				},
				users: {
					findFirst: async (args: { where?: unknown } | undefined) => {
						dbState.userFindFirstArgs.push(args);

						const nextLookup = dbState.userLookups.shift();
						if (nextLookup !== undefined) {
							return nextLookup;
						}

						const parts = whereParts(args);

						if (
							dbState.disabledUserByUsername &&
							parts.includes('column:username') &&
							parts.includes('disabled-user') &&
							parts.includes('column:active') &&
							parts.includes('false')
						) {
							const match = dbState.disabledUserByUsername;
							dbState.disabledUserByUsername = null;
							return match;
						}

						if (
							dbState.disabledUserByEmail &&
							parts.includes('column:email') &&
							parts.includes('lower(') &&
							parts.includes('disabled@example.com') &&
							parts.includes('column:active') &&
							parts.includes('false')
						) {
							const match = dbState.disabledUserByEmail;
							dbState.disabledUserByEmail = null;
							return match;
						}

						return null;
					}
				},
				appSettings: {
					findFirst: async () => null
				}
			},
			transaction: async (run: (tx: unknown) => void) =>
				run({
					insert: () => ({
						values: (row: Record<string, unknown>) => {
							dbState.insertedRows.push(row);
							return { run: () => {} };
						}
					})
				}),
			update: () => ({
				set: (values: Record<string, unknown>) => {
					dbState.updatedUserSets.push(values);
					return {
						where: async () => {}
					};
				}
			})
		})
	}));

	vi.doMock('#lib/server/auth.js', () => ({
		generateUserId: () => 'generated-user-id',
		normalizeUsername: (username: string) => username.toLowerCase().trim(),
		updateUser: async (id: string, updates: Record<string, unknown>) => {
			dbState.roleUpdates.push(updates.role);
			return { id, ...updates };
		},
		deleteUserSessions: async () => {}
	}));

	vi.doMock('../lib/server/rbac-defaults.js', () => ({
		bindUserToDefaultPoliciesInTx: () => {}
	}));

	vi.doMock('../lib/server/auth/crypto.js', () => createAuthCryptoModuleStub());

	vi.doMock('../lib/server/logger.js', () => createLoggerModuleStub());

	createOrUpdateSSOUser = (await importFresh<SSOModule>('../lib/server/auth/sso.js'))
		.createOrUpdateSSOUser;
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.resetModules();
});

describe('SSO auto provisioning', () => {
	test('blocks auto-provision when a disabled username match already exists', async () => {
		const result = await createOrUpdateSSOUser(
			'oidc-provider',
			{
				sub: 'oidc-user-1',
				email: 'disabled@example.com',
				preferred_username: 'disabled-user',
				name: 'Disabled User'
			},
			createProviderConfig()
		);

		expect(result).toEqual({ user: null, reason: 'user_disabled' });
	});

	test('blocks auto-provision when a disabled email match exists with different casing', async () => {
		dbState.disabledUserByUsername = null;
		dbState.disabledUserByEmail = {
			id: 'user-disabled-email',
			active: false,
			email: 'disabled@example.com'
		};

		const result = await createOrUpdateSSOUser(
			'oidc-provider',
			{
				sub: 'oidc-user-2',
				email: 'Disabled@Example.com',
				preferred_username: 'another-user',
				name: 'Disabled Email User'
			},
			createProviderConfig()
		);

		expect(result).toEqual({ user: null, reason: 'user_disabled' });
		expect(whereParts(dbState.userFindFirstArgs[1] as { where?: unknown })).toEqual(
			expect.arrayContaining(['column:email', 'lower(', 'disabled@example.com', 'column:active'])
		);
	});

	test('returns a disabled linked user, so that the refusal can be logged with the user', async () => {
		const user = { id: 'user-1', username: 'vera', role: 'viewer', active: false };
		dbState.existingLink = { userId: user.id };
		dbState.userLookups = [user];

		const result = await createOrUpdateSSOUser(
			'oidc-provider',
			{ sub: 'oidc-user-1' },
			createProviderConfig()
		);

		expect(result).toEqual({ user, reason: 'user_disabled' });
	});

	test('finds a free username when the wanted one and its first alternative are taken', async () => {
		const free = null;
		const notDisabled = null;
		dbState.userLookups = [notDisabled, { id: 'a' }, { id: 'b' }, free, { id: 'new-user' }];

		const result = await createOrUpdateSSOUser(
			'oidc-provider',
			{ sub: 'auth0|64f1aaaa', preferred_username: 'john' },
			createProviderConfig()
		);

		expect(result.accountLinked).toBe(true);
		expect(dbState.insertedRows[0]).toEqual(expect.objectContaining({ username: 'john_3' }));
	});

	test('preserves a verified email when an existing SSO user logs in without an IdP email', async () => {
		dbState.existingLink = { userId: 'existing-user-id' };
		dbState.userLookups = [
			{
				id: 'existing-user-id',
				username: 'existing-user',
				email: 'verified@example.com',
				name: 'Existing User',
				image: null,
				role: 'viewer',
				active: true,
				isLocal: false,
				emailVerified: true
			}
		];

		const result = await createOrUpdateSSOUser(
			'oidc-provider',
			{
				sub: 'oidc-user-3',
				preferred_username: 'existing-user',
				name: 'Existing User'
			},
			createProviderConfig()
		);

		expect(result).toEqual({
			user: {
				id: 'existing-user-id',
				username: 'existing-user',
				email: 'verified@example.com',
				name: 'Existing User',
				image: null,
				role: 'viewer',
				active: true,
				isLocal: false,
				emailVerified: true
			}
		});
		expect(dbState.updatedUserSets).toHaveLength(0);
	});

	test('changes the role of an existing user only when the provider maps groups', async () => {
		const signIn = (roleMapping: string | null) => {
			dbState.existingLink = { userId: 'user-1' };
			dbState.userLookups = [{ id: 'user-1', username: 'vera', role: 'admin', active: true }];
			return createOrUpdateSSOUser(
				'oidc-provider',
				{ sub: 'oidc-user-1', groups: ['staff'] },
				{ ...createProviderConfig(), roleMapping }
			);
		};

		for (const roleMapping of [null, '{"admin":[],"editor":[],"viewer":[]}']) {
			expect((await signIn(roleMapping)).user?.role).toBe('admin');
		}
		expect(dbState.roleUpdates).toEqual([]);

		await signIn('{"editor":["staff"]}');
		await signIn('{"admin":["platform"]}');
		expect(dbState.roleUpdates).toEqual(['editor', 'viewer']);
	});

	test('does not verify an existing email when the IdP omits the email claim', async () => {
		dbState.existingLink = { userId: 'existing-user-id' };
		dbState.userLookups = [
			{
				id: 'existing-user-id',
				username: 'existing-user',
				email: 'verified@example.com',
				name: 'Existing User',
				image: null,
				role: 'viewer',
				active: true,
				isLocal: false,
				emailVerified: false
			}
		];

		const result = await createOrUpdateSSOUser(
			'oidc-provider',
			{
				sub: 'oidc-user-3a',
				preferred_username: 'existing-user',
				name: 'Existing User',
				emailVerified: true
			},
			createProviderConfig('missing.email')
		);

		expect(result).toEqual({
			user: {
				id: 'existing-user-id',
				username: 'existing-user',
				email: 'verified@example.com',
				name: 'Existing User',
				image: null,
				role: 'viewer',
				active: true,
				isLocal: false,
				emailVerified: false
			}
		});
		expect(dbState.updatedUserSets.some((values) => values.emailVerified === true)).toBe(false);
	});

	test('canonicalizes configured email claims before validating and saving them', async () => {
		dbState.existingLink = { userId: 'existing-user-id' };
		dbState.userLookups = [
			{
				id: 'existing-user-id',
				username: 'existing-user',
				email: 'old@example.com',
				name: 'Existing User',
				image: null,
				role: 'viewer',
				active: true,
				isLocal: false,
				emailVerified: true
			},
			{
				id: 'existing-user-id',
				username: 'existing-user',
				email: 'disabled@example.com',
				name: 'Existing User',
				image: null,
				role: 'viewer',
				active: true,
				isLocal: false,
				emailVerified: false
			}
		];

		await createOrUpdateSSOUser(
			'oidc-provider',
			{
				sub: 'oidc-user-4',
				preferred_username: 'existing-user',
				name: 'Existing User',
				profile: { email: ' Disabled@Example.com ' }
			},
			createProviderConfig('profile.email')
		);

		expect(dbState.updatedUserSets).toHaveLength(1);
		expect(dbState.updatedUserSets[0]).toEqual(
			expect.objectContaining({ email: 'disabled@example.com', emailVerified: false })
		);
	});

	test('canonicalizes fallback userInfo.email before validating and saving it', async () => {
		dbState.existingLink = { userId: 'existing-user-id' };
		dbState.userLookups = [
			{
				id: 'existing-user-id',
				username: 'existing-user',
				email: 'old@example.com',
				name: 'Existing User',
				image: null,
				role: 'viewer',
				active: true,
				isLocal: false,
				emailVerified: true
			},
			{
				id: 'existing-user-id',
				username: 'existing-user',
				email: 'fallback@example.com',
				name: 'Existing User',
				image: null,
				role: 'viewer',
				active: true,
				isLocal: false,
				emailVerified: false
			}
		];

		await createOrUpdateSSOUser(
			'oidc-provider',
			{
				sub: 'oidc-user-5',
				preferred_username: 'existing-user',
				name: 'Existing User',
				email: ' Fallback@Example.com '
			},
			createProviderConfig('missing.email')
		);

		expect(dbState.updatedUserSets).toHaveLength(1);
		expect(dbState.updatedUserSets[0]).toEqual(
			expect.objectContaining({ email: 'fallback@example.com', emailVerified: false })
		);
	});
});
