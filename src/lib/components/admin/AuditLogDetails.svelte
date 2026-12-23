<script lang="ts">
	import type { AuditLog } from '../../../routes/admin/audit-logs/audit-log-types';

	let { log }: { log: AuditLog } = $props();
</script>

<tr class="bg-muted/50" id={`log-details-${log.id}`}>
	<td colspan="7" class="px-6 py-4">
		<div class="grid grid-cols-1 gap-6 md:grid-cols-2">
			<div class="space-y-4">
				<div>
					<h4 class="mb-2 text-xs font-bold tracking-widest text-muted-foreground uppercase">Event Details</h4>
					<div class="max-h-64 overflow-auto rounded-lg bg-muted p-4 font-mono text-xs text-foreground">
						<pre>{JSON.stringify(log.details, null, 2)}</pre>
					</div>
				</div>
			</div>
			<div class="space-y-4">
				<div>
					<h4 class="mb-2 text-xs font-bold tracking-widest text-muted-foreground uppercase">Metadata</h4>
					<div class="space-y-2">
						<div class="flex justify-between border-b border-border pb-1">
							<span class="text-muted-foreground">Log ID</span>
							<span class="font-mono text-[10px] text-foreground">{log.id}</span>
						</div>
						<div class="flex justify-between border-b border-border pb-1">
							<span class="text-muted-foreground">IP Address</span>
							<span class="text-foreground">{log.ipAddress || 'Internal'}</span>
						</div>
						<div class="flex justify-between border-b border-border pb-1">
							<span class="text-muted-foreground">User Email</span>
							<span class="text-foreground">{log.user?.email || 'N/A'}</span>
						</div>
						<div class="flex justify-between border-b border-border pb-1">
							<span class="text-muted-foreground">Full Timestamp</span>
							<span class="text-foreground">{new Date(log.createdAt).toISOString()}</span>
						</div>
					</div>
				</div>
			</div>
		</div>
	</td>
</tr>
