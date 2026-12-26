import { error, redirect } from '@sveltejs/kit';
import { cleanupSetupTokenFile } from '#lib/server/auth.js';
import {
	createBetterAuthSessionForUser,
	ensureBetterAuthOAuthAccount
} from '#lib/server/auth/better-auth.js';
import { getOAuthProvider } from '#lib/server/auth/oauth/index.js';
import { getOAuthRedirectUri } from '#lib/server/auth/oauth/redirect-uri.js';
import { createOrUpdateSSOUser } from '#lib/server/auth/sso.js';
import { tryCheckRateLimit } from '#lib/server/rate-limiter.js';
import { logLogin } from '#lib/server/audit.js';
import { logger } from '#lib/server/logger.js';
import { getSsoLoginErrorMessage } from '#lib/server/auth/oauth/callback-helpers.js';
import type { RequestEvent } from './$types';

/** Execute the OAuth callback after the route has entered its error boundary. */
export async function handleOAuthCallback(event: RequestEvent): Promise<never> {
	const { params, url, cookies, request, getClientAddress, setHeaders } = event;
	const { providerId } = params;

	const ipAddress = getClientAddress();
	const rateLimit = tryCheckRateLimit({ setHeaders }, `oauth_callback:${ipAddress}`, 10, 60 * 1000);

	if (rateLimit.limited) {
		throw redirect(
			302,
			`/login?error=${encodeURIComponent(`Too many requests. Please try again in ${rateLimit.retryAfter} seconds.`)}`
		);
	}

	const code = url.searchParams.get('code');
	const returnedState = url.searchParams.get('state');
	const errorParam = url.searchParams.get('error');
	const errorDescription = url.searchParams.get('error_description');
	const storedState = cookies.get(`oauth_state_${providerId}`);

	if (errorParam) {
		logger.error(
			new Error(errorDescription || errorParam || 'OAuth error'),
			'OAuth error from IdP:',
			errorParam
		);
		if (storedState && storedState === returnedState) {
			// Throws for an unknown provider: the audit log only names those that exist
			await getOAuthProvider(providerId);
			await logLogin(null, false, ipAddress, 'provider_error', { provider: providerId });
		}
		throw redirect(302, `/login?error=${encodeURIComponent(errorDescription || errorParam)}`);
	}

	if (!code || !returnedState) {
		throw error(400, { message: 'Missing code or state parameter' });
	}

	if (!storedState || storedState !== returnedState) {
		logger.error(
			{ err: new Error('State mismatch: CSRF state validation failed') },
			'CSRF state validation failed'
		);
		throw error(400, { message: 'Invalid state parameter (possible CSRF attack)' });
	}

	const codeVerifier = cookies.get(`oauth_verifier_${providerId}`);
	// Both one-time cookies are consumed whether or not the flow continues.
	cookies.delete(`oauth_state_${providerId}`, { path: '/' });
	cookies.delete(`oauth_verifier_${providerId}`, { path: '/' });

	// The login flow always issues a PKCE verifier; its absence means the flow was not
	// started by this server, so never let the provider fall back to a verifier-less exchange.
	if (!codeVerifier) {
		logger.error(
			{ err: new Error('Missing PKCE verifier cookie') },
			'PKCE verifier validation failed'
		);
		throw error(400, { message: 'Missing PKCE verifier' });
	}

	// It has to be the same URI as in the login step, or the provider rejects the exchange.
	const redirectUri = getOAuthRedirectUri(url.origin, providerId);
	const provider = await getOAuthProvider(providerId, redirectUri);
	const tokens = await provider.validateCallback(code, codeVerifier, redirectUri);
	const userInfo = await provider.getUserInfo(tokens);
	const result = await createOrUpdateSSOUser(providerId, userInfo, provider.config, tokens);

	if (!result.user) {
		await logLogin(null, false, ipAddress, result.reason, {
			provider: providerId,
			subject: userInfo.sub,
			email: userInfo.email,
			emailVerified: userInfo.emailVerified === true
		});
		throw redirect(
			302,
			`/login?error=${encodeURIComponent(getSsoLoginErrorMessage(result.reason))}`
		);
	}

	const user = result.user;
	if (!user.active) {
		await logLogin(user, false, ipAddress, 'account_disabled', { provider: providerId });
		throw redirect(
			302,
			`/login?error=${encodeURIComponent('Your account has been disabled. Please contact your administrator.')}`
		);
	}

	if (!result.accountLinked) {
		await ensureBetterAuthOAuthAccount(user.id, providerId, userInfo.sub, tokens);
	}
	await createBetterAuthSessionForUser(cookies, user.id, {
		ipAddress,
		userAgent: request.headers.get('user-agent') ?? undefined
	});
	cleanupSetupTokenFile();

	await logLogin(user, true, ipAddress, undefined, { provider: providerId });
	logger.info({ providerId, userId: user.id }, 'SSO login successful');
	throw redirect(302, '/');
}
