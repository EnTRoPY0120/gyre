import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { expectOAuthErrorCode } from './helpers/oauth.js';
import { importFresh } from './helpers/import-fresh';
import { createAuthCryptoModuleStub } from './helpers/module-stubs';
import {
	createArcticProviderMocks,
	createJoseMocks,
	createOAuthProviderConfig,
	suppressOAuthProviderConsole
} from './helpers/oauth-provider-mocks';

type OIDCProviderModule = typeof import('../lib/server/auth/oauth/providers/oidc.js');
type OAuthIndexModule = typeof import('../lib/server/auth/oauth/index.js');
type OAuthTypesModule = typeof import('../lib/server/auth/oauth/types.js');

let consoleSpies: ReturnType<typeof suppressOAuthProviderConsole>;
let OIDCProvider: OIDCProviderModule['OIDCProvider'];
let validateProviderConfig: OAuthIndexModule['validateProviderConfig'];
let OAuthError: OAuthTypesModule['OAuthError'];

type JwtVerifyImpl = (...args: unknown[]) => Promise<unknown>;
const defaultJwtVerify: JwtVerifyImpl = async () => ({ payload: {}, protectedHeader: {} });
let jwtVerifyImpl: JwtVerifyImpl = defaultJwtVerify;

const FULL_CLAIMS = {
	sub: 'user-123',
	email: 'user@example.com',
	email_verified: true,
	name: 'Test User',
	preferred_username: 'testuser',
	groups: ['admin', 'developers']
};
let idTokenClaims: Record<string, unknown> = FULL_CLAIMS;

beforeEach(() => {
	consoleSpies = suppressOAuthProviderConsole();
});

afterEach(() => {
	consoleSpies.restore();
	vi.restoreAllMocks();
	vi.resetModules();
});

beforeEach(async () => {
	vi.doMock('#lib/server/auth/crypto.js', () => createAuthCryptoModuleStub());

	vi.doMock('#lib/server/auth/pkce.js', () => ({
		generateCodeChallenge: (v: string) => `challenge_${v}`
	}));

	vi.doMock('arctic', () => createArcticProviderMocks());

	jwtVerifyImpl = defaultJwtVerify;
	idTokenClaims = FULL_CLAIMS;
	vi.doMock('jose', () =>
		createJoseMocks({
			jwtVerify: (...args: unknown[]) => jwtVerifyImpl(...args),
			decodeJwt: () => idTokenClaims
		})
	);

	OIDCProvider = (
		await importFresh<OIDCProviderModule>('../lib/server/auth/oauth/providers/oidc.js')
	).OIDCProvider;
	validateProviderConfig = (
		await importFresh<OAuthIndexModule>('../lib/server/auth/oauth/index.js')
	).validateProviderConfig;
	OAuthError = (await importFresh<OAuthTypesModule>('../lib/server/auth/oauth/types.js'))
		.OAuthError;
});

const MOCK_DISCOVERY = {
	issuer: 'https://provider.example.com',
	authorization_endpoint: 'https://provider.example.com/auth',
	token_endpoint: 'https://provider.example.com/token',
	jwks_uri: 'https://provider.example.com/.well-known/jwks',
	userinfo_endpoint: 'https://provider.example.com/userinfo',
	response_types_supported: ['code'],
	subject_types_supported: ['public'],
	id_token_signing_alg_values_supported: ['RS256']
};

const mockConfig = createOAuthProviderConfig({
	id: 'oidc-1',
	name: 'Test OIDC',
	type: 'oidc' as const,
	issuerUrl: 'https://provider.example.com',
	defaultRole: 'viewer' as const,
	scopes: 'openid profile email'
});

function makeProvider(configOverrides: Partial<typeof mockConfig> = {}) {
	return new OIDCProvider({
		config: { ...mockConfig, ...configOverrides } as never,
		redirectUri: 'https://app.example.com/cb'
	});
}

function mockDiscovery(discovery = MOCK_DISCOVERY) {
	return vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
		const urlStr = url.toString();
		if (urlStr.includes('.well-known/openid-configuration')) {
			return new Response(JSON.stringify(discovery), { status: 200 });
		}
		if (urlStr.includes('/token')) {
			return new Response(JSON.stringify({ access_token: 'test-token', token_type: 'Bearer' }), {
				status: 200
			});
		}
		if (urlStr.includes('/userinfo')) {
			return new Response(JSON.stringify({ sub: 'user-123', email: 'user@example.com' }), {
				status: 200
			});
		}
		return new Response('not found', { status: 404 });
	});
}

// ---------------------------------------------------------------------------
// Constructor
// ---------------------------------------------------------------------------

describe('OIDCProvider — constructor', () => {
	test('throws OAuthError with INVALID_CONFIG when issuerUrl is missing', () => {
		expect(
			() =>
				new OIDCProvider({
					config: { ...mockConfig, issuerUrl: null } as never,
					redirectUri: 'https://app.example.com/cb'
				})
		).toThrow(OAuthError);

		try {
			new OIDCProvider({
				config: { ...mockConfig, issuerUrl: null } as never,
				redirectUri: 'https://app.example.com/cb'
			});
		} catch (e) {
			expect((e as { code?: string }).code).toBe('INVALID_CONFIG');
		}
	});

	test('rejects insecure issuer URLs during construction', () => {
		expect(
			() =>
				new OIDCProvider({
					config: { ...mockConfig, issuerUrl: 'http://127.0.0.1:8080' } as never,
					redirectUri: 'https://app.example.com/cb'
				})
		).toThrow(OAuthError);
	});
});

