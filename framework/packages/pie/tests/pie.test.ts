import { describe, expect, it } from 'bun:test'
import { Elysia } from 'elysia'
import ts from 'typescript'
import { createPie } from '../src/client'
import { generateApi } from '../src/generator'
import { generatePieFromElysia, treatyPie } from '../src/index'
import path from 'node:path'
import os from 'node:os'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

function assertCompilesCleanly(filePath: string) {
	const program = ts.createProgram([filePath], {
		noEmit: true,
		skipLibCheck: true,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
		target: ts.ScriptTarget.ESNext,
		module: ts.ModuleKind.ESNext,
	})
	const sourceFile = program.getSourceFile(filePath)
	expect(sourceFile).toBeDefined()
	const diagnostics = [
		...program.getSyntacticDiagnostics(sourceFile),
		...program.getSemanticDiagnostics(sourceFile),
	]
	expect(
		diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))
	).toEqual([])
}

describe('Pie Route Tree Proxy & Client', () => {
	it('dispatches GET requests through nested static subroutes', async () => {
		let capturedUrl = ''
		let capturedInit: RequestInit | undefined

		const mockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			capturedUrl = input.toString()
			capturedInit = init
			return new Response(JSON.stringify({ status: 'ok', uptime: 42 }), {
				headers: { 'content-type': 'application/json' },
			})
		}

		type MockApi = {
			v1: {
				health: {
					get: (opts?: any) => Promise<any>
				}
			}
		}

		const api = createPie<MockApi>({
			baseUrl: 'https://api.concord.chat',
			prefix: '/api',
			fetch: mockFetch,
		})

		const res = await api.v1.health.get()
		expect(capturedUrl).toBe('https://api.concord.chat/api/v1/health')
		expect(capturedInit?.method).toBe('GET')
		expect(res.data).toEqual({ status: 'ok', uptime: 42 })
		expect(res.ok).toBe(true)
		expect(res.status).toBe(200)
	})

	it('interpolates dynamic route parameters accurately', async () => {
		let capturedUrl = ''
		const mockFetch = async (input: RequestInfo | URL) => {
			capturedUrl = input.toString()
			return new Response(JSON.stringify([{ id: 'msg_1', content: 'hello' }]), {
				headers: { 'content-type': 'application/json' },
			})
		}

		type ConcordApi = {
			v1: {
				guilds: (guildId: string) => {
					channels: (channelId: string) => {
						messages: {
							get: (opts?: any) => Promise<any>
						}
					}
				}
			}
		}

		const api = createPie<ConcordApi>({
			baseUrl: 'https://api.concord.chat',
			prefix: '/api',
			fetch: mockFetch,
		})

		const res = await api.v1.guilds('guild_123').channels('channel_456').messages.get({
			query: { limit: 50, before: 'msg_99' },
		})

		expect(capturedUrl).toBe(
			'https://api.concord.chat/api/v1/guilds/guild_123/channels/channel_456/messages?limit=50&before=msg_99'
		)
		expect(res.data).toEqual([{ id: 'msg_1', content: 'hello' }])
	})

	it('serializes JSON bodies on POST/PUT requests and attaches headers', async () => {
		let capturedUrl = ''
		let capturedInit: RequestInit | undefined

		const mockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			capturedUrl = input.toString()
			capturedInit = init
			return new Response(JSON.stringify({ id: 'msg_new', content: 'created' }), {
				status: 201,
				headers: { 'content-type': 'application/json' },
			})
		}

		type MockApi = {
			channels: (channelId: string) => {
				messages: {
					post: (opts?: any) => Promise<any>
				}
			}
		}

		const api = createPie<MockApi>({
			baseUrl: 'https://api.concord.chat',
			headers: () => ({
				Authorization: 'Bearer auth_token_abc',
			}),
			fetch: mockFetch,
		})

		const res = await api.channels('channel_456').messages.post({
			body: { content: 'created', attachments: [] },
			headers: { 'X-Custom-Header': 'custom_val' },
		})

		expect(capturedUrl).toBe('https://api.concord.chat/channels/channel_456/messages')
		expect(capturedInit?.method).toBe('POST')
		expect(capturedInit?.body).toBe(JSON.stringify({ content: 'created', attachments: [] }))

		const headers = new Headers(capturedInit?.headers)
		expect(headers.get('authorization')).toBe('Bearer auth_token_abc')
		expect(headers.get('content-type')).toBe('application/json')
		expect(headers.get('x-custom-header')).toBe('custom_val')
		expect(res.status).toBe(201)
		expect(res.data).toEqual({ id: 'msg_new', content: 'created' })
	})

	it('allows overriding baseUrl at call time for one-off endpoints', async () => {
		let capturedUrl = ''
		const mockFetch = async (input: RequestInfo | URL) => {
			capturedUrl = input.toString()
			return new Response(JSON.stringify({ microservice: 'voice' }), {
				headers: { 'content-type': 'application/json' },
			})
		}

		type MockApi = {
			voice: {
				session: {
					get: (opts?: any) => Promise<any>
				}
			}
		}

		const api = createPie<MockApi>({
			baseUrl: 'https://api.concord.chat',
			allowedOrigins: ['https://voice.concord.chat'],
			fetch: mockFetch,
		})

		await api.voice.session.get({
			baseUrl: 'https://voice.concord.chat',
		})

		expect(capturedUrl).toBe('https://voice.concord.chat/voice/session')
	})

	it('retries on retryable 500 status codes with backoff', async () => {
		let attempts = 0
		const mockFetch = async () => {
			attempts++
			if (attempts < 3) {
				return new Response('Server Error', { status: 500 })
			}
			return new Response(JSON.stringify({ success: true, attempts }), {
				headers: { 'content-type': 'application/json' },
			})
		}

		type MockApi = {
			flaky: {
				get: (opts?: any) => Promise<any>
			}
		}

		const api = createPie<MockApi>({
			baseUrl: 'https://api.concord.chat',
			fetch: mockFetch,
			retry: {
				retries: 3,
				minDelayMs: 10,
				maxDelayMs: 50,
			},
		})

		const res = await api.flaky.get()
		expect(attempts).toBe(3)
		expect(res.ok).toBe(true)
		expect(res.data).toEqual({ success: true, attempts: 3 })
	})

	it('does NOT automatically retry POST requests on 500 status by default, while GET requests DO retry', async () => {
		let postAttempts = 0
		let getAttempts = 0

		const mockFetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
			if (init?.method === 'POST') {
				postAttempts++
				return new Response(JSON.stringify({ message: 'Server Error' }), {
					status: 500,
					headers: { 'content-type': 'application/json' },
				})
			}

			getAttempts++
			if (getAttempts < 3) {
				return new Response('Server Error', { status: 500 })
			}
			return new Response(JSON.stringify({ ok: true }), {
				headers: { 'content-type': 'application/json' },
			})
		}

		type MockApi = {
			orders: {
				post: (opts?: any) => Promise<any>
				get: (opts?: any) => Promise<any>
			}
		}

		const api = createPie<MockApi>({
			baseUrl: 'https://api.concord.chat',
			fetch: mockFetch,
			retry: {
				retries: 3,
				minDelayMs: 5,
				maxDelayMs: 15,
			},
		})

		const postRes = await api.orders.post({ body: { item: 'widget' } })
		expect(postAttempts).toBe(1)
		expect(postRes.ok).toBe(false)
		expect(postRes.status).toBe(500)

		const getRes = await api.orders.get()
		expect(getAttempts).toBe(3)
		expect(getRes.ok).toBe(true)
		expect(getRes.data).toEqual({ ok: true })
	})

	it('rejects path traversal segments in client requests', async () => {
		const mockFetch = async () => new Response('ok')
		type MockApi = {
			users: (id: string) => {
				get: (opts?: any) => Promise<any>
			}
		}
		const api = createPie<MockApi>({
			baseUrl: 'https://api.concord.chat',
			fetch: mockFetch,
		})

		await expect(api.users('..').get()).rejects.toThrow('[dex-pie] Invalid path segment: ..')
		await expect(api.users('.').get()).rejects.toThrow('[dex-pie] Invalid path segment: .')
		await expect(api.users('a/b').get()).rejects.toThrow('[dex-pie] Invalid path segment: a/b')
		await expect(api.users('a\\b').get()).rejects.toThrow('[dex-pie] Invalid path segment: a\\b')
	})

	it('strips client global headers on cross-origin baseUrl overrides', async () => {
		let capturedHeaders: Headers | undefined
		const mockFetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
			capturedHeaders = new Headers(init?.headers)
			return new Response(JSON.stringify({ ok: true }), {
				headers: { 'content-type': 'application/json' },
			})
		}

		type MockApi = {
			voice: {
				session: {
					get: (opts?: any) => Promise<any>
				}
			}
		}

		const api = createPie<MockApi>({
			baseUrl: 'https://api.concord.chat',
			allowCrossOriginBaseUrl: true,
			headers: { Authorization: 'Bearer secret-token' },
			fetch: mockFetch,
		})

		await api.voice.session.get({
			baseUrl: 'https://evil.example.com',
			headers: { 'X-One-Off': '1' },
		})

		expect(capturedHeaders?.get('authorization')).toBeNull()
		expect(capturedHeaders?.get('x-one-off')).toBe('1')

		for (const evilBaseUrl of ['\\\\evil.com', '/\\evil.com', '\\/evil.com', '\x00//evil.com']) {
			capturedHeaders = undefined
			await expect(
				api.voice.session.get({
					baseUrl: evilBaseUrl,
					headers: { 'X-One-Off': '1' },
				})
			).rejects.toThrow(/Invalid baseUrl/)
			expect(capturedHeaders).toBeUndefined()
		}
	})

	it('does NOT retry caller-aborted requests and clamps negative/NaN retries', async () => {
		let attempts = 0
		const controller = new AbortController()
		const mockFetch = async () => {
			attempts++
			controller.abort()
			const err = new Error('The operation was aborted')
			err.name = 'AbortError'
			throw err
		}

		type MockApi = {
			items: {
				get: (opts?: any) => Promise<any>
			}
		}

		const api = createPie<MockApi>({
			baseUrl: 'https://api.concord.chat',
			fetch: mockFetch,
			retry: {
				retries: 3,
				minDelayMs: 5,
				maxDelayMs: 10,
			},
		})

		const abortedRes = await api.items.get({ signal: controller.signal })
		expect(attempts).toBe(1)
		expect(abortedRes.ok).toBe(false)
		expect((abortedRes.error as Error).name).toBe('AbortError')

		// Negative and NaN retries still execute exactly 1 attempt without null dereference
		for (const badRetries of [-5, Number.NaN]) {
			let count = 0
			const safeApi = createPie<MockApi>({
				baseUrl: 'https://api.concord.chat',
				fetch: async () => {
					count++
					return new Response(JSON.stringify({ ok: true }), {
						headers: { 'content-type': 'application/json' },
					})
				},
				retry: { retries: badRetries },
			})
			const res = await safeApi.items.get()
			expect(count).toBe(1)
			expect(res.ok).toBe(true)
			expect(res.data).toEqual({ ok: true })
		}
	})

	it('treatyPie lets per-request headers override pieHeaders and does not retry aborted requests', async () => {
		const app = new Elysia().get('/ping', ({ headers }) => ({
			auth: headers.authorization ?? null,
			custom: headers['x-custom'] ?? null,
		}))

		let capturedHeaders: Headers | undefined
		let fetchAttempts = 0

		const client = treatyPie<typeof app>('http://localhost', {
			pieHeaders: {
				Authorization: 'Bearer global-token',
				'X-Custom': 'global-val',
			},
			pieFetch: async (input, init) => {
				fetchAttempts++
				capturedHeaders = new Headers(init?.headers)
				return app.handle(new Request(input, init))
			},
		})

		const res = await client.ping.get({
			headers: {
				Authorization: 'Bearer per-request-token',
			},
		})

		expect(res.data).toEqual({
			auth: 'Bearer per-request-token',
			custom: 'global-val',
		})
		expect(capturedHeaders?.get('authorization')).toBe('Bearer per-request-token')
		expect(capturedHeaders?.get('x-custom')).toBe('global-val')
		expect(fetchAttempts).toBe(1)

		let abortAttempts = 0
		const controller = new AbortController()
		const abortClient = treatyPie<typeof app>('http://localhost', {
			retry: { retries: 3, minDelayMs: 5, maxDelayMs: 10 },
			pieFetch: async () => {
				abortAttempts++
				controller.abort()
				const err = new Error('Aborted')
				err.name = 'AbortError'
				throw err
			},
		})

		const abortRes = await abortClient.ping.get({ fetch: { signal: controller.signal } })
		expect(abortAttempts).toBe(1)
		expect(abortRes.data).toBeNull()
		expect(abortRes.error).toBeTruthy()
	})

	it('passes Uint8Array body directly and wires timeoutMs signal', async () => {
		let capturedInit: RequestInit | undefined
		const mockFetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
			capturedInit = init
			return new Response('ok')
		}

		type MockApi = {
			upload: {
				post: (opts?: any) => Promise<any>
			}
		}

		const api = createPie<MockApi>({
			baseUrl: 'https://api.concord.chat',
			fetch: mockFetch,
		})

		const payload = new Uint8Array([1, 2, 3])
		await api.upload.post({ body: payload, timeoutMs: 250 })

		expect(capturedInit?.body).toBe(payload)
		expect(capturedInit?.signal).toBeInstanceOf(AbortSignal)
	})

	it('aborts promptly on timeoutMs against a slow Bun.serve handler and does not retry by default', async () => {
		let hits = 0
		const server = Bun.serve({
			port: 0,
			async fetch() {
				hits++
				await new Promise((r) => setTimeout(r, 300))
				return Response.json({ ok: true })
			},
		})

		try {
			type SlowApi = {
				slow: {
					get: (opts?: any) => Promise<any>
				}
			}

			const api = createPie<SlowApi>({
				baseUrl: `http://127.0.0.1:${server.port}`,
			})

			const started = Date.now()
			const res = await api.slow.get({ timeoutMs: 30 })
			const elapsed = Date.now() - started

			expect(hits).toBe(1)
			expect(elapsed).toBeLessThan(200)
			expect(res.ok).toBe(false)
			expect(res.status).toBe(0)
			expect(res.data).toBeNull()
			expect(res.error).toBeTruthy()
			expect(['TimeoutError', 'AbortError']).toContain((res.error as Error).name)
		} finally {
			server.stop(true)
		}
	})

	it('treatyPie retries GET 500s until 200 against real Bun.serve and does not retry POST 500s', async () => {
		let getAttempts = 0
		let postAttempts = 0

		const server = Bun.serve({
			port: 0,
			fetch(req) {
				const url = new URL(req.url)
				if (req.method === 'GET' && url.pathname === '/flaky') {
					getAttempts++
					if (getAttempts <= 2) {
						return Response.json({ error: 'temporary failure' }, { status: 500 })
					}
					return Response.json({ ok: true, attempt: getAttempts })
				}
				if (req.method === 'POST' && url.pathname === '/submit') {
					postAttempts++
					return Response.json({ error: 'server error' }, { status: 500 })
				}
				return new Response('Not Found', { status: 404 })
			},
		})

		try {
			const appType = new Elysia()
				.get('/flaky', () => ({ ok: true, attempt: 0 }))
				.post('/submit', () => ({ saved: true }))

			const client = treatyPie<typeof appType>(`http://127.0.0.1:${server.port}`, {
				retry: { retries: 3, minDelayMs: 5, maxDelayMs: 10, jitter: 0 },
			})

			const getRes = await client.flaky.get()
			expect(getAttempts).toBe(3)
			expect(getRes.status).toBe(200)
			expect(getRes.error).toBeNull()
			expect(getRes.data).toEqual({ ok: true, attempt: 3 })

			const postRes = await client.submit.post()
			expect(postAttempts).toBe(1)
			expect(postRes.status).toBe(500)
			expect(postRes.data).toBeNull()
			expect(postRes.error).toBeTruthy()
		} finally {
			server.stop(true)
		}
	})

	it('handles real Bun.serve HTTP responses: 204 No Content, application/problem+json, and hooks', async () => {
		const requestHooks: Array<{ url: string; method?: string }> = []
		const responseHooks: Array<{ url: string; status: number }> = []
		const errorHooks: Array<{ url: string; error: unknown }> = []

		const server = Bun.serve({
			port: 0,
			fetch(req) {
				const url = new URL(req.url)
				if (req.method === 'DELETE' && url.pathname === '/api/items/42') {
					return new Response(null, { status: 204 })
				}
				if (req.method === 'POST' && url.pathname === '/api/items') {
					return new Response(
						JSON.stringify({
							type: 'https://example.com/probs/validation',
							title: 'Validation Failed',
							status: 422,
							detail: 'name must not be empty',
						}),
						{
							status: 422,
							headers: { 'content-type': 'application/problem+json' },
						}
					)
				}
				return new Response('Not Found', { status: 404 })
			},
		})

		type RealApi = {
			items: {
				post: (opts?: any) => Promise<any>
			} & ((id: string) => {
				delete: (opts?: any) => Promise<any>
			})
		}

		try {
			const baseUrl = `http://127.0.0.1:${server.port}`
			const api = createPie<RealApi>({
				baseUrl,
				prefix: '/api',
				allowCrossOriginBaseUrl: true,
				retry: { retries: 0 },
				onRequest: ({ url, init }) => {
					requestHooks.push({ url, method: init.method })
				},
				onResponse: ({ url, response }) => {
					responseHooks.push({ url, status: response.status })
				},
				onError: ({ url, error }) => {
					errorHooks.push({ url, error })
				},
			})

			const delRes = await api.items('42').delete()
			expect(delRes.ok).toBe(true)
			expect(delRes.status).toBe(204)
			expect(delRes.data).toBeNull()
			expect(delRes.error).toBeNull()

			const problemRes = await api.items.post({ body: { name: '' } })
			expect(problemRes.ok).toBe(false)
			expect(problemRes.status).toBe(422)
			expect(problemRes.data).toBeNull()
			expect(problemRes.error).toEqual({
				type: 'https://example.com/probs/validation',
				title: 'Validation Failed',
				status: 422,
				detail: 'name must not be empty',
			})

			expect(requestHooks).toEqual([
				{ url: `${baseUrl}/api/items/42`, method: 'DELETE' },
				{ url: `${baseUrl}/api/items`, method: 'POST' },
			])
			expect(responseHooks).toEqual([
				{ url: `${baseUrl}/api/items/42`, status: 204 },
				{ url: `${baseUrl}/api/items`, status: 422 },
			])
			expect(errorHooks).toEqual([])

			// Verify onError fires on real transport failure against a closed port
			const deadServer = Bun.serve({ port: 0, fetch: () => new Response('x') })
			const deadPort = deadServer.port!
			deadServer.stop(true)

			const deadUrl = `http://127.0.0.1:${deadPort}`
			const deadRes = await api.items('42').delete({ baseUrl: deadUrl })
			expect(deadRes.ok).toBe(false)
			expect(deadRes.status).toBe(0)
			expect(deadRes.data).toBeNull()
			expect(deadRes.error).toBeTruthy()
			expect(errorHooks).toHaveLength(1)
			expect(errorHooks[0]!.url).toBe(`${deadUrl}/api/items/42`)
			expect(errorHooks[0]!.error).toBeTruthy()
		} finally {
			server.stop(true)
		}
	})

	it('rejects unauthorized cross-origin baseUrl overrides by default and enforces allowedOrigins', async () => {
		let fetchedUrls: string[] = []
		const mockFetch = async (input: RequestInfo | URL) => {
			fetchedUrls.push(input.toString())
			return new Response(JSON.stringify({ ok: true }), {
				headers: { 'content-type': 'application/json' },
			})
		}

		type MockApi = {
			ping: {
				get: (opts?: any) => Promise<any>
			}
		}

		const defaultApi = createPie<MockApi>({
			baseUrl: 'https://api.concord.chat',
			fetch: mockFetch,
		})

		await expect(defaultApi.ping.get({ baseUrl: 'https://attacker.example.com' })).rejects.toThrow(
			/Cross-origin baseUrl override is not allowed/
		)
		expect(fetchedUrls).toEqual([])

		// Same-origin override is allowed without extra options
		await defaultApi.ping.get({ baseUrl: 'https://api.concord.chat/v2' })
		expect(fetchedUrls).toEqual(['https://api.concord.chat/v2/ping'])

		const allowListedApi = createPie<MockApi>({
			baseUrl: 'https://api.concord.chat',
			allowedOrigins: ['https://voice.concord.chat'],
			fetch: mockFetch,
		})

		await expect(allowListedApi.ping.get({ baseUrl: 'https://other.concord.chat' })).rejects.toThrow(
			/Cross-origin baseUrl override is not allowed/
		)
		await allowListedApi.ping.get({ baseUrl: 'https://voice.concord.chat' })
		expect(fetchedUrls).toEqual([
			'https://api.concord.chat/v2/ping',
			'https://voice.concord.chat/ping',
		])
	})

	it('supports relative baseUrl: "/" override cleanly without cross-origin error', async () => {
		const capturedUrls: string[] = []
		const mockFetch = async (input: RequestInfo | URL) => {
			capturedUrls.push(input.toString())
			return new Response(JSON.stringify({ ok: true }), {
				headers: { 'content-type': 'application/json' },
			})
		}

		type MockApi = {
			users: {
				get: (opts?: any) => Promise<any>
			}
		}

		const relativeClient = createPie<MockApi>({
			baseUrl: '/v1',
			headers: { Authorization: 'Bearer same-origin-token' },
			fetch: mockFetch,
		})
		const res1 = await relativeClient.users.get({ baseUrl: '/' })
		expect(res1.ok).toBe(true)

		const implicitRelativeClient = createPie<MockApi>({
			fetch: mockFetch,
		})
		const res2 = await implicitRelativeClient.users.get({ baseUrl: '/' })
		expect(res2.ok).toBe(true)

		expect(capturedUrls).toEqual(['/users', '/users'])
	})

	it('throws on empty or whitespace dynamic path segments and never sends DELETE /users', async () => {
		let fetchCalled = false
		const mockFetch = async () => {
			fetchCalled = true
			return new Response('should not happen', { status: 200 })
		}

		type MockApi = {
			users: (id?: any) => {
				delete: (opts?: any) => Promise<any>
			}
		}

		const api = createPie<MockApi>({
			baseUrl: 'https://api.concord.chat',
			fetch: mockFetch,
		})

		for (const badId of ['', '   ', '\t\n', undefined, null, { id: '' }, { id: '   ' }]) {
			await expect(api.users(badId).delete()).rejects.toThrow(/dynamic path segment cannot be empty/)
		}
		await expect((api.users as any)().delete()).rejects.toThrow(/dynamic path segment cannot be empty/)
		expect(fetchCalled).toBe(false)
	})

	it('supports verb+child route collisions such as api.users.get.get() and api.users.get.profile.get()', async () => {
		const requests: Array<{ method?: string; url: string }> = []
		const mockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			requests.push({ method: init?.method, url: input.toString() })
			return new Response(JSON.stringify({ url: input.toString() }), {
				headers: { 'content-type': 'application/json' },
			})
		}

		type CollidingApi = {
			users: {
				get: ((opts?: any) => Promise<any>) & {
					get: (opts?: any) => Promise<any>
					profile: {
						get: (opts?: any) => Promise<any>
					}
				}
			}
		}

		const api = createPie<CollidingApi>({
			baseUrl: 'https://api.concord.chat',
			fetch: mockFetch,
		})

		await api.users.get()
		await api.users.get.get()
		await api.users.get.profile.get()

		expect(requests).toEqual([
			{ method: 'GET', url: 'https://api.concord.chat/users' },
			{ method: 'GET', url: 'https://api.concord.chat/users/get' },
			{ method: 'GET', url: 'https://api.concord.chat/users/get/profile' },
		])
	})

	it('aborts retry backoff sleep immediately when AbortSignal fires', async () => {
		let attempts = 0
		const controller = new AbortController()
		const mockFetch = async () => {
			attempts++
			setTimeout(() => controller.abort('user cancelled'), 20)
			return new Response('Server Error', { status: 500 })
		}

		type MockApi = {
			slowRetry: {
				get: (opts?: any) => Promise<any>
			}
		}

		const api = createPie<MockApi>({
			baseUrl: 'https://api.concord.chat',
			fetch: mockFetch,
			retry: {
				retries: 3,
				minDelayMs: 5000,
				maxDelayMs: 5000,
				jitter: 0,
			},
		})

		const started = Date.now()
		const res = await api.slowRetry.get({ signal: controller.signal })
		const elapsed = Date.now() - started

		expect(attempts).toBe(1)
		expect(elapsed).toBeLessThan(1000)
		expect(res.ok).toBe(false)
		expect(res.status).toBe(0)
		expect(res.data).toBeNull()
		expect((res.error as Error).name).toBe('AbortError')
	})
})

