/**
 * Auth Providers Management API
 * CRUD operations for SSO provider configuration.
 * Admin-only endpoints.
 */

import { logger } from '#lib/server/logger.js';
import { json, error, isHttpError, isRedirect } from '@sveltejs/kit';
import { z } from '#lib/server/openapi.js';
import { authProviderSchema, providerTypeSchema } from '#lib/server/auth/schemas.js';
import type { RequestHandler } from './$types';
import { getDb } from '#lib/server/db/index.js';
import { parseRoleMappingInput } from '#lib/auth/role-mapping.js';
import { parseRoleMappingSafe } from '#lib/server/auth/role-mapping.js';

export const _metadata = {
	GET: {
		summary: 'List auth providers',
		description: 'Retrieve all configured SSO/OAuth providers. Admin access required.',
		tags: ['Admin'],
		responses: {
			200: {
				description: 'List of auth providers (client secrets are redacted)',
				content: {
					'application/json': {
						schema: z.object({ providers: z.array(authProviderSchema) })
					}
				}
			},
			401: { description: 'Unauthorized' },
			403: { description: 'Admin access required' },
			500: { description: 'Internal server error' }
		}
	},
	POST: {
		summary: 'Create auth provider',
		description:
			'Create a new SSO/OAuth provider configuration. The client secret is encrypted at rest. Admin access required.',
		tags: ['Admin'],
		request: {
			body: {
				content: {
					'application/json': {
						schema: z.object({
							name: z.string().openapi({ example: 'My OIDC Provider' }),
							type: providerTypeSchema,
							enabled: z.boolean().optional(),
							clientId: z.string().openapi({ example: 'my-client-id' }),
							clientSecret: z.string().openapi({ example: 'my-client-secret' }),
							issuerUrl: z.string().optional().openapi({ example: 'https://accounts.example.com' }),
							authorizationUrl: z.string().optional(),
							tokenUrl: z.string().optional(),
							userInfoUrl: z.string().optional(),
							jwksUrl: z.string().optional(),
							autoProvision: z.boolean().optional(),
							trustUnverifiedEmail: z.boolean().optional(),
							defaultRole: z.enum(['admin', 'editor', 'viewer']).optional(),
							roleMapping: z.record(z.string(), z.array(z.string())).optional(),
							roleClaim: z.string().optional(),
							usernameClaim: z.string().optional(),
							emailClaim: z.string().optional(),
							usePkce: z.boolean().optional().openapi({
								deprecated: true,
								description: 'Ignored. PKCE is always enabled for every provider.'
							}),
							scopes: z.string().optional()
						})
					}
				}
			}
		},
		responses: {
			200: {
				description: 'Provider created successfully',
				content: {
					'application/json': {
						schema: z.object({ success: z.boolean(), provider: authProviderSchema })
					}
				}
			},
			400: {
				description: 'Missing required fields or invalid configuration',
				content: { 'application/json': { schema: z.object({ message: z.string() }) } }
			},
			401: { description: 'Unauthorized' },
			403: { description: 'Admin access required' },
			500: { description: 'Internal server error' }
		}
	}
};
import { authProviders, type NewAuthProvider } from '#lib/server/db/schema.js';
import { encryptSecret } from '#lib/server/auth/crypto.js';
import { validateProviderConfig } from '#lib/server/auth/oauth/index.js';
import { randomBytes } from 'node:crypto';
import {
	enforceUserRateLimitPreset,
	logPrivilegedMutationSuccess,
	requirePrivilegedAdminPermission
} from '#lib/server/http/guards.js';

/**
 * Generate a unique provider ID
 */
function generateProviderId(): string {
	return randomBytes(16).toString('hex');
}

type ProviderRequestBody = {
	name?: string;
	type?: NewAuthProvider['type'];
	enabled?: boolean;
	clientId?: string;
	clientSecret?: string;
	issuerUrl?: string;
	authorizationUrl?: string;
	tokenUrl?: string;
	userInfoUrl?: string;
	jwksUrl?: string;
	autoProvision?: boolean;
	trustUnverifiedEmail?: boolean;
	defaultRole?: NewAuthProvider['defaultRole'];
	roleMapping?: unknown;
	roleClaim?: string;
	usernameClaim?: string;
	emailClaim?: string;
	scopes?: string;
};

type ProviderInput = {
	name: string;
	type: NonNullable<NewAuthProvider['type']>;
	enabled: boolean;
	clientId: string;
	clientSecret: string;
	issuerUrl?: string;
	authorizationUrl?: string;
	tokenUrl?: string;
	userInfoUrl?: string;
	jwksUrl?: string;
	autoProvision: boolean;
	trustUnverifiedEmail: boolean;
	defaultRole: NonNullable<NewAuthProvider['defaultRole']>;
	roleMapping: Record<string, string[]> | null;
	roleClaim: string;
	usernameClaim: string;
	emailClaim: string;
	scopes: string;
};