// ---------------------------------------------------------------------------
// discover() — via getAuthorizationUrl
// ---------------------------------------------------------------------------

describe('OIDCProvider — discover()', () => {
	test('fetches .well-known/openid-configuration and builds auth URL from authorization_endpoint', async () => {
		const uniqueIssuer = `https://discover-test-${Date.now()}.example.com`;
		const discovery = {
			...MOCK_DISCOVERY,
			issuer: uniqueIssuer,
			authorization_endpoint: `${uniqueIssuer}/auth`,
			token_endpoint: `${uniqueIssuer}/token`,
			jwks_uri: `${uniqueIssuer}/.well-known/jwks`,
			userinfo_endpoint: `${uniqueIssuer}/userinfo`
		};
		const provider = makeProvider({ issuerUrl: uniqueIssuer });
		const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
			if (url.toString().includes('.well-known/openid-configuration')) {
				return new Response(JSON.stringify(discovery), { status: 200 });
			}
			return new Response('not found', { status: 404 });
		});
		try {
			const url = await provider.getAuthorizationUrl('test-state', 'verifier123');
			expect(url.origin + url.pathname).toBe(`${uniqueIssuer}/auth`);
		} finally {
			spy.mockRestore();
		}
	});

	test('passes an AbortSignal when fetching the discovery document', async () => {
		const uniqueIssuer = `https://discover-signal-${Date.now()}.example.com`;
		const discovery = {
			...MOCK_DISCOVERY,
			issuer: uniqueIssuer,
			authorization_endpoint: `${uniqueIssuer}/auth`,
			token_endpoint: `${uniqueIssuer}/token`,
			jwks_uri: `${uniqueIssuer}/.well-known/jwks`
		};
		const provider = makeProvider({ issuerUrl: uniqueIssuer });
		let fetchOptions: RequestInit | undefined;
		const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
			fetchOptions = init;
			return new Response(JSON.stringify(discovery), { status: 200 });
		});
		try {
			await provider.getAuthorizationUrl('state', 'verifier');
			expect(fetchOptions?.signal).toBeInstanceOf(AbortSignal);
		} finally {
			spy.mockRestore();
		}
	});

	test('caches discovery doc for 1 hour (second call uses cache)', async () => {
		const uniqueIssuer = `https://cache-test-${Date.now()}.example.com`;
		const discovery = {
			...MOCK_DISCOVERY,
			issuer: uniqueIssuer,
			authorization_endpoint: `${uniqueIssuer}/auth`,
			token_endpoint: `${uniqueIssuer}/token`,
			jwks_uri: `${uniqueIssuer}/.well-known/jwks`
		};
		const provider = makeProvider({ issuerUrl: uniqueIssuer });
		let fetchCount = 0;
		const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
			if (url.toString().includes('.well-known')) fetchCount++;
			return new Response(JSON.stringify(discovery), { status: 200 });
		});
		try {
			await provider.getAuthorizationUrl('state1', 'verifier1');
			await provider.getAuthorizationUrl('state2', 'verifier2');
			expect(fetchCount).toBe(1);
		} finally {
			spy.mockRestore();
		}
	});

	test('re-fetches after cache TTL expires (1 hour)', async () => {
		const uniqueIssuer = `https://ttl-test-${Date.now()}.example.com`;
		const discovery = {
			...MOCK_DISCOVERY,
			issuer: uniqueIssuer,
			authorization_endpoint: `${uniqueIssuer}/auth`,
			token_endpoint: `${uniqueIssuer}/token`,
			jwks_uri: `${uniqueIssuer}/.well-known/jwks`
		};
		const provider = makeProvider({ issuerUrl: uniqueIssuer });
		let fetchCount = 0;
		const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
			if (url.toString().includes('.well-known')) fetchCount++;
			return new Response(JSON.stringify(discovery), { status: 200 });
		});

		// Advance Date.now past 1 hour to simulate TTL expiry
		const realDateNow = Date.now;
		let timeOffset = 0;
		Date.now = () => realDateNow() + timeOffset;

		try {
			await provider.getAuthorizationUrl('state1', 'verifier1');
			expect(fetchCount).toBe(1);

			// Advance time by 1 hour + 1ms
			timeOffset = 60 * 60 * 1000 + 1;

			await provider.getAuthorizationUrl('state2', 'verifier2');
			expect(fetchCount).toBe(2);
		} finally {
			Date.now = realDateNow;
			spy.mockRestore();
		}
	});

	test('throws OAuthError with DISCOVERY_FAILED when authorization_endpoint is missing', async () => {
		const provider = makeProvider();
		const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
			return new Response(
				JSON.stringify({
					issuer: 'https://provider.example.com',
					// missing authorization_endpoint
					token_endpoint: 'https://provider.example.com/token',
					jwks_uri: 'https://provider.example.com/.well-known/jwks',
					response_types_supported: ['code'],
					subject_types_supported: ['public'],
					id_token_signing_alg_values_supported: ['RS256']
				}),
				{ status: 200 }
			);
		});
		try {
			await expectOAuthErrorCode(
				provider.getAuthorizationUrl('state', 'verifier'),
				'DISCOVERY_FAILED'
			);
		} finally {
			spy.mockRestore();
		}
	});

	test('throws OAuthError with DISCOVERY_FAILED when discovery issuer does not match config', async () => {
		const uniqueIssuer = `https://issuer-mismatch-${Date.now()}.example.com`;
		const provider = makeProvider({ issuerUrl: uniqueIssuer });
		const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
			return new Response(
				JSON.stringify({
					...MOCK_DISCOVERY,
					issuer: 'https://unexpected.example.com',
					authorization_endpoint: `${uniqueIssuer}/auth`,
					token_endpoint: `${uniqueIssuer}/token`,
					jwks_uri: `${uniqueIssuer}/.well-known/jwks`
				}),
				{ status: 200 }
			);
		});
		try {
			await expectOAuthErrorCode(
				provider.getAuthorizationUrl('state', 'verifier'),
				'DISCOVERY_FAILED'
			);
		} finally {
			spy.mockRestore();
		}
	});

	test('throws OAuthError with DISCOVERY_FAILED when discovery exposes an unsafe endpoint host', async () => {
		const uniqueIssuer = `https://unsafe-endpoint-${Date.now()}.example.com`;
		const provider = makeProvider({ issuerUrl: uniqueIssuer });
		const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
			return new Response(
				JSON.stringify({
					...MOCK_DISCOVERY,
					issuer: uniqueIssuer,
					authorization_endpoint: `${uniqueIssuer}/auth`,
					token_endpoint: `${uniqueIssuer}/token`,
					jwks_uri: 'https://127.0.0.1/.well-known/jwks'
				}),
				{ status: 200 }
			);
		});
		try {
			await expectOAuthErrorCode(
				provider.getAuthorizationUrl('state', 'verifier'),
				'DISCOVERY_FAILED'
			);
		} finally {
			spy.mockRestore();
		}
	});
});

