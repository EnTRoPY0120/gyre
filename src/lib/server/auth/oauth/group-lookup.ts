import { logger } from '#lib/server/logger.js';

/** An error response from a provider's API. */
export class ProviderApiError extends Error {
	/** The provider refuses this request, as opposed to failing to answer it right now. */
	readonly isDenied: boolean;

	constructor(provider: string, response: Response, body: string) {
		super(`${provider} API error: ${response.status} ${body}`);
		this.name = 'ProviderApiError';
		// GitHub also answers 403 when a rate limit is reached.
		const isRateLimited =
			response.headers.has('retry-after') || response.headers.get('x-ratelimit-remaining') === '0';
		this.isDenied = (response.status === 403 || response.status === 404) && !isRateLimited;
	}
}

/**
 * Read the groups that decide a user's role. When the provider refuses, for example because a scope
 * is missing, the user has no groups. Any other failure must stop the sign-in: going on without
 * groups would take the user's role and policies away.
 */
export async function readGroupsForRole(
	provider: string,
	loadGroups: () => Promise<string[]>
): Promise<string[]> {
	try {
		return await loadGroups();
	} catch (error) {
		if (!(error instanceof ProviderApiError && error.isDenied)) throw error;
		logger.warn(error, `[${provider}] No access to the user's groups; using the default role`);
		return [];
	}
}
