import { afterAll, describe, expect, it, spyOn } from 'bun:test'
import React from 'react'
import { Elysia } from 'elysia'
import path from 'node:path'
import os from 'node:os'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { useLoaderData } from '@dex/router/client'
import {
	createDexRenderer,
	dexCompression,
	dexCsrf,
	dexDevConsoleRouter,
	dexSpaFallback,
	injectDevConsoleScript,
} from '../src/index'

function extractCookiePair(setCookie: string | null, name: string): string | null {
	if (!setCookie) return null
	const firstPart = setCookie.split(';')[0]?.trim() ?? ''
	if (!firstPart.startsWith(`${name}=`)) return null
	return firstPart.slice(name.length + 1)
}

describe('dexCsrf', () => {
	const secret = 'test-csrf-secret-v062'

	const makeApp = () =>
		new Elysia()
			.use(dexCsrf({ secret, ignorePaths: ['/api/webhook'] }))
			.get('/hello', () => 'ok')
			.post('/submit', () => ({ saved: true }))
			.put('/submit', () => ({ updated: true }))
			.delete('/submit', () => ({ deleted: true }))
			.post('/__dev/console', () => 'dev-ok')
			.post('/api/webhook/stripe', () => 'webhook-ok')

	it('issues a CSRF cookie on GET when missing, and does not reissue if already present', async () => {
		const app = makeApp()

		const res1 = await app.handle(new Request('http://localhost/hello'))
		expect(res1.status).toBe(200)
		const setCookie = res1.headers.get('set-cookie')
		expect(setCookie).toContain('dex_csrf=')
		expect(setCookie).toContain('Path=/')
		expect(setCookie).toContain('SameSite=Lax')

		const token = extractCookiePair(setCookie, 'dex_csrf')
		expect(token).toBeTruthy()
		expect(Bun.CSRF.verify(token!, { secret })).toBe(true)

		const res2 = await app.handle(
			new Request('http://localhost/hello', {
				headers: { cookie: `dex_csrf=${token}` },
			})
		)
		expect(res2.status).toBe(200)
		expect(res2.headers.get('set-cookie')).toBeNull()
	})

	it('rejects mutating requests without a valid token with 403', async () => {
		const app = makeApp()

		const noToken = await app.handle(
			new Request('http://localhost/submit', { method: 'POST' })
		)
		expect(noToken.status).toBe(403)
		expect(await noToken.text()).toBe('Invalid CSRF token')

		const badToken = await app.handle(
			new Request('http://localhost/submit', {
				method: 'PUT',
				headers: { 'x-csrf-token': 'not-a-valid-token' },
			})
		)
		expect(badToken.status).toBe(403)
		expect(await badToken.text()).toBe('Invalid CSRF token')
	})

	it('allows mutating requests with valid token in header or cookie, and ignores /__dev/ and ignorePaths', async () => {
		const app = makeApp()

		const getRes = await app.handle(new Request('http://localhost/hello'))
		const token = extractCookiePair(getRes.headers.get('set-cookie'), 'dex_csrf')!

		const postWithHeader = await app.handle(
			new Request('http://localhost/submit', {
				method: 'POST',
				headers: { 'x-csrf-token': token },
			})
		)
		expect(postWithHeader.status).toBe(200)
		expect(await postWithHeader.json()).toEqual({ saved: true })

		const delWithCookie = await app.handle(
			new Request('http://localhost/submit', {
				method: 'DELETE',
				headers: { cookie: `dex_csrf=${token}` },
			})
		)
		expect(delWithCookie.status).toBe(200)
		expect(await delWithCookie.json()).toEqual({ deleted: true })

		const badHeaderWithGoodCookie = await app.handle(
			new Request('http://localhost/submit', {
				method: 'POST',
				headers: {
					'x-csrf-token': 'tampered',
					cookie: `dex_csrf=${token}`,
				},
			})
		)
		expect(badHeaderWithGoodCookie.status).toBe(403)

		const devPost = await app.handle(
			new Request('http://localhost/__dev/console', { method: 'POST' })
		)
		expect(devPost.status).toBe(200)

		const webhookPost = await app.handle(
			new Request('http://localhost/api/webhook/stripe', { method: 'POST' })
		)
		expect(webhookPost.status).toBe(200)
	})
})

