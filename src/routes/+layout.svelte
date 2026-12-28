<script lang="ts">
	import './layout.css';
	import { IN_CLUSTER_ID, normalizeClusterId, type ClusterOption } from '#lib/clusters/identity.js';
	import AppSidebar from '#lib/components/layout/AppSidebar.svelte';
	import AppHeader from '#lib/components/layout/AppHeader.svelte';
	import CommandPalette from '#lib/components/CommandPalette.svelte';
	import { eventsStore } from '#lib/stores/events.svelte.js';
	import { clusterStore } from '#lib/stores/cluster.svelte.js';
	import { preferences } from '#lib/stores/preferences.svelte.js';
	import { hasEventConnectionChanged } from '#lib/stores/layout-sync.js';
	import { syncLayoutStores } from '#lib/stores/layout-store-sync.js';
	import { invalidate } from '$app/navigation';
	import { page } from '$app/state';
	import { Toaster } from 'svelte-sonner';
	import { onDestroy, untrack } from 'svelte';

	interface Props {
		children: import('svelte').Snippet;
		data: {
			health: {
				connected: boolean;
				currentClusterId: string;
				currentClusterName: string;
				availableClusters: ClusterOption[];
				error?: string;
			};
			staleClusterSelection?: string | null;
			fluxVersion: string;
			gyreVersion: string;
			user: {
				id: string;
				username: string;
				role: string;
				email?: string | null;
				preferences?: import('#lib/types/user.js').UserPreferences | null;
			} | null;
		};
	}

	let { children, data }: Props = $props();

	let confirmingFallbackCluster = $state(false);
	let fallbackClusterError = $state<string | null>(null);

	// Picking a cluster replaces the stale selection, which lifts the write block.
	async function useFallbackCluster() {
		confirmingFallbackCluster = true;
		fallbackClusterError = null;
		try {
			await clusterStore.setCluster(data.health.currentClusterId);
		} catch (error) {
			fallbackClusterError =
				error instanceof Error ? error.message : 'Failed to switch cluster. Try again.';
		} finally {
			confirmingFallbackCluster = false;
		}
	}

	// Check if current route is an auth page (login or change password)
	let isAuthPage = $derived(
		page.url.pathname.startsWith('/login') || page.url.pathname.startsWith('/change-password')
	);

	// Sync cluster store and preferences with layout data
	$effect(() => {
		syncLayoutStores(data, {
			setAvailable: (clusters) => clusterStore.setAvailable(clusters),
			setCurrent: (clusterId) => clusterStore.setCurrent(clusterId),
			setError: (message) => clusterStore.setError(message),
			setNotifications: (notificationPreferences) =>
				preferences.setNotifications(notificationPreferences),
			setStorageScope: (scope) => eventsStore.setStorageScope(scope)
		});
	});

	// After another tab selected a cluster, the next page comes from that one, but this layout does not.
	$effect(() => {
		const pageClusterId = page.data.clusterId;
		if (pageClusterId && pageClusterId !== normalizeClusterId(data.health.currentClusterId)) {
			untrack(() => void clusterStore.follow());
		}
	});

	// Connect to SSE on authenticated app pages when the cluster is connected
	let prevConnected = false;
	let prevClusterId = IN_CLUSTER_ID;
	$effect(() => {
		const isConnected = data.health.connected && Boolean(data.user) && !isAuthPage;
		const clusterId = data.health.currentClusterId || IN_CLUSTER_ID;
		if (hasEventConnectionChanged(isConnected, clusterId, prevConnected, prevClusterId)) {
			eventsStore.disconnect();
			if (isConnected) {
				eventsStore.connect();
			}
			prevConnected = isConnected;
			prevClusterId = clusterId;
		}
	});

	const disconnectedCluster = $derived(
		data.user && !isAuthPage && !data.health.connected ? data.health.currentClusterId : null
	);

	// The page did not wait for a slow cluster, and an unreachable one can come back. Only the layout
	// loads again: a form on the page keeps what the user typed.
	$effect(() => {
		if (!disconnectedCluster) return;
		let isCurrent = true;
		let timer: ReturnType<typeof setTimeout>;
		async function check() {
			const response = await fetch('/api/v1/flux/health', { cache: 'no-store' }).catch(() => null);
			if (isCurrent && response?.ok) await invalidate('gyre:layout');
			if (isCurrent) checkLater();
		}
		function checkLater() {
			timer = setTimeout(() => (document.hidden ? checkLater() : check()), 30_000);
		}
		void check();
		return () => {
			isCurrent = false;
			clearTimeout(timer);
		};
	});

	onDestroy(() => {
		eventsStore.disconnect();
	});
