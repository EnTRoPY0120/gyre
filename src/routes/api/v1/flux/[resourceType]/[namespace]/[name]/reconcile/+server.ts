import {
	parseReconcileOptions,
	reconcileOptionsSchema,
	runFluxResourceAction
} from '#lib/server/flux/use-cases/resource-actions.js';
import { createFluxResourceActionMetadata } from '#lib/server/openapi/flux-route-metadata.js';
import type { RequestHandler } from './$types';

export const _metadata = {
	POST: createFluxResourceActionMetadata({
		summary: 'Trigger reconciliation',
		description:
			'Trigger an immediate reconciliation for a specific FluxCD resource by annotating it with the reconcile request annotation. The optional body also reconciles its source, or forces or resets a HelmRelease.',
		successDescription: 'Reconciliation triggered successfully',
		bodySchema: reconcileOptionsSchema
	})
};

export const POST: RequestHandler = async ({ params, locals, getClientAddress, request }) =>
	runFluxResourceAction({
		action: 'reconcile',
		params,
		locals,
		getClientAddress,
		reconcileOptions: await parseReconcileOptions(request)
	});
