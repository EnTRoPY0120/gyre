import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { expectOAuthErrorCode } from './helpers/oauth.js';
import { importFresh } from './helpers/import-fresh';
import { createAuthCryptoModuleStub } from './helpers/module-stubs';
import {
	createArcticProviderMocks,
	createOAuthProviderConfig,
	suppressOAuthProviderConsole
} from './helpers/oauth-provider-mocks';

type GitHubProviderModule = typeof import('../lib/server/auth/oauth/providers/github.js');

let GitHubProvider: GitHubProviderModule['GitHubProvider'];
let consoleSpies: ReturnType<typeof suppressOAuthProviderConsole>;

beforeEach(async () => {
	consoleSpies = suppressOAuthProviderConsole();

	vi.doMock('#lib/server/auth/crypto.js', () => createAuthCryptoModuleStub());

	vi.doMock('#lib/server/auth/pkce.js', () => ({
		generateCodeChallenge: (v: string) => `challenge_${v}`
	}));

	vi.doMock('arctic', () => createArcticProviderMocks());

	GitHubProvider = (
		await importFresh<GitHubProviderModule>('../lib/server/auth/oauth/providers/github.js')
	).GitHubProvider;
});

afterEach(() => {
	consoleSpies.restore();
	vi.restoreAllMocks();
	vi.resetModules();
});

const mockConfig = createOAuthProviderConfig({
	id: 'github-1',
	name: 'GitHub',
	type: 'oauth2-github',
	scopes: 'read:user user:email'
});

// Helpers
function makeProvider(configOverrides: Partial<typeof mockConfig> = {}) {
	return new GitHubProvider({
		config: { ...mockConfig, ...configOverrides } as never,
		redirectUri: 'https://example.com/callback'
	});
}

// ---------------------------------------------------------------------------
// getAuthorizationUrl
// ---------------------------------------------------------------------------

describe('GitHubProvider.getAuthorizationUrl()', () => {
	test('includes state param in returned URL', async () => {
		const provider = makeProvider();
		const url = await provider.getAuthorizationUrl('test-state-123');
		expect(url.searchParams.get('state')).toBe('test-state-123');
	});

	test('includes read:user and user:email scopes', async () => {
		const provider = makeProvider({ scopes: 'read:user' });
		const url = await provider.getAuthorizationUrl('s');
		const scope = url.searchParams.get('scope') ?? '';
		expect(scope).toContain('read:user');
		expect(scope).toContain('user:email');
	});

	test('filters out OIDC-specific scopes (openid, profile)', async () => {
		const provider = makeProvider({ scopes: 'read:user openid profile user:email' });
		const url = await provider.getAuthorizationUrl('s');
		const scope = url.searchParams.get('scope') ?? '';
		expect(scope).not.toContain('openid');
		expect(scope).not.toContain('profile');
	});

	test('appends code_challenge when codeVerifier is provided (PKCE)', async () => {
		const provider = makeProvider();
		const url = await provider.getAuthorizationUrl('s', 'my-verifier');
		expect(url.searchParams.get('code_challenge')).toBe('challenge_my-verifier');
		expect(url.searchParams.get('code_challenge_method')).toBe('S256');
	});

	test('does not append code_challenge without codeVerifier', async () => {
		const provider = makeProvider();
		const url = await provider.getAuthorizationUrl('s');
		expect(url.searchParams.has('code_challenge')).toBe(false);
		expect(url.searchParams.has('code_challenge_method')).toBe(false);
	});
});

// ---------------------------------------------------------------------------
// validateCallback — PKCE path
// ---------------------------------------------------------------------------

describe('GitHubProvider.validateCallback() — PKCE path', () => {
	test('sends code_verifier in request body', async () => {
		let capturedBody: string | null = null;
		const spy = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation(async (_url: string | URL | Request, init?: RequestInit) => {
				capturedBody = init?.body?.toString() ?? null;
				return new Response(
					JSON.stringify({ access_token: 'pkce-access-token', token_type: 'bearer' }),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				);
			});
		try {
			const provider = makeProvider();
			await provider.validateCallback('auth-code', 'my-code-verifier');
			expect(capturedBody).toContain('code_verifier=my-code-verifier');
			expect(capturedBody).toContain('code=auth-code');
		} finally {
			spy.mockRestore();
		}
	});

	test('returns accessToken extracted from token response', async () => {
		const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
			return new Response(
				JSON.stringify({ access_token: 'pkce-access-token', token_type: 'bearer' }),
				{ status: 200, headers: { 'Content-Type': 'application/json' } }
			);
		});
		try {
			const provider = makeProvider();
			const tokens = await provider.validateCallback('auth-code', 'my-code-verifier');
			expect(tokens.accessToken).toBe('pkce-access-token');
		} finally {
			spy.mockRestore();
		}
	});

	test('throws OAuthError when request times out', async () => {
		const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
			const err = new DOMException('The operation was aborted', 'AbortError');
			throw err;
		});
		try {
			const provider = makeProvider();
			await expectOAuthErrorCode(
				provider.validateCallback('code', 'verifier'),
				'TOKEN_EXCHANGE_FAILED'
			);
		} finally {
			spy.mockRestore();
		}
	});
});

