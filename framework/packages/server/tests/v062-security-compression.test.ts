import { afterAll, describe, expect, it, spyOn } from 'bun:test'
import React from 'react'
import { Elysia } from 'elysia'
import path from 'node:path'
import os from 'node:os'
import vm from 'node:vm'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { useLoaderData } from '@dex/router/client'
import {
	IsrCache,
	createDexRenderer,
	dexAssetsRoute,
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

	it('issues a CSRF cookie on GET when missing or invalid, adds Secure on HTTPS, and keeps valid cookie', async () => {
		const app = makeApp()

		const res1 = await app.handle(new Request('http://localhost/hello'))
		expect(res1.status).toBe(200)
		const setCookie = res1.headers.get('set-cookie')
		expect(setCookie).toContain('dex_csrf=')
		expect(setCookie).toContain('Path=/')
		expect(setCookie).toContain('SameSite=Lax')
		expect(setCookie).not.toContain('Secure')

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

		const resInvalid = await app.handle(
			new Request('http://localhost/hello', {
				headers: { cookie: 'dex_csrf=tampered-token' },
			})
		)
		expect(resInvalid.status).toBe(200)
		expect(resInvalid.headers.get('set-cookie')).toContain('dex_csrf=')

		const resHttps = await app.handle(new Request('https://example.com/hello'))
		expect(resHttps.status).toBe(200)
		expect(resHttps.headers.get('set-cookie')).toContain('; Secure')

		const resFwdHttpsUntrusted = await app.handle(
			new Request('http://example.com/hello', {
				headers: { 'x-forwarded-proto': 'https' },
			})
		)
		expect(resFwdHttpsUntrusted.status).toBe(200)
		expect(resFwdHttpsUntrusted.headers.get('set-cookie')).not.toContain('; Secure')

		const trustedApp = new Elysia()
			.use(dexCsrf({ secret, trustProxy: true }))
			.get('/hello', () => 'ok')
		const resFwdHttps = await trustedApp.handle(
			new Request('http://example.com/hello', {
				headers: { 'x-forwarded-proto': 'https' },
			})
		)
		expect(resFwdHttps.status).toBe(200)
		expect(resFwdHttps.headers.get('set-cookie')).toContain('; Secure')
	})

	it('rejects mutating requests without matching header and cookie tokens with 403', async () => {
		const app = makeApp()

		const getRes1 = await app.handle(new Request('http://localhost/hello'))
		const token1 = extractCookiePair(getRes1.headers.get('set-cookie'), 'dex_csrf')!
		const getRes2 = await app.handle(new Request('http://localhost/hello'))
		const token2 = extractCookiePair(getRes2.headers.get('set-cookie'), 'dex_csrf')!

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

		// Header-only (without cookie) must fail with 403
		const headerOnly = await app.handle(
			new Request('http://localhost/submit', {
				method: 'POST',
				headers: { 'x-csrf-token': token1 },
			})
		)
		expect(headerOnly.status).toBe(403)

		// Cookie-only DELETE (without header) MUST return 403
		const delWithCookieOnly = await app.handle(
			new Request('http://localhost/submit', {
				method: 'DELETE',
				headers: { cookie: `dex_csrf=${token1}` },
			})
		)
		expect(delWithCookieOnly.status).toBe(403)
		expect(await delWithCookieOnly.text()).toBe('Invalid CSRF token')

		// Mismatched header vs cookie MUST return 403 even if both are valid CSRF tokens
		const mismatchedTokens = await app.handle(
			new Request('http://localhost/submit', {
				method: 'POST',
				headers: {
					'x-csrf-token': token1,
					cookie: `dex_csrf=${token2}`,
				},
			})
		)
		expect(mismatchedTokens.status).toBe(403)
		expect(await mismatchedTokens.text()).toBe('Invalid CSRF token')
	})

	it('allows mutating requests with matching header + cookie tokens, and ignores /__dev/ only in non-prod', async () => {
		const app = makeApp()

		const getRes = await app.handle(new Request('http://localhost/hello'))
		const token = extractCookiePair(getRes.headers.get('set-cookie'), 'dex_csrf')!

		const postWithMatch = await app.handle(
			new Request('http://localhost/submit', {
				method: 'POST',
				headers: {
					'x-csrf-token': token,
					cookie: `dex_csrf=${token}`,
				},
			})
		)
		expect(postWithMatch.status).toBe(200)
		expect(await postWithMatch.json()).toEqual({ saved: true })

		const delWithMatch = await app.handle(
			new Request('http://localhost/submit', {
				method: 'DELETE',
				headers: {
					'x-csrf-token': token,
					cookie: `dex_csrf=${token}`,
				},
			})
		)
		expect(delWithMatch.status).toBe(200)
		expect(await delWithMatch.json()).toEqual({ deleted: true })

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

		const prevEnv = process.env.NODE_ENV
		try {
			process.env.NODE_ENV = 'development'
			const devPost = await app.handle(
				new Request('http://localhost/__dev/console', { method: 'POST' })
			)
			expect(devPost.status).toBe(200)

			process.env.NODE_ENV = 'production'
			const prodDevPost = await app.handle(
				new Request('http://localhost/__dev/console', { method: 'POST' })
			)
			expect(prodDevPost.status).toBe(403)
		} finally {
			process.env.NODE_ENV = prevEnv
		}

		const webhookPost = await app.handle(
			new Request('http://localhost/api/webhook/stripe', { method: 'POST' })
		)
		expect(webhookPost.status).toBe(200)
	})

	it('requires secret in production, gates /__dev/ strictly on development, enforces on all non-safe methods, and normalizes ignorePaths', async () => {
		const prevEnv = process.env.NODE_ENV
		try {
			process.env.NODE_ENV = 'production'
			expect(() => dexCsrf()).toThrow()

			const strictApp = new Elysia()
				.use(dexCsrf({ secret, ignorePaths: ['/api/webhook'] }))
				.all('/submit', () => 'ok')
				.post('/__dev/console', () => 'dev-ok')
				.post('/api/webhook/stripe', () => 'webhook-ok')

			// Staging / undefined must NOT exempt /__dev/
			process.env.NODE_ENV = 'staging'
			const stagingDevPost = await strictApp.handle(
				new Request('http://localhost/__dev/console', { method: 'POST' })
			)
			expect(stagingDevPost.status).toBe(403)

			// Non-standard / unlisted non-safe methods (PROPFIND, MKCOL, TRACE) must require CSRF
			for (const method of ['PROPFIND', 'MKCOL', 'TRACE']) {
				const denied = await strictApp.handle(
					new Request('http://localhost/submit', { method })
				)
				expect(denied.status).toBe(403)
			}

			const getTokenRes = await strictApp.handle(new Request('http://localhost/submit'))
			const csrfToken = extractCookiePair(getTokenRes.headers.get('set-cookie'), 'dex_csrf')!
			for (const method of ['MKCOL', 'TRACE']) {
				const allowed = await strictApp.handle(
					new Request('http://localhost/submit', {
						method,
						headers: {
							cookie: `dex_csrf=${csrfToken}`,
							'x-csrf-token': csrfToken,
						},
					})
				)
				expect(allowed.status).toBe(200)
			}

			// Encoded / traversal path must NOT bypass ignorePaths
			const traversalBypass = await strictApp.handle(
				new Request('http://localhost/api/webhook/%2e%2e/submit', { method: 'POST' })
			)
			expect(traversalBypass.status).toBe(403)

			// Normalized double-slash / encoded slash matching ignorePaths passes CSRF check (does not 403)
			const doubleSlashIgnore = await strictApp.handle(
				new Request('http://localhost/api//webhook/stripe', { method: 'POST' })
			)
			expect(doubleSlashIgnore.status).not.toBe(403)
		} finally {
			process.env.NODE_ENV = prevEnv
		}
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
			.get('/response-text', () => new Response(largeText, { headers: { 'content-type': 'text/plain; charset=utf-8' } }))
			.get('/response-json', () => Response.json(largeObj))
			.get('/stream', () => new Response(largeText, { headers: { 'content-type': 'text/event-stream' } }))
			.get('/binary', () => new Response(largeText, { headers: { 'content-type': 'application/octet-stream' } }))
			.get('/no-content', ({ set }) => {
				set.status = 'No Content'
				return ''
			})
			.get('/not-modified', ({ set }) => {
				set.status = 'Not Modified'
				return ''
			})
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

	it('compresses compressible Response payloads (text/plain, application/json)', async () => {
		const app = makeApp()

		const textRes = await app.handle(
			new Request('http://localhost/response-text', {
				headers: { 'accept-encoding': 'gzip' },
			})
		)
		expect(textRes.status).toBe(200)
		expect(textRes.headers.get('content-encoding')).toBe('gzip')
		const textDecompressed = Buffer.from(Bun.gunzipSync(new Uint8Array(await textRes.arrayBuffer()))).toString('utf8')
		expect(textDecompressed).toBe(largeText)

		const jsonRes = await app.handle(
			new Request('http://localhost/response-json', {
				headers: { 'accept-encoding': 'zstd' },
			})
		)
		expect(jsonRes.status).toBe(200)
		expect(jsonRes.headers.get('content-encoding')).toBe('zstd')
		const jsonDecompressed = Buffer.from(Bun.zstdDecompressSync(new Uint8Array(await jsonRes.arrayBuffer()))).toString('utf8')
		expect(JSON.parse(jsonDecompressed)).toEqual(largeObj)
	})

	it('skips payloads below threshold, non-compressible Response types, symbolic 204/304, and pre-encoded responses', async () => {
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

		const binRes = await app.handle(
			new Request('http://localhost/binary', {
				headers: { 'accept-encoding': 'zstd, gzip' },
			})
		)
		expect(binRes.status).toBe(200)
		expect(binRes.headers.get('content-encoding')).toBeNull()

		const noContentRes = await app.handle(
			new Request('http://localhost/no-content', {
				headers: { 'accept-encoding': 'zstd, gzip' },
			})
		)
		expect(noContentRes.status).toBe(204)
		expect(noContentRes.headers.get('content-encoding')).toBeNull()

		const notModifiedRes = await app.handle(
			new Request('http://localhost/not-modified', {
				headers: { 'accept-encoding': 'zstd, gzip' },
			})
		)
		expect(notModifiedRes.status).toBe(304)
		expect(notModifiedRes.headers.get('content-encoding')).toBeNull()

		const preEncodedRes = await app.handle(
			new Request('http://localhost/pre-encoded', {
				headers: { 'accept-encoding': 'zstd, gzip' },
			})
		)
		expect(preEncodedRes.status).toBe(200)
		expect(preEncodedRes.headers.get('content-encoding')).toBe('br')
	})

	it('dexCsrf + dexCompression emits only ONE Set-Cookie header', async () => {
		const app = new Elysia()
			.use(dexCompression({ threshold: 100 }))
			.use(dexCsrf({ secret: 'combo-secret' }))
			.get('/page', () => largeText)

		const res = await app.handle(
			new Request('http://localhost/page', {
				headers: { 'accept-encoding': 'gzip' },
			})
		)
		expect(res.status).toBe(200)
		expect(res.headers.get('content-encoding')).toBe('gzip')
		const setCookies = res.headers.getSetCookie()
		expect(setCookies.length).toBe(1)
		expect(setCookies[0]).toContain('dex_csrf=')
	})

	it('streams ReadableStream Response bodies via CompressionStream without buffering', async () => {
		const chunk1 = 'stream-chunk-one-'.repeat(40)
		const chunk2 = 'stream-chunk-two-'.repeat(40)
		const app = new Elysia()
			.use(dexCompression({ threshold: 100 }))
			.get('/streamed-response', () => {
				const encoder = new TextEncoder()
				const body = new ReadableStream<Uint8Array>({
					async start(controller) {
						controller.enqueue(encoder.encode(chunk1))
						await Bun.sleep(5)
						controller.enqueue(encoder.encode(chunk2))
						controller.close()
					},
				})
				return new Response(body, {
					headers: { 'content-type': 'text/plain; charset=utf-8' },
				})
			})

		const res = await app.handle(
			new Request('http://localhost/streamed-response', {
				headers: { 'accept-encoding': 'gzip' },
			})
		)
		expect(res.status).toBe(200)
		expect(res.headers.get('content-encoding')).toBe('gzip')
		expect(res.headers.get('vary')).toContain('Accept-Encoding')
		expect(res.headers.get('content-length')).toBeNull()

		const compressed = new Uint8Array(await res.arrayBuffer())
		const decompressed = Buffer.from(Bun.gunzipSync(compressed)).toString('utf8')
		expect(decompressed).toBe(chunk1 + chunk2)
	})

	it('honors Accept-Encoding q-values, explicit q=0 exclusions, and wildcard *', async () => {
		const app = makeApp()

		// Higher q-value selects gzip over zstd
		const preferGzip = await app.handle(
			new Request('http://localhost/large-text', {
				headers: { 'accept-encoding': 'zstd;q=0.4, gzip;q=0.9' },
			})
		)
		expect(preferGzip.status).toBe(200)
		expect(preferGzip.headers.get('content-encoding')).toBe('gzip')
		expect(
			Buffer.from(Bun.gunzipSync(new Uint8Array(await preferGzip.arrayBuffer()))).toString('utf8')
		).toBe(largeText)

		// zstd;q=0 forbids zstd even when listed first
		const forbidZstd = await app.handle(
			new Request('http://localhost/large-text', {
				headers: { 'accept-encoding': 'zstd;q=0, gzip;q=0.5' },
			})
		)
		expect(forbidZstd.status).toBe(200)
		expect(forbidZstd.headers.get('content-encoding')).toBe('gzip')

		// Both q=0 -> no compression
		const forbidAll = await app.handle(
			new Request('http://localhost/large-text', {
				headers: { 'accept-encoding': 'zstd;q=0, gzip;q=0' },
			})
		)
		expect(forbidAll.status).toBe(200)
		expect(forbidAll.headers.get('content-encoding')).toBeNull()
		expect(await forbidAll.text()).toBe(largeText)

		// Wildcard * allows compression, while explicit zstd;q=0 falls back to gzip
		const wildcardWithZstdDisabled = await app.handle(
			new Request('http://localhost/large-text', {
				headers: { 'accept-encoding': 'zstd;q=0, *;q=0.5' },
			})
		)
		expect(wildcardWithZstdDisabled.status).toBe(200)
		expect(wildcardWithZstdDisabled.headers.get('content-encoding')).toBe('gzip')

		// Invalid q-value (> 1.0) is ignored rather than treated as accepted
		const invalidQ = await app.handle(
			new Request('http://localhost/large-text', {
				headers: { 'accept-encoding': 'zstd;q=1.5' },
			})
		)
		expect(invalidQ.status).toBe(200)
		expect(invalidQ.headers.get('content-encoding')).toBeNull()
		expect(await invalidQ.text()).toBe(largeText)
	})

	it('compresses streaming ReadableStream, zstd, and handles HEAD over real TCP app.listen(0)', async () => {
		const chunk1 = 'tcp-stream-chunk-one-'.repeat(30)
		const chunk2 = 'tcp-stream-chunk-two-'.repeat(30)
		const app = new Elysia()
			.use(dexCompression({ threshold: 100 }))
			.get('/large-text', () => largeText)
			.get('/tcp-stream', () => {
				const encoder = new TextEncoder()
				const body = new ReadableStream<Uint8Array>({
					async start(controller) {
						controller.enqueue(encoder.encode(chunk1))
						await Bun.sleep(5)
						controller.enqueue(encoder.encode(chunk2))
						controller.close()
					},
				})
				return new Response(body, {
					headers: { 'content-type': 'text/plain; charset=utf-8' },
				})
			})

		try {
			app.listen(0)
			const port = app.server!.port

			const streamRes = await fetch(`http://127.0.0.1:${port}/tcp-stream`, {
				headers: { 'accept-encoding': 'gzip' },
				decompress: false,
			} as RequestInit & { decompress?: boolean })
			expect(streamRes.status).toBe(200)
			expect(streamRes.headers.get('content-encoding')).toBe('gzip')
			expect(streamRes.headers.get('vary')).toContain('Accept-Encoding')
			const streamDecompressed = Buffer.from(
				Bun.gunzipSync(new Uint8Array(await streamRes.arrayBuffer()))
			).toString('utf8')
			expect(streamDecompressed).toBe(chunk1 + chunk2)

			const zstdRes = await fetch(`http://127.0.0.1:${port}/large-text`, {
				headers: { 'accept-encoding': 'zstd' },
				decompress: false,
			} as RequestInit & { decompress?: boolean })
			expect(zstdRes.status).toBe(200)
			expect(zstdRes.headers.get('content-encoding')).toBe('zstd')
			const zstdDecompressed = Buffer.from(
				Bun.zstdDecompressSync(new Uint8Array(await zstdRes.arrayBuffer()))
			).toString('utf8')
			expect(zstdDecompressed).toBe(largeText)

			const headRes = await fetch(`http://127.0.0.1:${port}/large-text`, {
				method: 'HEAD',
				headers: { 'accept-encoding': 'gzip' },
				decompress: false,
			} as RequestInit & { decompress?: boolean })
			expect(headRes.status).toBe(200)
			expect(new Uint8Array(await headRes.arrayBuffer()).byteLength).toBe(0)
		} finally {
			if (app.server) {
				await app.stop(true).catch(() => {})
			}
		}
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
					headers: {
						origin: 'http://localhost',
						'content-type': 'application/json',
					},
					body: JSON.stringify({ level: 'warn', args: ['deprecated', 'api'], url: 'http://localhost/' }),
				})
			)
			expect(r1.status).toBe(204)
			expect(warnSpy).toHaveBeenCalledWith('[browser:warn] deprecated api')

			const r2 = await app.handle(
				new Request('http://localhost/__dev/console', {
					method: 'POST',
					headers: {
						origin: 'http://localhost',
						'content-type': 'text/plain;charset=UTF-8',
					},
					body: JSON.stringify({ level: 'error', args: ['boom', 500] }),
				})
			)
			expect(r2.status).toBe(204)
			expect(errorSpy).toHaveBeenCalledWith('[browser:error] boom 500')

			const r3 = await app.handle(
				new Request('http://localhost/__dev/console', {
					method: 'POST',
					headers: {
						origin: 'http://localhost',
						'content-type': 'application/json',
					},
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

	it('injectDevConsoleScript appends a runnable script that forwards via sendBeacon to dexDevConsoleRouter', async () => {
		const html = '<!DOCTYPE html><html><head></head><body><div id="root"></div></body></html>'
		const out = injectDevConsoleScript(html)
		const match = /<script>([\s\S]*?)<\/script>/.exec(out)
		expect(match).not.toBeNull()
		const scriptCode = match![1]!

		const beacons: Array<{ url: string; data: Blob }> = []
		const listeners = new Map<string, Array<(e: any) => void>>()
		const sandboxConsole = {
			log: () => {},
			info: () => {},
			warn: () => {},
			error: () => {},
		}
		const sandboxWindow: Record<string, any> = {
			addEventListener: (type: string, fn: (e: any) => void) => {
				const list = listeners.get(type) ?? []
				list.push(fn)
				listeners.set(type, list)
			},
		}
		const sandbox: Record<string, any> = {
			window: sandboxWindow,
			location: { href: 'http://localhost:7990/dash' },
			Blob,
			navigator: {
				sendBeacon: (url: string, data: Blob) => {
					beacons.push({ url, data })
					return true
				},
			},
			console: sandboxConsole,
		}
		sandboxWindow.window = sandboxWindow
		sandboxWindow.location = sandbox.location

		vm.runInNewContext(scriptCode, sandbox)

		sandbox.console.warn('vm-hello', { ok: true })
		for (const fn of listeners.get('unhandledrejection') ?? []) {
			fn({ reason: 'vm-rejection' })
		}

		expect(beacons).toHaveLength(2)
		expect(beacons[0]!.url).toBe('/__dev/console')
		expect(beacons[1]!.url).toBe('/__dev/console')

		const prevEnv = process.env.NODE_ENV
		process.env.NODE_ENV = 'development'
		const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
		const errorSpy = spyOn(console, 'error').mockImplementation(() => {})
		try {
			const app = new Elysia().use(dexDevConsoleRouter())
			for (const beacon of beacons) {
				const bodyText = await beacon.data.text()
				const res = await app.handle(
					new Request(`http://localhost:7990${beacon.url}`, {
						method: 'POST',
						headers: {
							host: 'localhost:7990',
							origin: 'http://localhost:7990',
							'content-type': beacon.data.type || 'application/json',
						},
						body: bodyText,
					})
				)
				expect(res.status).toBe(204)
			}
			expect(warnSpy).toHaveBeenCalledWith('[browser:warn] vm-hello {"ok":true}')
			expect(errorSpy).toHaveBeenCalledWith('[browser:error] Unhandled rejection: vm-rejection')
		} finally {
			warnSpy.mockRestore()
			errorSpy.mockRestore()
			process.env.NODE_ENV = prevEnv
		}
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

describe('v0.6.4 security & runtime regression fixes', () => {
	it('dexAssetsRoute returns 404 (not 500) for missing files and directories', async () => {
		const tmpDir = path.join(os.tmpdir(), `dex-assets-404-${Date.now()}`)
		mkdirSync(path.join(tmpDir, 'nested'), { recursive: true })
		writeFileSync(path.join(tmpDir, 'app.js'), 'console.log("ok")')

		try {
			const app = new Elysia().use(dexAssetsRoute({ assetsDir: tmpDir }))

			const okRes = await app.handle(new Request('http://localhost/assets/app.js'))
			expect(okRes.status).toBe(200)
			expect(await okRes.text()).toBe('console.log("ok")')

			const missingRes = await app.handle(new Request('http://localhost/assets/does-not-exist.js'))
			expect(missingRes.status).toBe(404)
			expect(await missingRes.text()).toBe('Not Found')

			const dirRes = await app.handle(new Request('http://localhost/assets/nested'))
			expect(dirRes.status).toBe(404)
			expect(await dirRes.text()).toBe('Not Found')
		} finally {
			rmSync(tmpDir, { recursive: true, force: true })
		}
	})

	it('dexDevConsoleRouter enforces Origin check, caps args/length, and strips ANSI + newlines', async () => {
		const prevEnv = process.env.NODE_ENV
		process.env.NODE_ENV = 'development'

		const logSpy = spyOn(console, 'log').mockImplementation(() => {})
		try {
			const app = new Elysia().use(dexDevConsoleRouter())

			const evilOriginRes = await app.handle(
				new Request('http://localhost:7990/__dev/console', {
					method: 'POST',
					headers: {
						host: 'localhost:7990',
						origin: 'https://evil.example.com',
						'content-type': 'application/json',
					},
					body: JSON.stringify({ level: 'log', args: ['hi'] }),
				})
			)
			expect(evilOriginRes.status).toBe(403)

			const validOriginRes = await app.handle(
				new Request('http://localhost:7990/__dev/console', {
					method: 'POST',
					headers: {
						host: 'localhost:7990',
						origin: 'http://localhost:7990',
						'content-type': 'application/json',
					},
					body: JSON.stringify({
						level: 'log',
						args: ['\x1b[31mred\x1b[0m\nforged-line\r\nnext', ...Array.from({ length: 30 }, (_, i) => `a${i}`)],
					}),
				})
			)
			expect(validOriginRes.status).toBe(204)
			expect(logSpy).toHaveBeenCalledTimes(1)
			const logged = String(logSpy.mock.calls[0]?.[0] ?? '')
			expect(logged).not.toContain('\x1b[')
			expect(logged).not.toContain('\n')
			expect(logged).not.toContain('\r')
			expect(logged).toContain('red forged-line next')
			expect(logged).not.toContain('a25')

			// Missing Origin must be rejected (403)
			const missingOriginRes = await app.handle(
				new Request('http://localhost:7990/__dev/console', {
					method: 'POST',
					headers: { host: 'localhost:7990', 'content-type': 'application/json' },
					body: JSON.stringify({ level: 'log', args: ['no-origin'] }),
				})
			)
			expect(missingOriginRes.status).toBe(403)

			// Non-local Host with matching Origin must be rejected (403)
			const evilHostRes = await app.handle(
				new Request('https://evil.com/__dev/console', {
					method: 'POST',
					headers: {
						host: 'evil.com',
						origin: 'https://evil.com',
						'content-type': 'application/json',
					},
					body: JSON.stringify({ level: 'log', args: ['evil-host'] }),
				})
			)
			expect(evilHostRes.status).toBe(403)

			// Bracketed [::1] Host + Origin must succeed
			const ipv6Res = await app.handle(
				new Request('http://[::1]:7990/__dev/console', {
					method: 'POST',
					headers: {
						host: '[::1]:7990',
						origin: 'http://[::1]:7990',
						'content-type': 'application/json',
					},
					body: JSON.stringify({
						level: 'log',
						args: ['\x1b]0;evil-title\x07\x1bcok\u2028next\x00\x9f'],
					}),
				})
			)
			expect(ipv6Res.status).toBe(204)
			const ipv6Logged = String(logSpy.mock.calls[1]?.[0] ?? '')
			expect(ipv6Logged).toBe('[browser:log] ok next')

			// Oversized (> 64 KB) body must be rejected with 413
			const bigRes = await app.handle(
				new Request('http://localhost:7990/__dev/console', {
					method: 'POST',
					headers: {
						host: 'localhost:7990',
						origin: 'http://localhost:7990',
						'content-type': 'application/json',
					},
					body: JSON.stringify({ level: 'log', args: ['x'.repeat(70 * 1024)] }),
				})
			)
			expect(bigRes.status).toBe(413)

			// Staging NODE_ENV must return 404
			process.env.NODE_ENV = 'staging'
			const stagingRes = await app.handle(
				new Request('http://localhost:7990/__dev/console', {
					method: 'POST',
					headers: {
						host: 'localhost:7990',
						origin: 'http://localhost:7990',
						'content-type': 'application/json',
					},
					body: JSON.stringify({ level: 'log', args: ['staging'] }),
				})
			)
			expect(stagingRes.status).toBe(404)
		} finally {
			logSpy.mockRestore()
			process.env.NODE_ENV = prevEnv
		}
	})

	it('dexSpaFallback allows HEAD, avoids 308 loop on root subdomain prefix, and injects dev console script in dev', async () => {
		const tmpDir = path.join(os.tmpdir(), `dex-spa-v064-${Date.now()}`)
		mkdirSync(tmpDir, { recursive: true })
		const indexHtmlPath = path.join(tmpDir, 'index.html')
		writeFileSync(
			indexHtmlPath,
			'<!DOCTYPE html><html><head><title>App</title></head><body><div id="root"></div></body></html>'
		)

		const prevEnv = process.env.NODE_ENV
		process.env.NODE_ENV = 'development'

		try {
			const app = new Elysia().use(
				dexSpaFallback({
					indexHtmlPath,
					subdomains: { app: '/' },
					injectDevConsole: true,
				})
			)

			const headRes = await app.handle(
				new Request('http://localhost/', { method: 'HEAD', headers: { accept: 'text/html' } })
			)
			expect(headRes.status).toBe(200)

			const rootSubRes = await app.handle(
				new Request('https://app.example.com/', {
					headers: { host: 'app.example.com', accept: 'text/html' },
				})
			)
			expect(rootSubRes.status).toBe(200)
			const html = await rootSubRes.text()
			expect(html).toContain('/__dev/console')

			process.env.NODE_ENV = 'production'
			const prodRes = await app.handle(
				new Request('https://app.example.com/', {
					headers: { host: 'app.example.com', accept: 'text/html' },
				})
			)
			expect(prodRes.status).toBe(200)
			expect(await prodRes.text()).not.toContain('/__dev/console')
		} finally {
			process.env.NODE_ENV = prevEnv
			rmSync(tmpDir, { recursive: true, force: true })
		}
	})

	it('ISR does not cache empty 200 HTML on render error and does not leak request cookies to loader', async () => {
		const tmpDir = path.join(os.tmpdir(), `dex-isr-v064-${Date.now()}`)
		mkdirSync(tmpDir, { recursive: true })
		const indexHtmlPath = path.join(tmpDir, 'index.html')
		writeFileSync(
			indexHtmlPath,
			'<!DOCTYPE html><html><head><title>ISR</title></head><body><div id="root"></div></body></html>'
		)

		const errorSpy = spyOn(console, 'error').mockImplementation(() => {})
		try {
			let shouldThrow = true
			const isrCache = new IsrCache()

			function BrokenOrOkPage() {
				const data = useLoaderData<{ cookieVal: string | null }>()
				if (shouldThrow) {
					throw new Error('ISR render boom')
				}
				return React.createElement('div', null, `cookie=${String(data.cookieVal)}`)
			}

			const routes = [
				{
					file: 'isr-check.tsx',
					path: '/isr-check',
					segments: [{ kind: 'static', value: 'isr-check' }],
					importPage: async () => ({
						default: BrokenOrOkPage,
						metadata: { renderStrategy: 'isr', revalidate: 60 },
						loader: async ({ cookies }: { cookies: Bun.CookieMap }) => ({
							cookieVal: cookies.get('secret_session'),
						}),
					}),
				},
			]

			const renderer = createDexRenderer({ routes, indexHtmlPath, isrCache })
			const app = new Elysia().use(
				dexSpaFallback({
					indexHtmlPath,
					renderRoute: renderer.renderRoute,
				})
			)

			const prevEnv = process.env.NODE_ENV
			process.env.NODE_ENV = 'production'
			try {
				const errRes = await app.handle(
					new Request('http://localhost/isr-check', {
						headers: { accept: 'text/html', cookie: 'secret_session=leak-me' },
					})
				)
				expect(errRes.status).toBe(500)
				expect(isrCache.get('/isr-check')).toBeNull()

				shouldThrow = false
				const okRes = await app.handle(
					new Request('http://localhost/isr-check', {
						headers: { accept: 'text/html', cookie: 'secret_session=leak-me' },
					})
				)
				expect(okRes.status).toBe(200)
				const html = await okRes.text()
				expect(html).not.toContain('leak-me')
				expect(html).toContain('"cookieVal":null')
			} finally {
				process.env.NODE_ENV = prevEnv
			}
		} finally {
			errorSpy.mockRestore()
			rmSync(tmpDir, { recursive: true, force: true })
		}
	})
})
