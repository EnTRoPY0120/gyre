/**
 * Route-level tests for the OAuth callback flow (GH #411).
 *
 * Exercises the real handleOAuthCallback with its collaborators mocked, so the
 * state (CSRF) and PKCE verifier contracts are enforced at the HTTP boundary,
 * not just inside individual providers.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { isHttpError, isRedirect } from '@sveltejs/kit';
import { importFresh } from './helpers/import-fresh';

type CallbackFlowModule =
	typeof import('../routes/api/v1/auth/[providerId]/callback/oauth-callback-flow.js');

const PROVIDER_ID = 'test-provider';

let handleOAuthCallback: CallbackFlowModule['handleOAuthCallback'];
let validateCallback: ReturnType<typeof vi.fn>;
let createSession: ReturnType<typeof vi.fn>;

function createCookieJar(initial: Record<string, string>) {
	const values = new Map(Object.entries(initial));
	const deleted: string[] = [];
	return {
		deleted,
		cookies: {
			get: (name: string) => values.get(name),
			delete: (name: string) => {
				deleted.push(name);
				values.delete(name);
			},
			set: vi.fn()
		}
	};
}

function createEvent(options: { query?: Record<string, string>; cookies: Record<string, string> }) {
	const url = new URL(`https://gyre.example.com/api/v1/auth/${PROVIDER_ID}/callback`);
	for (const [key, value] of Object.entries(options.query ?? { code: 'auth-code', state: 's1' })) {
		url.searchParams.set(key, value);
	}
	const jar = createCookieJar(options.cookies);
	const event = {
		params: { providerId: PROVIDER_ID },
		url,
		cookies: jar.cookies,
		request: new Request(url, { headers: { 'user-agent': 'vitest' } }),
		getClientAddress: () => '127.0.0.1',
		setHeaders: vi.fn()
	};
	return { event: event as unknown as Parameters<typeof handleOAuthCallback>[0], jar };
}

async function captureRejection(promise: Promise<unknown>): Promise<unknown> {
	try {
		await promise;
	} catch (err) {
		return err;
	}
	throw new Error('Expected handleOAuthCallback to throw');
}

beforeEach(async () => {
	validateCallback = vi.fn(async () => ({ accessToken: 'access', tokenType: 'Bearer' }));
	createSession = vi.fn(async () => {});

	vi.doMock('#lib/server/logger.js', () => ({
		logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
	}));
	vi.doMock('#lib/server/rate-limiter.js', () => ({
		tryCheckRateLimit: () => ({ limited: false })
	}));
	vi.doMock('#lib/server/auth.js', () => ({ cleanupSetupTokenFile: () => {} }));
	vi.doMock('#lib/server/auth/better-auth.js', () => ({
		createBetterAuthSessionForUser: createSession,
		ensureBetterAuthOAuthAccount: async () => {}
	}));
	vi.doMock('#lib/server/auth/oauth/index.js', () => ({
		getOAuthProvider: async (_providerId: string, redirectUri?: string) => ({
			config: { id: PROVIDER_ID },
			// Some providers use the URI they were created with, others the one passed here.
			validateCallback: (code: string, verifier: string, uri: string) =>
				validateCallback(code, verifier, uri, redirectUri),
			getUserInfo: async () => ({ sub: 'user-sub', email: 'user@example.com' })
		})
	}));
	vi.doMock('#lib/server/auth/sso.js', () => ({
		createOrUpdateSSOUser: async () => ({
			user: { id: 'user-1', active: true },
			accountLinked: true
		})
	}));
	vi.doMock('#lib/server/auth/oauth/callback-helpers.js', () => ({
		getSsoLoginErrorMessage: () => 'SSO login failed'
	}));

	handleOAuthCallback = (
		await importFresh<CallbackFlowModule>(
			'../routes/api/v1/auth/[providerId]/callback/oauth-callback-flow.js'
		)
	).handleOAuthCallback;
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.resetModules();
});

describe('handleOAuthCallback — PKCE verifier', () => {
	test('rejects with 400 when the verifier cookie is missing, without exchanging the code', async () => {
		const { event, jar } = createEvent({ cookies: { [`oauth_state_${PROVIDER_ID}`]: 's1' } });

		const err = await captureRejection(handleOAuthCallback(event));

		expect(isHttpError(err)).toBe(true);
		expect((err as { status: number }).status).toBe(400);
		expect(validateCallback).not.toHaveBeenCalled();
		expect(createSession).not.toHaveBeenCalled();
		// One-time cookies are consumed even on failure
		expect(jar.deleted).toEqual(
			expect.arrayContaining([`oauth_state_${PROVIDER_ID}`, `oauth_verifier_${PROVIDER_ID}`])
		);
	});

	test('rejects with 400 when the verifier cookie is empty', async () => {
		const { event } = createEvent({
			cookies: { [`oauth_state_${PROVIDER_ID}`]: 's1', [`oauth_verifier_${PROVIDER_ID}`]: '' }
		});

		const err = await captureRejection(handleOAuthCallback(event));

		expect(isHttpError(err)).toBe(true);
		expect((err as { status: number }).status).toBe(400);
		expect(validateCallback).not.toHaveBeenCalled();
	});

	test('passes the stored verifier and redirect URI to the provider and consumes the cookies', async () => {
		const { event, jar } = createEvent({
			cookies: {
				[`oauth_state_${PROVIDER_ID}`]: 's1',
				[`oauth_verifier_${PROVIDER_ID}`]: 'stored-verifier'
			}
		});

		const err = await captureRejection(handleOAuthCallback(event));

		expect(isRedirect(err)).toBe(true);
		expect((err as { location: string }).location).toBe('/');
		expect(validateCallback).toHaveBeenCalledWith(
			'auth-code',
			'stored-verifier',
			`https://gyre.example.com/api/v1/auth/${PROVIDER_ID}/callback`,
			`https://gyre.example.com/api/v1/auth/${PROVIDER_ID}/callback`
		);
		expect(createSession).toHaveBeenCalledOnce();
		expect(jar.deleted).toEqual(
			expect.arrayContaining([`oauth_state_${PROVIDER_ID}`, `oauth_verifier_${PROVIDER_ID}`])
		);
	});
});

describe('handleOAuthCallback — state (CSRF)', () => {
	test('rejects with 400 on state mismatch before touching the verifier or provider', async () => {
		const { event } = createEvent({
			query: { code: 'auth-code', state: 'attacker-state' },
			cookies: {
				[`oauth_state_${PROVIDER_ID}`]: 's1',
				[`oauth_verifier_${PROVIDER_ID}`]: 'stored-verifier'
			}
		});

		const err = await captureRejection(handleOAuthCallback(event));

		expect(isHttpError(err)).toBe(true);
		expect((err as { status: number }).status).toBe(400);
		expect(validateCallback).not.toHaveBeenCalled();
	});

	test('rejects with 400 when the state cookie is missing', async () => {
		const { event } = createEvent({
			cookies: { [`oauth_verifier_${PROVIDER_ID}`]: 'stored-verifier' }
		});

		const err = await captureRejection(handleOAuthCallback(event));

		expect(isHttpError(err)).toBe(true);
		expect((err as { status: number }).status).toBe(400);
		expect(validateCallback).not.toHaveBeenCalled();
	});

	test('rejects with 400 when code or state query parameters are missing', async () => {
		const { event } = createEvent({
			query: { state: 's1' },
			cookies: {
				[`oauth_state_${PROVIDER_ID}`]: 's1',
				[`oauth_verifier_${PROVIDER_ID}`]: 'stored-verifier'
			}
		});

		const err = await captureRejection(handleOAuthCallback(event));

		expect(isHttpError(err)).toBe(true);
		expect((err as { status: number }).status).toBe(400);
		expect(validateCallback).not.toHaveBeenCalled();
	});
});
