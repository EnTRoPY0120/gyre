import { json, error } from '@sveltejs/kit';
import { z } from '#lib/server/openapi.js';
import { k8sEventSchema } from '#lib/server/kubernetes/schemas.js';
import type { RequestHandler } from './$types';
import { getAllRecentEvents } from '#lib/server/kubernetes/events.js';
import { handleApiError } from '#lib/server/kubernetes/errors.js';
import { requireClusterWideRead } from '#lib/server/http/guards.js';

export const _metadata = {
	GET: {
		summary: 'List recent Flux events',
		description:
			'Retrieve the newest Flux events across all namespaces, newest first. Requires explicit cluster-wide read permission. Use the limit parameter to control how many events are returned. `incomplete` is true when Gyre could not read all events, for example within its limit of 20 seconds: newer events can then be missing.',
		tags: ['Flux'],
		request: {
			query: z.object({
				limit: z.coerce.number().int().min(1).max(1000).default(20).openapi({
					description: 'Maximum number of events to return (default: 20, max: 1000)',
					example: 50
				})
			})
		},
		responses: {
			200: {
				description: 'List of recent events',
				content: {
					'application/json': {
						schema: z.object({
							events: z.array(k8sEventSchema),
							incomplete: z.boolean().openapi({
								description: 'True when Gyre could not read all events of the cluster'
							})
						})
					}
				}
			},
			400: { description: 'Bad request' },
			401: { description: 'Authentication required' },
			403: { description: 'Permission denied' },
			500: { description: 'Internal server error' }
		}
	}
};

const limitQuerySchema = _metadata.GET.request.query;

export const GET: RequestHandler = async ({ locals, url }) => {
	await requireClusterWideRead(locals);

	const queryResult = limitQuerySchema.safeParse({
		limit: url.searchParams.get('limit') ?? undefined
	});
	if (!queryResult.success) {
		throw error(400, { message: 'Invalid limit parameter' });
	}
	const { limit } = queryResult.data;

	try {
		return json(await getAllRecentEvents(limit, locals.cluster));
	} catch (err) {
		handleApiError(err, 'Failed to fetch global events');
	}
};