// ---------------------------------------------------------------------------
// getAuthorizationUrl
// ---------------------------------------------------------------------------

describe('OIDCProvider.getAuthorizationUrl()', () => {
	test('throws error when codeVerifier is not provided (PKCE mandatory)', async () => {
		const provider = makeProvider();
		const spy = mockDiscovery();
		try {
			await expect(provider.getAuthorizationUrl('state')).rejects.toThrow(
				'PKCE code verifier required'
			);
		} finally {
			spy.mockRestore();
		}
	});

	test('sets code_challenge using SHA256 (S256 method) when codeVerifier provided', async () => {
		const uniqueIssuer = `https://pkce-test-${Date.now()}.example.com`;
		const discovery = {
			...MOCK_DISCOVERY,
			issuer: uniqueIssuer,
			authorization_endpoint: `${uniqueIssuer}/auth`,
			token_endpoint: `${uniqueIssuer}/token`,
			jwks_uri: `${uniqueIssuer}/.well-known/jwks`
		};
		const provider = makeProvider({ issuerUrl: uniqueIssuer });
		const spy = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation(async () => new Response(JSON.stringify(discovery), { status: 200 }));
		try {
			const url = await provider.getAuthorizationUrl('state', 'my-verifier');
			expect(url.searchParams.get('code_challenge')).toBe('challenge_my-verifier');
			expect(url.searchParams.get('code_challenge_method')).toBe('S256');
		} finally {
			spy.mockRestore();
		}
	});

	test('sets state param, client_id, and redirect_uri correctly', async () => {
		const uniqueIssuer = `https://params-test-${Date.now()}.example.com`;
		const discovery = {
			...MOCK_DISCOVERY,
			issuer: uniqueIssuer,
			authorization_endpoint: `${uniqueIssuer}/auth`,
			token_endpoint: `${uniqueIssuer}/token`,
			jwks_uri: `${uniqueIssuer}/.well-known/jwks`
		};
		const provider = makeProvider({ issuerUrl: uniqueIssuer });
		const spy = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation(async () => new Response(JSON.stringify(discovery), { status: 200 }));
		try {
			const url = await provider.getAuthorizationUrl('my-csrf-state', 'verifier');
			expect(url.searchParams.get('state')).toBe('my-csrf-state');
			expect(url.searchParams.get('client_id')).toBe('test-client-id');
			expect(url.searchParams.get('redirect_uri')).toBe('https://app.example.com/cb');
		} finally {
			spy.mockRestore();
		}
	});
});

// ---------------------------------------------------------------------------
// validateCallback
// ---------------------------------------------------------------------------

