/**
 * GitHub OAuth2 Provider
 * GitHub uses OAuth2 (not OIDC) with custom API endpoints.
 *
 * Scopes:
 * - read:user - Read user profile
 * - user:email - Read user email addresses
 * - read:org - Read organization membership (for role mapping)
 */

import { GitHub } from 'arctic';
import type { IOAuthProvider, OAuthTokens, OAuthUserInfo, OAuthProviderOptions } from '../types';
import { OAuthError } from '../types';
import { decryptSecret } from '#lib/server/auth/crypto.js';
import { ProviderApiError, readGroupsForRole } from '#lib/server/auth/oauth/group-lookup.js';
import { exchangeOAuthTokenWithBasicAuth } from '#lib/server/auth/oauth/token-exchange.js';
import { generateCodeChallenge } from '#lib/server/auth/pkce.js';

const GITHUB_PAGE_SIZE = 100;

interface GitHubUser {
	id: number;
	login: string;
	email?: string;
	name?: string;
	avatar_url?: string;
	type: string;
}

interface GitHubEmail {
	email: string;
	primary: boolean;
	verified: boolean;
	visibility: string | null;
}

interface GitHubOrg {
	login: string;
	id: number;
	description: string;
}

interface GitHubTeam {
	name: string;
	slug: string;
	organization: {
		login: string;
	};
}

export class GitHubProvider implements IOAuthProvider {
	public readonly config;
	private readonly redirectUri: string;
	private client: GitHub | null = null;

	constructor(options: OAuthProviderOptions) {
		this.config = options.config;
		this.redirectUri = options.redirectUri || `/api/v1/auth/${this.config.id}/callback`;
	}

	/**
	 * Get or create GitHub client (using Arctic library)
	 */
	private getClient(): GitHub {
		if (this.client) {
			return this.client;
		}

		const clientSecret = decryptSecret(this.config.clientSecretEncrypted);

		this.client = new GitHub(this.config.clientId, clientSecret, this.redirectUri);

		return this.client;
	}

	/**
	 * Generate authorization URL
	 * GitHub supports PKCE natively — appends challenge params when verifier is provided.
	 */
	async getAuthorizationUrl(state: string, codeVerifier?: string): Promise<URL> {
		const client = this.getClient();

		// Parse scopes (GitHub uses space-separated scopes)
		const scopes = this.config.scopes
			.split(' ')
			.filter(Boolean)
			.filter((s) => s !== 'openid' && s !== 'profile'); // Remove OIDC-specific scopes

		// Ensure we have user:email for email access
		if (!scopes.includes('user:email')) {
			scopes.push('user:email');
		}

		// Add read:org if role mapping is configured (for organization teams)
		if (this.config.roleMapping && !scopes.includes('read:org')) {
			scopes.push('read:org');
		}

		const url = client.createAuthorizationURL(state, scopes);

		// Arctic's GitHub class doesn't expose PKCE params — append them manually.
		// GitHub has supported PKCE since Oct 2023.
		if (codeVerifier) {
			url.searchParams.set('code_challenge', generateCodeChallenge(codeVerifier));
			url.searchParams.set('code_challenge_method', 'S256');
		}

		return url;
	}

