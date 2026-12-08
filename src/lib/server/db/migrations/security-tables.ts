import { createOAuthAccountIssuer } from '../../auth/account-issuer.js';
import { sql } from 'drizzle-orm';
import type { MigrationFlags } from './auth-tables.js';
import { addColumnsIgnoringDuplicates, runFlaggedMigration, type Db } from './helpers.js';

export function initSecurityTables(db: Db, flags: MigrationFlags): void {
	const { hasLegacyUserProviders } = flags;

	// Auth Providers table (for SSO)
	db.run(sql`
		CREATE TABLE IF NOT EXISTS auth_providers (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL UNIQUE,
			type TEXT NOT NULL,
			enabled INTEGER NOT NULL DEFAULT 1,
			client_id TEXT NOT NULL,
			client_secret_encrypted TEXT NOT NULL,
			issuer_url TEXT,
			authorization_url TEXT,
			token_url TEXT,
			user_info_url TEXT,
			jwks_url TEXT,
			auto_provision INTEGER NOT NULL DEFAULT 1,
			trust_unverified_email INTEGER NOT NULL DEFAULT 0,
			default_role TEXT NOT NULL DEFAULT 'viewer',
			role_mapping TEXT,
			role_claim TEXT NOT NULL DEFAULT 'groups',
			username_claim TEXT NOT NULL DEFAULT 'preferred_username',
			email_claim TEXT NOT NULL DEFAULT 'email',
			scopes TEXT NOT NULL DEFAULT 'openid profile email',
			created_at INTEGER NOT NULL DEFAULT (unixepoch()),
			updated_at INTEGER NOT NULL DEFAULT (unixepoch())
		)
	`);

	// Migration: drop the never-honoured use_pkce flag. PKCE is unconditionally enforced for
	// every provider, so the column only misreported a security setting in the admin UI.
	// Idempotent by inspection so it also upgrades restored backups that still carry it.
	const hasUsePkceColumn =
		db.get(sql`SELECT 1 FROM pragma_table_info('auth_providers') WHERE name = 'use_pkce'`) != null;
	if (hasUsePkceColumn) {
		db.run(sql`ALTER TABLE auth_providers DROP COLUMN use_pkce`);
	}

	// Migration: the per-provider opt-out from requiring IdP-verified emails when a
	// domain allowlist is set. Off by default, so existing providers get the check.
	addColumnsIgnoringDuplicates(
		db,
		[sql`ALTER TABLE auth_providers ADD COLUMN trust_unverified_email INTEGER NOT NULL DEFAULT 0`],
		'[DB] Failed to add auth_providers.trust_unverified_email:'
	);

	if (hasLegacyUserProviders) {
		addColumnsIgnoringDuplicates(
			db,
			[
				sql`ALTER TABLE user_providers ADD COLUMN access_token_encrypted TEXT`,
				sql`ALTER TABLE user_providers ADD COLUMN refresh_token_encrypted TEXT`,
				sql`ALTER TABLE user_providers ADD COLUMN token_expires_at INTEGER`
			],
			'[DB] Failed to add OAuth token column to legacy user_providers:'
		);

		const providers = db.all<{ providerId: string }>(
			sql`SELECT DISTINCT provider_id AS providerId FROM user_providers`
		);
		for (const { providerId } of providers) {
			db.run(sql`
			INSERT OR IGNORE INTO accounts (
				id, provider_id, issuer, account_id, user_id,
				last_login_at, access_token_encrypted, refresh_token_encrypted,
				access_token_expires_at, created_at, updated_at
			)
			SELECT
				'oauth:' || provider_id || ':' || provider_user_id,
				provider_id, ${createOAuthAccountIssuer(providerId)}, provider_user_id, user_id,
				last_login_at, access_token_encrypted, refresh_token_encrypted,
				token_expires_at, created_at,
				COALESCE(last_login_at, created_at)
			FROM user_providers WHERE provider_id = ${providerId}
		`);
		}

		db.run(sql`
			UPDATE accounts
			SET
				last_login_at = COALESCE(up.last_login_at, accounts.last_login_at),
				access_token_encrypted = COALESCE(up.access_token_encrypted, accounts.access_token_encrypted),
				refresh_token_encrypted = COALESCE(up.refresh_token_encrypted, accounts.refresh_token_encrypted),
				access_token_expires_at = COALESCE(up.token_expires_at, accounts.access_token_expires_at)
			FROM user_providers AS up
			WHERE accounts.user_id = up.user_id
				AND accounts.provider_id = up.provider_id
				AND accounts.account_id = up.provider_user_id
				AND accounts.provider_id != 'credential'
		`);

		const missing = db.get(sql`
			SELECT 1 FROM user_providers AS up
			WHERE NOT EXISTS (
				SELECT 1 FROM accounts AS a
				WHERE a.provider_id = up.provider_id AND a.account_id = up.provider_user_id
				AND a.user_id = up.user_id
			) LIMIT 1
		`);
		if (missing) throw new Error('Legacy SSO accounts conflict with existing identities');

		db.run(sql`DROP TABLE IF EXISTS user_providers`);
	}

	// Login Lockouts table
	db.run(sql`
		CREATE TABLE IF NOT EXISTS login_lockouts (
			username TEXT PRIMARY KEY,
			failed_attempts INTEGER NOT NULL DEFAULT 0,
			locked_until INTEGER,
			updated_at INTEGER NOT NULL DEFAULT (unixepoch())
		)
	`);

	// Rate Limits table
	db.run(sql`
		CREATE TABLE IF NOT EXISTS rate_limits (
			key TEXT PRIMARY KEY,
			current_window_count INTEGER NOT NULL DEFAULT 0,
			previous_window_count INTEGER NOT NULL DEFAULT 0,
			last_window_start INTEGER NOT NULL DEFAULT 0,
			expire_at INTEGER NOT NULL DEFAULT (unixepoch() + 120),
			updated_at INTEGER NOT NULL DEFAULT (unixepoch())
		)
	`);
	// Migration: add expire_at to tables created before this column was introduced
	addColumnsIgnoringDuplicates(
		db,
		[sql`ALTER TABLE rate_limits ADD COLUMN expire_at INTEGER NOT NULL DEFAULT 0`],
		'[DB] Failed to add rate limit expiry:'
	);
	db.run(sql`UPDATE rate_limits SET expire_at = unixepoch() + 120 WHERE expire_at = 0`);
	db.run(sql`CREATE INDEX IF NOT EXISTS idx_rate_limits_expire_at ON rate_limits (expire_at)`);

	// Password History table
	db.run(sql`
		CREATE TABLE IF NOT EXISTS password_history (
			id TEXT PRIMARY KEY,
			user_id TEXT NOT NULL,
			password_hash TEXT NOT NULL,
			created_at_ms INTEGER NOT NULL,
			created_at INTEGER NOT NULL DEFAULT (unixepoch()),
			FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
		)
	`);

	// Migration: add unique constraint on password_history(user_id, password_hash)
	runFlaggedMigration({
		db,
		key: 'migrations.password_history_user_hash_unique',
		successMessage: '[DB] Migration: added unique constraint on password_history',
		failureMessage: '[DB] Failed to add unique constraint on password_history:',
		run: (tx) => {
			tx.run(sql`
					DELETE FROM password_history
					WHERE id NOT IN (
						SELECT MIN(id) FROM password_history
						GROUP BY user_id, password_hash
					)
				`);
			tx.run(sql`
					CREATE UNIQUE INDEX IF NOT EXISTS idx_password_history_user_hash
					ON password_history (user_id, password_hash)
				`);
		}
	});

	// Indexes
	db.run(
		sql`CREATE INDEX IF NOT EXISTS idx_password_history_user_id ON password_history (user_id)`
	);
	db.run(
		sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_password_history_user_hash ON password_history (user_id, password_hash)`
	);
}
