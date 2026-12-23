export type DesiredResourceComparison = {
	kind: string;
	name: string;
	/** Where the resource goes if its kind has a namespace. */
	namespace: string;
	apiVersion: string;
};

export function getDesiredResourceComparison(
	desired: Record<string, unknown>,
	params: { namespace: string; spec: Record<string, unknown> }
): DesiredResourceComparison | null {
	if (!desired || typeof desired.kind !== 'string' || !desired.metadata) return null;
	if (typeof desired.metadata !== 'object' || desired.metadata === null) return null;

	const metadata = desired.metadata as { name?: unknown; namespace?: unknown };
	const apiVersion = typeof desired.apiVersion === 'string' ? desired.apiVersion : '';
	if (typeof metadata.name !== 'string' || !apiVersion) return null;

	const targetNamespace =
		typeof params.spec.targetNamespace === 'string' ? params.spec.targetNamespace : undefined;

	return {
		kind: desired.kind,
		name: metadata.name,
		namespace:
			(typeof metadata.namespace === 'string' && metadata.namespace) ||
			targetNamespace ||
			params.namespace,
		apiVersion
	};
}
