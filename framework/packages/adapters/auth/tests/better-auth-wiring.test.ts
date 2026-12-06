import { afterEach, describe, expect, it, mock } from 'bun:test'
import { Elysia } from 'elysia'
import { createAuthAdapter } from '../src/index.ts'

type BetterAuthFactory = (opts: Record<string, unknown>) => unknown
let activeBetterAuthFactory: BetterAuthFactory | null = null

mock.module('better-auth', () => ({
	betterAuth(opts: Record<string, unknown>) {
		if (!activeBetterAuthFactory) {
			throw new Error(
				"Missing optional dependency 'better-auth'. Run 'dex construct' to install better-auth and configure authentication."
			)
		}
		return activeBetterAuthFactory(opts)
	},
}))

describe('@dex/adapter-auth better-auth wiring', () => {
	afterEach(() => {
		activeBetterAuthFactory = null
	})

	it('forwards config options and coalesces concurrent getAuth() calls', async () => {
		const capturedOptions: Array<Record<string, unknown>> = []
		let initCount = 0

		const fakeDb = { kind: 'drizzle-db' }
		const fakePlugins = [{ id: 'two-factor' }]
		const trustedOrigins = ['https://app.dex.test']
		const sessionCfg = { expiresIn: 3600, cookieCache: { enabled: true, strategy: 'jwt' as const } }
		const advancedCfg = { cookiePrefix: 'dex_', useSecureCookies: true }
		const socialProviders = { github: { clientId: 'gh-id', clientSecret: 'gh-secret' } }

		const sharedInstance = {
			handler: async () => new Response('ok'),
			api: {
				getSession: async () => null,
			},
		}

		activeBetterAuthFactory = (opts) => {
			initCount += 1
			capturedOptions.push(opts)
			return sharedInstance
		}

		const auth = createAuthAdapter({
			basePath: '/auth',
			secret: 'super-strong-better-auth-secret-32chars',
			baseURL: 'https://api.dex.test',
			database: fakeDb,
			trustedOrigins,
			session: sessionCfg,
			advanced: advancedCfg,
			socialProviders,
			plugins: fakePlugins,
		})

		const [a1, a2, a3] = await Promise.all([auth.getAuth(), auth.getAuth(), auth.getAuth()])
		expect(initCount).toBe(1)
		expect(a1).toBe(sharedInstance)
		expect(a2).toBe(sharedInstance)
		expect(a3).toBe(sharedInstance)

		expect(capturedOptions).toHaveLength(1)
		expect(capturedOptions[0]).toEqual({
			basePath: '/auth',
			secret: 'super-strong-better-auth-secret-32chars',
			baseURL: 'https://api.dex.test',
			database: fakeDb,
			trustedOrigins,
			session: sessionCfg,
			advanced: advancedCfg,
			socialProviders,
			plugins: fakePlugins,
		})
	})

	it('restores basePath for /auth root and /auth/sign-in?next=/app in mounted Elysia and direct handler', async () => {
		const seenUrls: string[] = []
		const seenHeaders: Array<string | null> = []

		activeBetterAuthFactory = () => ({
			handler: async (req: Request) => {
				seenUrls.push(req.url)
				return Response.json({ url: req.url })
			},
			api: {
				getSession: async ({ headers }: { headers: Headers }) => {
					seenHeaders.push(headers.get('cookie'))
					if (headers.get('cookie') === 'dex_session=valid') {
						return { user: { id: 'u_42' } }
					}
					return undefined
				},
			},
		})

		const auth = createAuthAdapter({
			basePath: '/auth',
			secret: 'super-strong-better-auth-secret-32chars',
		})

		const app = new Elysia()
			.use(auth.elysiaPlugin())
			.get('/whoami', ({ session }) => ({ session }))

		// Elysia .mount('/auth', ...) strips '/auth' before passing req to mountedHandler,
		// so withRestoredBasePath(..., forceRestore=true) must restore '/auth' and '/auth/sign-in?next=/app'.
		const rootRes = await app.handle(new Request('http://localhost/auth'))
		expect(rootRes.status).toBe(200)
		expect(await rootRes.json()).toEqual({ url: 'http://localhost/auth' })

		const signInRes = await app.handle(new Request('http://localhost/auth/sign-in?next=/app'))
		expect(signInRes.status).toBe(200)
		expect(await signInRes.json()).toEqual({ url: 'http://localhost/auth/sign-in?next=/app' })

		// Direct auth.handler() restores missing basePath when needed and preserves already-prefixed paths
		const directMissingPrefix = await auth.handler(
			new Request('http://localhost/sign-in?next=/app')
		)
		expect(await directMissingPrefix.json()).toEqual({
			url: 'http://localhost/auth/sign-in?next=/app',
		})

		const directAlreadyPrefixed = await auth.handler(
			new Request('http://localhost/auth/sign-in?next=/app')
		)
		expect(await directAlreadyPrefixed.json()).toEqual({
			url: 'http://localhost/auth/sign-in?next=/app',
		})

		expect(seenUrls).toEqual([
			'http://localhost/auth',
			'http://localhost/auth/sign-in?next=/app',
			'http://localhost/auth/sign-in?next=/app',
			'http://localhost/auth/sign-in?next=/app',
		])

		// getSession(req) forwards req.headers to better-auth api.getSession({ headers })
		const validSession = await auth.getSession(
			new Request('http://localhost/whoami', {
				headers: { cookie: 'dex_session=valid' },
			})
		)
		expect(validSession).toEqual({ user: { id: 'u_42' } })

		const missingSession = await auth.getSession(new Request('http://localhost/whoami'))
		expect(missingSession).toBeNull()
		expect(seenHeaders).toEqual(['dex_session=valid', null])
	})
})
