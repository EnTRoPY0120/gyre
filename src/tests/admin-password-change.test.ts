import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { expect, test, vi } from 'vitest';
import * as schema from '../lib/server/db/schema.js';

const sqlite = new Database(':memory:');
sqlite.exec(`
CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL);
CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL);
INSERT INTO users VALUES ('user-1', 'admin'), ('user-2', 'vera');
INSERT INTO sessions VALUES ('admin-session', 'user-1'), ('vera-session', 'user-2');`);

vi.mock('../lib/server/db/index.js', () => ({ getDbSync: () => drizzle(sqlite, { schema }) }));
vi.mock('../lib/server/auth/passwords.js', () => ({
	verifyPassword: async (password: string, hash: string) => hash === `hash:${password}`
}));

import { endAdminSessionsOnPasswordChange } from '../lib/server/auth/admin-password-change.js';

test('ends only the admin sessions, and only when the password has changed', async () => {
	const load = (password: string) => endAdminSessionsOnPasswordChange(password, `hash:${password}`);
	const sessionIds = () => sqlite.prepare('SELECT id FROM sessions ORDER BY id').pluck().all();

	await load('first');
	await load('first');
	expect(sessionIds()).toEqual(['admin-session', 'vera-session']);

	await load('second');
	expect(sessionIds()).toEqual(['vera-session']);

	// A session started with the new password outlives later restarts.
	sqlite.exec("INSERT INTO sessions VALUES ('new-session', 'user-1')");
	await load('second');
	expect(sessionIds()).toEqual(['new-session', 'vera-session']);
});
