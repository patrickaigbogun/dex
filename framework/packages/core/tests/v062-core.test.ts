import { describe, expect, it } from 'bun:test'
import { Elysia } from 'elysia'
import {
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
					csrf: { secret: 'test-secret', ignorePaths: ['/api/webhook'] },
				}),
			})
		)

		expect(cfg.server?.compression).toEqual({ threshold: 2048 })
		expect(cfg.server?.csrf).toEqual({
			secret: 'test-secret',
			ignorePaths: ['/api/webhook'],
		})
	})
})
