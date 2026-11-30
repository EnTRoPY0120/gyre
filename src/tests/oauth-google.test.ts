import { afterEach, beforeEach, describe, test, expect, vi } from 'vitest';
import { expectOAuthErrorCode } from './helpers/oauth.js';
import { importFresh } from './helpers/import-fresh';
import { createAuthCryptoModuleStub } from './helpers/module-stubs';
import {
	createArcticProviderMocks,
	createJoseMocks,
	createOAuthProviderConfig,
	suppressOAuthProviderConsole
} from './helpers/oauth-provider-mocks';

type GoogleProviderModule = typeof import('../lib/server/auth/oauth/providers/google.js');

let arcticShouldThrow = false;
let arcticValidateCalls: Array<{ code: string; verifier: string }> = [];

let mockJwtClaims: Record<string, unknown> = {
	sub: '123',
	email: 'user@google.com',
	email_verified: true,
	name: 'Test User',
	preferred_username: 'user@google.com'
};

let GoogleProvider: GoogleProviderModule['GoogleProvider'];
let consoleSpies: ReturnType<typeof suppressOAuthProviderConsole>;

beforeEach(async () => {
	consoleSpies = suppressOAuthProviderConsole();

	arcticShouldThrow = false;
	arcticValidateCalls = [];
	mockJwtClaims = {
		sub: '123',
		email: 'user@google.com',
		email_verified: true,
		name: 'Test User',
		preferred_username: 'user@google.com'
	};

	vi.doMock('#lib/server/auth/crypto.js', () => createAuthCryptoModuleStub());

	vi.doMock('arctic', () =>
		createArcticProviderMocks({
			google: {
				shouldThrow: () => arcticShouldThrow,
				onValidateAuthorizationCode: (code, verifier) =>
					arcticValidateCalls.push({ code, verifier })
			}
		})
	);

	vi.doMock('jose', () => createJoseMocks({ decodeJwt: () => mockJwtClaims }));

	GoogleProvider = (
		await importFresh<GoogleProviderModule>('../lib/server/auth/oauth/providers/google.js')
	).GoogleProvider;
});

afterEach(() => {
	consoleSpies.restore();
	vi.restoreAllMocks();
	vi.resetModules();
});

const mockConfig = createOAuthProviderConfig({
	id: 'google-1',
	name: 'Google',
	type: 'oauth2-google' as const,
	issuerUrl: 'https://accounts.google.com',
	defaultRole: 'viewer' as const,
	scopes: 'openid profile email'
});

function makeProvider(overrides: Record<string, unknown> = {}) {
	return new GoogleProvider({
		config: { ...mockConfig, ...overrides } as typeof mockConfig,
		redirectUri: 'https://app.example.com/callback'
	});
}

// ---------------------------------------------------------------------------
// getAuthorizationUrl
// ---------------------------------------------------------------------------

describe('GoogleProvider.getAuthorizationUrl()', () => {
	test('includes state param in returned URL', async () => {
		const provider = makeProvider();
		const url = await provider.getAuthorizationUrl('test-state-xyz', 'verifier');
		expect(url.searchParams.get('state')).toBe('test-state-xyz');
	});

	test('rejects a missing codeVerifier instead of sending an empty PKCE verifier', async () => {
		const provider = makeProvider();
		await expectOAuthErrorCode(provider.getAuthorizationUrl('state-1'), 'PKCE_REQUIRED');
	});

	test('rejects an empty-string codeVerifier', async () => {
		const provider = makeProvider();
		await expectOAuthErrorCode(provider.getAuthorizationUrl('state-1', ''), 'PKCE_REQUIRED');
	});

	test('uses provided codeVerifier in PKCE verifier param', async () => {
		const provider = makeProvider();
		const url = await provider.getAuthorizationUrl('state-2', 'my-verifier');
		expect(url.searchParams.get('verifier')).toBe('my-verifier');
	});

	test('injects required scopes (openid, profile, email) even if missing from config.scopes', async () => {
		const provider = makeProvider({ scopes: '' });
		const url = await provider.getAuthorizationUrl('state-3', 'verifier');
		const scope = url.searchParams.get('scope') ?? '';
		expect(scope).toContain('openid');
		expect(scope).toContain('profile');
		expect(scope).toContain('email');
	});

	test('does not duplicate required scopes already present in config.scopes', async () => {
		const provider = makeProvider({ scopes: 'openid profile email' });
		const url = await provider.getAuthorizationUrl('state-4', 'verifier');
		const scope = url.searchParams.get('scope') ?? '';
		const parts = scope.split(',');
		expect(parts.filter((s) => s === 'openid').length).toBe(1);
		expect(parts.filter((s) => s === 'profile').length).toBe(1);
		expect(parts.filter((s) => s === 'email').length).toBe(1);
	});
});

