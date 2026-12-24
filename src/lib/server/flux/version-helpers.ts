export const DEFAULT_FLUX_VERSION = 'v2.x.x';

interface FluxVersionMetadata {
	labels?: Record<string, string>;
	name?: string;
}

export interface FluxVersionDeployment {
	metadata?: FluxVersionMetadata;
}

/** Other apps can run in the same namespace, Gyre itself for example, and have versions of their own. */
export function getFluxDeploymentVersion(
	deployments: readonly FluxVersionDeployment[]
): string | undefined {
	return deployments
		.filter(
			({ metadata }) =>
				metadata?.labels?.['app.kubernetes.io/part-of'] === 'flux' ||
				metadata?.name?.includes('source-controller')
		)
		.map(({ metadata }) => metadata?.labels?.['app.kubernetes.io/version'])
		.find(Boolean);
}

export function getFluxNamespaceVersion(labels?: Record<string, string>): string {
	return labels?.['app.kubernetes.io/version'] || DEFAULT_FLUX_VERSION;
}