// ---------------------------------------------------------------------------
// validateCallback — non-PKCE path (Arctic)
// ---------------------------------------------------------------------------

describe('GitHubProvider.validateCallback() — non-PKCE path', () => {
	test('returns token from Arctic client when no codeVerifier provided', async () => {
		const provider = makeProvider();
		const tokens = await provider.validateCallback('auth-code');
		expect(tokens.accessToken).toBe('arctic-access-token');
	});
});

// ---------------------------------------------------------------------------
// validateCallback — error handling
// ---------------------------------------------------------------------------

describe('GitHubProvider.validateCallback() — error handling', () => {
	let fetchSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation(async (_input: string | URL | Request, _init?: RequestInit) => {
				return new Response('Bad credentials', { status: 401 });
			});
	});

	afterEach(() => {
		fetchSpy.mockRestore();
	});

	test('throws OAuthError with TOKEN_EXCHANGE_FAILED when token endpoint returns non-OK', async () => {
		const provider = makeProvider();
		await expectOAuthErrorCode(
			provider.validateCallback('bad-code', 'verifier'),
			'TOKEN_EXCHANGE_FAILED'
		);
	});

	test('maps missing access_token to provider-specific OAuthError message', async () => {
		fetchSpy.mockImplementation(async () => {
			return new Response(JSON.stringify({ token_type: 'bearer' }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		});

		const provider = makeProvider();
		await expect(provider.validateCallback('bad-code', 'verifier')).rejects.toThrow(
			'Missing access_token in GitHub token response'
		);
	});
});

// ---------------------------------------------------------------------------
// getUserInfo — user has email in profile
// ---------------------------------------------------------------------------

describe('GitHubProvider.getUserInfo() — email in profile', () => {
	let fetchSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation(async (input: string | URL | Request) => {
				const urlStr = input.toString();
				if (urlStr === 'https://api.github.com/user') {
					return new Response(
						JSON.stringify({
							id: 42,
							login: 'octocat',
							email: 'user@github.com',
							name: 'The Octocat',
							avatar_url: 'https://example.com/avatar.png',
							type: 'User'
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					);
				}
				return new Response('not found', { status: 404 });
			});
	});

	afterEach(() => {
		fetchSpy.mockRestore();
	});

	test('returns user info with email, sub, username, and empty groups', async () => {
		const provider = makeProvider();
		const info = await provider.getUserInfo({ accessToken: 'token', tokenType: 'Bearer' });
		expect(info.email).toBe('user@github.com');
		expect(info.sub).toBe('42');
		expect(info.username).toBe('octocat');
		expect(info.groups).toEqual([]);
	});
});

// ---------------------------------------------------------------------------
// getUserInfo — user has no email in profile, falls back to /user/emails
// ---------------------------------------------------------------------------

describe('GitHubProvider.getUserInfo() — no email in profile', () => {
	let fetchSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation(async (input: string | URL | Request) => {
				const urlStr = input.toString();
				if (urlStr === 'https://api.github.com/user') {
					return new Response(
						JSON.stringify({
							id: 99,
							login: 'noemail',
							name: 'No Email',
							email: null,
							avatar_url: null,
							type: 'User'
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					);
				}
				if (urlStr === 'https://api.github.com/user/emails') {
					return new Response(
						JSON.stringify([
							{ email: 'secondary@example.com', primary: false, verified: true, visibility: null },
							{ email: 'primary@example.com', primary: true, verified: true, visibility: 'public' }
						]),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					);
				}
				return new Response('not found', { status: 404 });
			});
	});

	afterEach(() => {
		fetchSpy.mockRestore();
	});

	test('falls back to /user/emails and uses primary verified email', async () => {
		const provider = makeProvider();
		const info = await provider.getUserInfo({ accessToken: 'tok', tokenType: 'Bearer' });
		expect(info.email).toBe('primary@example.com');
	});
});