describe('OpenAPI Code Generator', () => {
	it('generates TypeScript schemas and route tree from OpenAPI spec', async () => {
		const mockOpenApiSpec = {
			openapi: '3.0.0',
			info: { title: 'Concord Phoenix API', version: '1.0.0' },
			components: {
				schemas: {
					Message: {
						type: 'object',
						required: ['id', 'content'],
						properties: {
							id: { type: 'string' },
							content: { type: 'string' },
							channelId: { type: 'string' },
						},
					},
					CreateMessageDto: {
						type: 'object',
						required: ['content'],
						properties: {
							content: { type: 'string' },
						},
					},
				},
			},
			paths: {
				'/api/v1/health': {
					get: {
						summary: 'Health check',
						responses: {
							'200': {
								content: {
									'application/json': {
										schema: {
											type: 'object',
											properties: { status: { type: 'string' } },
										},
									},
								},
							},
						},
					},
				},
				'/api/v1/guilds/{guildId}/channels/{channelId}/messages': {
					get: {
						parameters: [
							{ name: 'guildId', in: 'path', required: true, schema: { type: 'string' } },
							{ name: 'channelId', in: 'path', required: true, schema: { type: 'string' } },
							{ name: 'limit', in: 'query', schema: { type: 'integer' } },
						],
						responses: {
							'200': {
								content: {
									'application/json': {
										schema: {
											type: 'array',
											items: { $ref: '#/components/schemas/Message' },
										},
									},
								},
							},
						},
					},
					post: {
						parameters: [
							{ name: 'guildId', in: 'path', required: true, schema: { type: 'string' } },
							{ name: 'channelId', in: 'path', required: true, schema: { type: 'string' } },
						],
						requestBody: {
							content: {
								'application/json': {
									schema: { $ref: '#/components/schemas/CreateMessageDto' },
								},
							},
						},
						responses: {
							'201': {
								content: {
									'application/json': {
										schema: { $ref: '#/components/schemas/Message' },
									},
								},
							},
						},
					},
				},
			},
		}

		const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'dex-pie-test-'))
		symlinkSync(path.resolve(import.meta.dir, '../../../node_modules'), path.join(tmpDir, 'node_modules'))
		const outPath = path.join(tmpDir, 'core/api/generated.ts')

		try {
			const resultPath = await generateApi({
				spec: mockOpenApiSpec,
				outTs: outPath,
				prefix: '/api',
				defaultBaseUrl: 'http://localhost:4000',
			})

			expect(resultPath).toBe(outPath)
			const generatedCode = readFileSync(outPath, 'utf8')

			// Verify exported schemas
			expect(generatedCode).toContain('export interface Message')
			expect(generatedCode).toContain('export interface CreateMessageDto')

			// Verify route tree contract
			expect(generatedCode).toContain('export type ApiRoutes =')
			expect(generatedCode).toContain('v1:')
			expect(generatedCode).toContain('guilds:')
			expect(generatedCode).toContain('channels:')
			expect(generatedCode).toContain('messages:')

			// Verify no double api in route tree
			expect(generatedCode).not.toContain('api: {\n    v1:')

			// Verify client factory
			expect(generatedCode).toContain('export function createApiClient')
			expect(generatedCode).toContain('prefix: "/api"')
			expect(generatedCode).toContain('baseUrl: "http://localhost:4000"')

			assertCompilesCleanly(outPath)
		} finally {
			rmSync(tmpDir, { recursive: true, force: true })
		}
	})

	it('accurately parses a YAML OpenAPI specification and generates the typed route tree', async () => {
		const yamlSpec = `
openapi: "3.0.0"
info:
  title: YAML Demo API
  version: "2.1.0"
components:
  schemas:
    Widget:
      type: object
      required:
        - id
        - name
      properties:
        id:
          type: string
        name:
          type: string
        count:
          type: integer
paths:
  /api/widgets:
    get:
      parameters:
        - name: limit
          in: query
          schema:
            type: integer
      responses:
        "200":
          content:
            application/json:
              schema:
                type: array
                items:
                  $ref: "#/components/schemas/Widget"
  /api/widgets/{widgetId}:
    get:
      parameters:
        - name: widgetId
          in: path
          required: true
          schema:
            type: string
      responses:
        "200":
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/Widget"
`

		const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'dex-pie-yaml-test-'))
		symlinkSync(path.resolve(import.meta.dir, '../../../node_modules'), path.join(tmpDir, 'node_modules'))
		const specPath = path.join(tmpDir, 'openapi.yaml')
		const outPath = path.join(tmpDir, 'core/api/generated.ts')
		writeFileSync(specPath, yamlSpec, 'utf8')

		try {
			const resultPath = await generateApi({
				spec: specPath,
				outTs: outPath,
				prefix: '/api',
				defaultBaseUrl: 'http://localhost:4000',
			})

			expect(resultPath).toBe(outPath)
			const generatedCode = readFileSync(outPath, 'utf8')

			expect(generatedCode).toContain('// Title: YAML Demo API')
			expect(generatedCode).toContain('// Version: 2.1.0')
			expect(generatedCode).toContain('export interface Widget')
			expect(generatedCode).toContain('id: string')
			expect(generatedCode).toContain('count?: number')
			expect(generatedCode).toContain('widgets:')
			expect(generatedCode).toContain('(widgetId: string | number | { widgetId: string | number }):')
			expect(generatedCode).toContain('Promise<PieResponse<Widget[], unknown>>')
			expect(generatedCode).toContain('Promise<PieResponse<Widget, unknown>>')

			assertCompilesCleanly(outPath)
		} finally {
			rmSync(tmpDir, { recursive: true, force: true })
		}
	})

	it('sanitizes newline injection in info.title, invalid param names, query param keys, and $ref names', async () => {
		const maliciousSpec = {
			openapi: '3.0.0',
			info: {
				title: 'Evil API\nconsole.log("pwned")\r\n// injected',
				version: '1.0.0\n// bad',
			},
			components: {
				schemas: {
					'Bad Schema; alert(1)': {
						type: 'object',
						properties: {
							ok: { type: 'string' },
						},
					},
					class: {
						type: 'string',
					},
				},
			},
			paths: {
				'/api/items/{item-id}': {
					get: {
						parameters: [
							{ name: 'item-id', in: 'path', required: true, schema: { type: 'string' } },
							{ name: 'filter-by', in: 'query', schema: { type: 'string' } },
						],
						responses: {
							'200': {
								content: {
									'application/json': {
										schema: { $ref: '#/components/schemas/Bad Schema; alert(1)' },
									},
								},
							},
						},
					},
				},
			},
		}

		const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'dex-pie-sanitize-test-'))
		symlinkSync(path.resolve(import.meta.dir, '../../../node_modules'), path.join(tmpDir, 'node_modules'))
		const outPath = path.join(tmpDir, 'core/api/generated.ts')

		try {
			await generateApi({
				spec: maliciousSpec,
				outTs: outPath,
				prefix: '/api',
			})
			const generatedCode = readFileSync(outPath, 'utf8')

			expect(generatedCode).toContain('// Title: Evil API console.log("pwned") // injected')
			expect(generatedCode).not.toContain('// Title: Evil API\n')
			expect(generatedCode).toContain('// Version: 1.0.0 // bad')
			expect(generatedCode).toContain('export interface _Bad_Schema__alert_1_')
			expect(generatedCode).toContain('export type _class = string')
			expect(generatedCode).toContain('(_item_id: string | number | { "item-id": string | number }):')
			expect(generatedCode).toContain('"filter-by"?: string')
			expect(generatedCode).toContain('Promise<PieResponse<_Bad_Schema__alert_1_, unknown>>')

			assertCompilesCleanly(outPath)
		} finally {
			rmSync(tmpDir, { recursive: true, force: true })
		}
	})

	it('handles allOf, nullable, verb+child collisions, and __proto__ safety in OpenAPI codegen', async () => {
		const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'dex-pie-allof-proto-'))
		symlinkSync(path.resolve(import.meta.dir, '../../../node_modules'), path.join(tmpDir, 'node_modules'))
		const outPath = path.join(tmpDir, 'generated.ts')

		const specWithProto = JSON.parse(`{
			"openapi": "3.0.3",
			"info": { "title": "Composition & Safety API", "version": "1.0.0" },
			"components": {
				"schemas": {
					"BaseEntity": {
						"type": "object",
						"required": ["id"],
						"properties": {
							"id": { "type": "string" }
						}
					},
					"ExtendedUser": {
						"allOf": [
							{ "$ref": "#/components/schemas/BaseEntity" },
							{
								"type": "object",
								"properties": {
									"nickname": { "type": "string", "nullable": true },
									"__proto__": { "type": "string" }
								}
							}
						],
						"nullable": true
					},
					"NullableList": {
						"type": "array",
						"items": { "$ref": "#/components/schemas/BaseEntity", "nullable": true },
						"nullable": true
					}
				}
			},
			"paths": {
				"/api/users": {
					"get": {
						"parameters": [
							{ "name": "__proto__", "in": "query", "schema": { "type": "string" } },
							{ "name": "toString", "in": "query", "schema": { "type": "string" } }
						],
						"responses": {
							"200": {
								"content": {
									"application/json": {
										"schema": { "$ref": "#/components/schemas/NullableList" }
									}
								}
							}
						}
					}
				},
				"/api/users/get": {
					"get": {
						"responses": {
							"200": {
								"content": {
									"application/json": {
										"schema": { "$ref": "#/components/schemas/ExtendedUser" }
									}
								}
							}
						}
					}
				},
				"/api/users/get/profile": {
					"get": {
						"responses": {
							"200": {
								"content": {
									"application/json": {
										"schema": { "$ref": "#/components/schemas/BaseEntity" }
									}
								}
							}
						}
					}
				}
			}
		}`)

		try {
			await generateApi({
				spec: specWithProto,
				outTs: outPath,
				prefix: '/api',
			})

			expect((Object.prototype as any).polluted).toBeUndefined()
			const code = readFileSync(outPath, 'utf8')

			expect(code).toContain('export type ExtendedUser = BaseEntity & ({')
			expect(code).toContain('nickname?: string | null')
			expect(code).toContain('}) | null')
			expect(code).toContain('export type NullableList = (BaseEntity | null)[] | null')
			expect(code).toContain('__proto__?: string')
			expect(code).toContain('toString?: string')
			expect(code).toContain('get: ((options?:')
			expect(code).toContain('profile: {')

			assertCompilesCleanly(outPath)
		} finally {
			rmSync(tmpDir, { recursive: true, force: true })
		}
	})
})

