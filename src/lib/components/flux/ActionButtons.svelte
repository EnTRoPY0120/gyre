<script lang="ts">
	import { invalidate } from '$app/navigation';
	import { page } from '$app/state';
	import ConfirmDialog from '#lib/components/flux/ConfirmDialog.svelte';
	import EditResourceModal from '#lib/components/flux/EditResourceModal.svelte';
	import DeleteResourceModal from '#lib/components/flux/DeleteResourceModal.svelte';
	import {
		type ActionFeedbackTone,
		type ReconcileOptions,
		type ResourceAction
	} from './action-feedback';
	import type { FluxResource } from '#lib/types/flux.js';
	import { resourceCache } from '#lib/stores/resourceCache.svelte.js';
	import { sanitizeResource } from '#lib/utils/kubernetes.js';
	import { getSourceReference } from '#lib/utils/resource-references.js';
	import { logger } from '#lib/utils/logger.js';
	import * as yaml from 'js-yaml';
	import { getCsrfToken } from '#lib/utils/csrf.js';
	import { executeOptimisticResourceAction } from './resource-action';
	import ResourceActionControls from './ResourceActionControls.svelte';

	let {
		resource,
		type,
		namespace,
		name
	}: {
		resource: FluxResource;
		type: string;
		namespace: string;
		name: string;
	} = $props();

	let isLoading = $state(false);
	let feedback = $state<{ tone: ActionFeedbackTone; message: string } | null>(null);
	let feedbackTimeout = $state<ReturnType<typeof setTimeout> | null>(null);
	let retryTimeout = $state<ReturnType<typeof setTimeout> | null>(null);
	let showSuspendDialog = $state(false);
	let showForceDialog = $state(false);
	let showEditModal = $state(false);
	let showDeleteModal = $state(false);

	// Serialize resource to YAML for editing
	const resourceYaml = $derived.by(() => {
		try {
			const sanitized = sanitizeResource(resource);
			return yaml.dump(sanitized, { noRefs: true, lineWidth: -1 });
		} catch (err) {
			logger.error(err, 'Failed to serialize resource:');
			return '';
		}
	});

	const userRole = $derived(page.data.user?.role || 'viewer');
	const canWrite = $derived(userRole === 'admin' || userRole === 'editor');
	const isSuspended = $derived(resource.spec?.suspend === true);
	const source = $derived(getSourceReference(resource));

	$effect(() => {
		return () => {
			if (feedbackTimeout) {
				clearTimeout(feedbackTimeout);
				feedbackTimeout = null;
			}
			if (retryTimeout) {
				clearTimeout(retryTimeout);
				retryTimeout = null;
			}
		};
	});

	function showTimedFeedback(tone: ActionFeedbackTone, message: string) {
		const nextFeedback = { tone, message };
		feedback = nextFeedback;

		if (feedbackTimeout) {
			clearTimeout(feedbackTimeout);
		}

		feedbackTimeout = setTimeout(() => {
			if (feedback === nextFeedback) {
				feedback = null;
			}
			feedbackTimeout = null;
		}, 5000);
	}

	async function handleAction(action: ResourceAction, options?: ReconcileOptions) {
		if (!canWrite) return;

		isLoading = true;
		feedback = null;

		const { feedback: actionFeedback } = await executeOptimisticResourceAction({
			request: { type, namespace, name, action, csrfToken: getCsrfToken(), options },
			resource,
			cacheKey: `flux:resource:${type}:${namespace}:${name}`,
			invalidateResource: (key) => invalidate(key),
			scheduleRetry: (retry) => {
				if (retryTimeout) clearTimeout(retryTimeout);
				retryTimeout = setTimeout(() => {
					retry().finally(() => {
						retryTimeout = null;
					});
				}, 1500);
			},
			setResource: (nextResource) => resourceCache.setResource(type, namespace, name, nextResource)
		});

		if (actionFeedback.tone && actionFeedback.message) {
			showTimedFeedback(actionFeedback.tone, actionFeedback.message);
		}

		isLoading = false;
	}
</script>

<ResourceActionControls
	{canWrite}
	{isLoading}
	{isSuspended}
	{feedback}
	{source}
	isHelmRelease={resource.kind === 'HelmRelease'}
	onAction={handleAction}
	onForce={() => (showForceDialog = true)}
	onEdit={() => (showEditModal = true)}
	onSuspend={() => (showSuspendDialog = true)}
	onDelete={() => (showDeleteModal = true)}
/>

<ConfirmDialog
	bind:open={showSuspendDialog}
	title="Suspend Resource?"
	description="Suspended resources will stop reconciling changes from the source. You can resume them later."
	confirmLabel="Suspend"
	variant="destructive"
	onConfirm={() => handleAction('suspend')}
/>

<ConfirmDialog
	bind:open={showForceDialog}
	title="Force a Helm upgrade?"
	description="Flux runs a Helm upgrade now, even if nothing changed and even if it gave up after failed attempts. Hooks run again."
	confirmLabel="Force upgrade"
	onConfirm={() => handleAction('reconcile', { force: true })}
/>

<EditResourceModal
	bind:open={showEditModal}
	resourceType={type}
	{namespace}
	{name}
	initialYaml={resourceYaml}
	onClose={() => (showEditModal = false)}
	onSuccess={() => invalidate(`flux:resource:${type}:${namespace}:${name}`)}
/>

<DeleteResourceModal
	bind:open={showDeleteModal}
	resourceType={type}
	{namespace}
	{name}
	onClose={() => (showDeleteModal = false)}
/>