</script>

<svelte:head>
	<link rel="icon" href="/favicon.svg?v=3" type="image/svg+xml" />
	<link rel="manifest" href="/manifest.json" />
	<title>Gyre - FluxCD WebUI</title>
	<meta
		name="description"
		content="A modern web interface for managing FluxCD resources in your Kubernetes cluster"
	/>
</svelte:head>

<Toaster position="top-right" richColors closeButton />

{#if isAuthPage}
	<!-- Auth page: no sidebar/header -->
	{@render children()}
{:else}
	<!-- Normal app layout with sidebar and header -->
	<div class="flex h-screen bg-background text-foreground transition-colors duration-200">
		<!-- Sidebar -->
		<AppSidebar />

		<!-- Main Content Area -->
		<div class="flex flex-1 flex-col overflow-hidden">
			<!-- Header -->
			<AppHeader health={data.health} fluxVersion={data.fluxVersion} user={data.user} />

			{#if !data.health.connected}
				<div
					role="alert"
					aria-live="assertive"
					aria-atomic="true"
					class="flex items-center justify-center gap-3 bg-destructive/10 px-6 py-2.5 text-[10px] font-bold tracking-wider text-destructive uppercase ring-1 ring-destructive/20"
				>
					<div class="h-1.5 w-1.5 animate-pulse rounded-full bg-destructive shadow-[0_0_8px_rgba(239,68,68,0.4)]"></div>
					Kubernetes Cluster Unavailable
					<span class="opacity-40">&bull;</span>
					Degraded Mode
					<span class="opacity-40">&bull;</span>
					{data.health.error || 'Connection Failed'}
				</div>
			{/if}

			{#if data.staleClusterSelection}
				<div
					role="alert"
					aria-live="polite"
					class="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-amber-500/10 px-6 py-2.5 text-xs text-amber-600 ring-1 ring-amber-500/20 dark:text-amber-400"
				>
					<span>
						The selected cluster <strong class="font-semibold">{data.staleClusterSelection}</strong>
						is no longer available. Showing <strong class="font-semibold"
							>{data.health.currentClusterName}</strong
						>; changes are blocked until you choose a cluster.
					</span>
					<button
						type="button"
						class="rounded-md px-2 py-0.5 font-semibold underline underline-offset-2 hover:bg-amber-500/10 disabled:opacity-50"
						disabled={confirmingFallbackCluster}
						onclick={useFallbackCluster}
					>
						Use {data.health.currentClusterName}
					</button>
					{#if fallbackClusterError}
						<span class="basis-full text-center font-semibold text-destructive"
							>{fallbackClusterError}</span
						>
					{/if}
				</div>
			{/if}

			<!-- Scrollable Content -->
			<main class="relative flex-1 overflow-y-auto p-4 md:p-6">
				<!-- Dot-grid ambient texture -->
				<div
					class="pointer-events-none fixed inset-0 z-0"
					aria-hidden="true"
					style="background-image: radial-gradient(circle, rgba(255,255,255,0.04) 1px, transparent 1px); background-size: 28px 28px; mask-image: radial-gradient(ellipse 80% 80% at 50% 20%, black 30%, transparent 100%);"
				></div>
				{@render children()}
			</main>
		</div>
	</div>

	<!-- Global Command Palette -->
	<CommandPalette />
{/if}
