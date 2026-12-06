import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Elysia } from 'elysia'
import {
	createProdServer,
	defineConfig,
	defineServerConfig,
	dexMacros,
	logger,
	mountWebHandler,
	normalizeConfig,
} from '../src/index'

const tempDirs: string[] = []

async function makeTempDir(prefix = 'dex-core-v062-'): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
	tempDirs.push(dir)
	return dir
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!
		await rm(dir, { recursive: true, force: true })
	}
})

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

	it('dexMacros preserves existing cache-control headers on set.headers and returned Response', async () => {
		const app = new Elysia()
			.use(dexMacros())
			.get('/set-lower', ({ set }) => {
				set.headers['cache-control'] = 'private, no-store'
				return { ok: true }
			}, { cache: 60 })
			.get('/set-mixed', ({ set }) => {
				set.headers['Cache-Control'] = 'private, max-age=15'
				return 'ok'
			}, { cache: { maxAge: 120, swr: 300 } })
			.get('/resp-header', () =>
				new Response('ok', {
					headers: { 'cache-control': 'private, no-cache' },
				}),
				{ cache: { maxAge: 60, swr: 300 } }
			)

		const lowerRes = await app.handle(new Request('http://localhost/set-lower'))
		expect(lowerRes.status).toBe(200)
		expect(lowerRes.headers.get('cache-control')).toBe('private, no-store')

		const mixedRes = await app.handle(new Request('http://localhost/set-mixed'))
		expect(mixedRes.status).toBe(200)
		expect(mixedRes.headers.get('cache-control')).toBe('private, max-age=15')

		const respRes = await app.handle(new Request('http://localhost/resp-header'))
		expect(respRes.status).toBe(200)
		expect(respRes.headers.get('cache-control')).toBe('private, no-cache')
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

	it('integrates dexCsrf and dexCompression in createProdServer with single Set-Cookie and zstd', async () => {
		const payloadText = 'zstd-compressible-payload-'.repeat(4)
		const app = await createProdServer({
			config: defineConfig({
				server: defineServerConfig({
					csrf: { secret: 'super-secret-csrf-key' },
					compression: { threshold: 50 },
				}),
			}),
			apiModule: {
				api: () =>
					new Elysia()
						.get('/data', () => ({ ok: true, data: payloadText }))
						.post('/submit', () => ({ saved: true })),
			},
		})

		// Forged POST without CSRF token must return 403
		const forgedPostRes = await app.handle(
			new Request('http://localhost/api/submit', { method: 'POST' })
		)
		expect(forgedPostRes.status).toBe(403)
		expect(await forgedPostRes.text()).toBe('Invalid CSRF token')

		// GET with accept-encoding: zstd returns compressed body + single Set-Cookie header
		const getRes = await app.handle(
			new Request('http://localhost/api/data', {
				headers: { 'accept-encoding': 'zstd' },
			})
		)
		expect(getRes.status).toBe(200)
		expect(getRes.headers.get('content-encoding')).toBe('zstd')

		const setCookies = getRes.headers.getSetCookie()
		expect(setCookies).toHaveLength(1)
		expect(setCookies[0]).toContain('dex_csrf=')

		const decompressed = Bun.zstdDecompressSync(new Uint8Array(await getRes.arrayBuffer()))
		expect(JSON.parse(new TextDecoder().decode(decompressed))).toEqual({
			ok: true,
			data: payloadText,
		})

		// Valid POST using the issued CSRF token succeeds
		const token = setCookies[0]!.split(';')[0]!.slice('dex_csrf='.length)
		const validPostRes = await app.handle(
			new Request('http://localhost/api/submit', {
				method: 'POST',
				headers: {
					cookie: `dex_csrf=${token}`,
					'x-csrf-token': token,
				},
			})
		)
		expect(validPostRes.status).toBe(200)
		expect(await validPostRes.json()).toEqual({ saved: true })
	})

	it('DEX_API_ONLY=1 returns 404 for / HTML while serving /api/*', async () => {
		const dir = await makeTempDir()
		await mkdir(path.join(dir, 'build'), { recursive: true })
		await writeFile(
			path.join(dir, 'build', 'index.html'),
			'<!DOCTYPE html><html><body><div id="root">SPA</div></body></html>',
			'utf8'
		)

		const prevApiOnly = process.env.DEX_API_ONLY
		process.env.DEX_API_ONLY = '1'
		try {
			const app = await createProdServer({
				rootDir: dir,
				config: defineConfig({ server: defineServerConfig({ compression: false }) }),
				apiModule: {
					api: () => new Elysia().get('/health', () => ({ ok: true })),
				},
			})

			const rootRes = await app.handle(
				new Request('http://localhost/', { headers: { accept: 'text/html' } })
			)
			expect(rootRes.status).toBe(404)

			const apiRes = await app.handle(new Request('http://localhost/api/health'))
			expect(apiRes.status).toBe(200)
			expect(await apiRes.json()).toEqual({ ok: true })
		} finally {
			if (prevApiOnly === undefined) {
				delete process.env.DEX_API_ONLY
			} else {
				process.env.DEX_API_ONLY = prevApiOnly
			}
		}
	})

	it('wires logger singleton to server logging dir in createProdServer and resets on stop', async () => {
		const dir = await makeTempDir('dex-core-logging-')
		const tmpLogsDir = path.join(dir, 'logs')
		const stdoutSpy = spyOn(process.stdout, 'write').mockImplementation(() => true)

		const app = await createProdServer({
			rootDir: dir,
			config: defineConfig({
				server: defineServerConfig({
					compression: false,
					logging: { dir: tmpLogsDir },
				}),
			}),
			apiModule: {
				api: () =>
					new Elysia().get('/user-action', () => {
						logger.info('from-user-code', { ok: true })
						return { ok: true }
					}),
			},
		})

		try {
			app.listen(0)
			const port = app.server?.port
			expect(typeof port).toBe('number')

			const res = await fetch(`http://127.0.0.1:${port}/api/user-action`)
			expect(res.status).toBe(200)
			expect(await res.json()).toEqual({ ok: true })
			await Bun.sleep(20)
		} finally {
			await app.stop()
			stdoutSpy.mockRestore()
		}

		const rawLog = await readFile(path.join(tmpLogsDir, 'dex.log'), 'utf8')
		const entries = rawLog
			.trim()
			.split('\n')
			.map((line) => JSON.parse(line) as Record<string, unknown>)

		const userEntry = entries.find((e) => e.msg === 'from-user-code')
		expect(userEntry).toBeDefined()
		expect(userEntry?.ok).toBe(true)

		const httpEntry = entries.find(
			(e) => e.msg === 'request completed' && e.path === '/api/user-action'
		)
		expect(httpEntry).toBeDefined()
		expect(httpEntry?.status).toBe(200)
	})

	it('restores console, fetch, and default logger when createProdServer fails during initialization', async () => {
		const dir = await makeTempDir('dex-core-log-init-fail-')
		const tmpLogsDir = path.join(dir, 'logs')
		const origConsoleLog = console.log
		const origFetch = globalThis.fetch

		await expect(
			createProdServer({
				rootDir: dir,
				config: defineConfig({
					server: defineServerConfig({
						compression: false,
						logging: {
							dir: tmpLogsDir,
							captureConsole: true,
							logFetch: true,
						},
					}),
					plugins: [
						{
							name: 'failing-plugin',
							onServer() {
								throw new Error('plugin init boom')
							},
						},
					],
				}),
			})
		).rejects.toThrow('plugin init boom')

		expect(console.log).toBe(origConsoleLog)
		expect(globalThis.fetch).toBe(origFetch)

		const stdoutSpy = spyOn(process.stdout, 'write').mockImplementation(() => true)
		try {
			logger.info('after-failed-init')
			expect(stdoutSpy).toHaveBeenCalledTimes(1)
			const output = String(stdoutSpy.mock.calls[0]?.[0] ?? '')
			expect(output).toContain('after-failed-init')
		} finally {
			stdoutSpy.mockRestore()
		}
	})
})
