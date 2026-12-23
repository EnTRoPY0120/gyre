import type { RoleMapping } from '#lib/auth/role-mapping.js';

export type AuthProviderType =
	| 'oidc'
	| 'oauth2-github'
	| 'oauth2-google'
	| 'oauth2-gitlab'
	| 'oauth2-generic';

export type AuthProviderRole = 'admin' | 'editor' | 'viewer';

export interface AuthProviderFormData {
	name: string;
	type: AuthProviderType;
	enabled: boolean;
	clientId: string;
	clientSecret: string;
	issuerUrl: string;
	autoProvision: boolean;
	trustUnverifiedEmail: boolean;
	defaultRole: AuthProviderRole;
	roleMapping: string;
	roleClaim: string;
	usernameClaim: string;
	emailClaim: string;
	scopes: string;
}

export interface AuthProviderSummary {
	id: string;
	name: string;
	type: AuthProviderType;
	enabled: boolean;
	clientId: string;
	issuerUrl: string | null;
	autoProvision: boolean;
	trustUnverifiedEmail: boolean;
	defaultRole: AuthProviderRole;
	roleMapping: RoleMapping | null;
	roleClaim: string;
	usernameClaim: string;
	emailClaim: string;
	scopes: string;
	/** Redirect URI to register at the identity provider. */
	callbackUrl: string;
}

export function createEmptyAuthProviderFormData(): AuthProviderFormData {
	return {
		name: '',
		type: 'oidc',
		enabled: true,
		clientId: '',
		clientSecret: '',
		issuerUrl: '',
		autoProvision: true,
		trustUnverifiedEmail: false,
		defaultRole: 'viewer',
		roleMapping: '',
		roleClaim: 'groups',
		usernameClaim: 'preferred_username',
		emailClaim: 'email',
		scopes: 'openid profile email'
	};
}
