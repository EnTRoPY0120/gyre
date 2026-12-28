import type { K8sResource } from '#lib/types/kubernetes.js';
import { fetchFromCluster } from '#lib/utils/cluster-fetch.js';
import { loadManifest } from '#lib/utils/manifest-yaml.js';

export interface UpdateResourceOptions {
	/** The cluster that the YAML was loaded from. */
	clusterId: string;
	resourceType: string;
	namespace: string;
	name: string;
	yamlContent: string;
	csrfToken: string;
	fetcher?: typeof fetch;
}

interface SaveResourceEditOptions extends UpdateResourceOptions {
	validationErrors: ReadonlyArray<{ severity: number }>;
	afterSave: () => void | Promise<void>;
	updater?: (options: UpdateResourceOptions) => Promise<void>;
}

/** Validate the editable resource contract before sending it to the API. */
export function validateResourceYaml(
	yamlContent: string,
	name: string,
	namespace: string
): string | null {
	try {
		const parsed = loadManifest(yamlContent);
		if (!parsed || typeof parsed !== 'object') {
			return 'Invalid YAML: must be a valid Kubernetes resource object';
		}

		const resource = parsed as K8sResource;
		if (!resource.apiVersion || !resource.kind || !resource.metadata) {
			return 'Invalid resource: missing required fields (apiVersion, kind, metadata)';
		}
		if (resource.metadata.name !== name) {
			return `Resource name mismatch: expected "${name}", got "${resource.metadata.name}"`;
		}
		if (resource.metadata.namespace && resource.metadata.namespace !== namespace) {
			return `Namespace mismatch: expected "${namespace}", got "${resource.metadata.namespace}"`;
		}
	} catch (error) {
		return error instanceof Error ? error.message : 'Invalid YAML syntax';
	}

	return null;
}

/** Extract the stable error text returned by the Flux update endpoint. */
export async function getResourceUpdateError(response: Response): Promise<string> {
	let errorMessage = `Failed to update resource: ${response.statusText}`;
	const body = await response.text().catch(() => '');
	if (!body) return errorMessage;

	try {
		const data = JSON.parse(body) as { error?: string; message?: string } | null;
		if (data && typeof data === 'object') {
			return data.message || data.error || errorMessage;
		}
	} catch {
		// Non-JSON response bodies are valid fallback error messages.
	}

	return body;
}

/** Persist an edited Flux resource through the resource update endpoint. */
export async function updateResource({
	clusterId,
	resourceType,
	namespace,
	name,
	yamlContent,
	csrfToken,
	fetcher
}: UpdateResourceOptions): Promise<void> {
	const response = await fetchFromCluster(
		clusterId,
		`/api/v1/flux/${encodeURIComponent(resourceType)}/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`,
		{
			method: 'PUT',
			headers: {
				'Content-Type': 'application/json',
				'X-CSRF-Token': csrfToken
			},
			body: JSON.stringify({ yaml: yamlContent })
		},
		fetcher
	);

	if (!response.ok) {
		throw new Error(await getResourceUpdateError(response));
	}
}

/** Validate and persist an edit, then run the modal's successful-save lifecycle. */
export async function saveResourceEdit({
	validationErrors,
	afterSave,
	updater = updateResource,
	...request
}: SaveResourceEditOptions): Promise<string | null> {
	const resourceError = validateResourceYaml(request.yamlContent, request.name, request.namespace);
	if (resourceError) return resourceError;
	if (validationErrors.some((marker) => marker.severity === 8)) {
		return 'Please fix YAML syntax errors before saving';
	}

	await updater(request);
	await afterSave();
	return null;
}

/** The editor's text and the resource YAML it was started from. */
export interface EditDraft {
	/** The resource YAML the user started editing from. */
	baseline: string;
	/** What is in the editor now. */
	content: string;
	/** The resource changed in the cluster while the user had unsaved edits. */
	sourceChanged: boolean;
}

/** A fresh draft of the resource YAML, as when the editor opens. */
export function startEditDraft(yamlContent: string): EditDraft {
	return { baseline: yamlContent, content: yamlContent, sourceChanged: false };
}

/**
 * Apply a refreshed resource YAML to an open draft. An untouched draft follows the
 * resource; a draft with edits keeps them and is flagged instead of overwritten.
 */
export function syncEditDraft(draft: EditDraft, nextYaml: string): EditDraft {
	if (nextYaml === draft.baseline) return draft;
	if (draft.content === draft.baseline) return startEditDraft(nextYaml);
	return draft.sourceChanged ? draft : { ...draft, sourceChanged: true };
}
