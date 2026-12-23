import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { MAX_USED_BY_ITEMS, getUsedBy } from '#lib/server/flux/used-by.js';
import { requireFluxResourceRead } from '#lib/server/http/guards.js';
import { handleApiError } from '#lib/server/kubernetes/errors.js';
import { errorSchema, z } from '#lib/server/openapi.js';

export const _metadata = {
	GET: {
		summary: 'List the Flux resources that use this one',
		description:
			'Finds the Flux resources that point at this one: as their source, included repository, dependency, image repository or notification provider, or as something an Alert or Receiver covers. Only resources the user may read are returned.',
		tags: ['Flux'],
		request: {
			params: z.object({
				resourceType: z.string().openapi({ example: 'gitrepositories' }),
				namespace: z.string().openapi({ example: 'flux-system' }),
				name: z.string().openapi({ example: 'my-repo' })
			})
		},
		responses: {
			200: {
				description: `Resources that use this one (at most ${MAX_USED_BY_ITEMS})`,
				content: {
					'application/json': {
						schema: z.object({
							items: z.array(
								z.object({
									relation: z.enum([
										'source',
										'dependency',
										'include',
										'image-repository',
										'provider',
										'event-source',
										'trigger'
									]),
									kind: z.string(),
									namespace: z.string(),
									name: z.string(),
									health: z.enum(['healthy', 'progressing', 'failed', 'suspended', 'unknown'])
								})
							),
							total: z.number(),
							incomplete: z
								.boolean()
								.openapi({ description: 'True when some kinds could not be searched' })
						})
					}
				}
			},
			401: {
				description: 'Authentication required',
				content: { 'application/json': { schema: errorSchema } }
			},
			403: {
				description: 'Permission denied',
				content: { 'application/json': { schema: errorSchema } }
			},
			404: {
				description: 'Flux resource not found',
				content: { 'application/json': { schema: errorSchema } }
			}
		}
	}
};

export const GET: RequestHandler = async ({ params, locals }) => {
	const context = await requireFluxResourceRead(locals, params);

	try {
		return json(await getUsedBy(context), { headers: { 'Cache-Control': 'no-store' } });
	} catch (err: unknown) {
		handleApiError(err, `Failed to find what uses ${context.name}`);
	}
};