	/**
	 * Exchange authorization code for access token
	 */
	async validateCallback(code: string, codeVerifier?: string): Promise<OAuthTokens> {
		if (codeVerifier) {
			// Arctic's GitHub.validateAuthorizationCode doesn't accept a code_verifier.
			// When PKCE is in use, do a raw exchange so the verifier reaches GitHub.
			const body = new URLSearchParams({
				grant_type: 'authorization_code',
				code,
				redirect_uri: this.redirectUri,
				code_verifier: codeVerifier
			});

			const tokens = await exchangeOAuthTokenWithBasicAuth({
				clientId: this.config.clientId,
				clientSecretEncrypted: this.config.clientSecretEncrypted,
				endpoint: 'https://github.com/login/oauth/access_token',
				body,
				missingAccessTokenMessage: 'Missing access_token in GitHub token response',
				errorMessagePrefix: 'Failed to exchange code for token',
				errorCode: 'TOKEN_EXCHANGE_FAILED'
			});

			return {
				accessToken: tokens.accessToken,
				refreshToken: tokens.refreshToken,
				tokenType: tokens.tokenType,
				scope: tokens.scope
			};
		}

		// No PKCE — use Arctic's client as before
		const client = this.getClient();
		try {
			const tokens = await client.validateAuthorizationCode(code);
			return {
				accessToken: tokens.accessToken(),
				tokenType: 'Bearer',
				scope: tokens.hasScopes() ? tokens.scopes().join(' ') : undefined,
				expiresIn: tokens.accessTokenExpiresAt()
					? Math.floor((tokens.accessTokenExpiresAt().getTime() - Date.now()) / 1000)
					: undefined
			};
		} catch (error) {
			throw new OAuthError(
				`Failed to exchange code for token: ${error instanceof Error ? error.message : 'Unknown error'}`,
				'TOKEN_EXCHANGE_FAILED',
				error
			);
		}
	}

	/**
	 * Fetch user information from GitHub API
	 */
	async getUserInfo(tokens: OAuthTokens): Promise<OAuthUserInfo> {
		try {
			// Fetch user profile
			const user = await this.fetchGitHubAPI<GitHubUser>(
				'https://api.github.com/user',
				tokens.accessToken
			);

			// Fetch primary email (if not in profile)
			let email = user.email;
			if (!email) {
				const emails = await this.fetchGitHubAPI<GitHubEmail[]>(
					'https://api.github.com/user/emails',
					tokens.accessToken
				);
				const primaryEmail = emails.find((e) => e.primary && e.verified);
				email = primaryEmail?.email;
			}

			// Fetch organizations and teams for role mapping
			let groups: string[] = [];
			if (this.config.roleMapping) {
				groups = await this.fetchGroups(tokens.accessToken);
			}

			return {
				sub: user.id.toString(),
				email,
				emailVerified: true, // GitHub emails are verified
				username: user.login,
				name: user.name || user.login,
				picture: user.avatar_url,
				groups
			};
		} catch (error) {
			throw new OAuthError(
				`Failed to fetch user info: ${error instanceof Error ? error.message : 'Unknown error'}`,
				'USERINFO_FAILED',
				error
			);
		}
	}

	/**
	 * Fetch organizations and teams for role mapping
	 * Returns groups in format: "org/team" or "org" (for org membership)
	 */
	private async fetchGroups(accessToken: string): Promise<string[]> {
		const [orgs, teams] = await Promise.all([
			readGroupsForRole('GitHubProvider', async () =>
				(await this.fetchAllPages<GitHubOrg>('https://api.github.com/user/orgs', accessToken)).map(
					(org) => org.login
				)
			),
			readGroupsForRole('GitHubProvider', async () =>
				(
					await this.fetchAllPages<GitHubTeam>('https://api.github.com/user/teams', accessToken)
				).map((team) => `${team.organization.login}/${team.slug}`)
			)
		]);
		return [...orgs, ...teams];
	}

	private async fetchAllPages<T>(url: string, accessToken: string): Promise<T[]> {
		const items: T[] = [];
		for (let page = 1; ; page++) {
			const batch = await this.fetchGitHubAPI<T[]>(
				`${url}?per_page=${GITHUB_PAGE_SIZE}&page=${page}`,
				accessToken
			);
			items.push(...batch);
			if (batch.length < GITHUB_PAGE_SIZE) return items;
		}
	}

	/**
	 * Fetch from GitHub API with error handling
	 */
	private async fetchGitHubAPI<T>(url: string, accessToken: string): Promise<T> {
		const response = await fetch(url, {
			headers: {
				Authorization: `Bearer ${accessToken}`,
				Accept: 'application/vnd.github+json',
				'X-GitHub-Api-Version': '2022-11-28',
				'User-Agent': 'Gyre-FluxCD-Dashboard'
			}
		});

		if (!response.ok) {
			const errorText = await response.text();
			throw new ProviderApiError('GitHub', response, errorText);
		}

		return response.json() as Promise<T>;
	}
}
