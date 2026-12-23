export interface PrivilegedMutationOptions<T> {
	requirePermission: () => Promise<void>;
	mutate: () => Promise<T>;
	logFailure: (error: unknown) => Promise<void>;
	logSuccess: () => Promise<void>;
	mapError: (error: unknown) => unknown;
}

export function isPermissionDeniedError(error: unknown): boolean {
	return (
		error !== null &&
		typeof error === 'object' &&
		'status' in error &&
		(error as { status: unknown }).status === 403
	);
}

/** Check permission, make the change, and record the outcome in the audit log either way. */
export async function executePrivilegedMutation<T>({
	requirePermission,
	mutate,
	logFailure,
	logSuccess,
	mapError
}: PrivilegedMutationOptions<T>): Promise<T> {
	try {
		await requirePermission();
	} catch (error) {
		await logFailure(isPermissionDeniedError(error) ? 'Permission denied' : error);
		throw error;
	}

	try {
		const result = await mutate();
		await logSuccess();
		return result;
	} catch (error) {
		await logFailure(error);
		throw mapError(error);
	}
}
