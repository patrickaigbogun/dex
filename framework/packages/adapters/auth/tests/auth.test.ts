import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { Elysia } from 'elysia'
import {
	createAuthAdapter,
	resolveAuthBaseURL,
	resolveAuthSecret,
	type DexAuthProvider,
} from '../src/index.ts'

describe('@dex/adapter-auth', () => {
	let prevSecret: string | undefined
	let prevUrl: string | undefined

	beforeEach(() => {
		prevSecret = Bun.env.BETTER_AUTH_SECRET
		prevUrl = Bun.env.BETTER_AUTH_URL
		delete Bun.env.BETTER_AUTH_SECRET
		delete Bun.env.BETTER_AUTH_URL
	})

	afterEach(() => {
		if (prevSecret === undefined) {
			delete Bun.env.BETTER_AUTH_SECRET
		} else {
			Bun.env.BETTER_AUTH_SECRET = prevSecret
		}
		if (prevUrl === undefined) {
			delete Bun.env.BETTER_AUTH_URL
		} else {
			Bun.env.BETTER_AUTH_URL = prevUrl
		}
	})

	it('resolves env lazily and does not read BETTER_AUTH_SECRET at creation time', async () => {
		const auth = createAuthAdapter()
		expect(resolveAuthSecret()).toBeUndefined()
		expect(resolveAuthBaseURL()).toBeUndefined()

		Bun.env.BETTER_AUTH_SECRET = 'lazy-secret-value'
		Bun.env.BETTER_AUTH_URL = 'http://localhost:3000'
		expect(resolveAuthSecret()).toBe('lazy-secret-value')
		expect(resolveAuthBaseURL()).toBe('http://localhost:3000')

		expect(resolveAuthSecret({ secret: 'override-secret' })).toBe('override-secret')
		expect(resolveAuthSecret({ secret: () => 'fn-secret' })).toBe('fn-secret')

		await expect(auth.getAuth()).rejects.toThrow("Run 'dex construct'")
	})

	it('mounts custom provider on Elysia at /api/auth and resolves getSession', async () => {
		const provider: DexAuthProvider = {
			handler: (req) => {
				const url = new URL(req.url)
				return Response.json({
					handled: true,
					method: req.method,
					path: url.pathname,
				})
			},
			getSession: async (req) => {
				const authHeader = req.headers.get('authorization')
				if (authHeader === 'Bearer valid-token') {
					return { user: { id: 'u_1', email: 'alice@example.com' } }
				}
				return null
			},
		}

		const auth = createAuthAdapter({ provider })
		expect(await auth.getAuth()).toBe(provider)
		expect(await auth.getSession(new Request('http://localhost/me'))).toBeNull()
		expect(
			await auth.getSession(
				new Request('http://localhost/me', {
					headers: { authorization: 'Bearer valid-token' },
				})
			)
		).toEqual({ user: { id: 'u_1', email: 'alice@example.com' } })

		const app = new Elysia()
			.use(auth.elysiaPlugin())
			.get('/private', ({ session }) => ({ ok: true, session }), { requireAuth: true })
			.get('/public', ({ session }) => ({ ok: true, session }))

		const authRes = await app.handle(new Request('http://localhost/api/auth/session'))
		expect(authRes.status).toBe(200)
		expect(await authRes.json()).toEqual({
			handled: true,
			method: 'GET',
			path: '/session',
		})

		const unauthPrivate = await app.handle(new Request('http://localhost/private'))
		expect(unauthPrivate.status).toBe(401)
		expect(await unauthPrivate.json()).toEqual({ error: 'Unauthorized' })

		const authPrivate = await app.handle(
			new Request('http://localhost/private', {
				headers: { authorization: 'Bearer valid-token' },
			})
		)
		expect(authPrivate.status).toBe(200)
		expect(await authPrivate.json()).toEqual({
			ok: true,
			session: { user: { id: 'u_1', email: 'alice@example.com' } },
		})

		const publicRes = await app.handle(new Request('http://localhost/public'))
		expect(publicRes.status).toBe(200)
		expect(await publicRes.json()).toEqual({
			ok: true,
			session: null,
		})
	})

	it('respects custom basePath when mounting elysiaPlugin', async () => {
		const provider: DexAuthProvider = {
			handler: (req) => Response.json({ path: new URL(req.url).pathname }),
			getSession: async () => null,
		}

		const auth = createAuthAdapter({ basePath: '/auth/', provider })
		const app = new Elysia().use(auth.elysiaPlugin())

		const res = await app.handle(new Request('http://localhost/auth/login', { method: 'POST' }))
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ path: '/login' })
	})

	it("accepts string provider: 'better-auth' without crashing with provider.handler is not a function", async () => {
		const auth = createAuthAdapter({ provider: 'better-auth' as any })
		await expect(auth.getAuth()).rejects.toThrow("Run 'dex construct'")
		await expect(auth.handler(new Request('http://localhost/api/auth/session'))).rejects.toThrow(
			"Run 'dex construct'"
		)
		await expect(auth.getSession(new Request('http://localhost/me'))).rejects.toThrow(
			"Run 'dex construct'"
		)
	})

	it("rejects basePath === '/' with a clear error", () => {
		expect(() => createAuthAdapter({ basePath: '/' })).toThrow(/basePath/i)
		expect(() => createAuthAdapter({ basePath: '' })).toThrow(/basePath/i)
	})

	it('catches transient getSession() errors in derive and falls back to session: null', async () => {
		const originalConsoleError = console.error
		const loggedErrors: unknown[][] = []
		console.error = (...args: unknown[]) => {
			loggedErrors.push(args)
		}

		try {
			const provider: DexAuthProvider = {
				handler: () => Response.json({ ok: true }),
				getSession: async () => {
					throw new Error('Transient DB hiccup')
				},
			}

			const auth = createAuthAdapter({ provider })
			const app = new Elysia()
				.use(auth.elysiaPlugin())
				.get('/public', ({ session }) => ({ ok: true, session }))
				.get('/private', ({ session }) => ({ ok: true, session }), { requireAuth: true })

			const pubRes = await app.handle(new Request('http://localhost/public'))
			expect(pubRes.status).toBe(200)
			expect(await pubRes.json()).toEqual({ ok: true, session: null })

			const privRes = await app.handle(new Request('http://localhost/private'))
			expect(privRes.status).toBe(401)
			expect(loggedErrors.length).toBeGreaterThanOrEqual(2)
		} finally {
			console.error = originalConsoleError
		}
	})
})
