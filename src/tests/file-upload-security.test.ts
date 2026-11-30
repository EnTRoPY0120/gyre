/**
 * Security-focused tests for file upload validation.
 *
 * Covers sanitizeFilename, isAllowedBackupExtension and isAllowedBackupMimeType.
 * The kubeconfig kind/apiVersion check (GH #286) is tested against the real
 * validator in cluster-create-validation.test.ts.
 */
import { describe, test, expect } from 'vitest';
import {
	sanitizeFilename,
	isAllowedBackupExtension,
	isAllowedBackupMimeType
} from '../lib/server/validation.js';

// ---------------------------------------------------------------------------
// sanitizeFilename
// ---------------------------------------------------------------------------

describe('sanitizeFilename', () => {
	test('strips newline characters', () => {
		expect(sanitizeFilename('backup\n.db')).toBe('backup.db');
	});

	test('strips carriage return characters', () => {
		expect(sanitizeFilename('backup\r.db')).toBe('backup.db');
	});

	test('strips null bytes', () => {
		expect(sanitizeFilename('backup\x00.db')).toBe('backup.db');
	});

	test('strips all control characters (\\x00-\\x1f)', () => {
		const allControls = Array.from({ length: 32 }, (_, i) => String.fromCharCode(i)).join('');
		expect(sanitizeFilename(allControls + 'safe')).toBe('safe');
	});

	test('strips DEL character (\\x7f)', () => {
		expect(sanitizeFilename('file\x7fname.db')).toBe('filename.db');
	});

	test('passes safe filenames unchanged', () => {
		expect(sanitizeFilename('gyre-backup-2026-03-18.db')).toBe('gyre-backup-2026-03-18.db');
	});

	test('passes filenames with dots, dashes, underscores unchanged', () => {
		expect(sanitizeFilename('my_backup.db.enc')).toBe('my_backup.db.enc');
	});

	test('truncates to 255 characters', () => {
		const long = 'a'.repeat(300);
		expect(sanitizeFilename(long).length).toBe(255);
	});

	test('does not truncate names at or below 255 chars', () => {
		const exact = 'a'.repeat(255);
		expect(sanitizeFilename(exact)).toBe(exact);
	});
});

// ---------------------------------------------------------------------------
// isAllowedBackupExtension
// ---------------------------------------------------------------------------

describe('isAllowedBackupExtension', () => {
	test('accepts .db extension', () => {
		expect(isAllowedBackupExtension('gyre-backup.db')).toBe(true);
	});

	test('accepts .db.enc extension', () => {
		expect(isAllowedBackupExtension('gyre-backup.db.enc')).toBe(true);
	});

	test('rejects .exe', () => {
		expect(isAllowedBackupExtension('malicious.exe')).toBe(false);
	});

	test('rejects .sh', () => {
		expect(isAllowedBackupExtension('script.sh')).toBe(false);
	});

	test('rejects .db.bak (double extension trick)', () => {
		expect(isAllowedBackupExtension('backup.db.bak')).toBe(false);
	});

	test('rejects .sqlite', () => {
		expect(isAllowedBackupExtension('backup.sqlite')).toBe(false);
	});

	test('rejects no extension', () => {
		expect(isAllowedBackupExtension('backup')).toBe(false);
	});

	test('rejects .DB (case sensitive)', () => {
		expect(isAllowedBackupExtension('backup.DB')).toBe(false);
	});
});

// ---------------------------------------------------------------------------
// isAllowedBackupMimeType
// ---------------------------------------------------------------------------

describe('isAllowedBackupMimeType', () => {
	test('accepts application/octet-stream', () => {
		expect(isAllowedBackupMimeType('application/octet-stream')).toBe(true);
	});

	test('accepts application/x-sqlite3', () => {
		expect(isAllowedBackupMimeType('application/x-sqlite3')).toBe(true);
	});

	test('accepts empty string (browser-omitted MIME type)', () => {
		expect(isAllowedBackupMimeType('')).toBe(true);
	});

	test('strips semicolon parameters before matching', () => {
		expect(isAllowedBackupMimeType('application/octet-stream; charset=utf-8')).toBe(true);
	});

	test('strips semicolon parameters with whitespace before semicolon', () => {
		expect(isAllowedBackupMimeType('application/octet-stream ; charset=utf-8')).toBe(true);
	});

	test('rejects application/zip', () => {
		expect(isAllowedBackupMimeType('application/zip')).toBe(false);
	});

	test('rejects application/x-executable', () => {
		expect(isAllowedBackupMimeType('application/x-executable')).toBe(false);
	});

	test('rejects application/javascript', () => {
		expect(isAllowedBackupMimeType('application/javascript')).toBe(false);
	});

	test('rejects text/plain', () => {
		expect(isAllowedBackupMimeType('text/plain')).toBe(false);
	});

	test('rejects image/png', () => {
		expect(isAllowedBackupMimeType('image/png')).toBe(false);
	});

	test('rejects whitespace-only MIME string', () => {
		expect(isAllowedBackupMimeType('   ')).toBe(false);
	});

	test('accepts mixed-case MIME type (case-insensitive per RFC 2045)', () => {
		expect(isAllowedBackupMimeType('Application/Octet-Stream')).toBe(true);
	});
});
