import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { IN_CLUSTER_ID } from '../lib/clusters/identity.js';
import type { User } from '../lib/server/db/schema.js';
import { importFresh } from './helpers/import-fresh';
import {
	createKubernetesErrorsModuleStub,
	createLoggerModuleStub,
	createRateLimiterModuleStub
} from './helpers/module-stubs';

let sessionData: {
	session: { id: string };
	user: User;
} | null = null;
let csrfValid = true;
let clusterRecord: { id: string; isActive: boolean } | null = { id: 'cluster-a', isActive: true };
const getClusterByIdCalls: string[] = [];
let errorResponse = {
	status: 500,
	body: { error: 'An unexpected error occurred', code: 'InternalServerError' }
};

const observeCalls: Array<{ labels: string[]; value: number }> = [];

function createUser(role: User['role'] = 'admin'): User {
	const now = new Date();
	return {
		id: 'user-1',
		username: role,
		email: null,
		name: role,
		emailVerified: false,
		image: null,
		role,
		active: true,
		isLocal: true,
		requiresPasswordChange: false,
		createdAt: now,
		updatedAt: now,
		preferences: null
	};
}

function createCookies(initial: Record<string, string> = {}) {
	const values = new Map(Object.entries(initial));
	const deleted: Array<{ name: string; options: Record<string, unknown> }> = [];
	const setCalls: Array<{
		name: string;
		options: Record<string, unknown>;
		value: string;
	}> = [];

	return {
		delete(name: string, options: Record<string, unknown>) {
			values.delete(name);
			deleted.push({ name, options });
		},
		deleted,
		get(name: string) {
			return values.get(name);
		},
		set(name: string, value: string, options: Record<string, unknown>) {
			values.set(name, value);
			setCalls.push({ name, options, value });
		},
		setCalls,
		values
	};
}

async function importHooks() {
	return importFresh<typeof import('../hooks.server.js')>('../hooks.server.js');
}

beforeEach(() => {
	sessionData = null;
	csrfValid = true;
	clusterRecord = { id: 'cluster-a', isActive: true };
	getClusterByIdCalls.length = 0;
	errorResponse = {
		status: 500,
		body: { error: 'An unexpected error occurred', code: 'InternalServerError' }
	};
	observeCalls.length = 0;

	vi.doMock('#lib/server/logger.js', () => createLoggerModuleStub());

	vi.doMock('#lib/server/metrics.js', () => ({
		httpRequestDurationMicroseconds: {
			labels: (...labels: string[]) => ({
				observe: (value: number) => observeCalls.push({ labels, value })
			})
		},
		loginAttemptsTotal: { labels: () => ({ inc: () => {} }) },
		sessionsCleanedUpTotal: { inc: () => {} }
	}));

	vi.doMock('#lib/server/initialize.js', () => ({
		initializeGyre: async () => {}
	}));

	const rateLimiterModuleStub = createRateLimiterModuleStub();
	vi.doMock('#lib/server/rate-limiter.js', () => rateLimiterModuleStub);
	vi.doMock('#lib/server/rate-limiter.js', () => rateLimiterModuleStub);

	const betterAuthModuleStub = {
		BETTER_AUTH_SESSION_COOKIE_NAME: 'gyre_session',
		clearBetterAuthSessionCookie: (cookies: {
			delete: (name: string, options: { path: string }) => void;
		}) => cookies.delete('gyre_session', { path: '/' }),
		getBetterAuthSessionCookieValue: (cookies: { get: (name: string) => string | undefined }) =>
			cookies.get('gyre_session'),
		getBetterAuthSession: async () => sessionData,
		createBetterAuthSessionForUser: async () => {},
		revokeBetterAuthSessionByCookieValue: async () => {},
		ensureBetterAuthOAuthAccount: async () => {},
		applyBetterAuthCookies: () => {},
		getBetterAuth: () => ({
			api: {
				changePassword: async () => ({
					headers: new Headers()
				})
			}
		})
	};

	vi.doMock('#lib/server/auth/better-auth.js', () => betterAuthModuleStub);
	vi.doMock('#lib/server/auth/better-auth.js', () => betterAuthModuleStub);

	vi.doMock('#lib/server/csrf.js', () => ({
		generateCsrfToken: (sessionId: string) => `csrf:${sessionId}`,
		validateCsrfToken: () => csrfValid
	}));

	vi.doMock('#lib/server/clusters/repository.js', () => ({
		getClusterById: async (id: string) => {
			getClusterByIdCalls.push(id);
			return clusterRecord;
		},
		getSelectableClusters: async () => []
	}));
	vi.doMock('#lib/server/clusters/local-kubeconfig.js', () => ({
		getDefaultLocalKubeconfigContext: () => null,
		hasLocalKubeconfigContext: () => false,
		shouldUseLocalKubeconfigContexts: () => false
	}));

	vi.doMock('#lib/server/kubernetes/errors.js', () =>
		createKubernetesErrorsModuleStub({
			errorToHttpResponse: () => errorResponse
		})
	);
});

