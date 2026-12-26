import { logger } from '../logger.js';
import { error } from '@sveltejs/kit';
import {
	createConfigurationErrorResponse,
	createGenericErrorResponse,
	createHttpErrorResponse,
	createKubernetesErrorResponse,
	isHttpErrorLike,
	type ErrorHttpResponse
} from './error-response.js';

/**
 * Custom error types for Kubernetes operations
 */

export class KubernetesError extends Error {
	constructor(
		message: string,
		public readonly code: number,
		public readonly reason?: string
	) {
		super(message);
		this.name = 'KubernetesError';
	}
}

export class ResourceNotFoundError extends KubernetesError {
	constructor(resourceType: string, namespace?: string, name?: string) {
		const identifier =
			namespace && name ? `${namespace}/${name}` : namespace || name || 'resources';
		super(`${resourceType} not found: ${identifier}`, 404, 'NotFound');
		this.name = 'ResourceNotFoundError';
	}
}

export class AuthenticationError extends KubernetesError {
	constructor(message = 'Failed to authenticate with Kubernetes API') {
		super(message, 401, 'Unauthorized');
		this.name = 'AuthenticationError';
	}
}

export class AuthorizationError extends KubernetesError {
	constructor(message = 'Insufficient permissions to access resource') {
		super(message, 403, 'Forbidden');
		this.name = 'AuthorizationError';
	}
}

export class ClusterUnavailableError extends KubernetesError {
	constructor(message = 'Kubernetes cluster is currently unavailable') {
		super(message, 503, 'ServiceUnavailable');
		this.name = 'ClusterUnavailableError';
	}
}

export class KubernetesTimeoutError extends KubernetesError {
	constructor(operation: string, timeoutMs: number) {
		super(
			`Kubernetes API request timed out after ${timeoutMs}ms: ${operation}`,
			504,
			'GatewayTimeout'
		);
		this.name = 'KubernetesTimeoutError';
	}
}

export class ConfigurationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'ConfigurationError';
	}
}

/**
 * Sanitize error messages to remove sensitive information like internal IP addresses or hostnames
 */
export function sanitizeK8sErrorMessage(message: string): string {
	if (!message) return 'An unknown error occurred';

	// The lookbehinds let a match start only where a run of characters starts. Without them,
	// the time grows with the square of the message length.
	return (
		message
			// Redact full URLs (scheme://host[:port]/path?query#fragment)
			.replace(/https?:\/\/[^\s]+/g, '[REDACTED URL]')
			// Redact IPv4 addresses
			.replace(
				/\b(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9][0-9]|[0-9])(\.(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9][0-9]|[0-9])){3}\b/g,
				'[REDACTED IP]'
			)
			// Redact IPv6 addresses (simplified pattern)
			.replace(/\[?(?<![0-9a-fA-F:])[0-9a-fA-F:]+:[0-9a-fA-F:]+\]?/g, '[REDACTED IP]')
			// Redact possible sensitive tokens in messages
			.replace(/token=[a-zA-Z0-9._-]+/gi, 'token=[REDACTED]')
			.replace(/password=[a-zA-Z0-9._-]+/gi, 'password=[REDACTED]')
			.replace(/bearer\s+[a-zA-Z0-9._\-+/=]+/gi, 'Bearer [REDACTED]')
			.replace(/(api[_-]?key|secret|credential)[=:]\s*[a-zA-Z0-9._\-+/=]+/gi, '$1=[REDACTED]')
			// Redact JWT tokens (three base64url segments separated by dots)
			.replace(
				/(?<![a-zA-Z0-9_-])[a-zA-Z0-9_-]{20,}\.[a-zA-Z0-9_-]{20,}\.[a-zA-Z0-9_-]{20,}/g,
				'[REDACTED JWT]'
			)
			// Redact PEM-encoded private key material: a complete key, or everything after the start
			// marker ($1) if there is no end marker
			.replace(
				/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|(-----BEGIN [A-Z ]*PRIVATE KEY-----)[\s\S]+/g,
				'$1[REDACTED KEY]'
			)
			// Redact database/connection string credentials (user[:pass]@host)
			.replace(
				/(?<![a-zA-Z0-9._-])[a-zA-Z0-9._-]+(?::[^:@\s]*)?@[a-zA-Z0-9._-]+/g,
				'[REDACTED]:[REDACTED]@[REDACTED HOST]'
			)
			// Redact kubeconfig user tokens or certificate data (long base64 strings after known keys)
			.replace(
				/(token|certificate-authority-data|client-certificate-data|client-key-data):\s*[a-zA-Z0-9+/=]{20,}/gi,
				'$1: [REDACTED]'
			)
			// The last two steps redact what is left when a step above replaced only a part of it. They
			// come last because, further up, they could keep the other steps from matching.
			// Credentials whose host was replaced, for example an IP address
			.replace(
				/(?<![a-zA-Z0-9._-])[a-zA-Z0-9._-]+(?::[^:@\s]*)?@(?=\[REDACTED [A-Z]+\])/g,
				'[REDACTED]:[REDACTED]@'
			)
			// A private key whose "-----BEGIN" was replaced, for example after "secret: "
			.replace(
				/\[REDACTED(?: [A-Z]+)?\] [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
				'[REDACTED KEY]'
			)
	);
}

/**
 * Handle API errors by logging them and returning a sanitized response to the client
 */
export function handleApiError(err: unknown, contextMessage = 'Kubernetes API error'): never {
	// Log the full error server-side
	logger.error({ err }, `${contextMessage}:`);

	// If it's a known safe error, pass it through
	if (err instanceof KubernetesError) {
		throw error(err.code, {
			message: sanitizeK8sErrorMessage(err.message),
			code: err.reason
		});
	}

	// If it's already a SvelteKit error (has status and body), re-throw it
	// We check for the structure because `err instanceof HttpError` is not easily available
	if (
		typeof err === 'object' &&
		err !== null &&
		'status' in err &&
		'body' in err &&
		typeof (err as { status: number }).status === 'number'
	) {
		throw err;
	}

	// For all other errors (including raw K8s errors), return a generic message
	throw error(500, {
		message: 'Kubernetes operation failed',
		code: 'InternalServerError'
	});
}

/**
 * Convert error to HTTP response
 */
export function errorToHttpResponse(error: unknown): ErrorHttpResponse {
	if (error instanceof KubernetesError) {
		return createKubernetesErrorResponse(error, sanitizeK8sErrorMessage);
	}

	if (error instanceof ConfigurationError) {
		return createConfigurationErrorResponse();
	}

	// SvelteKit HttpError (thrown via error()) has status + body properties
	if (isHttpErrorLike(error)) {
		return createHttpErrorResponse(error);
	}

	// For all other errors, return a generic message to prevent leaking sensitive info
	return createGenericErrorResponse();
}
