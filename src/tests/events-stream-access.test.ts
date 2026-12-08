import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
	hasEventStreamAccess,
	watchEventStreamAccess,
	type EventStreamAccessDependencies
} from '../routes/api/v1/events/stream-access.js';
import { createSseCleanup } from '../routes/api/v1/events/stream-cleanup.js';
import type { User } from '../lib/server/db/schema.js';

const viewer = { id: 'user-1', role: 'viewer', active: true } as User;
const identity = { sessionId: 'session-1', userId: 'user-1', clusterId: 'cluster-a' };

function dependencies(
	overrides: Partial<EventStreamAccessDependencies> = {}
): EventStreamAccessDependencies {
	return {
		isSessionActive: vi.fn().mockResolvedValue(true),
		getUserById: vi.fn().mockResolvedValue(viewer),
		checkClusterWideReadPermission: vi.fn().mockResolvedValue(true),
		...overrides
	};
}

describe('hasEventStreamAccess', () => {
	test('allows an active session whose user still has cluster-wide read', async () => {
		const deps = dependencies();
		await expect(hasEventStreamAccess(identity, deps)).resolves.toBe(true);
		expect(deps.isSessionActive).toHaveBeenCalledWith('session-1', 'user-1');
		expect(deps.checkClusterWideReadPermission).toHaveBeenCalledWith(viewer, 'cluster-a');
	});

	test('denies a revoked or expired session', async () => {
		const deps = dependencies({ isSessionActive: vi.fn().mockResolvedValue(false) });
		await expect(hasEventStreamAccess(identity, deps)).resolves.toBe(false);
		expect(deps.checkClusterWideReadPermission).not.toHaveBeenCalled();
	});

	test('denies a deleted or deactivated user', async () => {
		await expect(
			hasEventStreamAccess(identity, dependencies({ getUserById: vi.fn().mockResolvedValue(null) }))
		).resolves.toBe(false);
		await expect(
			hasEventStreamAccess(
				identity,
				dependencies({ getUserById: vi.fn().mockResolvedValue({ ...viewer, active: false }) })
			)
		).resolves.toBe(false);
	});

	test('re-checks permissions against the reloaded user', async () => {
		const demoted = { ...viewer, role: 'viewer' } as User;
		const deps = dependencies({
			getUserById: vi.fn().mockResolvedValue(demoted),
			checkClusterWideReadPermission: vi.fn().mockResolvedValue(false)
		});
		await expect(hasEventStreamAccess(identity, deps)).resolves.toBe(false);
		expect(deps.checkClusterWideReadPermission).toHaveBeenCalledWith(demoted, 'cluster-a');
	});

	test('checks the user alone when the stream has no session id', async () => {
		const deps = dependencies();
		await expect(hasEventStreamAccess({ ...identity, sessionId: undefined }, deps)).resolves.toBe(
			true
		);
		expect(deps.isSessionActive).not.toHaveBeenCalled();
	});
});

describe('watchEventStreamAccess', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	test('calls onRevoked once access is gone, then stops checking', async () => {
		const check = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
		const onRevoked = vi.fn();
		watchEventStreamAccess({ intervalMs: 1000, check, onRevoked, onError: vi.fn() });

		await vi.advanceTimersByTimeAsync(1000);
		expect(onRevoked).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1000);
		expect(onRevoked).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(5000);
		expect(check).toHaveBeenCalledTimes(2);
	});

	test('keeps the stream open when a check fails', async () => {
		const failure = new Error('database locked');
		const check = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue(true);
		const onRevoked = vi.fn();
		const onError = vi.fn();
		watchEventStreamAccess({ intervalMs: 1000, check, onRevoked, onError });

		await vi.advanceTimersByTimeAsync(2000);
		expect(onError).toHaveBeenCalledWith(failure);
		expect(onRevoked).not.toHaveBeenCalled();
		expect(check).toHaveBeenCalledTimes(2);
	});

	test('stops when the stream is cleaned up', async () => {
		const check = vi.fn().mockResolvedValue(true);
		const cleanup = createSseCleanup({ release: vi.fn(), close: vi.fn() });
		cleanup.addDisposer(
			watchEventStreamAccess({ intervalMs: 1000, check, onRevoked: vi.fn(), onError: vi.fn() })
		);

		cleanup.cleanup();
		await vi.advanceTimersByTimeAsync(5000);
		expect(check).not.toHaveBeenCalled();
	});
});
