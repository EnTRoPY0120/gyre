export interface SettingsFormState {
	localLoginEnabled: boolean;
	allowSignup: boolean;
	domainAllowlistText: string;
	auditRetentionDays: number;
}

export type LockedSettings = Partial<Record<keyof ReturnType<typeof toSettings>, boolean>>;

function toSettings(state: SettingsFormState) {
	return {
		localLoginEnabled: state.localLoginEnabled,
		allowSignup: state.allowSignup,
		domainAllowlist: state.domainAllowlistText
			.split(',')
			.map((domain) => domain.trim().toLowerCase())
			.filter((domain) => domain.length > 0),
		auditRetentionDays: state.auditRetentionDays
	};
}

/** Leave out settings that an environment variable controls: one of them fails the whole request. */
export function buildSettingsUpdate(state: SettingsFormState, locked: LockedSettings = {}) {
	return Object.fromEntries(
		Object.entries(toSettings(state)).filter(([key]) => !locked[key as keyof LockedSettings])
	);
}

export async function saveAdminSettings(
	state: SettingsFormState,
	locked: LockedSettings,
	csrfToken: string,
	fetcher: typeof fetch = fetch
): Promise<void> {
	const response = await fetcher('/api/v1/admin/settings', {
		method: 'PATCH',
		headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
		body: JSON.stringify(buildSettingsUpdate(state, locked))
	});

	if (response.ok) return;

	const errorResponse = (await response.json()) as { message?: string };
	throw new Error(errorResponse.message || 'Failed to save settings');
}
