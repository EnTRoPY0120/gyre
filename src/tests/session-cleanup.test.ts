import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { importFresh } from './helpers/import-fresh';

vi.spyOn(console, 'log').mockImplementation(() => {});
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import * as schema from '../lib/server/db/schema.js';
import { sessions, users } from '../lib/server/db/schema.js';

type AuthModule = typeof import('../lib/server/auth.js');

const state: {
	db: ReturnType<typeof drizzle<typeof schema>> | null;
	sqlite: Database | null;
} = { db: null, sqlite: null };
let cleanupExpiredSessions: AuthModule['cleanupExpiredSessions'];
let deleteUserSessions: AuthModule['deleteUserSessions'];
let isSessionActive: AuthModule['isSessionActive'];
let deleteOtherUserSessions: AuthModule['deleteOtherUserSessions'];
let generateUserId: AuthModule['generateUserId'];
let nextSessionId = 0;

const CREATE_USERS_TABLE = `
	CREATE TABLE IF NOT EXISTS users (
		id TEXT PRIMARY KEY,
		username TEXT NOT NULL UNIQUE,
		email TEXT,
		name TEXT NOT NULL DEFAULT '',
		email_verified INTEGER NOT NULL DEFAULT 0,
		image TEXT,
		role TEXT NOT NULL DEFAULT 'viewer',
		active INTEGER NOT NULL DEFAULT 1,
		is_local INTEGER NOT NULL DEFAULT 1,
		requires_password_change INTEGER NOT NULL DEFAULT 0,
		created_at INTEGER NOT NULL DEFAULT (unixepoch()),
		updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
		preferences TEXT
	)
`;

const CREATE_SESSIONS_TABLE = `
	CREATE TABLE IF NOT EXISTS sessions (
		id TEXT PRIMARY KEY,
		user_id TEXT NOT NULL,
		token TEXT NOT NULL UNIQUE,
		expires_at INTEGER NOT NULL,
		ip_address TEXT,
		user_agent TEXT,
		created_at INTEGER NOT NULL DEFAULT (unixepoch()),
		updated_at INTEGER NOT NULL DEFAULT (unixepoch())
	)
`;

function setupInMemoryDb() {
	const sqlite = new Database(':memory:');
	state.sqlite = sqlite;
	sqlite.exec(CREATE_USERS_TABLE);
	sqlite.exec(CREATE_SESSIONS_TABLE);
	return drizzle(sqlite, { schema });
}

type TestDb = ReturnType<typeof setupInMemoryDb>;

async function insertUser(db: TestDb, overrides: Partial<typeof users.$inferInsert> = {}) {
	const id = overrides.id ?? generateUserId();
	db.insert(users)
		.values({
			id,
			username: overrides.username ?? `user_${id.slice(0, 8)}`,
			name: overrides.name ?? `user_${id.slice(0, 8)}`,
			role: 'viewer',
			active: true,
			...overrides
		})
		.run();
	return id;
}

function insertSession(
	db: TestDb,
	userId: string,
	expiresAt: Date,
	id = `fixture-session-${++nextSessionId}`
) {
	db.insert(sessions)
		.values({
			id,
			userId,
			token: id,
			expiresAt
		})
		.run();
	return id;
}

function daysFromNow(days: number) {
	return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
}

beforeEach(async () => {
	nextSessionId = 0;
	state.db = setupInMemoryDb();
	vi.doMock('../lib/server/db/index.js', () => ({
		getDb: async () => state.db,
		getDbSync: () => state.db,
		schema
	}));
	vi.doMock('bcryptjs', () => ({
		default: {
			hash: async () => 'hashed_password',
			compare: async () => true
		},
		hash: async () => 'hashed_password',
		compare: async () => true
	}));
	const authModule = await importFresh<AuthModule>('../lib/server/auth.js?sut');
	cleanupExpiredSessions = authModule.cleanupExpiredSessions;
	deleteUserSessions = authModule.deleteUserSessions;
	isSessionActive = authModule.isSessionActive;
	deleteOtherUserSessions = authModule.deleteOtherUserSessions;
	generateUserId = authModule.generateUserId;
});

