import { json } from '@sveltejs/kit';
import { getResourceNames } from '#lib/server/flux/resource-names.js';
import { requireAuthenticatedUser, requireClusterContext } from '#lib/server/http/guards.js';
import { setPrivateCacheHeaders } from '#lib/server/http/transport.js';
import { handleApiError } from '#lib/server/kubernetes/errors.js';
import { errorSchema, z } from '#lib/server/openapi.js';
import type { RequestHandler } from './$types';

export const _metadata = {
	GET: {
		summary: 'List the names of all Flux resources',
		description:
			'Kind, namespace and name of every Flux resource in the selected cluster that the user may read. The command palette searches these.',
		tags: ['Flux'],
		responses: {
			200: {
				description: 'Names of the Flux resources',
				content: {
					'application/json': {
						schema: z.object({
							items: z.array(
								z.object({ kind: z.string(), namespace: z.string(), name: z.string() })
							),
							incomplete: z
								.boolean()
								.openapi({ description: 'True when some kinds could not be listed' })
						})
					}
				}
			},
			401: {
				description: 'Authentication required',
				content: { 'application/json': { schema: errorSchema } }
			}
		}
	}
};

export const GET: RequestHandler = async ({ locals, setHeaders }) => {
	const user = requireAuthenticatedUser(locals);
	const clusterId = requireClusterContext(locals);

	try {
		const names = await getResourceNames(user, clusterId);
		// Opening the palette again right away should not list the whole cluster again.
		setPrivateCacheHeaders(setHeaders, 'private, max-age=10');
		return json(names);
	} catch (err: unknown) {
		handleApiError(err, 'Failed to list the names of Flux resources');
	}
};
