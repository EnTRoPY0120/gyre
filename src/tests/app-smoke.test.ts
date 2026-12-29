import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { getEventControlAction } from '../lib/stores/events/helpers';
import {
	getRuntimeAdminPassword,
	getRuntimeApp,
	getRuntimeMetricsToken
} from './helpers/runtime-app';

const smokeHarnessUrl = pathToFileURL(join(process.cwd(), 'scripts', 'smoke-image.mjs')).href;

const EVENTS = '/api/v1/events';
const WORKER = '/_app/immutable/workers/editor.worker-1.js';

test.each([
	['route data replaced by a newer navigation', '/admin/clusters/__data.json?x=1', {}, true],
	[
		'route data the server refused',
		'/__data.json',
		{ error: 'net::ERR_CONNECTION_REFUSED' },
		false
	],
	['route data of another origin', 'https://example.invalid/__data.json', {}, false],
	['API read while the page stays', EVENTS, {}, false],
	['API read when the page is left', EVENTS, { leaving: true }, true],
	['event stream when the page is left', EVENTS, { leaving: true, type: 'eventsource' }, true],
	['event stream while the page stays', EVENTS, { type: 'eventsource' }, false],
	['API write when the page is left', EVENTS, { leaving: true, method: 'POST' }, false],
	['API read that failed', EVENTS, { leaving: true, error: 'net::ERR_EMPTY_RESPONSE' }, false],
	['Monaco worker when the page is left', WORKER, { leaving: true, type: 'script' }, true],
	['Monaco worker while the page stays', WORKER, { type: 'script' }, false],
	['app chunk', '/_app/immutable/entry/start.js', { leaving: true, type: 'script' }, false]
])(
	'smoke request failure handling for %s',
	async (
		_description,
		url,
		{
			leaving = false,
			type = 'fetch',
			method = 'GET',
			error = 'net::ERR_ABORTED'
		}: { leaving?: boolean; type?: string; method?: string; error?: string },
		expected
	) => {
		const { isExpectedCancellation } = await import(smokeHarnessUrl);
		const baseUrl = 'http://127.0.0.1:4317';
		const request = {
			url: () => new URL(url, baseUrl).href,
			method: () => method,
			resourceType: () => type,
			failure: () => ({ errorText: error })
		};

		expect(isExpectedCancellation(request, baseUrl, leaving)).toBe(expected);
	}
);

let runtimeApp: Awaited<ReturnType<typeof getRuntimeApp>> | null = null;

beforeAll(async () => {
	// Live updates must not ask the cluster of the person who runs this.
	vi.stubEnv('KUBECONFIG', '/nonexistent');
	runtimeApp = await getRuntimeApp();
}, 120_000);

afterAll(async () => {
	if (runtimeApp) {
		await runtimeApp.cleanup();
	}
});

function extractCookieHeader(response: Response): string {
	const setCookies =
		typeof response.headers.getSetCookie === 'function'
			? response.headers.getSetCookie()
			: (() => {
					const setCookie = response.headers.get('set-cookie');
					return setCookie ? [setCookie] : [];
				})();

	return setCookies.map((cookie) => cookie.split(';', 1)[0]).join('; ');
}

test('built app health endpoint returns 200', async () => {
	const response = await runtimeApp!.fetch('/api/v1/health');

	expect(response.status).toBe(200);
	expect(await response.json()).toEqual({ status: 'ok' });
}, 20_000);

test('built app serves the login page', async () => {
	const response = await runtimeApp!.fetch('/login');

	expect(response.status).toBe(200);
	expect(response.headers.get('content-type')).toContain('text/html');
}, 20_000);

test('built app redirects anonymous dashboard traffic to login', async () => {
	const response = await runtimeApp!.fetch('/', { redirect: 'manual' });

	expect(response.status).toBe(302);
	expect(response.headers.get('location')).toBe('/login?returnTo=%2F');
}, 20_000);

test('built app rejects unauthenticated metrics requests in production', async () => {
	const response = await runtimeApp!.fetch('/metrics');

	expect(response.status).toBe(401);
	expect(await response.json()).toEqual({ error: 'Unauthorized' });
}, 20_000);