afterEach(() => {
	state.sqlite?.close();
	state.sqlite = null;
	state.db = null;
	vi.restoreAllMocks();
	vi.resetModules();
});

describe('cleanupExpiredSessions', () => {
	test('resolves without error when sessions table is empty', async () => {
		await expect(cleanupExpiredSessions()).resolves.toBe(0);
	});

	test('deletes only expired sessions when mixed with valid ones', async () => {
		const db = state.db!;
		const userId = await insertUser(db);

		const expiredId = insertSession(db, userId, new Date(Date.now() - 1000));
		const validId = insertSession(db, userId, daysFromNow(7));

		const deletedCount = await cleanupExpiredSessions();
		expect(deletedCount).toBe(1);

		const remaining = db.select().from(sessions).all();
		const ids = remaining.map((session) => session.id);
		expect(ids).not.toContain(expiredId);
		expect(ids).toContain(validId);
	});

	test('deletes a session that expires exactly now', async () => {
		const db = state.db!;
		const userId = await insertUser(db);
		const now = new Date();
		const spy = vi.spyOn(Date, 'now').mockReturnValue(now.getTime());

		try {
			insertSession(db, userId, now);
			const deletedCount = await cleanupExpiredSessions();
			expect(deletedCount).toBe(1);
			expect(db.select().from(sessions).all()).toHaveLength(0);
		} finally {
			spy.mockRestore();
		}
	});
});

describe('deleteUserSessions', () => {
	test('removes all sessions belonging to the specified user', async () => {
		const db = state.db!;
		const targetUserId = await insertUser(db);
		const otherUserId = await insertUser(db);

		insertSession(db, targetUserId, daysFromNow(7));
		insertSession(db, targetUserId, daysFromNow(3));
		const otherSessionId = insertSession(db, otherUserId, daysFromNow(7));

		await deleteUserSessions(targetUserId);

		const remaining = db.select().from(sessions).all();
		expect(remaining.filter((session) => session.userId === targetUserId)).toHaveLength(0);
		expect(remaining.some((session) => session.id === otherSessionId)).toBe(true);
	});

	test('resolves without error when the user has no sessions', async () => {
		const db = state.db!;
		const userId = await insertUser(db);

		await expect(deleteUserSessions(userId)).resolves.toBeUndefined();
	});
});

describe('isSessionActive', () => {
	test('is true for an unexpired session of the user', async () => {
		const db = state.db!;
		const userId = await insertUser(db);
		const sessionId = insertSession(db, userId, daysFromNow(1));

		await expect(isSessionActive(sessionId, userId)).resolves.toBe(true);
	});

	test('is false once the session is revoked, expired, or belongs to someone else', async () => {
		const db = state.db!;
		const userId = await insertUser(db);
		const otherId = await insertUser(db);
		const revoked = insertSession(db, userId, daysFromNow(1));
		const expired = insertSession(db, userId, new Date(Date.now() - 1000));
		const others = insertSession(db, otherId, daysFromNow(1));

		await expect(isSessionActive(expired, userId)).resolves.toBe(false);
		await expect(isSessionActive(others, userId)).resolves.toBe(false);

		await expect(isSessionActive(revoked, userId)).resolves.toBe(true);
		await deleteUserSessions(userId);
		await expect(isSessionActive(revoked, userId)).resolves.toBe(false);
	});
});

describe('deleteOtherUserSessions', () => {
	test("deletes the user's other sessions and keeps the current one and other users'", async () => {
		const db = state.db!;
		const userId = await insertUser(db);
		const otherUserId = await insertUser(db);
		const current = insertSession(db, userId, daysFromNow(1));
		insertSession(db, userId, daysFromNow(1));
		insertSession(db, userId, daysFromNow(2));
		const otherUsers = insertSession(db, otherUserId, daysFromNow(1));

		await expect(deleteOtherUserSessions(userId, current)).resolves.toBe(2);

		const remaining = db
			.select({ id: sessions.id })
			.from(sessions)
			.all()
			.map(({ id }) => id)
			.sort();
		expect(remaining).toEqual([current, otherUsers].sort());
	});
});