function parseValidatedRoleMapping(roleMapping: unknown): Record<string, string[]> | null {
	try {
		return parseRoleMappingInput(roleMapping);
	} catch (parseError) {
		throw error(400, {
			message:
				parseError instanceof Error
					? parseError.message
					: 'roleMapping must be an object mapping role names to arrays of group strings'
		});
	}
}

function parseProviderInput(body: unknown): ProviderInput {
	const {
		name,
		type,
		enabled = true,
		clientId,
		clientSecret,
		issuerUrl,
		authorizationUrl,
		tokenUrl,
		userInfoUrl,
		jwksUrl,
		autoProvision = true,
		trustUnverifiedEmail = false,
		defaultRole = 'viewer',
		roleMapping,
		roleClaim = 'groups',
		usernameClaim = 'preferred_username',
		emailClaim = 'email',
		scopes = 'openid profile email'
	} = body as ProviderRequestBody;

	if (!name || !type || !clientId || !clientSecret) {
		throw error(400, { message: 'Missing required fields' });
	}

	return {
		name,
		type,
		enabled,
		clientId,
		clientSecret,
		issuerUrl,
		authorizationUrl,
		tokenUrl,
		userInfoUrl,
		jwksUrl,
		autoProvision,
		trustUnverifiedEmail: trustUnverifiedEmail === true,
		defaultRole,
		roleMapping: parseValidatedRoleMapping(roleMapping),
		roleClaim,
		usernameClaim,
		emailClaim,
		scopes
	};
}

function buildProvider(input: ProviderInput): NewAuthProvider {
	return {
		id: generateProviderId(),
		name: input.name,
		type: input.type,
		enabled: input.enabled,
		clientId: input.clientId,
		clientSecretEncrypted: encryptSecret(input.clientSecret),
		issuerUrl: input.issuerUrl || null,
		authorizationUrl: input.authorizationUrl || null,
		tokenUrl: input.tokenUrl || null,
		userInfoUrl: input.userInfoUrl || null,
		jwksUrl: input.jwksUrl || null,
		autoProvision: input.autoProvision,
		trustUnverifiedEmail: input.trustUnverifiedEmail,
		defaultRole: input.defaultRole,
		roleMapping: input.roleMapping ? JSON.stringify(input.roleMapping) : null,
		roleClaim: input.roleClaim,
		usernameClaim: input.usernameClaim,
		emailClaim: input.emailClaim,
		scopes: input.scopes
	};
}

/**
 * GET /api/admin/auth-providers
 * List all auth providers (admin only)
 */
export const GET: RequestHandler = async ({ locals }) => {
	await requirePrivilegedAdminPermission(locals, 'AuthProvider');

	try {
		const db = await getDb();
		const providers = await db.query.authProviders.findMany({
			orderBy: (authProviders, { asc }) => [asc(authProviders.name)]
		});

		// Remove sensitive data before sending to client
		const sanitizedProviders = providers.map((p) => ({
			...p,
			clientSecretEncrypted: '***', // Don't send encrypted secret to client
			roleMapping: parseRoleMappingSafe(p.roleMapping, p.id)
		}));

		return json({ providers: sanitizedProviders });
	} catch (err) {
		logger.error(err, 'Failed to list auth providers:');
		throw error(500, { message: 'Failed to load providers' });
	}
};

/**
 * POST /api/admin/auth-providers
 * Create a new auth provider (admin only)
 */
export const POST: RequestHandler = async ({ request, locals, setHeaders }) => {
	const user = await requirePrivilegedAdminPermission(locals, 'AuthProvider');
	enforceUserRateLimitPreset({ setHeaders }, locals, 'admin');

	try {
		const input = parseProviderInput(await request.json());
		const newProvider = buildProvider(input);

		// Validate provider configuration
		const validation = validateProviderConfig(newProvider);
		if (!validation.valid) {
			throw error(400, { message: validation.errors.join(', ') });
		}

		// Insert into database
		const db = await getDb();
		await db.insert(authProviders).values(newProvider);
		await logPrivilegedMutationSuccess({
			action: 'auth-provider:create',
			user,
			resourceType: 'AuthProvider',
			name: newProvider.name,
			details: {
				providerId: newProvider.id,
				providerType: newProvider.type,
				enabled: newProvider.enabled
			}
		});

		logger.info(`Created new auth provider: ${input.name} (${input.type})`);

		return json({
			success: true,
			provider: {
				...newProvider,
				clientSecretEncrypted: '***', // Don't send back to client
				roleMapping: input.roleMapping
			}
		});
	} catch (err) {
		if (isHttpError(err) || isRedirect(err)) throw err;

		logger.error(err, 'Failed to create auth provider:');

		throw error(500, { message: 'Failed to create provider' });
	}
};
