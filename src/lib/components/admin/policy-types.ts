export interface Policy {
	id: string;
	name: string;
	description: string | null;
	role: 'admin' | 'editor' | 'viewer';
	action: 'read' | 'write' | 'admin';
	resourceType: string | null;
	namespacePattern: string | null;
	clusterId: string | null;
	isActive: boolean;
	/** Gyre gives it to every new user with its role. */
	isDefault: boolean;
	createdAt: Date;
	updatedAt: Date;
}

export interface PolicyUser {
	id: string;
	username: string;
	role: 'admin' | 'editor' | 'viewer';
	active: boolean;
}

export interface NewPolicy {
	name: string;
	description: string;
	role: Policy['role'];
	action: Policy['action'];
	resourceType: string;
	namespacePattern: string;
}
