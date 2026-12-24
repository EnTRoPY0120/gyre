import { logger } from '#lib/server/logger.js';
import type { RequestEvent } from '@sveltejs/kit';

interface NodePlatform {
	req?: { socket?: { remoteAddress?: string } };
}

const loggedProblems = new Set<string>();

/**
 * With ADDRESS_HEADER set, adapter-node throws for a request without that header. Probes and
 * Prometheus reach the pod directly and never have it, so use the address of the connection then.
 */
export function useConnectionAddressAsFallback(
	event: Pick<RequestEvent, 'getClientAddress' | 'platform'>
): void {
	const { getClientAddress } = event;
	const withFallback = () => {
		try {
			return getClientAddress();
		} catch (err) {
			const address = (event.platform as NodePlatform | undefined)?.req?.socket?.remoteAddress;
			if (!address) throw err;

			// Once per problem: a wrong XFF_DEPTH would otherwise go unnoticed, or fill the log.
			const reason = err instanceof Error ? err.message : String(err);
			if (!loggedProblems.has(reason)) {
				loggedProblems.add(reason);
				logger.warn(
					{ reason },
					'No client address in ADDRESS_HEADER, using the connection address'
				);
			}
			return address;
		}
	};
	Object.assign(event, { getClientAddress: withFallback });
}