describe('dexCompression', () => {
	const largeText = 'dex-compression-payload-'.repeat(100)
	const largeObj = { items: Array.from({ length: 80 }, (_, i) => ({ id: i, label: `item-${i}` })) }

	const makeApp = (threshold?: number) =>
		new Elysia()
			.use(dexCompression(threshold !== undefined ? { threshold } : undefined))
			.get('/small', () => 'tiny')
			.get('/large-text', ({ set }) => {
				set.headers['x-custom'] = 'kept'
				return largeText
			})
			.get('/large-json', ({ set }) => {
				set.status = 201
				return largeObj
			})
			.get('/stream', () => new Response(largeText, { headers: { 'content-type': 'text/plain' } }))
			.get('/pre-encoded', ({ set }) => {
				set.headers['content-encoding'] = 'br'
				return largeText
			})

	it('compresses payloads above threshold with zstd when accepted', async () => {
		const app = makeApp()

		const res = await app.handle(
			new Request('http://localhost/large-text', {
				headers: { 'accept-encoding': 'gzip, deflate, zstd' },
			})
		)
		expect(res.status).toBe(200)
		expect(res.headers.get('content-encoding')).toBe('zstd')
		expect(res.headers.get('vary')).toBe('Accept-Encoding')
		expect(res.headers.get('x-custom')).toBe('kept')

		const compressed = new Uint8Array(await res.arrayBuffer())
		const decompressed = Buffer.from(Bun.zstdDecompressSync(compressed)).toString('utf8')
		expect(decompressed).toBe(largeText)
	})

	it('compresses JSON payloads above threshold with gzip when zstd is not accepted', async () => {
		const app = makeApp()

		const res = await app.handle(
			new Request('http://localhost/large-json', {
				headers: { 'accept-encoding': 'gzip, deflate' },
			})
		)
		expect(res.status).toBe(201)
		expect(res.headers.get('content-encoding')).toBe('gzip')
		expect(res.headers.get('vary')).toBe('Accept-Encoding')
		expect(res.headers.get('content-type')).toContain('application/json')

		const compressed = new Uint8Array(await res.arrayBuffer())
		const decompressed = Buffer.from(Bun.gunzipSync(compressed)).toString('utf8')
		expect(JSON.parse(decompressed)).toEqual(largeObj)
	})

	it('skips payloads below threshold, Response instances, and pre-encoded responses', async () => {
		const app = makeApp()

		const smallRes = await app.handle(
			new Request('http://localhost/small', {
				headers: { 'accept-encoding': 'zstd, gzip' },
			})
		)
		expect(smallRes.status).toBe(200)
		expect(smallRes.headers.get('content-encoding')).toBeNull()
		expect(await smallRes.text()).toBe('tiny')

		const streamRes = await app.handle(
			new Request('http://localhost/stream', {
				headers: { 'accept-encoding': 'zstd, gzip' },
			})
		)
		expect(streamRes.status).toBe(200)
		expect(streamRes.headers.get('content-encoding')).toBeNull()
		expect(await streamRes.text()).toBe(largeText)

		const preEncodedRes = await app.handle(
			new Request('http://localhost/pre-encoded', {
				headers: { 'accept-encoding': 'zstd, gzip' },
			})
		)
		expect(preEncodedRes.status).toBe(200)
		expect(preEncodedRes.headers.get('content-encoding')).toBe('br')
	})
})

describe('dexDevConsoleRouter & injectDevConsoleScript', () => {
	it('returns 204 in dev and logs formatted browser messages to server console', async () => {
		const prevEnv = process.env.NODE_ENV
		process.env.NODE_ENV = 'development'

		const logSpy = spyOn(console, 'log').mockImplementation(() => {})
		const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
		const errorSpy = spyOn(console, 'error').mockImplementation(() => {})

		try {
			const app = new Elysia().use(dexDevConsoleRouter())

			const r1 = await app.handle(
				new Request('http://localhost/__dev/console', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ level: 'warn', args: ['deprecated', 'api'], url: 'http://localhost/' }),
				})
			)
			expect(r1.status).toBe(204)
			expect(warnSpy).toHaveBeenCalledWith('[browser:warn] deprecated api')

			const r2 = await app.handle(
				new Request('http://localhost/__dev/console', {
					method: 'POST',
					headers: { 'content-type': 'text/plain;charset=UTF-8' },
					body: JSON.stringify({ level: 'error', args: ['boom', 500] }),
				})
			)
			expect(r2.status).toBe(204)
			expect(errorSpy).toHaveBeenCalledWith('[browser:error] boom 500')

			const r3 = await app.handle(
				new Request('http://localhost/__dev/console', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ level: 'info', args: ['mounted'] }),
				})
			)
			expect(r3.status).toBe(204)
			expect(logSpy).toHaveBeenCalledWith('[browser:info] mounted')
		} finally {
			logSpy.mockRestore()
			warnSpy.mockRestore()
			errorSpy.mockRestore()
			process.env.NODE_ENV = prevEnv
		}
	})

	it('returns 404 in production', async () => {
		const prevEnv = process.env.NODE_ENV
		process.env.NODE_ENV = 'production'

		try {
			const app = new Elysia().use(dexDevConsoleRouter())
			const res = await app.handle(
				new Request('http://localhost/__dev/console', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ level: 'log', args: ['ignored'] }),
				})
			)
			expect(res.status).toBe(404)
		} finally {
			process.env.NODE_ENV = prevEnv
		}
	})

	it('injectDevConsoleScript appends a forwarding script into body using HTMLRewriter', () => {
		const html = '<!DOCTYPE html><html><head></head><body><div id="root"></div></body></html>'
		const out = injectDevConsoleScript(html)
		expect(out).toContain('<script>')
		expect(out).toContain('/__dev/console')
		expect(out).toContain('sendBeacon')
		expect(out).toContain('unhandledrejection')
		expect(out).toContain('</body>')
	})
})

