import { getClusterHeader } from '#lib/clusters/identity.js';
import { MAX_BATCH_SIZE } from '#lib/config/limits.js';
import type { FluxResource } from '#lib/types/flux.js';
import { logger } from '#lib/utils/logger.js';

export type BatchAction = 'suspend' | 'resume' | 'reconcile' | 'delete';

export interface BatchResourceItem {
	type: string;
	namespace: string;
	name: string;
}

export interface BatchOperationResult {
	resource: BatchResourceItem;
	success: boolean;
	message: string;
}

export interface BatchOperationResponse {
	results: BatchOperationResult[];
	summary: {
		total: number;
		successful: number;
		failed: number;
	};
	/** Why the server refused a whole request, if it refused one. */
	refusal?: string;
}

export interface FailedBatchResource {
	resource: BatchResourceItem;
	message: string;
	originalResource: FluxResource;
}

function getBatchKey(resource: BatchResourceItem): string {
	return `${resource.type}:${resource.namespace}:${resource.name}`;
}

export function toBatchResourceItem(resource: FluxResource): BatchResourceItem {
	return {
		type: resource.kind || '',
		namespace: resource.metadata.namespace || '',
		name: resource.metadata.name || ''
	};
}

export interface BatchRunOptions {
	/** The cluster the resources were loaded from. The server refuses to act on another one. */
	clusterId: string;
	csrfToken: string;
	/** Called after every request with the number of resources sent so far. */
	onProgress?: (processed: number) => void;
	fetcher?: typeof fetch;
}

async function sendBatchRequest(
	action: BatchAction,
	resources: BatchResourceItem[],
	{ clusterId, csrfToken, fetcher = fetch }: BatchRunOptions
): Promise<BatchOperationResult[]> {
	const response = await fetcher(`/api/v1/flux/batch/${action}`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			'X-CSRF-Token': csrfToken,
			...getClusterHeader(clusterId)
		},
		body: JSON.stringify({ resources })
	});

	const body = (await response.json().catch(() => null)) as {
		message?: unknown;
		results?: BatchOperationResult[];
	} | null;
	if (response.ok && Array.isArray(body?.results)) return body.results;
	throw new Error(
		typeof body?.message === 'string'
			? body.message
			: `The server answered with status ${response.status}`
	);
}

/**
 * Run an action on any number of resources: one request at a time, each with as many as the server
 * takes. The resources of a refused request count as failed, so that they can be retried without
 * losing the results of the other requests.
 */
export async function runBatchOperation(
	action: BatchAction,
	selectedResources: FluxResource[],
	options: BatchRunOptions
): Promise<BatchOperationResponse> {
	const results: BatchOperationResult[] = [];
	let refusal: string | undefined;

	for (let start = 0; start < selectedResources.length; start += MAX_BATCH_SIZE) {
		const resources = selectedResources
			.slice(start, start + MAX_BATCH_SIZE)
			.map((resource) => toBatchResourceItem(resource));
		try {
			results.push(...(await sendBatchRequest(action, resources, options)));
		} catch (err) {
			const message = err instanceof Error ? err.message : 'Unknown error';
			refusal ??= message;
			results.push(...resources.map((resource) => ({ resource, success: false, message })));
		}
		options.onProgress?.(start + resources.length);
	}

	const successful = results.filter((result) => result.success).length;
	return {
		results,
		summary: { total: results.length, successful, failed: results.length - successful },
		refusal
	};
}

export function partitionBatchOperationResult(
	selectedResources: FluxResource[],
	response: BatchOperationResponse
) {
	const resourceMap = new Map(
		selectedResources.map((resource) => {
			const resourceItem = toBatchResourceItem(resource);
			return [getBatchKey(resourceItem), resource] as const;
		})
	);

	const failedResources = response.results
		.filter((result) => !result.success)
		.flatMap((result) => {
			const batchKey = getBatchKey(result.resource);
			const originalResource = resourceMap.get(batchKey);
			if (!originalResource) {
				logger.warn(
					{
						batchKey,
						resource: result.resource
					},
					'Failed to map batch failure result back to original resource'
				);
				return [];
			}

			return [
				{
					resource: result.resource,
					message: result.message,
					originalResource
				}
			];
		});
	const allSucceeded =
		response.results.length > 0 && response.results.every((result) => result.success);
	const allFailed =
		response.results.length > 0 && response.results.every((result) => !result.success);

	return {
		failedResources,
		nextSelectedResources: failedResources.map((failure) => failure.originalResource),
		allSucceeded,
		allFailed
	};
}

export function buildRetryPayload(failedResources: FailedBatchResource[]): BatchResourceItem[] {
	return failedResources.map((failure) => failure.resource);
}
