import { logger } from '#lib/server/logger.js';
import type { RequestEvent } from '@sveltejs/kit';

interface NodePlatform {
	req?: { headers: Record<string, unknown>; socket: { remoteAddress?: string } };
}

let warned = false;

/**
 * With ADDRESS_HEADER set, adapter-node throws for a request without that header. Probes and
 * Prometheus reach the pod directly and never have it, so use the address of the connection then.
 * A header that does not fit XFF_DEPTH still fails, so a wrong setting does not go unnoticed.
 */
export function useConnectionAddressAsFallback(event: Pick<RequestEvent, 'platform'>): void {
	const header = process.env.ADDRESS_HEADER?.toLowerCase();
	const req = (event.platform as NodePlatform | undefined)?.req;
	if (!header || !req || req.headers[header] !== undefined) return;

	const address = req.socket.remoteAddress;
	if (!address) return;

	const getClientAddress = () => {
		if (!warned) {
			warned = true;
			logger.warn(
				{ header },
				'Request without the ADDRESS_HEADER header, using its connection address'
			);
		}
		return address;
	};
	Object.assign(event, { getClientAddress });
}