// ---------------------------------------------------------------------------
// fetchGroups (via getUserInfo with roleMapping)
// ---------------------------------------------------------------------------

describe('GitHubProvider.getUserInfo() — fetchGroups with roleMapping', () => {
	let fetchSpy: ReturnType<typeof vi.spyOn>;
	let teamsResponse: ((page: number) => Response) | undefined;

	beforeEach(() => {
		teamsResponse = undefined;
		fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation(async (input: string | URL | Request) => {
				const url = new URL(input.toString());
				const urlStr = url.origin + url.pathname;
				if (urlStr === 'https://api.github.com/user') {
					return new Response(
						JSON.stringify({
							id: 7,
							login: 'orgmember',
							name: 'Org Member',
							email: 'member@example.com',
							avatar_url: null,
							type: 'User'
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					);
				}
				if (urlStr === 'https://api.github.com/user/orgs') {
					return new Response(
						JSON.stringify([
							{ login: 'my-org', id: 1, description: '' },
							{ login: 'another-org', id: 2, description: '' }
						]),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					);
				}
				if (urlStr === 'https://api.github.com/user/teams') {
					if (teamsResponse) return teamsResponse(Number(url.searchParams.get('page')));
					return new Response(
						JSON.stringify([
							{ name: 'Backend Team', slug: 'backend-team', organization: { login: 'my-org' } },
							{ name: 'All Team', slug: 'all-team', organization: { login: 'another-org' } }
						]),
						{ status: 200, headers: { 'Content-Type': 'application/json' } }
					);
				}
				return new Response('not found', { status: 404 });
			});
	});

	afterEach(() => {
		fetchSpy.mockRestore();
	});

	test('includes org names in groups', async () => {
		const provider = makeProvider({ roleMapping: '{}' });
		const info = await provider.getUserInfo({ accessToken: 'tok', tokenType: 'Bearer' });
		expect(info.groups).toContain('my-org');
		expect(info.groups).toContain('another-org');
	});

	test('includes org/team-slug format for each team', async () => {
		const provider = makeProvider({ roleMapping: '{}' });
		const info = await provider.getUserInfo({ accessToken: 'tok', tokenType: 'Bearer' });
		expect(info.groups).toContain('my-org/backend-team');
		expect(info.groups).toContain('another-org/all-team');
	});

	test('reads every page of teams', async () => {
		const team = (slug: string) => ({ name: slug, slug, organization: { login: 'my-org' } });
		teamsResponse = (page) =>
			Response.json(
				page === 1 ? Array.from({ length: 100 }, (_, i) => team(`t${i}`)) : [team('platform')]
			);
		const provider = makeProvider({ roleMapping: '{}' });
		const info = await provider.getUserInfo({ accessToken: 'tok', tokenType: 'Bearer' });
		expect(info.groups).toContain('my-org/platform');
	});

	test('stops the sign-in when teams are unavailable, but not when access is denied', async () => {
		const provider = makeProvider({ roleMapping: '{}' });
		const signIn = () => provider.getUserInfo({ accessToken: 'tok', tokenType: 'Bearer' });

		teamsResponse = () => new Response('bad gateway', { status: 502 });
		await expectOAuthErrorCode(signIn(), 'USERINFO_FAILED');
		teamsResponse = () =>
			new Response('rate limit', { status: 403, headers: { 'x-ratelimit-remaining': '0' } });
		await expectOAuthErrorCode(signIn(), 'USERINFO_FAILED');

		teamsResponse = () => new Response('missing scope', { status: 403 });
		expect((await signIn()).groups).toEqual(['my-org', 'another-org']);
	});
});

// ---------------------------------------------------------------------------
// getUserInfo — GitHub API failure
// ---------------------------------------------------------------------------

describe('GitHubProvider.getUserInfo() — API failure', () => {
	let fetchSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation(async (_input: string | URL | Request) => {
				return new Response('Internal Server Error', { status: 500 });
			});
	});

	afterEach(() => {
		fetchSpy.mockRestore();
	});

	test('throws OAuthError with USERINFO_FAILED code on GitHub API failure', async () => {
		const provider = makeProvider();
		await expectOAuthErrorCode(
			provider.getUserInfo({ accessToken: 'bad-token', tokenType: 'Bearer' }),
			'USERINFO_FAILED'
		);
	});
});