afterEach(async () => {
	const { _resetGyreInitializationForTests } =
		await import('../lib/server/request/initialization.js');
	_resetGyreInitializationForTests();
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.resetModules();
});

describe('request pipeline', () => {
	test('propagates request ids and applies security headers', async () => {
		sessionData = {
			session: { id: 'session-1' },
			user: createUser()
		};
		const cookies = createCookies({ gyre_session: 'session-cookie' });
		const { handle } = await importHooks();

		const response = await handle({
			event: {
				cookies,
				getClientAddress: () => '127.0.0.1',
				locals: {} as App.Locals,
				request: new Request('http://localhost/dashboard', {
					headers: {
						'x-request-id': '123e4567-e89b-12d3-a456-426614174000'
					}
				}),
				route: { id: '/dashboard' },
				url: new URL('http://localhost/dashboard')
			},
			resolve: async () => new Response('ok', { status: 200 })
		});

		expect(response.status).toBe(200);
		expect(response.headers.get('x-request-id')).toBe('123e4567-e89b-12d3-a456-426614174000');
		expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
		expect(response.headers.get('X-Frame-Options')).toBe('DENY');
		expect(response.headers.get('X-Permitted-Cross-Domain-Policies')).toBe('none');
		expect(response.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
		expect(cookies.setCalls).toEqual([
			{
				name: 'gyre_csrf',
				options: expect.objectContaining({ httpOnly: false, path: '/' }),
				value: 'csrf:session-1'
			}
		]);
		expect(observeCalls).toHaveLength(1);
	});

	test('uses the connection address only when the ADDRESS_HEADER is missing', async () => {
		vi.stubEnv('ADDRESS_HEADER', 'X-Forwarded-For');
		const { handle } = await importHooks();
		const probe = (headers: Record<string, string>) => {
			const event = {
				cookies: createCookies(),
				getClientAddress: () => {
					throw new Error('XFF_DEPTH is 2, but only found 1 addresses');
				},
				locals: {} as App.Locals,
				platform: { req: { headers, socket: { remoteAddress: '10.0.0.7' } } },
				request: new Request('http://localhost/api/v1/health'),
				route: { id: '/api/v1/health' },
				url: new URL('http://localhost/api/v1/health')
			};
			return handle({
				event,
				resolve: async (resolved: typeof event) => new Response(resolved.getClientAddress())
			});
		};

		expect(await (await probe({})).text()).toBe('10.0.0.7');
		expect((await probe({ 'x-forwarded-for': '203.0.113.5' })).status).toBe(500);
	});

	test('returns JSON 413 for oversized API requests', async () => {
		const { handle } = await importHooks();

		const response = await handle({
			event: {
				cookies: createCookies(),
				getClientAddress: () => '127.0.0.1',
				route: { id: null },
				locals: {} as App.Locals,
				request: new Request('http://localhost/api/v1/flux/version', {
					headers: { 'content-length': String(1024 * 1024 + 1) },
					method: 'POST'
				}),
				url: new URL('http://localhost/api/v1/flux/version')
			},
			resolve: async () => new Response('unreachable')
		});

		expect(response.status).toBe(413);
		expect(await response.json()).toEqual({
			error: 'Payload Too Large',
			message: 'Request payload exceeds maximum size of 1MB'
		});
	});

	test.each(['abc', '10abc', '10, 20', '-1', '1.5', 'Infinity', 'NaN', '9007199254740992'])(
		'returns JSON 400 for malformed Content-Length %p',
		async (contentLength) => {
			const { handle } = await importHooks();

			const response = await handle({
				event: {
					cookies: createCookies(),
					getClientAddress: () => '127.0.0.1',
					route: { id: null },
					locals: {} as App.Locals,
					request: new Request('http://localhost/api/v1/flux/version', {
						headers: { 'content-length': contentLength },
						method: 'POST'
					}),
					url: new URL('http://localhost/api/v1/flux/version')
				},
				resolve: async () => new Response('unreachable')
			});

			expect(response.status).toBe(400);
			expect(await response.json()).toEqual({
				error: 'Bad Request',
				message: 'Malformed Content-Length header'
			});
		}
	);

	test('state-changing streamed request without Content-Length is rejected after exceeding limit', async () => {
		sessionData = {
			session: { id: 'session-1' },
			user: createUser()
		};
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array(1024 * 1024));
				controller.enqueue(new Uint8Array(1));
				controller.close();
			}
		});
		const { handle } = await importHooks();

		const response = await handle({
			event: {
				cookies: createCookies({ gyre_session: 'session-cookie' }),
				getClientAddress: () => '127.0.0.1',
				route: { id: null },
				locals: {} as App.Locals,
				request: new Request('http://localhost/api/v1/flux/version', {
					body: stream,
					duplex: 'half',
					headers: { 'x-csrf-token': 'csrf:session-1' },
					method: 'POST'
				} as RequestInit),
				url: new URL('http://localhost/api/v1/flux/version')
			},
			resolve: async (event) => {
				await event.request.arrayBuffer();
				return new Response('unreachable');
			}
		});

		expect(response.status).toBe(413);
		expect(await response.json()).toEqual({
			error: 'Payload Too Large',
			message: 'Request payload exceeds maximum size of 1MB'
		});
	});

	test('redirects page/form payload-too-large responses back with _error', async () => {
		const { handle } = await importHooks();

		const response = await handle({
			event: {
				cookies: createCookies(),
				getClientAddress: () => '127.0.0.1',
				route: { id: null },
				locals: {} as App.Locals,
				request: new Request('http://localhost/settings?tab=profile', {
					headers: { 'content-length': String(1024 * 1024 + 1) },
					method: 'POST'
				}),
				url: new URL('http://localhost/settings?tab=profile')
			},
			resolve: async () => new Response('unreachable')
		});

		expect(response.status).toBe(303);
		expect(response.headers.get('location')).toBe('/settings?tab=profile&_error=payload_too_large');
	});

	test('redirects unauthenticated page access to login with a safe returnTo', async () => {
		const { handle } = await importHooks();

		const response = await handle({
			event: {
				cookies: createCookies(),
				getClientAddress: () => '127.0.0.1',
				route: { id: null },
				locals: {} as App.Locals,
				request: new Request('http://localhost/dashboard?tab=2'),
				url: new URL('http://localhost/dashboard?tab=2')
			},
			resolve: async () => new Response('unreachable')
		});

		expect(response.status).toBe(302);
		expect(response.headers.get('location')).toBe('/login?returnTo=%2Fdashboard%3Ftab%3D2');
	});

	test('falls back to in-cluster when the cluster cookie is stale', async () => {
		sessionData = {
			session: { id: 'session-1' },
			user: createUser()
		};
		clusterRecord = null;
		const cookies = createCookies({
			gyre_cluster: 'stale-cluster',
			gyre_session: 'session-cookie'
		});
		const event = {
			cookies,
			getClientAddress: () => '127.0.0.1',
			route: { id: null },
			locals: {} as App.Locals,
			request: new Request('http://localhost/dashboard'),
			url: new URL('http://localhost/dashboard')
		};
		const { handle } = await importHooks();

		const response = await handle({
			event,
			resolve: async () => new Response('ok', { status: 200 })
		});

		expect(response.status).toBe(200);
		expect(event.locals.cluster).toBe(IN_CLUSTER_ID);
		expect(event.locals.staleClusterSelection).toBe('stale-cluster');
		// The selection is kept so writes stay blocked until the user picks a cluster.
		expect(cookies.deleted).toEqual([]);
	});

	test.each([
		'/api/v1/flux/gitrepositories',
		// The router decodes the path, and src/hooks.ts reroutes unversioned /api/ paths.
		'/api/v1/%66lux/gitrepositories',
		'/api/flux/gitrepositories',
		'/api/%66lux/gitrepositories',
		// Undecodable, so it cannot be routed safely.
		'/api/v1/flux/%E0%A4%A'
	])('blocks Flux writes to %s while the selected cluster is stale', async (path) => {
		sessionData = {
			session: { id: 'session-1' },
			user: createUser()
		};
		clusterRecord = null;
		let resolved = false;
		const { handle } = await importHooks();

		const response = await handle({
			event: {
				cookies: createCookies({
					gyre_cluster: 'stale-cluster',
					gyre_session: 'session-cookie'
				}),
				getClientAddress: () => '127.0.0.1',
				route: { id: null },
				locals: {} as App.Locals,
				request: new Request(`http://localhost${path}`, {
					body: '{}',
					headers: { 'content-type': 'application/json', 'x-csrf-token': 'csrf:session-1' },
					method: 'POST'
				}),
				url: new URL(`http://localhost${path}`)
			},
			resolve: async () => {
				resolved = true;
				return new Response('unreachable');
			}
		});

		expect(response.status).toBe(409);
		expect(resolved).toBe(false);
		expect(await response.json()).toMatchObject({
			message: expect.stringContaining('selected cluster is no longer available')
		});
	});

	test('still allows reads and cluster changes while the selected cluster is stale', async () => {
		sessionData = {
			session: { id: 'session-1' },
			user: createUser()
		};
		clusterRecord = null;
		const { handle } = await importHooks();

		for (const [path, method] of [
			['/api/v1/flux/gitrepositories', 'GET'],
			['/api/v1/user/cluster', 'PUT'],
			['/api/v1/fluxish', 'POST']
		] as const) {
			const response = await handle({
				event: {
					cookies: createCookies({
						gyre_cluster: 'stale-cluster',
						gyre_session: 'session-cookie'
					}),
					getClientAddress: () => '127.0.0.1',
					route: { id: null },
					locals: {} as App.Locals,
					request: new Request(`http://localhost${path}`, {
						method,
						headers: { 'x-csrf-token': 'csrf:session-1' }
					}),
					url: new URL(`http://localhost${path}`)
				},
				resolve: async () => new Response('ok', { status: 200 })
			});
			expect(response.status, `${method} ${path}`).toBe(200);
		}
	});

	test.each([
		['cluster-a', undefined, 200],
		['cluster-a', 'cluster-a', 200],
		['cluster-a', 'cluster-b', 409],
		['in-cluster', 'in-cluster', 200],
		// The browser calls a kubeconfig context with this name `in-cluster`, as both are the same.
		['default', 'in-cluster', 200],
		['in-cluster', '%', 409],
		['arn:aws:eks:eu-west-1:1:cluster/ü 100%', undefined, 200],
		[
			'arn:aws:eks:eu-west-1:1:cluster/ü 100%',
			encodeURIComponent('arn:aws:eks:eu-west-1:1:cluster/ü 100%'),
			200
		]
	])('with %s selected, requests that name cluster %s get %i', async (selected, named, status) => {
		sessionData = { session: { id: 'session-1' }, user: createUser() };
		vi.doMock('#lib/server/clusters/local-kubeconfig.js', () => ({
			getDefaultLocalKubeconfigContext: () => selected
		}));
		const { handle } = await importHooks();

		for (const [method, path] of [
			['POST', '/api/v1/flux/batch/delete'],
			['GET', '/api/v1/flux/gitrepositories'],
			['GET', '/api/v1/flux/gitrepositories/flux-system/app']
		]) {
			const resolve = vi.fn(async () => new Response('ok'));
			const response = await handle({
				event: {
					cookies: createCookies({ gyre_session: 'session-cookie' }),
					getClientAddress: () => '127.0.0.1',
					route: { id: null },
					locals: {} as App.Locals,
					request: new Request(`http://localhost${path}`, {
						method,
						headers: {
							'x-csrf-token': 'csrf:session-1',
							...(named && { 'x-gyre-cluster': named })
						}
					}),
					url: new URL(`http://localhost${path}`)
				},
				resolve
			});

			expect(response.status, `${method} ${path}`).toBe(status);
			expect(resolve).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
		}
	});

	test('defaults to in-cluster when the cluster cookie is missing', async () => {
		sessionData = {
			session: { id: 'session-1' },
			user: createUser()
		};
		const event = {
			cookies: createCookies({ gyre_session: 'session-cookie' }),
			getClientAddress: () => '127.0.0.1',
			route: { id: null },
			locals: {} as App.Locals,
			request: new Request('http://localhost/dashboard'),
			url: new URL('http://localhost/dashboard')
		};
		const { handle } = await importHooks();

		const response = await handle({
			event,
			resolve: async () => new Response('ok', { status: 200 })
		});

		expect(response.status).toBe(200);
		expect(event.locals.cluster).toBe(IN_CLUSTER_ID);
		expect(getClusterByIdCalls).toEqual([]);
	});

	test('keeps a valid uploaded cluster id selected', async () => {
		sessionData = {
			session: { id: 'session-1' },
			user: createUser()
		};
		clusterRecord = { id: 'cluster-a', isActive: true };
		const event = {
			cookies: createCookies({
				gyre_cluster: 'cluster-a',
				gyre_session: 'session-cookie'
			}),
			getClientAddress: () => '127.0.0.1',
			route: { id: null },
			locals: {} as App.Locals,
			request: new Request('http://localhost/dashboard'),
			url: new URL('http://localhost/dashboard')
		};
		const { handle } = await importHooks();

		const response = await handle({
			event,
			resolve: async () => new Response('ok', { status: 200 })
		});

		expect(response.status).toBe(200);
		expect(event.locals.cluster).toBe('cluster-a');
		expect(getClusterByIdCalls).toEqual(['cluster-a']);
		expect(event.cookies.deleted).toEqual([]);
	});

	test('treats context-name-like cookies as stale unless they match an active cluster id', async () => {
		sessionData = {
			session: { id: 'session-1' },
			user: createUser()
		};
		clusterRecord = null;
		const cookies = createCookies({
			gyre_cluster: 'kind-kind',
			gyre_session: 'session-cookie'
		});
		const event = {
			cookies,
			getClientAddress: () => '127.0.0.1',
			route: { id: null },
			locals: {} as App.Locals,
			request: new Request('http://localhost/dashboard'),
			url: new URL('http://localhost/dashboard')
		};
		const { handle } = await importHooks();

		const response = await handle({
			event,
			resolve: async () => new Response('ok', { status: 200 })
		});

		expect(response.status).toBe(200);
		expect(getClusterByIdCalls).toEqual(['kind-kind']);
		expect(event.locals.cluster).toBe(IN_CLUSTER_ID);
		expect(event.locals.staleClusterSelection).toBe('kind-kind');
		expect(cookies.deleted).toEqual([]);
	});

	test('maps unhandled API errors through the shared HTTP response formatter', async () => {
		sessionData = {
			session: { id: 'session-1' },
			user: createUser()
		};
		errorResponse = {
			status: 418,
			body: {
				error: 'Mapped Error',
				message: 'Mapped Error',
				code: 'MappedCode'
			}
		};
		const { handle } = await importHooks();

		const response = await handle({
			event: {
				cookies: createCookies({ gyre_session: 'session-cookie' }),
				getClientAddress: () => '127.0.0.1',
				route: { id: null },
				locals: {} as App.Locals,
				request: new Request('http://localhost/api/v1/boom'),
				url: new URL('http://localhost/api/v1/boom')
			},
			resolve: async () => {
				throw new Error('boom');
			}
		});

		expect(response.status).toBe(418);
		expect(await response.json()).toEqual({
			error: 'Mapped Error',
			message: 'Mapped Error',
			code: 'MappedCode'
		});
	});
});