describe('OIDCProvider.validateCallback()', () => {
	test('throws error when codeVerifier is not provided (PKCE mandatory)', async () => {
		const provider = makeProvider();
		const spy = mockDiscovery();
		try {
			await expect(provider.validateCallback('auth-code')).rejects.toThrow(
				'PKCE code verifier required'
			);
		} finally {
			spy.mockRestore();
		}
	});

	test('returns accessToken and idToken from token endpoint on valid response', async () => {
		const uniqueIssuer = `https://token-valid-${Date.now()}.example.com`;
		const discovery = {
			...MOCK_DISCOVERY,
			issuer: uniqueIssuer,
			authorization_endpoint: `${uniqueIssuer}/auth`,
			token_endpoint: `${uniqueIssuer}/token`,
			jwks_uri: `${uniqueIssuer}/.well-known/jwks`
		};
		const provider = makeProvider({ issuerUrl: uniqueIssuer });
		const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
			const urlStr = url.toString();
			if (urlStr.includes('.well-known/openid-configuration')) {
				return new Response(JSON.stringify(discovery), { status: 200 });
			}
			if (urlStr.includes('/token')) {
				return new Response(
					JSON.stringify({
						access_token: 'access-abc',
						id_token: 'id-token-xyz',
						token_type: 'Bearer',
						expires_in: 3600
					}),
					{ status: 200 }
				);
			}
			return new Response('not found', { status: 404 });
		});
		try {
			const tokens = await provider.validateCallback('auth-code', 'verifier');
			expect(tokens.accessToken).toBe('access-abc');
			expect(tokens.idToken).toBe('id-token-xyz');
		} finally {
			spy.mockRestore();
		}
	});

	test('throws OAuthError with TOKEN_EXCHANGE_FAILED on non-OK token response', async () => {
		const uniqueIssuer = `https://token-fail-${Date.now()}.example.com`;
		const discovery = {
			...MOCK_DISCOVERY,
			issuer: uniqueIssuer,
			authorization_endpoint: `${uniqueIssuer}/auth`,
			token_endpoint: `${uniqueIssuer}/token`,
			jwks_uri: `${uniqueIssuer}/.well-known/jwks`
		};
		const provider = makeProvider({ issuerUrl: uniqueIssuer });
		const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
			const urlStr = url.toString();
			if (urlStr.includes('.well-known/openid-configuration')) {
				return new Response(JSON.stringify(discovery), { status: 200 });
			}
			if (urlStr.includes('/token')) {
				return new Response('invalid_grant: code expired', { status: 400 });
			}
			return new Response('not found', { status: 404 });
		});
		try {
			await expectOAuthErrorCode(
				provider.validateCallback('bad-code', 'verifier'),
				'TOKEN_EXCHANGE_FAILED'
			);
		} finally {
			spy.mockRestore();
		}
	});
});

// ---------------------------------------------------------------------------
// ID token validation (GH #411): negative cases against real jose verification
// ---------------------------------------------------------------------------

