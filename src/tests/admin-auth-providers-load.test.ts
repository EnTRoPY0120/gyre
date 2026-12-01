import { afterEach, describe, expect, test, vi } from 'vitest';
import { importFresh } from './helpers/import-fresh';

type AuthProvidersPageModule = typeof import('../routes/admin/auth-providers/+page.server.js');

afterEach(() => {
	vi.restoreAllMocks();
	vi.resetModules();
});

async function loadProviders(origin: string) {
	vi.doMock('#lib/server/logger.js', () => ({
		logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
	}));
	vi.doMock('#lib/server/db/index.js', () => ({
		getDb: async () => ({
			query: {
				authProviders: {
					findMany: async () => [
						{
							id: 'provider-0123456789abcdef',
							name: 'Corp SSO',
							clientSecretEncrypted: 'ciphertext',
							roleMapping: null
						}
					]
				}
			}
		})
	}));

	const mod = await importFresh<AuthProvidersPageModule>(
		'../routes/admin/auth-providers/+page.server.js'
	);
	const load = mod.load as unknown as (event: { url: URL }) => Promise<{
		providers: Array<{ callbackUrl: string; clientSecretEncrypted: string }>;
	}>;
	return load({ url: new URL('/admin/auth-providers', origin) });
}

describe('admin auth providers page load', () => {
	test('returns the exact callback URL the login flow sends, and hides the secret', async () => {
		const { providers } = await loadProviders('https://gyre.example.com');

		expect(providers[0].callbackUrl).toBe(
			'https://gyre.example.com/api/v1/auth/provider-0123456789abcdef/callback'
		);
		expect(providers[0].clientSecretEncrypted).toBe('***');
	});

	test('uses the request origin, including a non-default port', async () => {
		const { providers } = await loadProviders('http://localhost:3000');

		expect(providers[0].callbackUrl).toBe(
			'http://localhost:3000/api/v1/auth/provider-0123456789abcdef/callback'
		);
	});
});
