<script lang="ts">
	import { invalidate } from '$app/navigation';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import ConfirmDialog from '#lib/components/flux/ConfirmDialog.svelte';
	import EditResourceModal from '#lib/components/flux/EditResourceModal.svelte';
	import DeleteResourceModal from '#lib/components/flux/DeleteResourceModal.svelte';
	import type { ReconcileOptions, ResourceAction } from './action-feedback';
	import type { FluxResource } from '#lib/types/flux.js';
	import { clusterStore } from '#lib/stores/cluster.svelte.js';
	import { resourceCache } from '#lib/stores/resourceCache.svelte.js';
	import { sanitizeResource } from '#lib/utils/kubernetes.js';
	import { getSourceReference } from '#lib/utils/resource-references.js';
	import { logger } from '#lib/utils/logger.js';
	import { dumpManifest } from '#lib/utils/manifest-yaml.js';
	import { getCsrfToken } from '#lib/utils/csrf.js';
	import { executeOptimisticResourceAction } from './resource-action';
	import ResourceActionControls from './ResourceActionControls.svelte';

	let {
		resource,
		clusterId,
		type,
		namespace,
		name
	}: {
		resource: FluxResource;
		/** The cluster that the resource was loaded from. */
		clusterId: string;
		type: string;
		namespace: string;
		name: string;
	} = $props();

	let isLoading = $state(false);
	let retryTimeout = $state<ReturnType<typeof setTimeout> | null>(null);
	let showSuspendDialog = $state(false);
	let showForceDialog = $state(false);
	let showEditModal = $state(false);
	let showDeleteModal = $state(false);

	// Serialize resource to YAML for editing
	const resourceYaml = $derived.by(() => {
		try {
			return dumpManifest(sanitizeResource(resource));
		} catch (err) {
			logger.error(err, 'Failed to serialize resource:');
			return '';
		}
	});

	const userRole = $derived(page.data.user?.role || 'viewer');
	const canWrite = $derived(userRole === 'admin' || userRole === 'editor');
	const isSuspended = $derived(resource.spec?.suspend === true);
	const source = $derived(getSourceReference(resource));

	// The property notifies at every load of the page, this only when the cluster is another one.
	const shownClusterId = $derived(clusterId);

	// What was opened for one cluster must not act on the resource with this name in another. The
	// editor is not here: it remembers its cluster, so that its text can stay.
	$effect(() => {
		void shownClusterId;
		showSuspendDialog = false;
		showForceDialog = false;
		showDeleteModal = false;
	});

	$effect(() => {
		return () => {
			if (retryTimeout) {
				clearTimeout(retryTimeout);
				retryTimeout = null;
			}
		};
	});

	async function handleAction(action: ResourceAction, options?: ReconcileOptions) {
		if (!canWrite) return;

		isLoading = true;

		const { feedback: actionFeedback } = await executeOptimisticResourceAction({
			request: { clusterId, type, namespace, name, action, csrfToken: getCsrfToken(), options },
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
			setResource: (nextResource) =>
				resourceCache.setResource(type, namespace, name, nextResource, clusterId),
			dropResource: () => resourceCache.invalidateResource(type, namespace, name, clusterId)
		});

		if (actionFeedback.tone && actionFeedback.message) {
			toast[actionFeedback.tone](actionFeedback.message);
		}

		isLoading = false;
	}

	function openEditor() {
		// The button behind the editor still takes keys.
		if (showEditModal) return;

		if (clusterStore.isSwitching) {
			toast.info('Still loading the selected cluster. Try again in a moment.');
		} else if (clusterId === clusterStore.current) {
			showEditModal = true;
		} else {
			// The last check got no answer. Only a new one can make the page and the header agree.
			void clusterStore.follow();
		}
	}
</script>

<ResourceActionControls
	{canWrite}
	{isLoading}
	{isSuspended}
	{source}
	isHelmRelease={resource.kind === 'HelmRelease'}
	onAction={handleAction}
	onForce={() => (showForceDialog = true)}
	onEdit={openEditor}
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
	{clusterId}
	resourceType={type}
	{namespace}
	{name}
	initialYaml={resourceYaml}
	onClose={() => (showEditModal = false)}
	onSuccess={() => invalidate(`flux:resource:${type}:${namespace}:${name}`)}
/>

<DeleteResourceModal
	bind:open={showDeleteModal}
	{clusterId}
	resourceType={type}
	{namespace}
	{name}
	onClose={() => (showDeleteModal = false)}
/>