describe('OIDCProvider.validateCallback() — ID token validation', () => {
	type Jose = typeof import('jose');
	const CLIENT_ID = 'test-client-id';
	let realJose: Jose;
	let signingKey: CryptoKey;
	let localJwks: ReturnType<Jose['createLocalJWKSet']>;

	beforeEach(async () => {
		realJose = await vi.importActual<Jose>('jose');
		const { privateKey, publicKey } = await realJose.generateKeyPair('RS256');
		signingKey = privateKey;
		const jwk = { ...(await realJose.exportJWK(publicKey)), kid: 'test-key', alg: 'RS256' };
		localJwks = realJose.createLocalJWKSet({ keys: [jwk] });
		// Route the provider's jwtVerify through real jose, swapping only the remote
		// JWKS for a local one so signature, issuer, audience and expiry are all enforced.
		jwtVerifyImpl = (token, _jwks, options) =>
			realJose.jwtVerify(token as string, localJwks, options as never);
	});

	function setupIssuer(label: string) {
		const issuer = `https://idtoken-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}.example.com`;
		const provider = makeProvider({ issuerUrl: issuer, clientId: CLIENT_ID });
		return { issuer, provider };
	}

	function mockTokenEndpoint(issuer: string, idToken: string, discoveredIssuer = issuer) {
		const discovery = {
			...MOCK_DISCOVERY,
			issuer: discoveredIssuer,
			authorization_endpoint: `${issuer}/auth`,
			token_endpoint: `${issuer}/token`,
			jwks_uri: `${issuer}/.well-known/jwks`,
			userinfo_endpoint: `${issuer}/userinfo`
		};
		return vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
			const urlStr = url.toString();
			if (urlStr.includes('.well-known/openid-configuration')) {
				return new Response(JSON.stringify(discovery), { status: 200 });
			}
			if (urlStr.includes('/token')) {
				return new Response(
					JSON.stringify({ access_token: 'access-abc', id_token: idToken, token_type: 'Bearer' }),
					{ status: 200 }
				);
			}
			return new Response('not found', { status: 404 });
		});
	}

	async function signIdToken(
		claims: { iss: string; aud: string; exp?: number | string; sub?: string },
		key: CryptoKey = signingKey
	) {
		return new realJose.SignJWT({ email: 'user@example.com' })
			.setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
			.setSubject(claims.sub ?? 'user-123')
			.setIssuer(claims.iss)
			.setAudience(claims.aud)
			.setIssuedAt()
			.setExpirationTime(claims.exp ?? '5m')
			.sign(key);
	}

	test('accepts a correctly signed token with matching issuer and audience', async () => {
		const { issuer, provider } = setupIssuer('valid');
		const idToken = await signIdToken({ iss: issuer, aud: CLIENT_ID });
		const spy = mockTokenEndpoint(issuer, idToken);
		try {
			const tokens = await provider.validateCallback('auth-code', 'verifier');
			expect(tokens.idToken).toBe(idToken);
		} finally {
			spy.mockRestore();
		}
	});

	// Auth0 is one of the providers that spell their issuer this way.
	test('accepts an issuer that ends in a slash', async () => {
		const { issuer } = setupIssuer('slash');
		const provider = makeProvider({ issuerUrl: `${issuer}/`, clientId: CLIENT_ID });
		const idToken = await signIdToken({ iss: `${issuer}/`, aud: CLIENT_ID });
		const spy = mockTokenEndpoint(issuer, idToken, `${issuer}/`);
		try {
			const tokens = await provider.validateCallback('auth-code', 'verifier');
			expect(tokens.idToken).toBe(idToken);
		} finally {
			spy.mockRestore();
		}
	});

	test('rejects a token from a different issuer with INVALID_ID_TOKEN', async () => {
		const { issuer, provider } = setupIssuer('wrong-iss');
		const idToken = await signIdToken({ iss: 'https://evil.example.com', aud: CLIENT_ID });
		const spy = mockTokenEndpoint(issuer, idToken);
		try {
			await expectOAuthErrorCode(
				provider.validateCallback('auth-code', 'verifier'),
				'INVALID_ID_TOKEN'
			);
		} finally {
			spy.mockRestore();
		}
	});

	test('rejects a token issued for a different audience with INVALID_ID_TOKEN', async () => {
		const { issuer, provider } = setupIssuer('wrong-aud');
		const idToken = await signIdToken({ iss: issuer, aud: 'some-other-client' });
		const spy = mockTokenEndpoint(issuer, idToken);
		try {
			await expectOAuthErrorCode(
				provider.validateCallback('auth-code', 'verifier'),
				'INVALID_ID_TOKEN'
			);
		} finally {
			spy.mockRestore();
		}
	});

	test('rejects a token signed by an untrusted key with INVALID_ID_TOKEN', async () => {
		const { issuer, provider } = setupIssuer('bad-sig');
		const { privateKey: attackerKey } = await realJose.generateKeyPair('RS256');
		const idToken = await signIdToken({ iss: issuer, aud: CLIENT_ID }, attackerKey);
		const spy = mockTokenEndpoint(issuer, idToken);
		try {
			await expectOAuthErrorCode(
				provider.validateCallback('auth-code', 'verifier'),
				'INVALID_ID_TOKEN'
			);
		} finally {
			spy.mockRestore();
		}
	});

	test('rejects a token whose payload was tampered with after signing', async () => {
		const { issuer, provider } = setupIssuer('tampered');
		const idToken = await signIdToken({ iss: issuer, aud: CLIENT_ID });
		const [header, , signature] = idToken.split('.');
		const forgedPayload = Buffer.from(
			JSON.stringify({ sub: 'admin', iss: issuer, aud: CLIENT_ID, exp: 4102444800 })
		).toString('base64url');
		const spy = mockTokenEndpoint(issuer, `${header}.${forgedPayload}.${signature}`);
		try {
			await expectOAuthErrorCode(
				provider.validateCallback('auth-code', 'verifier'),
				'INVALID_ID_TOKEN'
			);
		} finally {
			spy.mockRestore();
		}
	});

	test('rejects an expired token beyond the clock-skew tolerance', async () => {
		const { issuer, provider } = setupIssuer('expired');
		const idToken = await signIdToken({
			iss: issuer,
			aud: CLIENT_ID,
			exp: Math.floor(Date.now() / 1000) - 120
		});
		const spy = mockTokenEndpoint(issuer, idToken);
		try {
			await expectOAuthErrorCode(
				provider.validateCallback('auth-code', 'verifier'),
				'INVALID_ID_TOKEN'
			);
		} finally {
			spy.mockRestore();
		}
	});

	test('rejects an unsigned (alg: none) token', async () => {
		const { issuer, provider } = setupIssuer('alg-none');
		const unsigned = new realJose.UnsecuredJWT({ sub: 'admin' })
			.setIssuer(issuer)
			.setAudience(CLIENT_ID)
			.setIssuedAt()
			.setExpirationTime('5m')
			.encode();
		const spy = mockTokenEndpoint(issuer, unsigned);
		try {
			await expectOAuthErrorCode(
				provider.validateCallback('auth-code', 'verifier'),
				'INVALID_ID_TOKEN'
			);
		} finally {
			spy.mockRestore();
		}
	});
});

// ---------------------------------------------------------------------------
// getUserInfo
// ---------------------------------------------------------------------------