// ---------------------------------------------------------------------------
// validateCallback
// ---------------------------------------------------------------------------

describe('GoogleProvider.validateCallback()', () => {
	test('returns accessToken and idToken from Arctic Google client', async () => {
		const provider = makeProvider();
		const tokens = await provider.validateCallback('auth-code', 'verifier');
		expect(tokens.accessToken).toBe('google-access-token');
		expect(tokens.idToken).toBe('google-id-token');
	});

	test('passes the PKCE verifier through to the token exchange', async () => {
		const provider = makeProvider();
		await provider.validateCallback('auth-code', 'my-verifier');
		expect(arcticValidateCalls).toEqual([{ code: 'auth-code', verifier: 'my-verifier' }]);
	});

	test('rejects a missing codeVerifier without attempting the token exchange', async () => {
		const provider = makeProvider();
		await expectOAuthErrorCode(provider.validateCallback('auth-code'), 'PKCE_REQUIRED');
		expect(arcticValidateCalls).toEqual([]);
	});

	test('rejects an empty-string codeVerifier without attempting the token exchange', async () => {
		const provider = makeProvider();
		await expectOAuthErrorCode(provider.validateCallback('auth-code', ''), 'PKCE_REQUIRED');
		expect(arcticValidateCalls).toEqual([]);
	});

	test('throws OAuthError with TOKEN_EXCHANGE_FAILED when Arctic throws', async () => {
		arcticShouldThrow = true;
		try {
			// Create a fresh provider so the Arctic client is initialized fresh
			const provider = makeProvider();
			await expectOAuthErrorCode(
				provider.validateCallback('bad-code', 'verifier'),
				'TOKEN_EXCHANGE_FAILED'
			);
		} finally {
			arcticShouldThrow = false;
		}
	});
});

// ---------------------------------------------------------------------------
// getUserInfo
// ---------------------------------------------------------------------------

describe('GoogleProvider.getUserInfo()', () => {
	test('delegates to OIDCProvider and returns userInfo', async () => {
		mockJwtClaims = {
			sub: '123',
			email: 'user@google.com',
			email_verified: true,
			name: 'Test User',
			preferred_username: 'user@google.com'
		};

		const provider = makeProvider();
		const info = await provider.getUserInfo({
			accessToken: 'token',
			tokenType: 'Bearer',
			idToken: 'mock-id-token'
		});
		expect(info.sub).toBe('123');
		expect(info.email).toBe('user@google.com');
		expect(info.name).toBe('Test User');
	});

	test('adds domain:<hd> to groups when hd claim is present', async () => {
		mockJwtClaims = {
			sub: '123',
			email: 'user@company.com',
			email_verified: true,
			name: 'Test User',
			preferred_username: 'user@company.com',
			hd: 'company.com'
		};

		const provider = makeProvider();
		const info = await provider.getUserInfo({
			accessToken: 'token',
			tokenType: 'Bearer',
			idToken: 'mock-id-token'
		});
		expect(info.groups).toContain('domain:company.com');
	});

	test('does not modify groups when hd claim is absent', async () => {
		mockJwtClaims = {
			sub: '123',
			email: 'user@example.com',
			email_verified: true,
			name: 'Test User',
			preferred_username: 'user@example.com'
		};

		const provider = makeProvider();
		const info = await provider.getUserInfo({
			accessToken: 'token',
			tokenType: 'Bearer',
			idToken: 'mock-id-token'
		});
		expect(info.groups).toBeUndefined();
	});

	test('throws OAuthError with USERINFO_FAILED when OIDCProvider throws', async () => {
		const provider = makeProvider();
		// Without idToken and without discovery mocked, OIDCProvider calls discover() → fetch throws
		const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
			throw new Error('Network error');
		});
		try {
			await expectOAuthErrorCode(
				provider.getUserInfo({ accessToken: 'bad-token', tokenType: 'Bearer' }),
				'USERINFO_FAILED'
			);
		} finally {
			spy.mockRestore();
		}
	});
});
