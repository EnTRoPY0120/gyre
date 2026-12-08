/**
 * The per-provider `trust_unverified_email` opt-out from requiring IdP-verified
 * emails under the domain allowlist: added to existing databases switched off,
 * and only ever set from a real boolean.
 */
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { describe, expect, test } from 'vitest';
import { initAuthTables } from '../lib/server/db/migrations/auth-tables.js';
import { initSecurityTables } from '../lib/server/db/migrations/security-tables.js';
import { buildAuthProviderUpdate } from '../lib/server/auth/provider-updates.js';

const flags = {
	hasLegacyUserProviders: false,
	hasLegacyPasswordHashColumn: false,
	hasNullableSessionToken: false
};

describe('auth_providers.trust_unverified_email migration', () => {
	test('adds the column, switched off, to existing providers and is idempotent', () => {
		const sqlite = new Database(':memory:');
		try {
			const db = drizzle(sqlite);
			initAuthTables(db, flags);
			initSecurityTables(db, flags);
			// Recreate a database from before the column existed.
			sqlite.exec('ALTER TABLE auth_providers DROP COLUMN trust_unverified_email');
			sqlite.exec(`
				INSERT INTO auth_providers (id, name, type, client_id, client_secret_encrypted)
				VALUES ('p1', 'Corp SSO', 'oidc', 'client-1', 'enc:secret')
			`);

			initSecurityTables(db, flags);
			initSecurityTables(db, flags);

			expect(
				sqlite.prepare('SELECT id, trust_unverified_email AS trust FROM auth_providers').all()
			).toEqual([{ id: 'p1', trust: 0 }]);
		} finally {
			sqlite.close();
		}
	});
});

describe('buildAuthProviderUpdate trustUnverifiedEmail', () => {
	test('applies a boolean', () => {
		expect(buildAuthProviderUpdate({ trustUnverifiedEmail: true }).appliedUpdate).toMatchObject({
			trustUnverifiedEmail: true
		});
	});

	test('rejects anything else', () => {
		expect(() => buildAuthProviderUpdate({ trustUnverifiedEmail: 'false' })).toThrow();
	});
});