describe('OIDCProvider.getUserInfo()', () => {
	test('extracts claims from idToken using decodeJwt, returns sub/email/groups', async () => {
		const provider = makeProvider();
		const info = await provider.getUserInfo({
			accessToken: 'access-token',
			idToken: 'mock-id-token',
			tokenType: 'Bearer'
		});
		expect(info.sub).toBe('user-123');
		expect(info.email).toBe('user@example.com');
		expect(info.groups).toEqual(['admin', 'developers']);
	});

	test('fetches from userinfo_endpoint when no idToken', async () => {
		const uniqueIssuer = `https://userinfo-test-${Date.now()}.example.com`;
		const discovery = {
			...MOCK_DISCOVERY,
			issuer: uniqueIssuer,
			authorization_endpoint: `${uniqueIssuer}/auth`,
			token_endpoint: `${uniqueIssuer}/token`,
			jwks_uri: `${uniqueIssuer}/.well-known/jwks`,
			userinfo_endpoint: `${uniqueIssuer}/userinfo`
		};
		const provider = makeProvider({ issuerUrl: uniqueIssuer });
		const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
			const urlStr = url.toString();
			if (urlStr.includes('.well-known/openid-configuration')) {
				return new Response(JSON.stringify(discovery), { status: 200 });
			}
			if (urlStr.includes('/userinfo')) {
				return new Response(
					JSON.stringify({ sub: 'user-from-userinfo', email: 'info@example.com' }),
					{ status: 200 }
				);
			}
			return new Response('not found', { status: 404 });
		});
		try {
			const info = await provider.getUserInfo({ accessToken: 'access-token', tokenType: 'Bearer' });
			expect(info.sub).toBe('user-from-userinfo');
			expect(info.email).toBe('info@example.com');
		} finally {
			spy.mockRestore();
		}
	});

	test('reads email_verified sent as a boolean or as a string', async () => {
		const uniqueIssuer = `https://verified-test-${Date.now()}.example.com`;
		const discovery = {
			...MOCK_DISCOVERY,
			issuer: uniqueIssuer,
			authorization_endpoint: `${uniqueIssuer}/auth`,
			token_endpoint: `${uniqueIssuer}/token`,
			jwks_uri: `${uniqueIssuer}/.well-known/jwks`,
			userinfo_endpoint: `${uniqueIssuer}/userinfo`
		};
		const provider = makeProvider({ issuerUrl: uniqueIssuer });
		let emailVerified: unknown;
		const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
			const urlStr = url.toString();
			if (urlStr.includes('.well-known/openid-configuration')) {
				return new Response(JSON.stringify(discovery), { status: 200 });
			}
			if (urlStr.includes('/userinfo')) {
				return new Response(
					JSON.stringify({ sub: 'u', email: 'u@example.com', email_verified: emailVerified }),
					{ status: 200 }
				);
			}
			return new Response('not found', { status: 404 });
		});
		const verifiedFor = async (value: unknown) => {
			emailVerified = value;
			return (await provider.getUserInfo({ accessToken: 'access-token', tokenType: 'Bearer' }))
				.emailVerified;
		};
		try {
			expect(await verifiedFor(true)).toBe(true);
			expect(await verifiedFor('true')).toBe(true);
			expect(await verifiedFor(false)).toBe(false);
			expect(await verifiedFor('false')).toBe(false);
			expect(await verifiedFor('yes')).toBeUndefined();
			expect(await verifiedFor(undefined)).toBeUndefined();
		} finally {
			spy.mockRestore();
		}
	});

	test('adds the claims that the ID token leaves to the userinfo endpoint', async () => {
		let userInfo = () => new Response(JSON.stringify({ ...FULL_CLAIMS, name: 'Other name' }));
		const fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation(async (url) =>
				url.toString().endsWith('/userinfo')
					? userInfo()
					: new Response(JSON.stringify(MOCK_DISCOVERY))
			);
		const provider = makeProvider({ roleMapping: '{"admin":["admin"]}' });
		const signIn = () =>
			provider.getUserInfo({ accessToken: 'token', idToken: 'id-token', tokenType: 'Bearer' });

		await signIn();
		expect(fetchSpy).not.toHaveBeenCalled();

		idTokenClaims = { sub: 'user-123', name: 'Test User' };
		expect(await signIn()).toMatchObject({
			email: 'user@example.com',
			emailVerified: true,
			groups: ['admin', 'developers'],
			name: 'Test User'
		});

		// Each side has a part of the object that holds the roles.
		const plainClaims = idTokenClaims;
		idTokenClaims = { ...plainClaims, resource_access: { account: { roles: ['view-profile'] } } };
		userInfo = () =>
			new Response(
				JSON.stringify({ sub: 'user-123', resource_access: { gyre: { roles: ['admin'] } } })
			);
		const nested = makeProvider({
			roleClaim: 'resource_access.gyre.roles',
			roleMapping: '{"admin":["admin"]}'
		});
		const nestedInfo = await nested.getUserInfo({
			accessToken: 'token',
			idToken: 'id-token',
			tokenType: 'Bearer'
		});
		expect(nestedInfo.groups).toEqual(['admin']);
		idTokenClaims = plainClaims;

		// Another user's claims, a refusal and a signed response all leave the ID token as it is.
		for (const unusable of [
			() => new Response(JSON.stringify({ ...FULL_CLAIMS, sub: 'someone-else' })),
			() => new Response('', { status: 403 }),
			() => new Response('header.payload.signature')
		]) {
			userInfo = unusable;
			const info = await signIn();
			expect(info).toMatchObject({ sub: 'user-123' });
			expect(info.groups).toBeUndefined();
			expect(info.email).toBeUndefined();
		}

		// An outage must not take the mapped role away.
		userInfo = () => new Response('', { status: 503 });
		await expectOAuthErrorCode(signIn(), 'USERINFO_FAILED');
	});

	test('passes an AbortSignal when fetching userinfo', async () => {
		const uniqueIssuer = `https://userinfo-signal-${Date.now()}.example.com`;
		const discovery = {
			...MOCK_DISCOVERY,
			issuer: uniqueIssuer,
			authorization_endpoint: `${uniqueIssuer}/auth`,
			token_endpoint: `${uniqueIssuer}/token`,
			jwks_uri: `${uniqueIssuer}/.well-known/jwks`,
			userinfo_endpoint: `${uniqueIssuer}/userinfo`
		};
		const provider = makeProvider({ issuerUrl: uniqueIssuer });
		let userinfoOptions: RequestInit | undefined;
		const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
			const urlStr = url.toString();
			if (urlStr.includes('.well-known/openid-configuration')) {
				return new Response(JSON.stringify(discovery), { status: 200 });
			}
			if (urlStr.includes('/userinfo')) {
				userinfoOptions = init;
				return new Response(JSON.stringify({ sub: 'user-123', email: 'user@example.com' }), {
					status: 200
				});
			}
			return new Response('not found', { status: 404 });
		});
		try {
			await provider.getUserInfo({ accessToken: 'access-token', tokenType: 'Bearer' });
			expect(userinfoOptions?.signal).toBeInstanceOf(AbortSignal);
		} finally {
			spy.mockRestore();
		}
	});

	test('throws OAuthError with NO_USER_INFO when no idToken and no userinfo_endpoint', async () => {
		const uniqueIssuer = `https://no-userinfo-${Date.now()}.example.com`;
		const discoveryNoUserinfo = {
			issuer: uniqueIssuer,
			authorization_endpoint: `${uniqueIssuer}/auth`,
			token_endpoint: `${uniqueIssuer}/token`,
			jwks_uri: `${uniqueIssuer}/.well-known/jwks`,
			response_types_supported: ['code'],
			subject_types_supported: ['public'],
			id_token_signing_alg_values_supported: ['RS256']
			// no userinfo_endpoint
		};
		const provider = makeProvider({ issuerUrl: uniqueIssuer });
		const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
			if (url.toString().includes('.well-known/openid-configuration')) {
				return new Response(JSON.stringify(discoveryNoUserinfo), { status: 200 });
			}
			return new Response('not found', { status: 404 });
		});
		try {
			await expectOAuthErrorCode(
				provider.getUserInfo({ accessToken: 'access-token', tokenType: 'Bearer' }),
				'NO_USER_INFO'
			);
		} finally {
			spy.mockRestore();
		}
	});
});

