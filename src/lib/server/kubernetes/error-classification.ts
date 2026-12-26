import {
	AuthenticationError,
	AuthorizationError,
	ClusterUnavailableError,
	KubernetesError,
	ResourceNotFoundError
} from './errors.js';

const CONNECTION_ERROR_CODES = new Set([
	'ECONNREFUSED',
	'ETIMEDOUT',
	'ENOTFOUND',
	'EHOSTUNREACH',
	'ESOCKETTIMEDOUT',
	'ECONNRESET'
]);

type KubernetesErrorShape = Error & {
	code?: number | string;
	errno?: string;
	body?: unknown;
	response?: { statusCode: number; body?: unknown };
};

/** The fields Gyre reads from a Kubernetes `Status` error body. */
export interface KubernetesStatusBody {
	message?: string;
	reason?: string;
	details?: { name?: string; kind?: string };
}

const MAX_API_MESSAGE_LENGTH = 1000;
const MISSING_API_RESOURCE_MESSAGE = 'the server could not find the requested resource';
// An API group the server does not serve at all gets Go's plain-text 404, not a Status object.
const UNKNOWN_API_GROUP_BODY = '404 page not found';

/**
 * Parse the `Status` object the API server returns with an error. client-node v2 exposes it as
 * the raw response text on `ApiException.body`; older clients exposed an object on `response.body`.
 */
export function parseKubernetesStatusBody(body: unknown): KubernetesStatusBody | undefined {
	let parsed = body;
	if (typeof body === 'string') {
		if (body.trim() === UNKNOWN_API_GROUP_BODY) return { message: MISSING_API_RESOURCE_MESSAGE };
		try {
			parsed = JSON.parse(body);
		} catch {
			return undefined;
		}
	}
	if (typeof parsed !== 'object' || parsed === null) return undefined;

	const { message, reason, details } = parsed as Record<string, unknown>;
	const detailFields =
		typeof details === 'object' && details !== null
			? (details as Record<string, unknown>)
			: undefined;
	return {
		message: typeof message === 'string' && message.trim() ? message.trim() : undefined,
		reason: typeof reason === 'string' && /^[A-Za-z]+$/.test(reason) ? reason : undefined,
		details: detailFields && {
			name: typeof detailFields.name === 'string' ? detailFields.name : undefined,
			kind: typeof detailFields.kind === 'string' ? detailFields.kind : undefined
		}
	};
}

/** Detect the timeout shapes emitted by fetch and @kubernetes/client-node. */
export function isKubernetesAbortError(error: Error): boolean {
	return error.name === 'AbortError' || (error as { type?: string }).type === 'aborted';
}

/** Read the compatible network code and HTTP status fields from a Kubernetes error. */
export function getKubernetesErrorDetails(error: Error): {
	errorCode?: string;
	status?: number;
	statusBody?: KubernetesStatusBody;
} {
	const details = error as KubernetesErrorShape;
	return {
		errorCode: details.code?.toString() ?? details.errno,
		status: typeof details.code === 'number' ? details.code : details.response?.statusCode,
		statusBody: parseKubernetesStatusBody(details.body ?? details.response?.body)
	};
}

/** The cluster does not know the kind at all, because its CRD is not installed. */
export function isMissingResourceType(error: Error): boolean {
	const { status, statusBody } = getKubernetesErrorDetails(error);
	return status === 404 && statusBody?.message === MISSING_API_RESOURCE_MESSAGE;
}

export function isConnectionErrorCode(errorCode: string | undefined): boolean {
	return errorCode !== undefined && CONNECTION_ERROR_CODES.has(errorCode);
}

function truncate(message: string): string {
	return message.length > MAX_API_MESSAGE_LENGTH
		? `${message.slice(0, MAX_API_MESSAGE_LENGTH)}…`
		: message;
}

function notFoundError(operation: string, body: KubernetesStatusBody | undefined): Error {
	const notFound = new ResourceNotFoundError(operation);
	if (body?.details?.kind === 'namespaces' && body.details.name) {
		notFound.message = `Namespace "${body.details.name}" not found`;
	} else if (body?.message === MISSING_API_RESOURCE_MESSAGE) {
		// The API path itself is unknown: the CRD for this kind is not installed.
		notFound.message = `Failed to ${operation}: this resource type is not installed on the cluster`;
	} else if (body?.message) {
		notFound.message = truncate(body.message);
	}
	return notFound;
}

/** Convert a Kubernetes HTTP status into the public domain error used by callers. */
export function mapKubernetesStatus(
	status: number,
	operation: string,
	body?: KubernetesStatusBody
): Error {
	const apiMessage = body?.message && truncate(body.message);
	const statusErrors: Record<number, () => Error> = {
		404: () => notFoundError(operation, body),
		401: () => new AuthenticationError(`Authentication failed: ${operation}`),
		403: () => new AuthorizationError(`Permission denied: ${operation}`),
		409: () =>
			new KubernetesError(
				apiMessage ?? `Kubernetes API error (${status})`,
				status,
				body?.reason ?? 'Conflict'
			),
		422: () =>
			new KubernetesError(
				apiMessage ?? `Kubernetes API error (${status})`,
				status,
				body?.reason ?? 'Invalid'
			),
		503: () => new ClusterUnavailableError(`Kubernetes cluster is unavailable (${status})`),
		504: () => new ClusterUnavailableError(`Kubernetes cluster is unavailable (${status})`)
	};

	return (
		statusErrors[status]?.() ??
		new KubernetesError(
			apiMessage
				? `Kubernetes API error (${status}): ${apiMessage}`
				: `Kubernetes API error (${status})`,
			status,
			'ApiError'
		)
	);
}
