import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { importFresh } from './helpers/import-fresh';

type CryptoModule = typeof import('../lib/server/auth/crypto.ts');

let cryptoModule: CryptoModule;

describe('Encryption Module', () => {
	const originalEnv = process.env.AUTH_ENCRYPTION_KEY;
	const originalNodeEnv = process.env.NODE_ENV;

	beforeEach(async () => {
		cryptoModule = await importFresh<CryptoModule>('../lib/server/auth/crypto.ts');
	});

	afterEach(() => {
		if (originalEnv !== undefined) {
			process.env.AUTH_ENCRYPTION_KEY = originalEnv;
		} else {
			delete process.env.AUTH_ENCRYPTION_KEY;
		}
		if (originalNodeEnv !== undefined) {
			process.env.NODE_ENV = originalNodeEnv;
		} else {
			delete process.env.NODE_ENV;
		}
	});

	describe('encryptSecret / decryptSecret round-trip', () => {
		test('encrypts and decrypts a simple string', () => {
			const plaintext = 'my-client-secret-123';
			const encrypted = cryptoModule.encryptSecret(plaintext);
			const decrypted = cryptoModule.decryptSecret(encrypted);
			expect(decrypted).toBe(plaintext);
		});

		test('encrypts and decrypts an empty string', () => {
			const plaintext = '';
			const encrypted = cryptoModule.encryptSecret(plaintext);
			const decrypted = cryptoModule.decryptSecret(encrypted);
			expect(decrypted).toBe(plaintext);
		});

		test('encrypts and decrypts unicode content', () => {
			const plaintext = '密码🔐안녕하세요';
			const encrypted = cryptoModule.encryptSecret(plaintext);
			const decrypted = cryptoModule.decryptSecret(encrypted);
			expect(decrypted).toBe(plaintext);
		});

		test('encrypts and decrypts a long secret', () => {
			const plaintext = 'x'.repeat(10000);
			const encrypted = cryptoModule.encryptSecret(plaintext);
			const decrypted = cryptoModule.decryptSecret(encrypted);
			expect(decrypted).toBe(plaintext);
		});

		test('produces different ciphertext for the same input (unique IV)', () => {
			const plaintext = 'same-secret';
			const encrypted1 = cryptoModule.encryptSecret(plaintext);
			const encrypted2 = cryptoModule.encryptSecret(plaintext);
			expect(encrypted1).not.toBe(encrypted2);
		});

		test('ciphertext is in iv:ciphertext:authTag format', () => {
			const encrypted = cryptoModule.encryptSecret('test');
			const parts = encrypted.split(':');
			expect(parts).toHaveLength(3);
			expect(parts[0]).toMatch(/^[0-9a-f]{32}$/);
			expect(parts[2]).toMatch(/^[0-9a-f]{32}$/);
		});
	});

	describe('auth tag validation (tamper detection)', () => {
		/**
		 * Flip every bit of the first byte of a hex string. Overwriting it with a
		 * fixed value (say `ff`) changes nothing when the random byte already has
		 * that value, which made these tests fail about 1 run in 256.
		 */
		const flipFirstByte = (hex: string) =>
			(parseInt(hex.slice(0, 2), 16) ^ 0xff).toString(16).padStart(2, '0') + hex.slice(2);

		/** Encrypt, then tamper with one part: 0 = IV, 1 = ciphertext, 2 = auth tag. */
		function tamperWith(part: 0 | 1 | 2): string {
			const encrypted = cryptoModule.encryptSecret('sensitive-data');
			const parts = encrypted.split(':');
			parts[part] = flipFirstByte(parts[part]);
			const tampered = parts.join(':');
			expect(tampered).not.toBe(encrypted);
			return tampered;
		}

		test('flipFirstByte always changes the byte', () => {
			for (const byte of ['00', '7f', 'ff', 'a5']) {
				expect(flipFirstByte(`${byte}12`).slice(0, 2)).not.toBe(byte);
			}
			expect(flipFirstByte('ff12')).toBe('0012');
		});

		test('throws on tampered ciphertext', () => {
			expect(() => cryptoModule.decryptSecret(tamperWith(1))).toThrow();
		});

		test('throws on tampered auth tag', () => {
			expect(() => cryptoModule.decryptSecret(tamperWith(2))).toThrow();
		});

		test('throws on tampered IV', () => {
			expect(() => cryptoModule.decryptSecret(tamperWith(0))).toThrow();
		});
	});

	describe('invalid input handling', () => {
		test('throws on malformed ciphertext (missing parts)', () => {
			expect(() => cryptoModule.decryptSecret('only-one-part')).toThrow(
				'Invalid encrypted secret format'
			);
		});

		test('throws on malformed ciphertext (too many parts)', () => {
			expect(() => cryptoModule.decryptSecret('a:b:c:d')).toThrow(
				'Invalid encrypted secret format'
			);
		});
	});

	describe('isUsingDevelopmentAuthKey', () => {
		test('returns true when AUTH_ENCRYPTION_KEY is not set', () => {
			delete process.env.AUTH_ENCRYPTION_KEY;
			expect(cryptoModule.isUsingDevelopmentAuthKey()).toBe(true);
		});

		test('returns false when AUTH_ENCRYPTION_KEY is set', () => {
			process.env.AUTH_ENCRYPTION_KEY = 'a'.repeat(64);
			expect(cryptoModule.isUsingDevelopmentAuthKey()).toBe(false);
		});
	});

	describe('testAuthEncryption', () => {
		test('returns true when encryption subsystem is working', () => {
			expect(cryptoModule.testAuthEncryption()).toBe(true);
		});
	});
});