// ---------------------------------------------------------------------------
// mapClaimsToUserInfo (via getUserInfo with idToken)
// ---------------------------------------------------------------------------

describe('OIDCProvider — mapClaimsToUserInfo()', () => {
	test('maps standard claims (sub, email, email_verified, name) correctly', async () => {
		const provider = makeProvider();
		// decodeJwt mock returns standard claims
		const info = await provider.getUserInfo({
			accessToken: 'token',
			idToken: 'mock-id-token',
			tokenType: 'Bearer'
		});
		expect(info.sub).toBe('user-123');
		expect(info.email).toBe('user@example.com');
		expect(info.emailVerified).toBe(true);
		expect(info.name).toBe('Test User');
	});

	test('maps custom groups claim (array) to groups array', async () => {
		const provider = makeProvider({ roleClaim: 'groups' });
		const info = await provider.getUserInfo({
			accessToken: 'token',
			idToken: 'mock-id-token',
			tokenType: 'Bearer'
		});
		// decodeJwt mock returns groups: ['admin', 'developers']
		expect(info.groups).toEqual(['admin', 'developers']);

		const other = await makeProvider({ roleClaim: 'roles' }).getUserInfo({
			accessToken: 'token',
			idToken: 'mock-id-token',
			tokenType: 'Bearer'
		});
		expect(other.groups).toBeUndefined();
	});

	test.each([
		['realm_access.roles', { realm_access: { roles: ['gyre-admins'] } }],
		['https://example.com/roles', { 'https://example.com/roles': ['gyre-admins'] }]
	])('reads the groups from the %s claim', async (roleClaim, claims) => {
		idTokenClaims = { ...FULL_CLAIMS, ...claims };
		const config = { ...mockConfig, clientSecretEncrypted: 'encrypted-secret', roleClaim };
		expect(validateProviderConfig(config).errors).toEqual([]);

		const info = await makeProvider({ roleClaim }).getUserInfo({
			accessToken: 'token',
			idToken: 'mock-id-token',
			tokenType: 'Bearer'
		});
		expect(info.groups).toEqual(['gyre-admins']);
	});

	test('normalizes string groups claims to arrays without losing the raw claim fields', async () => {
		const uniqueIssuer = `https://string-group-${Date.now()}.example.com`;
		const discovery = {
			...MOCK_DISCOVERY,
			issuer: uniqueIssuer,
			authorization_endpoint: `${uniqueIssuer}/auth`,
			token_endpoint: `${uniqueIssuer}/token`,
			jwks_uri: `${uniqueIssuer}/.well-known/jwks`,
			userinfo_endpoint: `${uniqueIssuer}/userinfo`
		};
		const provider = makeProvider({ issuerUrl: uniqueIssuer, roleClaim: 'groups' });
		const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
			const urlStr = url.toString();
			if (urlStr.includes('.well-known/openid-configuration')) {
				return new Response(JSON.stringify(discovery), { status: 200 });
			}
			if (urlStr.includes('/userinfo')) {
				return new Response(
					JSON.stringify({
						sub: 'user-456',
						email: 'other@example.com',
						groups: 'single-group'
					}),
					{ status: 200 }
				);
			}
			return new Response('not found', { status: 404 });
		});
		try {
			const info = await provider.getUserInfo({ accessToken: 'token', tokenType: 'Bearer' });
			expect(info.groups).toEqual(['single-group']);
			expect(info.email).toBe('other@example.com');
		} finally {
			spy.mockRestore();
		}
	});
});

