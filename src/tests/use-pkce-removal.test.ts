/**
 * Removal of the never-honoured `use_pkce` / `usePkce` provider setting.
 *
 * PKCE is always enforced, so the column is dropped from existing databases while the
 * legacy `usePkce` key stays accepted (and ignored) by the admin API and seed config so
 * existing clients and Helm values keep working.
 */
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { initAuthTables } from '../lib/server/db/migrations/auth-tables.js';
import { initSecurityTables } from '../lib/server/db/migrations/security-tables.js';
import { buildAuthProviderUpdate } from '../lib/server/auth/provider-updates.js';
import { importFresh } from './helpers/import-fresh';

const flags = {
	hasLegacyUserProviders: false,
	hasLegacyPasswordHashColumn: false,
	hasNullableSessionToken: false
};

function columnNames(sqlite: Database.Database, table: string): string[] {
	return (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
		({ name }) => name
	);
}

describe('auth_providers.use_pkce migration', () => {
	test('fresh databases are created without the use_pkce column', () => {
		const sqlite = new Database(':memory:');
		try {
			const db = drizzle(sqlite);
			initAuthTables(db, flags);
			initSecurityTables(db, flags);
			expect(columnNames(sqlite, 'auth_providers')).not.toContain('use_pkce');
		} finally {
			sqlite.close();
		}
	});

	test('drops the legacy column from existing databases, keeps provider data, and is idempotent', () => {
		const sqlite = new Database(':memory:');
		try {
			const db = drizzle(sqlite);
			initAuthTables(db, flags);
			initSecurityTables(db, flags);
			// Recreate a pre-removal database: the column existed and an admin had disabled it.
			sqlite.exec('ALTER TABLE auth_providers ADD COLUMN use_pkce INTEGER NOT NULL DEFAULT 1');
			sqlite.exec(`
				INSERT INTO auth_providers (id, name, type, client_id, client_secret_encrypted, use_pkce)
				VALUES ('p1', 'Corp SSO', 'oidc', 'client-1', 'enc:secret', 0)
			`);
			expect(columnNames(sqlite, 'auth_providers')).toContain('use_pkce');

			initSecurityTables(db, flags);
			initSecurityTables(db, flags);

			expect(columnNames(sqlite, 'auth_providers')).not.toContain('use_pkce');
			expect(
				sqlite.prepare('SELECT id, name, type, client_id, enabled FROM auth_providers').all()
			).toEqual([{ id: 'p1', name: 'Corp SSO', type: 'oidc', client_id: 'client-1', enabled: 1 }]);
		} finally {
			sqlite.close();
		}
	});
});

describe('admin PATCH update builder', () => {
	test('ignores the deprecated usePkce field while applying the rest of the update', () => {
		const { appliedUpdate, changedKeys } = buildAuthProviderUpdate({
			name: 'Renamed',
			usePkce: false
		});
		expect(appliedUpdate).toEqual({ name: 'Renamed' });
		expect(changedKeys).toEqual(['name']);
	});
});

describe('seed provider config (Helm / GYRE_AUTH_PROVIDERS)', () => {
	type SeedHelpersModule = typeof import('../lib/server/auth/seed-provider-helpers.js');
	const SECRET_ENV = 'GYRE_AUTH_PROVIDER_LEGACY_SSO_CLIENT_SECRET';
	let prepareSeedProvider: SeedHelpersModule['prepareSeedProvider'];
	let originalSecret: string | undefined;

	beforeEach(async () => {
		originalSecret = process.env[SECRET_ENV];
		process.env[SECRET_ENV] = 'seed-secret';
		vi.doMock('../lib/server/auth/crypto', () => ({
			encryptSecret: (value: string) => `enc:${value}`
		}));
		prepareSeedProvider = (
			await importFresh<SeedHelpersModule>('../lib/server/auth/seed-provider-helpers.js')
		).prepareSeedProvider;
	});

	afterEach(() => {
		if (originalSecret === undefined) delete process.env[SECRET_ENV];
		else process.env[SECRET_ENV] = originalSecret;
		vi.restoreAllMocks();
		vi.resetModules();
	});

	test.each([true, false])(
		'still accepts legacy usePkce: %s under the strict schema, but never persists it',
		(usePkce) => {
			const provider = prepareSeedProvider(
				{ name: 'Legacy SSO', type: 'oidc', clientId: 'client-1', usePkce },
				0,
				new Map()
			);
			expect(provider.name).toBe('Legacy SSO');
			expect(provider).not.toHaveProperty('usePkce');
		}
	);

	test('still rejects genuinely unknown keys', () => {
		expect(() =>
			prepareSeedProvider(
				{ name: 'Legacy SSO', type: 'oidc', clientId: 'client-1', notARealField: true },
				0,
				new Map()
			)
		).toThrow();
	});
});
