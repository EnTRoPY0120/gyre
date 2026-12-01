/**
 * Absolute OAuth redirect URI for a provider. The authorization request and the token
 * exchange must send the identical value, and identity providers reject relative URIs.
 */
export function getOAuthRedirectUri(origin: string, providerId: string): string {
	return `${origin}/api/v1/auth/${providerId}/callback`;
}