describe('loader({ cookies }) with Bun.CookieMap', () => {
	const tmpDir = path.join(os.tmpdir(), `dex-cookies-loader-test-${Date.now()}`)
	mkdirSync(tmpDir, { recursive: true })
	const indexHtmlPath = path.join(tmpDir, 'index.html')
	writeFileSync(
		indexHtmlPath,
		'<!DOCTYPE html><html><head><title>Cookies</title></head><body><div id="root"></div></body></html>'
	)

	afterAll(() => {
		rmSync(tmpDir, { recursive: true, force: true })
	})

	it('passes a Bun.CookieMap instance with parsed request cookies to loader() in SSR and /__dex/data', async () => {
		let receivedCookieMapInSsr = false
		let receivedCookieMapInData = false

		function CookiePage() {
			const data = useLoaderData<{ session: string | null; theme: string | null }>()
			return React.createElement('div', null, `session=${data.session};theme=${data.theme}`)
		}

		const routes = [
			{
				file: 'profile.tsx',
				path: '/profile',
				segments: [{ kind: 'static', value: 'profile' }],
				importPage: async () => ({
					default: CookiePage,
					metadata: { renderStrategy: 'ssr' },
					loader: async ({ cookies }: { cookies: Bun.CookieMap }) => {
						const isCookieMap = cookies instanceof Bun.CookieMap
						return {
							isCookieMap,
							session: cookies.get('session'),
							theme: cookies.get('theme'),
						}
					},
				}),
			},
		]

		const renderer = createDexRenderer({
			routes,
			indexHtmlPath,
		})

		const wrappedRender = async (ctx: Parameters<typeof renderer.renderRoute>[0]) => {
			const res = await renderer.renderRoute(ctx)
			return res
		}

		const app = new Elysia().use(
			dexSpaFallback({
				indexHtmlPath,
				renderRoute: wrappedRender,
				loadRouteData: async (ctx) => {
					const res = await renderer.loadRouteData(ctx)
					return res
				},
			})
		)

		const ssrRes = await app.handle(
			new Request('http://localhost/profile', {
				headers: {
					accept: 'text/html',
					cookie: 'session=abc123; theme=dark',
				},
			})
		)
		expect(ssrRes.status).toBe(200)
		const html = await ssrRes.text()
		expect(html).toContain('"isCookieMap":true')
		expect(html).toContain('"session":"abc123"')
		expect(html).toContain('"theme":"dark"')
		receivedCookieMapInSsr = html.includes('"isCookieMap":true')
		expect(receivedCookieMapInSsr).toBe(true)

		const dataRes = await app.handle(
			new Request('http://localhost/__dex/data?path=%2Fprofile', {
				headers: {
					cookie: 'session=xyz789; theme=light',
				},
			})
		)
		expect(dataRes.status).toBe(200)
		const json = (await dataRes.json()) as {
			hasLoader: boolean
			data: { isCookieMap: boolean; session: string | null; theme: string | null }
		}
		receivedCookieMapInData = json.data.isCookieMap
		expect(receivedCookieMapInData).toBe(true)
		expect(json).toEqual({
			hasLoader: true,
			data: {
				isCookieMap: true,
				session: 'xyz789',
				theme: 'light',
			},
		})
	})
})