describe('validateProviderConfig', () => {
	test('rejects non-HTTPS issuer URLs for OIDC providers', () => {
		const validation = validateProviderConfig({
			...mockConfig,
			clientSecretEncrypted: 'encrypted-secret',
			issuerUrl: 'http://issuer.example.com'
		});

		expect(validation.valid).toBe(false);
		expect(validation.errors).toContain('Issuer URL must use HTTPS');
	});

	test('rejects localhost and reserved IP issuer URLs', () => {
		const validation = validateProviderConfig({
			...mockConfig,
			clientSecretEncrypted: 'encrypted-secret',
			issuerUrl: 'https://127.0.0.1:8443'
		});

		expect(validation.valid).toBe(false);
		expect(validation.errors).toContain(
			'Issuer URL must not use private, loopback, or reserved IP addresses'
		);
	});

	test('rejects role mappings that are valid JSON but not string-array objects', () => {
		const validation = validateProviderConfig({
			...mockConfig,
			clientSecretEncrypted: 'encrypted-secret',
			roleMapping: '{"admin":"not-an-array"}'
		});

		expect(validation.valid).toBe(false);
		expect(validation.errors).toContain(
			'roleMapping must be an object mapping role names to arrays of group strings'
		);
	});
});

// ---------------------------------------------------------------------------
// refreshAccessToken
// ---------------------------------------------------------------------------

describe('OIDCProvider.refreshAccessToken()', () => {
	test('returns new accessToken from token endpoint', async () => {
		const uniqueIssuer = `https://refresh-test-${Date.now()}.example.com`;
		const discovery = {
			...MOCK_DISCOVERY,
			issuer: uniqueIssuer,
			authorization_endpoint: `${uniqueIssuer}/auth`,
			token_endpoint: `${uniqueIssuer}/token`,
			jwks_uri: `${uniqueIssuer}/.well-known/jwks`
		};
		const provider = makeProvider({ issuerUrl: uniqueIssuer });
		const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
			const urlStr = url.toString();
			if (urlStr.includes('.well-known/openid-configuration')) {
				return new Response(JSON.stringify(discovery), { status: 200 });
			}
			if (urlStr.includes('/token')) {
				return new Response(
					JSON.stringify({ access_token: 'refreshed-access-token', token_type: 'Bearer' }),
					{ status: 200 }
				);
			}
			return new Response('not found', { status: 404 });
		});
		try {
			const tokens = await provider.refreshAccessToken!('old-refresh-token');
			expect(tokens.accessToken).toBe('refreshed-access-token');
		} finally {
			spy.mockRestore();
		}
	});

	test('validates id_token if present in refresh response', async () => {
		const uniqueIssuer = `https://refresh-idtoken-${Date.now()}.example.com`;
		const discovery = {
			...MOCK_DISCOVERY,
			issuer: uniqueIssuer,
			authorization_endpoint: `${uniqueIssuer}/auth`,
			token_endpoint: `${uniqueIssuer}/token`,
			jwks_uri: `${uniqueIssuer}/.well-known/jwks`
		};
		const provider = makeProvider({ issuerUrl: uniqueIssuer });
		const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
			const urlStr = url.toString();
			if (urlStr.includes('.well-known/openid-configuration')) {
				return new Response(JSON.stringify(discovery), { status: 200 });
			}
			if (urlStr.includes('/token')) {
				return new Response(
					JSON.stringify({
						access_token: 'new-access-token',
						id_token: 'new-id-token',
						token_type: 'Bearer'
					}),
					{ status: 200 }
				);
			}
			return new Response('not found', { status: 404 });
		});
		try {
			const tokens = await provider.refreshAccessToken!('refresh-token');
			expect(tokens.accessToken).toBe('new-access-token');
			expect(tokens.idToken).toBe('new-id-token');
		} finally {
			spy.mockRestore();
		}
	});
});
