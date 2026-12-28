import { invalidateAll } from '$app/navigation';
import { navigating, page } from '$app/state';
import { toast } from 'svelte-sonner';
import { IN_CLUSTER_ID, normalizeClusterId, type ClusterOption } from '#lib/clusters/identity.js';
import { requestClusterSwitch, requestSelectedCluster } from './cluster-requests';

/**
 * Cluster Store using Svelte 5's $state
 */
class ClusterStore {
	current = $state<string>(IN_CLUSTER_ID);
	available = $state<ClusterOption[]>([]);
	loaded = $state<boolean>(false);
	error = $state<string | null>(null);
	/** True while an editor is open. Its text would be lost if the page loaded another cluster. */
	isHeld = false;
	/** True until the page shows the cluster that was selected, in this tab or in another one. */
	isSwitching = false;

	private applySwitchResponse(payload: Awaited<ReturnType<typeof requestClusterSwitch>>): void {
		this.current = normalizeClusterId(payload.currentClusterId ?? payload.currentCluster?.id);
		if (payload.selectableClusters) {
			this.setAvailable(payload.selectableClusters);
		}
	}

	async setCluster(id: string) {
		const previousId = this.current;
		const requestedId = normalizeClusterId(id);
		this.current = requestedId;
		this.error = null;
		this.isSwitching = true;

		try {
			const payload = await requestClusterSwitch(requestedId);
			this.applySwitchResponse(payload);
			await this.reload();
		} catch (error) {
			this.current = previousId;
			this.error = error instanceof Error ? error.message : 'Failed to switch cluster';
			throw error;
		} finally {
			this.isSwitching = false;
		}
	}

	/**
	 * Every load on the page read the old cluster: rerun them all, not just the layout, so the page
	 * stops showing (and acting on) the previous cluster's data.
	 */
	private async reload() {
		// SvelteKit drops this reload when a navigation that is already running ends.
		while (navigating.complete) await navigating.complete.catch(() => {});
		await invalidateAll();
	}

	/**
	 * Another tab can have selected a cluster. Ask the server, and load everything again if this tab
	 * shows another one. Call it whenever something hints at that: it does nothing if all is well.
	 */
	async follow() {
		// One at a time, or every event would make a slow cluster start again.
		if (this.isHeld || this.isSwitching) return;
		this.isSwitching = true;

		try {
			const answer = await requestSelectedCluster();
			// Then a reload would fail too, and an error page would take the place of a filled-in form.
			if (!answer) return;

			const selectedId = normalizeClusterId(answer.currentClusterId);
			const isHeaderBehind = selectedId !== this.current;
			if (!isHeaderBehind && (page.data.clusterId ?? selectedId) === selectedId) return;

			await this.reload();
			if (!isHeaderBehind) return;
			toast.info(`Switched to ${answer.currentCluster?.name ?? selectedId}`, {
				description: 'The selected cluster was changed outside this tab.'
			});
		} finally {
			this.isSwitching = false;
		}
	}

	/** Keep the page as it is until the returned function is called. */
	hold(): () => void {
		this.isHeld = true;
		return () => {
			this.isHeld = false;
			void this.follow();
		};
	}

	getName(id: string): string {
		return this.available.find((cluster) => normalizeClusterId(cluster.id) === id)?.name ?? id;
	}

	setCurrent(id: string) {
		this.current = normalizeClusterId(id);
	}

	setAvailable(clusters: ClusterOption[]) {
		this.available = clusters;
		this.loaded = true;
	}

	setError(message: string | null) {
		this.error = message;
	}
}

export const clusterStore = new ClusterStore();
