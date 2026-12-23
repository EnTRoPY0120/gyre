<script lang="ts">
import { page } from '$app/state';
import { IN_CLUSTER_ID, type ClusterOption } from '#lib/clusters/identity.js';
import ThemeToggle from './ThemeToggle.svelte';
	import NotificationBell from './NotificationBell.svelte';
	import ClusterSwitcher from './ClusterSwitcher.svelte';
	import UserMenu from './UserMenu.svelte';
	import { ChevronRight, Menu, Search } from '@lucide/svelte';
	import { sidebarOpen } from '#lib/stores/sidebar.js';
import { commandPaletteOpen } from '#lib/stores/commandPalette.js';
import { cn } from '#lib/utils.js';
import { buildBreadcrumbs } from './breadcrumbs';

	interface Props {
		health?: {
			connected: boolean;
			currentClusterId: string;
			currentClusterName: string;
			availableClusters?: ClusterOption[];
		};
		fluxVersion?: string;
		user?: {
			username: string;
			role: string;
			email?: string | null;
			isLocal?: boolean;
		} | null;
	}

	let {
		health = { connected: false, currentClusterId: IN_CLUSTER_ID, currentClusterName: 'In-cluster' },
		fluxVersion = 'v2.x.x',
		user = null
	}: Props = $props();

	// Build breadcrumbs from current path
	const breadcrumbs = $derived(buildBreadcrumbs(page.url.pathname));

	/** Parent links give way first, outermost before innermost, so the current page stays readable. */
	function getParentVisibility(index: number): string {
		if (breadcrumbs.length <= 2) return 'md:flex';
		return index === 0 ? '2xl:flex' : 'xl:flex';
	}
</script>

<header
	class="sticky top-0 z-40 flex h-16 items-center justify-between gap-3 border-b border-border/60 bg-background/80 px-3 backdrop-blur-xl transition-all duration-300 sm:px-6 supports-[backdrop-filter]:bg-background/60"
>
	<div class="flex min-w-0 flex-1 items-center gap-4">
		<!-- Mobile Hamburger Menu -->
		<button
			type="button"
			class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground transition-all hover:bg-accent hover:text-foreground active:scale-95 lg:hidden"
			onclick={() => sidebarOpen.toggle()}
			aria-label="Toggle Menu"
		>
			<Menu class="size-5" />
		</button>

		<!-- Breadcrumb Navigation. Phones have no room for it, and each page repeats its title. -->
		<nav class="hidden min-w-0 items-center sm:flex" aria-label="Breadcrumb">
			<ol class="flex min-w-0 items-center space-x-1 overflow-hidden p-1 sm:space-x-2">
				{#each breadcrumbs as crumb, i (crumb.href)}
					{#if i === breadcrumbs.length - 1}
						<li class="min-w-0">
							<span
								class="animate-in fade-in slide-in-from-left-2 block truncate rounded-md bg-secondary/50 px-2 py-1 text-[10px] font-bold text-foreground shadow-sm ring-1 ring-border duration-300 sm:text-xs"
								aria-current="page"
							>
								{crumb.label}
							</span>
						</li>
					{:else}
						<li class={cn('hidden shrink-0 items-center gap-2', getParentVisibility(i))}>
							<!-- eslint-disable-next-line -->
							<a
								href={crumb.href}
								class="text-[10px] font-semibold tracking-wide text-muted-foreground uppercase transition-all hover:text-primary hover:underline hover:underline-offset-4 sm:text-xs"
							>
								{crumb.label}
							</a>
							<ChevronRight class="size-3.5 text-muted-foreground/50" />
						</li>
					{/if}
				{/each}
			</ol>
		</nav>
	</div>

	<!-- Right Side: Notifications, Theme Toggle, Connection Status & Actions -->
	<div class="flex shrink-0 items-center gap-1 sm:gap-3 md:gap-4">
		<!-- Search Button -->
		<button
			type="button"
			onclick={() => commandPaletteOpen.open()}
			class="flex items-center gap-2 rounded-md border border-border/60 bg-secondary/40 px-2.5 py-1.5 text-xs text-muted-foreground transition-all hover:bg-secondary hover:text-foreground"
			aria-label="Search (Ctrl+K)"
		>
			<Search class="size-3.5 shrink-0" />
			<span class="hidden sm:inline">Search</span>
			<kbd class="hidden items-center gap-0.5 rounded border border-border/60 bg-background/60 px-1 py-0.5 font-mono text-[10px] sm:flex">
				Ctrl+K
			</kbd>
		</button>

		<!-- Notification Bell -->
		<NotificationBell />

		<!-- Theme Toggle -->
		<ThemeToggle />

		<div class="mx-0.5 hidden h-4 w-px bg-border md:block"></div>

		<!-- Cluster Selector -->
		<ClusterSwitcher
			currentId={health?.currentClusterId}
			available={health?.availableClusters}
			connected={health?.connected}
		/>

		<!-- Flux Version Badge -->
		{#if fluxVersion}
			<div class="hidden xl:block">
				<span
					class="inline-flex items-center rounded-md border border-emerald-500/20 bg-emerald-500/5 px-2 py-1 font-mono text-[10px] font-bold text-emerald-500"
					title="Flux CD Version"
				>
					Flux {fluxVersion}
				</span>
			</div>
		{/if}
		<!-- User Menu -->
		<UserMenu {user} />
	</div>
</header>
