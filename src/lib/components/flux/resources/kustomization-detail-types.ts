export interface KustomizationSourceRef {
	kind: string;
	name: string;
	namespace?: string;
}

export interface KustomizationDependency {
	name: string;
	namespace?: string;
}

export interface KustomizationHealthCheck {
	apiVersion?: string;
	kind: string;
	name: string;
	namespace: string;
}

export interface KustomizationPostBuild {
	substitute?: Record<string, string>;
	substituteFrom?: unknown[];
}
