import { logger } from '../logger.js';
import * as k8s from '@kubernetes/client-node';
import * as yaml from 'js-yaml';
import { checkAliases } from '#lib/utils/manifest-yaml.js';

type KubeconfigEntry = Record<string, Record<string, unknown> | undefined> & { name?: unknown };

const FILE_FIELDS = ['client-certificate', 'client-key', 'token-file', 'tokenFile'];
const OIDC_EXTERNAL_FIELDS = ['exec', 'tokenFile', 'idp-certificate-authority'];

function findEntries(list: unknown, name: unknown): KubeconfigEntry[] {
	return Array.isArray(list) ? list.filter((entry) => entry?.name === name) : [];
}

/** Keep the current context only, like `kubectl config view --minify`. Gyre uses no other. */
function selectCurrentContext(kubeconfig: unknown) {
	const file = (kubeconfig ?? {}) as Record<string, unknown>;
	const currentContext = file['current-context'];
	const [entry] = findEntries(file.contexts, currentContext);
	return {
		'current-context': currentContext,
		contexts: entry ? [entry] : [],
		clusters: entry ? findEntries(file.clusters, entry.context?.cluster) : [],
		users: entry ? findEntries(file.users, entry.context?.user) : []
	};
}

function findExternalUserField(user: Record<string, unknown>): string | undefined {
	const provider = user['auth-provider'] as
		| { name?: unknown; config?: Record<string, unknown> }
		| undefined;
	const usesPlainOidc =
		provider?.name === 'oidc' && !OIDC_EXTERNAL_FIELDS.some((field) => provider.config?.[field]);
	if (provider && !usesPlainOidc) return 'auth-provider';
	return ['exec', ...FILE_FIELDS].find((field) => user[field]);
}

/**
 * Uploaded kubeconfigs must hold their own credentials: no commands and no paths to other files.
 * Returns why one is refused, or null when it can be used.
 */
export function getKubeconfigRefusal(kubeconfig: unknown): string | null {
	const { clusters, users } = selectCurrentContext(kubeconfig);
	const field = clusters.some(({ cluster }) => cluster?.['certificate-authority'])
		? 'certificate-authority'
		: users.map(({ user }) => findExternalUserField(user ?? {})).find(Boolean);
	return field
		? `Gyre cannot use "${field}" in a kubeconfig. Put the credentials in the file itself, such as a ServiceAccount token or embedded certificates (kubectl config view --raw --flatten --minify).`
		: null;
}

/**
 * Load an uploaded kubeconfig. Every use has to go through here: stored rows and restored backups
 * can be older than the check at upload.
 */
export function loadUploadedKubeconfig(kubeconfig: string): k8s.KubeConfig {
	checkAliases(kubeconfig);
	const selected = selectCurrentContext(yaml.load(kubeconfig));
	const refusal = getKubeconfigRefusal(selected);
	if (refusal) throw new Error(refusal);

	const config = new k8s.KubeConfig();
	config.loadFromString(JSON.stringify(selected));
	return config;
}

/**
 * Parse kubeconfig and extract contexts
 */
export function parseKubeconfig(kubeconfig: string): {
	contexts: string[];
	currentContext: string | null;
} {
	try {
		checkAliases(kubeconfig);
		// Only the contexts are needed here.
		const { contexts, 'current-context': current } = yaml.load(kubeconfig) as Record<
			string,
			unknown
		>;
		const kc = new k8s.KubeConfig();
		kc.loadFromString(JSON.stringify({ contexts, 'current-context': current }));

		return {
			contexts: kc.getContexts().map((ctx) => ctx.name),
			currentContext: kc.getCurrentContext()
		};
	} catch (err) {
		const message = err instanceof Error ? `${err.name}: ${err.message}` : 'unknown error';
		logger.error(`Failed to parse kubeconfig: ${message}`);
		return { contexts: [], currentContext: null };
	}
}
