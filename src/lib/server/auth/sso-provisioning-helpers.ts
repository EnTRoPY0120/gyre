import { createOAuthAccountIssuer } from './account-issuer.js';
import type { AuthProvider, NewAccount, NewUser, User } from '#lib/server/db/schema.js';
import { generateUserId } from '#lib/server/auth.js';
import { encryptSecret } from './crypto.js';
import type { OAuthTokens, OAuthUserInfo } from './oauth/types';
import type { SSOUserResult } from './sso';
import { canonicalizeEmail } from './sso-claims';

export type AuthSettings = {
	allowSignup: boolean;
	domainAllowlist: string[];
};

export function getProvisioningAccessReason(
	authSettings: AuthSettings,
	providerConfig: AuthProvider,
	email: string | undefined,
	emailVerified: boolean | undefined
): SSOUserResult['reason'] {
	if (!authSettings.allowSignup) return 'signup_disabled';
	if (!providerConfig.autoProvision) return 'auto_provision_disabled';
	if (!isAllowedDomain(email, authSettings.domainAllowlist)) return 'domain_not_allowed';
	// The allowlist is only as good as the address: an IdP that lets users set an
	// unverified email would let anyone claim an allowlisted domain.
	if (
		authSettings.domainAllowlist.length > 0 &&
		emailVerified !== true &&
		!providerConfig.trustUnverifiedEmail
	) {
		return 'email_not_verified';
	}
	return undefined;
}

/**
 * Whether the IdP vouches for this address. email_verified covers the IdP's
 * `email` claim only, so an address taken from another claim isn't verified.
 */
export function isVerifiedEmail(userInfo: OAuthUserInfo, email: string | undefined): boolean {
	return (
		Boolean(email) && userInfo.emailVerified === true && canonicalizeEmail(userInfo.email) === email
	);
}

export function isAllowedDomain(email: string | undefined, allowlist: string[]): boolean {
	if (allowlist.length === 0) return true;
	const domain = email?.split('@')[1]?.toLowerCase();
	const normalizedAllowlist = allowlist.map((entry) => entry.trim().toLowerCase());
	return Boolean(domain && normalizedAllowlist.includes(domain));
}

export function createSSOUserRecord(
	id: string,
	username: string,
	email: string | undefined,
	userInfo: OAuthUserInfo,
	role: User['role']
): NewUser {
	return {
		id,
		username,
		email: email || null,
		name: userInfo.name || username,
		image: typeof userInfo.picture === 'string' ? userInfo.picture : null,
		role,
		active: true,
		isLocal: false,
		...(userInfo.emailVerified === true ? { emailVerified: true } : {})
	};
}

export function createSSOAccountRecord(
	userId: string,
	providerId: string,
	userInfo: OAuthUserInfo,
	tokens: OAuthTokens | undefined
): NewAccount {
	return {
		id: generateUserId(),
		userId,
		providerId,
		issuer: createOAuthAccountIssuer(providerId),
		accountId: userInfo.sub,
		accessToken: null,
		refreshToken: null,
		idToken: null,
		accessTokenExpiresAt:
			tokens?.expiresIn != null ? new Date(Date.now() + tokens.expiresIn * 1000) : null,
		scope: tokens?.scope ?? null,
		lastLoginAt: new Date(),
		accessTokenEncrypted: tokens?.accessToken ? encryptSecret(tokens.accessToken) : null,
		refreshTokenEncrypted: tokens?.refreshToken ? encryptSecret(tokens.refreshToken) : null,
		idTokenEncrypted: tokens?.idToken ? encryptSecret(tokens.idToken) : null
	};
}
