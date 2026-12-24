import { error, json } from '@sveltejs/kit';
import { z } from '#lib/server/openapi.js';
import { getControllerLogs, type ReqCache } from '#lib/server/kubernetes/client.js';
import { getResourceEvents } from '#lib/server/kubernetes/events.js';
import { handleApiError } from '#lib/server/kubernetes/errors.js';
import { reconcileResource, toggleSuspendResource } from '#lib/server/kubernetes/flux/actions.js';
import { captureReconciliation } from '#lib/server/kubernetes/flux/reconciliation-tracker.js';
import { FLUX_RESOURCES } from '#lib/server/kubernetes/flux/resources.js';
import {
	logPrivilegedMutationFailure,
	logPrivilegedMutationSuccess,
	requireFluxResourceRead,
	requireFluxResourceWrite,
	type FluxRouteParams,
	type PrivilegedFluxResourceContext
} from '#lib/server/http/guards.js';
import { checkPermission } from '#lib/server/rbac.js';
import { findReconcileSources } from './reconcile-sources.js';

export type FluxResourceAction = 'reconcile' | 'suspend' | 'resume';

export const reconcileOptionsSchema = z
	.object({
		withSource: z.boolean().optional().openapi({
			description: 'Reconcile the source first. Needs write access to the source as well.'
		}),
		force: z.boolean().optional().openapi({
			description: 'HelmRelease only: run a Helm upgrade even if nothing changed.'
		}),
		reset: z.boolean().optional().openapi({
			description: 'HelmRelease only: clear the count of failed attempts, so that Flux retries.'
		})
	})
	.strict();

export type ReconcileOptions = z.infer<typeof reconcileOptionsSchema>;

/** The body is optional: without one this is a plain reconciliation. */
export async function parseReconcileOptions(request: Request): Promise<ReconcileOptions> {
	const text = await request.text();
	if (!text) return {};
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		throw error(400, { message: 'Invalid JSON payload' });
	}
	const options = reconcileOptionsSchema.safeParse(body);
	if (!options.success) {
		throw error(400, {
			message: 'The body can only have withSource, force and reset, each true or false'
		});
	}
	return options.data;
}

export interface FluxActionUseCaseParams {
	action: FluxResourceAction;
	getClientAddress: () => string;
	locals: App.Locals;
	params: FluxRouteParams;
	reconcileOptions?: ReconcileOptions;
}

type ActionContext = PrivilegedFluxResourceContext & { ipAddress: string };

async function reconcileAndRecord(
	context: ActionContext,
	{ force, reset }: ReconcileOptions = {},
	details?: Record<string, unknown>
): Promise<void> {
	const { user, clusterId, resourceType, namespace, name } = context;
	await reconcileResource(resourceType, namespace, name, clusterId, { force, reset });

	try {
		await captureReconciliation({
			resourceType,
			namespace,
			name,
			clusterId,
			triggerType: 'manual',
			triggeredByUserId: user.id
		});
	} catch {
		// History capture is best-effort; don't fail the reconcile response.
	}
	await logPrivilegedMutationSuccess({ action: 'reconcile', ...context, details });
}

/** Sources go first. Flux builds the resource again on its own when one of them has a new version. */
async function reconcileWithOptions(
	context: ActionContext,
	options: ReconcileOptions
): Promise<void> {
	const { user, clusterId, resourceType, namespace, name } = context;
	if ((options.force || options.reset) && resourceType !== 'HelmRelease') {
		throw error(400, { message: 'Only a HelmRelease can be forced or reset' });
	}

	if (options.withSource) {
		const sources = await findReconcileSources(context, {
			clusterId,
			canWrite: (type, sourceNamespace) =>
				checkPermission(user, 'write', type, sourceNamespace, clusterId)
		});
		const details = { reconciledWith: `${resourceType} ${namespace}/${name}` };
		for (const source of sources) {
			await reconcileAndRecord({ ...context, ...source }, {}, details);
		}
	}

	const chosen = Object.entries(options).filter(([, value]) => value);
	await reconcileAndRecord(
		context,
		options,
		chosen.length > 0 ? Object.fromEntries(chosen) : undefined
	);
}

const actionMessages = {
	reconcile: (name: string) => `Reconciliation triggered for ${name}`,
	suspend: (name: string) => `Suspended ${name}`,
	resume: (name: string) => `Resumed ${name}`
} satisfies Record<FluxResourceAction, (name: string) => string>;

export async function runFluxResourceAction({
	action,
	getClientAddress,
	locals,
	params,
	reconcileOptions = {}
}: FluxActionUseCaseParams) {
	const context = {
		...(await requireFluxResourceWrite(locals, params)),
		ipAddress: getClientAddress()
	};

	try {
		if (action === 'reconcile') {
			await reconcileWithOptions(context, reconcileOptions);
		} else {
			await toggleSuspendResource(
				context.resourceType,
				context.namespace,
				context.name,
				action === 'suspend',
				context.clusterId
			);
			await logPrivilegedMutationSuccess({ action, ...context });
		}

		return json({ success: true, message: actionMessages[action](context.name) });
	} catch (err) {
		await logPrivilegedMutationFailure({ action, ...context, error: err });

		handleApiError(
			err,
			`Error ${action === 'resume' ? 'resuming' : `${action}ing`} ${context.name}`
		);
	}
}

export async function getFluxResourceLogs({
	locals,
	params
}: {
	locals: App.Locals;
	params: FluxRouteParams;
}) {
	const context = await requireFluxResourceRead(locals, params);
	const reqCache: ReqCache = new Map();

	try {
		const logs = await getControllerLogs(
			context.resourceType,
			context.namespace,
			context.name,
			context.clusterId,
			reqCache
		);
		return json({ logs });
	} catch (err) {
		handleApiError(err, `Error fetching logs for ${context.name}`);
	}
}

export async function getFluxResourceEvents({
	locals,
	params
}: {
	locals: App.Locals;
	params: FluxRouteParams;
}) {
	const { resourceType, namespace, name } = await requireFluxResourceRead(locals, params);
	const resourceDef = FLUX_RESOURCES[resourceType];

	try {
		const events = await getResourceEvents(namespace, name, resourceDef.kind, locals.cluster);
		return json({ events });
	} catch (err) {
		handleApiError(err, `Failed to fetch events for ${resourceType}/${namespace}/${name}`);
	}
}
