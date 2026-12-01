import { error, json } from '@sveltejs/kit';
import { z, errorSchema } from '#lib/server/openapi.js';
import type { RequestHandler } from './$types';
import { handleApiError } from '#lib/server/kubernetes/errors.js';
import { requireFluxResourceRead } from '#lib/server/http/guards.js';
import {
	MAX_MANAGED_OBJECTS,
	getManagedObjects,
	isManagedObjectSource
} from '#lib/server/kubernetes/managed-objects/managed-objects.js';

const healthSchema = z.enum([
	'healthy',
	'progressing',
	'failed',
	'suspended',
	'unknown',
	'missing',
	'no-access',
	'not-read'
]);

const baseObjectSchema = z.object({
	id: z.string(),
	apiVersion: z.string(),
	group: z.string(),
	kind: z.string(),
	namespace: z.string(),
	name: z.string(),
	health: healthSchema,
	message: z.string().optional(),
	createdAt: z.string().optional(),
	labels: z.record(z.string(), z.string()).optional(),
	conditions: z
		.array(
			z.object({
				type: z.string(),
				status: z.string(),
				reason: z.string().optional(),
				message: z.string().optional()
			})
		)
		.optional(),
	replicas: z
		.object({
			desired: z.number(),
			ready: z.number(),
			updated: z.number().optional(),
			available: z.number().optional()
		})
		.optional(),
	phase: z.string().optional(),
	restarts: z.number().optional(),
	nodeName: z.string().optional(),
	childrenTruncated: z.boolean().optional(),
	childrenError: z.string().optional()
});

const managedObjectSchema = baseObjectSchema.extend({
	children: z
		.array(baseObjectSchema.extend({ children: z.array(baseObjectSchema).optional() }))
		.optional()
		.openapi({
			description: 'ReplicaSets under a Deployment, then Pods; Pods under other workloads'
		})
});

export const _metadata = {
	GET: {
		summary: 'List the objects a Kustomization or HelmRelease manages',
		description:
			"Reads `status.inventory` and returns each object with its live health. Deployments expand to their active ReplicaSets and Pods; StatefulSets, DaemonSets and Jobs expand to their Pods. Secrets are listed from the inventory only and never read. Objects Gyre's Kubernetes identity may not read are returned with health `no-access`. Anyone who may read the Flux object may see what it manages.",
		tags: ['Flux'],
		request: {
			params: z.object({
				resourceType: z.enum(['kustomizations', 'helmreleases']).openapi({
					example: 'kustomizations'
				}),
				namespace: z.string().openapi({ example: 'flux-system' }),
				name: z.string().openapi({ example: 'my-app' })
			})
		},
		responses: {
			200: {
				description: `Managed objects (at most ${MAX_MANAGED_OBJECTS}; \`truncated\` is true when the inventory has more)`,
				content: {
					'application/json': {
						schema: z.object({
							resource: z.object({ kind: z.string(), namespace: z.string(), name: z.string() }),
							inventoryAvailable: z.boolean(),
							totalCount: z.number(),
							truncated: z.boolean(),
							items: z.array(managedObjectSchema),
							timestamp: z.number()
						})
					}
				}
			},
			400: {
				description: 'The resource type does not manage objects',
				content: { 'application/json': { schema: errorSchema } }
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
	const { resourceType, namespace, name, clusterId } = await requireFluxResourceRead(
		locals,
		params
	);
	if (!isManagedObjectSource(resourceType)) {
		throw error(400, {
			message: 'Only Kustomizations and HelmReleases manage objects',
			code: 'INVALID_INPUT'
		});
	}

	try {
		const result = await getManagedObjects({ clusterId, resourceType, namespace, name });
		return json(result, { headers: { 'Cache-Control': 'no-store' } });
	} catch (err: unknown) {
		handleApiError(err, `Failed to list managed objects for ${name}`);
	}
};
