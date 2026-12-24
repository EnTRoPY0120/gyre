/** Namespace the Flux controllers run in. env: FLUX_NAMESPACE */
export function getFluxNamespace(): string {
	return process.env.FLUX_NAMESPACE?.trim() || 'flux-system';
}
