<script lang="ts">
	import {
		CheckCircle2,
		ChevronDown,
		ChevronUp,
		Globe,
		Shield,
		User,
		XCircle
	} from '@lucide/svelte';
	import { cn } from '#lib/utils.js';
	import type { AuditLog } from '../../../routes/admin/audit-logs/audit-log-types';
	import AuditLogDetails from './AuditLogDetails.svelte';

	let {
		log,
		expanded,
		actionColor,
		relativeTimestamp,
		onToggle
	}: {
		log: AuditLog;
		expanded: boolean;
		actionColor: string;
		relativeTimestamp: string;
		onToggle: () => void;
	} = $props();
</script>

<tr class={cn('transition-colors hover:bg-muted/50', expanded && 'bg-muted/50')}>
	<td class="px-4 py-3 whitespace-nowrap text-foreground/80">
		<div class="flex flex-col">
			<span class="font-medium text-foreground">{new Date(log.createdAt).toLocaleTimeString()}</span>
			<span class="text-[10px] text-muted-foreground uppercase">{relativeTimestamp}</span>
		</div>
	</td>
	<td class="px-4 py-3">
		<div class="flex items-center gap-2">
			<div class="flex h-6 w-6 items-center justify-center rounded-full bg-muted">
				<User size={12} class="text-muted-foreground" />
			</div>
			<span class="font-medium text-foreground">{log.user?.username || 'System'}</span>
		</div>
	</td>
	<td class="px-4 py-3">
		<span
			class={cn(
				'inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold tracking-wider uppercase',
				actionColor
			)}
		>
			{log.action}
		</span>
	</td>
	<td class="px-4 py-3">
		{#if log.resourceType}
			<div class="flex flex-col">
				<span class="font-medium text-foreground">{log.resourceName || '-'}</span>
				<span class="text-[10px] text-muted-foreground uppercase">{log.resourceType}</span>
			</div>
		{:else}
			<span class="text-muted-foreground">-</span>
		{/if}
	</td>
	<td class="hidden px-4 py-3 lg:table-cell">
		<div class="flex flex-col text-[11px]">
			{#if log.namespace}
				<div class="flex items-center gap-1 text-muted-foreground">
					<Globe size={10} />
					<span>{log.namespace}</span>
				</div>
			{/if}
			{#if log.clusterId}
				<div class="flex items-center gap-1 text-muted-foreground">
					<Shield size={10} />
					<span>{log.clusterId}</span>
				</div>
			{/if}
			{#if !log.namespace && !log.clusterId}
				<span class="text-muted-foreground">Global</span>
			{/if}
		</div>
	</td>
	<td class="px-4 py-3">
		{#if log.success}
			<CheckCircle2 size={16} class="text-emerald-500" />
		{:else}
			<XCircle size={16} class="text-red-500" />
		{/if}
	</td>
	<td class="px-4 py-3 text-right">
		<button
			onclick={onToggle}
			class="text-muted-foreground transition-colors hover:text-foreground"
			aria-expanded={expanded}
			aria-controls={`log-details-${log.id}`}
			aria-label={expanded ? 'Collapse log details' : 'Expand log details'}
		>
			{#if expanded}<ChevronUp size={16} />{:else}<ChevronDown size={16} />{/if}
		</button>
	</td>
</tr>

{#if expanded}
	<AuditLogDetails {log} />
{/if}
