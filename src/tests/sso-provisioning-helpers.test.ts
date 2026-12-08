import { describe, expect, test } from 'vitest';
import {
	createSSOAccountRecord,
	createSSOUserRecord,
	getProvisioningAccessReason,
	isAllowedDomain,
	isVerifiedEmail
} from '../lib/server/auth/sso-provisioning-helpers.js';
import { createOAuthProviderConfig } from './helpers/oauth-provider-mocks.js';
import type { AuthProvider } from '../lib/server/db/schema.js';

const provider = createOAuthProviderConfig() as AuthProvider;
const userInfo = {
	sub: 'provider-user-1',
	name: 'A User',
	picture: 'https://example.com/avatar.png',
	emailVerified: true
};

describe('SSO provisioning helpers', () => {
	test('matches allowlisted email domains case-insensitively', () => {
		expect(isAllowedDomain('person@Example.com', [' example.com '])).toBe(true);
		expect(isAllowedDomain('person@other.com', ['example.com'])).toBe(false);
		expect(isAllowedDomain(undefined, [])).toBe(true);
	});

	test('reports provisioning access restrictions in priority order', () => {
		expect(
			getProvisioningAccessReason(
				{ allowSignup: false, domainAllowlist: [] },
				provider,
				'a@example.com'
			)
		).toBe('signup_disabled');
		expect(
			getProvisioningAccessReason(
				{ allowSignup: true, domainAllowlist: [] },
				{ ...provider, autoProvision: false },
				'a@example.com'
			)
		).toBe('auto_provision_disabled');
		expect(
			getProvisioningAccessReason(
				{ allowSignup: true, domainAllowlist: ['example.com'] },
				provider,
				'a@other.com'
			)
		).toBe('domain_not_allowed');
		expect(
			getProvisioningAccessReason(
				{ allowSignup: true, domainAllowlist: [] },
				provider,
				'a@example.com'
			)
		).toBeUndefined();
	});

	test('requires an IdP-verified email when a domain allowlist is set', () => {
		const settings = { allowSignup: true, domainAllowlist: ['example.com'] };
		expect(getProvisioningAccessReason(settings, provider, 'a@example.com', true)).toBeUndefined();
		expect(getProvisioningAccessReason(settings, provider, 'a@example.com', false)).toBe(
			'email_not_verified'
		);
		expect(getProvisioningAccessReason(settings, provider, 'a@example.com', undefined)).toBe(
			'email_not_verified'
		);
		// The domain check still comes first.
		expect(getProvisioningAccessReason(settings, provider, 'a@other.com', false)).toBe(
			'domain_not_allowed'
		);
	});

	test('lets a provider opt out of the verified-email requirement', () => {
		const settings = { allowSignup: true, domainAllowlist: ['example.com'] };
		const trusting = { ...provider, trustUnverifiedEmail: true };
		expect(
			getProvisioningAccessReason(settings, trusting, 'a@example.com', undefined)
		).toBeUndefined();
		expect(getProvisioningAccessReason(settings, trusting, 'a@other.com', undefined)).toBe(
			'domain_not_allowed'
		);
	});

	test('does not ask for verification without an allowlist', () => {
		expect(
			getProvisioningAccessReason(
				{ allowSignup: true, domainAllowlist: [] },
				provider,
				'a@example.com',
				false
			)
		).toBeUndefined();
	});

	test('counts an email as verified only when it is the verified email claim', () => {
		expect(
			isVerifiedEmail({ sub: 's', email: 'A@Example.com', emailVerified: true }, 'a@example.com')
		).toBe(true);
		expect(
			isVerifiedEmail({ sub: 's', email: 'a@example.com', emailVerified: false }, 'a@example.com')
		).toBe(false);
		expect(isVerifiedEmail({ sub: 's', email: 'a@example.com' }, 'a@example.com')).toBe(false);
		// The address came from another claim (say, upn), which email_verified doesn't cover.
		expect(
			isVerifiedEmail({ sub: 's', email: 'a@example.com', emailVerified: true }, 'b@example.com')
		).toBe(false);
		expect(isVerifiedEmail({ sub: 's', emailVerified: true }, undefined)).toBe(false);
	});

	test('builds local user and encrypted account records', () => {
		const user = createSSOUserRecord('user-1', 'a-user', undefined, userInfo, 'viewer');
		expect(user).toMatchObject({
			id: 'user-1',
			username: 'a-user',
			name: 'A User',
			email: null,
			isLocal: false,
			emailVerified: true
		});

		const account = createSSOAccountRecord('user-1', 'provider-1', userInfo, {
			accessToken: 'access-token',
			refreshToken: 'refresh-token',
			tokenType: 'Bearer',
			scope: 'openid'
		});
		expect(account).toMatchObject({
			userId: 'user-1',
			providerId: 'provider-1',
			accountId: 'provider-user-1',
			accessToken: null,
			refreshTokenEncrypted: expect.any(String)
		});
		expect(account.refreshTokenEncrypted).not.toBe('refresh-token');
	});
});
