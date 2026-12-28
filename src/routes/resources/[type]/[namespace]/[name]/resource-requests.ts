import type { ManagedObjectsResponse } from '#lib/types/managed-objects.js';
import type { UsedByResponse } from '#lib/utils/resource-references.js';
import type { K8sEvent, ReconciliationEntry } from '#lib/types/resource.js';
import { fetchFromCluster } from '#lib/utils/cluster-fetch.js';

export interface ResourceEventsResponse {
	events: K8sEvent[];
}

export interface ResourceLogsResponse {
	logs: string;
}

export interface ResourceHistoryResponse {
	timeline: ReconciliationEntry[];
}

export interface ResourceRollbackRequest {
	historyId: string;
	revision: string | null;
}

export interface ResourceRequestError {
	message: string;
}

export type ResourceLoadResult<T> =
	| { response: T }
	| { error: ResourceRequestError }
	| { aborted: true };

async function readErrorMessage(response: Response, fallback: string): Promise<string> {
	const contentType = response.headers.get('content-type') ?? '';
	if (contentType.includes('application/json')) {
		const body = await response.json().catch(() => null);
		if (body && typeof body === 'object' && 'message' in body && typeof body.message === 'string') {
			return body.message;
		}
	} else if (contentType.includes('text/plain')) {
		const body = await response.text().catch(() => '');
		if (body) return body;
	}

	return fallback;
}

function isAbortError(error: unknown): boolean {
	return error instanceof Error && error.name === 'AbortError';
}

/** Load resource events and keep aborts separate from user-visible failures. */
export async function loadResourceEvents(
	url: string,
	signal: AbortSignal,
	fetcher: typeof fetch = fetch
): Promise<ResourceLoadResult<ResourceEventsResponse>> {
	try {
		const response = await fetcher(url, { signal });
		if (!response.ok) {
			const fallback = `Failed to fetch events: ${response.statusText}`;
			return { error: { message: await readErrorMessage(response, fallback) } };
		}

		const body = (await response.json()) as { events?: K8sEvent[] };
		return { response: { events: body.events || [] } };
	} catch (error) {
		if (isAbortError(error)) return { aborted: true };
		return { error: { message: error instanceof Error ? error.message : 'Failed to load events' } };
	}
}

/** Load controller logs and keep aborts separate from user-visible failures. */
export async function loadResourceLogs(
	url: string,
	signal: AbortSignal,
	fetcher: typeof fetch = fetch
): Promise<ResourceLoadResult<ResourceLogsResponse>> {
	try {
		const response = await fetcher(url, { signal });
		if (!response.ok) {
			return {
				error: {
					message: await readErrorMessage(response, `Failed to fetch logs: ${response.statusText}`)
				}
			};
		}

		const body = (await response.json()) as { logs?: unknown };
		return { response: { logs: typeof body.logs === 'string' ? body.logs : '' } };
	} catch (error) {
		if (isAbortError(error)) return { aborted: true };
		return { error: { message: error instanceof Error ? error.message : 'Failed to load logs' } };
	}
}

/** Load reconciliation history and keep aborts separate from user-visible failures. */
export async function loadResourceHistory(
	url: string,
	signal: AbortSignal,
	fetcher: typeof fetch = fetch
): Promise<ResourceLoadResult<ResourceHistoryResponse>> {
	try {
		const response = await fetcher(url, { signal });
		if (!response.ok) {
			const fallback = `Failed to fetch history: ${response.statusText}`;
			return { error: { message: await readErrorMessage(response, fallback) } };
		}

		const body = (await response.json()) as { timeline?: ReconciliationEntry[] };
		return { response: { timeline: body.timeline || [] } };
	} catch (error) {
		if (isAbortError(error)) return { aborted: true };
		return {
			error: { message: error instanceof Error ? error.message : 'Failed to load history' }
		};
	}
}

export function emptyManagedObjects(): ManagedObjectsResponse {
	return {
		resource: { kind: '', namespace: '', name: '' },
		inventoryAvailable: true,
		totalCount: 0,
		truncated: false,
		items: [],
		timestamp: 0
	};
}

/** Load the objects a Kustomization or HelmRelease manages. */
export async function loadManagedObjects(
	url: string,
	signal: AbortSignal,
	fetcher: typeof fetch = fetch
): Promise<ResourceLoadResult<ManagedObjectsResponse>> {
	try {
		const response = await fetcher(url, { signal });
		if (!response.ok) {
			return {
				error: {
					message: await readErrorMessage(
						response,
						`Failed to fetch managed objects: ${response.statusText}`
					)
				}
			};
		}

		const body = (await response.json()) as Partial<ManagedObjectsResponse> | null;
		if (typeof body !== 'object' || body === null || Array.isArray(body)) {
			return { error: { message: 'Failed to fetch managed objects: unexpected response' } };
		}
		return {
			response: {
				...emptyManagedObjects(),
				...body,
				items: Array.isArray(body.items) ? body.items : []
			}
		};
	} catch (error) {
		if (isAbortError(error)) return { aborted: true };
		return {
			error: {
				message: error instanceof Error ? error.message : 'Failed to load managed objects'
			}
		};
	}
}

export function emptyUsedBy(): UsedByResponse {
	return { items: [], total: 0, incomplete: false };
}

/** Load the Flux resources that point at this one. */
export async function loadUsedBy(
	url: string,
	signal: AbortSignal,
	fetcher: typeof fetch = fetch
): Promise<ResourceLoadResult<UsedByResponse>> {
	const fallback = 'Failed to find what uses this resource';
	try {
		const response = await fetcher(url, { signal });
		if (!response.ok) return { error: { message: await readErrorMessage(response, fallback) } };
		return { response: { ...emptyUsedBy(), ...((await response.json()) as UsedByResponse) } };
	} catch (error) {
		if (isAbortError(error)) return { aborted: true };
		return { error: { message: error instanceof Error ? error.message : fallback } };
	}
}

/** Start a rollback and normalize endpoint failures for the resource detail page. */
export async function requestResourceRollback(
	clusterId: string,
	url: string,
	request: ResourceRollbackRequest,
	csrfToken: string,
	fetcher?: typeof fetch
): Promise<void> {
	const response = await fetchFromCluster(
		clusterId,
		url,
		{
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
			// The API refuses null, and Alerts, Providers and others have no revision.
			body: JSON.stringify({ ...request, revision: request.revision ?? undefined })
		},
		fetcher
	);

	if (!response.ok) {
		throw new Error(await readErrorMessage(response, 'Rollback failed'));
	}
}
