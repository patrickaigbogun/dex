import { describe, expect, it } from 'bun:test'
import { Elysia } from 'elysia'
import {
	createProdServer,
	defineConfig,
	defineServerConfig,
	dexMacros,
	mountWebHandler,
	normalizeConfig,
} from '../src/index'

describe('@dex/core v0.6.2 macros and web handler mounting', () => {
	it('sets Cache-Control declaratively with dexMacros() cache option object', async () => {
		const app = new Elysia()
			.use(dexMacros())
			.get('/posts', () => ({ ok: true }), {
				cache: { maxAge: 60, swr: 300 },
			})
			.get('/short', () => 'cached', {
				cache: 120,
			})
			.get('/zero', () => 'zero', {
				cache: { maxAge: 0 },
			})
			.get('/uncached', () => 'raw')

		const postsRes = await app.handle(new Request('http://localhost/posts'))
		expect(postsRes.status).toBe(200)
		expect(postsRes.headers.get('cache-control')).toBe('public, max-age=60, stale-while-revalidate=300')
		expect(await postsRes.json()).toEqual({ ok: true })

		const shortRes = await app.handle(new Request('http://localhost/short'))
		expect(shortRes.status).toBe(200)
		expect(shortRes.headers.get('cache-control')).toBe('public, max-age=120')
		expect(await shortRes.text()).toBe('cached')

		const zeroRes = await app.handle(new Request('http://localhost/zero'))
		expect(zeroRes.status).toBe(200)
		expect(zeroRes.headers.get('cache-control')).toBe('public, max-age=0')

		const uncachedRes = await app.handle(new Request('http://localhost/uncached'))
		expect(uncachedRes.status).toBe(200)
		expect(uncachedRes.headers.get('cache-control')).toBeNull()
	})

	it('mounts a Web Standard handler at /auth with mountWebHandler()', async () => {
		const app = new Elysia()
		const returned = mountWebHandler(app, '/auth', (req: Request) => {
			const url = new URL(req.url)
			return new Response(`ok:${req.method}:${url.pathname}`, { status: 200 })
		})
		expect(returned).toBe(app)

		const rootRes = await app.handle(new Request('http://localhost/auth'))
		expect(rootRes.status).toBe(200)
		expect(await rootRes.text()).toBe('ok:GET:/')

		const subRes = await app.handle(
			new Request('http://localhost/auth/session', { method: 'POST' })
		)
		expect(subRes.status).toBe(200)
		expect(await subRes.text()).toBe('ok:POST:/session')
	})

	it('normalizes prefix without leading slash or with trailing slash in mountWebHandler()', async () => {
		const app = new Elysia()
		mountWebHandler(app, 'webhooks/', async (req: Request) => {
			return Response.json({ path: new URL(req.url).pathname })
		})

		const res = await app.handle(new Request('http://localhost/webhooks/stripe', { method: 'POST' }))
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ path: '/stripe' })
	})

	it('preserves server.compression and server.csrf config options', () => {
		const cfg = normalizeConfig(
			defineConfig({
				server: defineServerConfig({
					compression: { threshold: 2048 },
					csrf: {
						secret: 'test-secret',
						cookieName: 'custom_csrf',
						headerName: 'x-custom-csrf',
						ignorePaths: ['/api/webhook'],
					},
				}),
			})
		)

		expect(cfg.server?.compression).toEqual({ threshold: 2048 })
		expect(cfg.server?.csrf).toEqual({
			secret: 'test-secret',
			cookieName: 'custom_csrf',
			headerName: 'x-custom-csrf',
			ignorePaths: ['/api/webhook'],
		})
	})

	it('dexMacros does NOT set Cache-Control: public on 4xx/5xx error responses or invalid maxAge/swr', async () => {
		const app = new Elysia()
			.use(dexMacros())
			.get('/not-found', ({ set }) => {
				set.status = 404
				return { error: 'not found' }
			}, { cache: 60 })
			.get('/symbolic-err', ({ set }) => {
				set.status = 'Internal Server Error'
				return { error: 'boom' }
			}, { cache: { maxAge: 60, swr: 120 } })
			.get('/response-500', () => new Response('fail', { status: 500 }), { cache: 60 })
			.get('/throws', () => {
				throw new Error('crash')
			}, { cache: 60 })
			.get('/invalid-neg', () => 'ok', { cache: -10 })
			.get('/invalid-swr', () => 'ok', { cache: { maxAge: 60, swr: Number.NaN } })

		for (const [pathname, expectedStatus] of [
			['/not-found', 404],
			['/symbolic-err', 500],
			['/response-500', 500],
			['/throws', 500],
		] as const) {
			const res = await app.handle(new Request(`http://localhost${pathname}`))
			expect(res.status).toBe(expectedStatus)
			expect(res.headers.get('cache-control') ?? '').not.toContain('public')
		}

		const negRes = await app.handle(new Request('http://localhost/invalid-neg'))
		expect(negRes.status).toBe(200)
		expect(negRes.headers.get('cache-control')).toBeNull()

		const nanRes = await app.handle(new Request('http://localhost/invalid-swr'))
		expect(nanRes.status).toBe(200)
		expect(nanRes.headers.get('cache-control')).toBeNull()
	})

	it('resolves export const api in createProdServer', async () => {
		const app = await createProdServer({
			config: defineConfig({ server: defineServerConfig({ compression: false }) }),
			apiModule: {
				api: () => new Elysia().get('/ping', () => ({ pong: true })),
			},
		})

		const res = await app.handle(new Request('http://localhost/api/ping'))
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ pong: true })
	})
})