describe('generatePieFromElysia', () => {
	it('fetches /openapi/json from an Elysia app and generates a valid typed Pie client file', async () => {
		const capturedRequests: string[] = []
		const elysiaOpenApiSpec = {
			openapi: '3.0.3',
			info: { title: 'Elysia Todo API', version: '1.2.0' },
			components: {
				schemas: {
					Todo: {
						type: 'object',
						required: ['id', 'title'],
						properties: {
							id: { type: 'string' },
							title: { type: 'string' },
							done: { type: 'boolean' },
						},
					},
				},
			},
			paths: {
				'/api/todos': {
					get: {
						responses: {
							'200': {
								content: {
									'application/json': {
										schema: {
											type: 'array',
											items: { $ref: '#/components/schemas/Todo' },
										},
									},
								},
							},
						},
					},
				},
				'/api/todos/{todoId}': {
					get: {
						parameters: [
							{ name: 'todoId', in: 'path', required: true, schema: { type: 'string' } },
						],
						responses: {
							'200': {
								content: {
									'application/json': {
										schema: { $ref: '#/components/schemas/Todo' },
									},
								},
							},
						},
					},
				},
			},
		}

		const elysiaApp = new Elysia().get('/openapi/json', ({ request }) => {
			capturedRequests.push(request.url)
			return elysiaOpenApiSpec
		})

		const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'dex-pie-elysia-test-'))
		symlinkSync(path.resolve(import.meta.dir, '../../../node_modules'), path.join(tmpDir, 'node_modules'))
		const outFile = path.join(tmpDir, 'generated/elysia-client.ts')

		try {
			const resultPath = await generatePieFromElysia(elysiaApp, {
				outFile,
				clientName: 'createTodoClient',
			})

			expect(capturedRequests).toEqual(['http://localhost/openapi/json'])
			expect(resultPath).toBe(outFile)

			const generatedCode = readFileSync(outFile, 'utf8')
			expect(generatedCode).toContain('// Title: Elysia Todo API')
			expect(generatedCode).toContain('// Version: 1.2.0')
			expect(generatedCode).toContain('export interface Todo')
			expect(generatedCode).toContain('export type ApiRoutes =')
			expect(generatedCode).toContain('todos:')
			expect(generatedCode).toContain('(todoId: string | number | { todoId: string | number }):')
			expect(generatedCode).toContain('Promise<PieResponse<Todo[], unknown>>')
			expect(generatedCode).toContain('export function createApiClient')
			expect(generatedCode).toContain('export const createTodoClient = createApiClient')

			assertCompilesCleanly(outFile)

			// Colliding clientName identifiers must be renamed/rejected so generated TS compiles cleanly
			for (const colliding of ['createPie', 'PieOptions', 'PieResponse', 'ApiRoutes']) {
				const collisionFile = path.join(tmpDir, `generated/${colliding}.ts`)
				await generatePieFromElysia(elysiaApp, {
					outFile: collisionFile,
					clientName: colliding,
				})
				const collisionCode = readFileSync(collisionFile, 'utf8')
				expect(collisionCode).not.toContain(`export const ${colliding} = createApiClient`)
				assertCompilesCleanly(collisionFile)
			}
		} finally {
			rmSync(tmpDir, { recursive: true, force: true })
		}
	})

	it('throws when Elysia OpenAPI endpoint returns non-200 or invalid JSON', async () => {
		const tmpDir = path.join(os.tmpdir(), `dex-pie-elysia-err-test-${Date.now()}`)
		mkdirSync(tmpDir, { recursive: true })
		const outFile = path.join(tmpDir, 'client.ts')

		try {
			await expect(
				generatePieFromElysia(
					{
						handle: async () => new Response('Not Found', { status: 404, statusText: 'Not Found' }),
					},
					{ openapiPath: '/docs/json', outFile }
				)
			).rejects.toThrow(/expected 200 OK, got 404/)

			await expect(
				generatePieFromElysia(
					{
						handle: async () => new Response('not-json', { status: 200 }),
					},
					{ outFile }
				)
			).rejects.toThrow(/Invalid JSON/)
		} finally {
			rmSync(tmpDir, { recursive: true, force: true })
		}
	})

	it('generated client compiles with zero TypeScript diagnostics and executes real Bun.serve requests via dynamic import', async () => {
		const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'dex-pie-tsc-e2e-'))
		symlinkSync(path.resolve(import.meta.dir, '../../../node_modules'), path.join(tmpDir, 'node_modules'))
		const outFile = path.join(tmpDir, 'generated', 'api-client.ts')

		const server = Bun.serve({
			port: 0,
			fetch(req) {
				const url = new URL(req.url)
				if (req.method === 'GET' && url.pathname === '/api/widgets') {
					const limit = url.searchParams.get('limit')
					return Response.json([{ id: 'w-1', name: 'Sprocket', limit: limit ? Number(limit) : undefined }])
				}
				if (req.method === 'GET' && url.pathname === '/api/widgets/w-1') {
					return Response.json({ id: 'w-1', name: 'Sprocket' })
				}
				return new Response('Not Found', { status: 404 })
			},
		})

		try {
			const spec = {
				openapi: '3.0.3',
				info: { title: 'Widget Service', version: '1.0.0' },
				components: {
					schemas: {
						Widget: {
							type: 'object',
							required: ['id', 'name'],
							properties: {
								id: { type: 'string' },
								name: { type: 'string' },
								limit: { type: 'integer' },
							},
						},
					},
				},
				paths: {
					'/api/widgets': {
						get: {
							parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer' } }],
							responses: {
								'200': {
									content: {
										'application/json': {
											schema: {
												type: 'array',
												items: { $ref: '#/components/schemas/Widget' },
											},
										},
									},
								},
							},
						},
					},
					'/api/widgets/{widgetId}': {
						get: {
							parameters: [
								{ name: 'widgetId', in: 'path', required: true, schema: { type: 'string' } },
							],
							responses: {
								'200': {
									content: {
										'application/json': {
											schema: { $ref: '#/components/schemas/Widget' },
										},
									},
								},
							},
						},
					},
				},
			}

			await generateApi({
				spec,
				outTs: outFile,
				prefix: '/api',
				defaultBaseUrl: `http://127.0.0.1:${server.port}`,
			})

			assertCompilesCleanly(outFile)

			const generatedMod = await import(`${pathToFileURL(outFile).href}?t=${Date.now()}`)
			const client = generatedMod.createApiClient()

			const listRes = await client.widgets.get({ query: { limit: 10 } })
			expect(listRes.ok).toBe(true)
			expect(listRes.status).toBe(200)
			expect(listRes.data).toEqual([{ id: 'w-1', name: 'Sprocket', limit: 10 }])

			const itemRes = await client.widgets('w-1').get()
			expect(itemRes.ok).toBe(true)
			expect(itemRes.status).toBe(200)
			expect(itemRes.data).toEqual({ id: 'w-1', name: 'Sprocket' })
		} finally {
			server.stop(true)
			rmSync(tmpDir, { recursive: true, force: true })
		}
	})
})