test('built app serves metrics when the production bearer token is provided', async () => {
	const response = await runtimeApp!.fetch('/metrics', {
		headers: {
			Authorization: `Bearer ${getRuntimeMetricsToken()}`
		}
	});

	expect(response.status).toBe(200);
	expect(response.headers.get('content-type')).toContain('text/plain');
	expect(await response.text()).toContain('# HELP');
}, 20_000);

test('built app downloads plain backups through the adapter-node runtime', async () => {
	const filename = 'gyre-backup-2026-04-24T10-30-00-000Z.db';
	const backupBody = Buffer.from('plain-backup-smoke');
	mkdirSync(runtimeApp!.backupDir, { recursive: true });
	writeFileSync(join(runtimeApp!.backupDir, filename), backupBody);

	const loginResponse = await runtimeApp!.fetch('/api/v1/auth/login', {
		body: JSON.stringify({
			username: 'admin',
			password: getRuntimeAdminPassword()
		}),
		headers: {
			'content-type': 'application/json'
		},
		method: 'POST'
	});
	expect(loginResponse.status).toBe(200);

	const cookieHeader = extractCookieHeader(loginResponse);
	expect(cookieHeader).toContain('gyre_session=');

	const response = await runtimeApp!.fetch(
		`/api/v1/admin/backups/download?filename=${encodeURIComponent(filename)}`,
		{
			headers: {
				Cookie: cookieHeader
			}
		}
	);

	expect(response.status).toBe(200);
	expect(response.headers.get('content-type')).toBe('application/x-sqlite3');
	expect(response.headers.get('content-length')).toBe(String(backupBody.byteLength));
	expect(Buffer.from(await response.arrayBuffer())).toEqual(backupBody);
}, 20_000);

const newPassword = 'RotatedRuntimePassword!2';

test('built app rotates the first-login password and accepts the new credentials', async () => {
	const loginResponse = await runtimeApp!.fetch('/api/v1/auth/login', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ username: 'admin', password: getRuntimeAdminPassword() })
	});
	expect(loginResponse.status).toBe(200);

	const passwordPage = await runtimeApp!.fetch('/change-password?first=true', {
		headers: { Cookie: extractCookieHeader(loginResponse) }
	});
	expect(passwordPage.status).toBe(200);
	const cookieHeader = `${extractCookieHeader(loginResponse)}; ${extractCookieHeader(passwordPage)}`;
	const csrfToken = cookieHeader.match(/(?:^|;\s*)gyre_csrf=([^;]+)/)?.[1];
	expect(csrfToken).toBeTruthy();
	const changeResponse = await runtimeApp!.fetch('/api/v1/auth/change-password', {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			Cookie: cookieHeader,
			'X-CSRF-Token': decodeURIComponent(csrfToken ?? ''),
			Origin: runtimeApp!.baseUrl
		},
		body: JSON.stringify({ currentPassword: getRuntimeAdminPassword(), newPassword })
	});
	expect(changeResponse.status, await changeResponse.clone().text()).toBe(200);
	expect(await changeResponse.json()).toMatchObject({ success: true });

	const nextLoginResponse = await runtimeApp!.fetch('/api/v1/auth/login', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ username: 'admin', password: newPassword })
	});
	expect(nextLoginResponse.status).toBe(200);
	expect(await nextLoginResponse.json()).toMatchObject({
		user: { requiresPasswordChange: false }
	});

	const oldLoginResponse = await runtimeApp!.fetch('/api/v1/auth/login', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ username: 'admin', password: getRuntimeAdminPassword() })
	});
	expect(oldLoginResponse.status).toBe(401);
}, 20_000);

// Keep this last: it stops the app.
test('built app stops at once with live updates open, and the client may reconnect', async () => {
	const login = await runtimeApp!.fetch('/api/v1/auth/login', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ username: 'admin', password: newPassword })
	});
	const stream = await runtimeApp!.fetch(EVENTS, {
		headers: { Cookie: extractCookieHeader(login) }
	});
	expect(stream.status).toBe(200);

	const start = Date.now();
	// text() fails when the stream is cut off. cleanup() kills an app that needs over 5 seconds.
	const [text] = await Promise.all([stream.text(), runtimeApp!.cleanup()]);
	expect(Date.now() - start).toBeLessThan(4_000);

	const lastEvent = JSON.parse(text.trim().split('\n\n').at(-1)!.slice('data: '.length));
	expect(getEventControlAction(lastEvent, null)).toEqual({ type: 'shutdown', permanent: false });
}, 20_000);
