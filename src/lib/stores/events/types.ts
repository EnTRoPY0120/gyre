export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected' | 'error';

export interface ResourceEvent {
	type:
		| 'ADDED'
		| 'MODIFIED'
		| 'DELETED'
		| 'CONNECTED'
		| 'SYNCED'
		| 'HEARTBEAT'
		| 'ERROR'
		| 'SHUTDOWN';
	clusterId?: string;
	resourceType?: string;
	serverSessionId?: string;
	reason?: string;
	notify?: boolean;
	resource?: {
		metadata: {
			name: string;
			namespace: string;
			uid: string;
		};
		status?: {
			conditions?: Array<{
				type: string;
				status: 'True' | 'False' | 'Unknown';
				reason?: string;
				message?: string;
			}>;
		};
	};
	message?: string;
	timestamp: string;
}

export interface NotificationMessage {
	id: string;
	clusterId: string;
	type: 'info' | 'success' | 'warning' | 'error';
	title: string;
	message: string;
	resourceType?: string;
	resourceName?: string;
	resourceNamespace?: string;
	timestamp: Date;
	read: boolean;
}

export type EventCallback = (event: ResourceEvent) => void;
export type StatusCallback = (status: ConnectionStatus) => void;
