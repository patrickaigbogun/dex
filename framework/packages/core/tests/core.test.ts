import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
	createDevServer,
	createProdServer,
	defineApiConfig,
	defineBuildConfig,
	defineConfig,
	defineRouterConfig,
	defineServerConfig,
	loadProjectConfig,
	runBuild,
	startProdServer,
	type DexPlugin,
} from '../src/index'

const tempDirs: string[] = []

async function makeTempDir(prefix = 'dex-core-test-'): Promise<string> {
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

describe('@dex/core config loader', () => {
	it('loads config/core/index.ts and normalizes structured sections', async () => {
		const dir = await makeTempDir()
		await mkdir(path.join(dir, 'config', 'core'), { recursive: true })

		// Legacy config also present, should be ignored
		await writeFile(
			path.join(dir, 'dex.config.ts'),
			`export default { server: { port: 4000 }, router: { pagesDir: 'legacy/pages' } }\n`,
			'utf8'
		)

		await writeFile(
			path.join(dir, 'config', 'core', 'index.ts'),
			`export default {
				router: {
					pagesDir: 'app/pages',
					layoutsDir: 'app/layouts',
					outRoutesTs: '.dex/generated/routes.ts',
				},
				server: {
					port: 8123,
					trustProxy: true,
					subdomains: { blog: '/blog' },
				},
				api: {
					spec: './openapi.yaml',
					prefix: '/v1',
				},
				build: {
					mode: 'fullstack',
					renderStrategy: 'ssg',
					outDir: 'dist',
					minify: true,
				},
			}\n`,
			'utf8'
		)

		const cfg = await loadProjectConfig(dir)
		expect(cfg.mode).toBe('fullstack')
		expect(cfg.build?.mode).toBe('fullstack')
		expect(cfg.renderStrategy).toBe('ssg')
		expect(cfg.build?.renderStrategy).toBe('ssg')
		expect(cfg.port).toBe(8123)
		expect(cfg.server?.port).toBe(8123)
		expect(cfg.server?.trustProxy).toBe(true)
		expect(cfg.router?.pagesDir).toBe('app/pages')
		expect(cfg.router?.layoutsDir).toBe('app/layouts')
		expect(cfg.router?.outRoutesTs).toBe('.dex/generated/routes.ts')
		expect(cfg.api?.spec).toBe('./openapi.yaml')
		expect(cfg.api?.prefix).toBe('/v1')
		expect(cfg.build?.outDir).toBe('dist')
		expect(cfg.subdomains).toEqual({ blog: '/blog' })
		expect(cfg.server?.subdomains).toEqual({ blog: '/blog' })
	})

	it('ignores legacy dex.config.ts when config/core is absent', async () => {
		const dir = await makeTempDir()
		await writeFile(
			path.join(dir, 'dex.config.ts'),
			`export default {
				server: { port: 7999 },
				build: { renderStrategy: 'spa' },
				router: { pagesDir: 'web/pages' },
				api: { prefix: '/api' },
			}\n`,
			'utf8'
		)

		const cfg = await loadProjectConfig(dir)
		expect(cfg.port).toBeUndefined()
		expect(cfg.server?.port).toBeUndefined()
		expect(cfg.renderStrategy).toBeUndefined()
		expect(cfg.router).toEqual({})
		expect(cfg.api).toEqual({})
	})

	it('normalizes raw nested config passed directly to createProdServer', async () => {
		const dir = await makeTempDir()
		await mkdir(path.join(dir, 'dist'), { recursive: true })
		await writeFile(
			path.join(dir, 'dist', 'index.html'),
			'<!DOCTYPE html><html><head><title>Prod</title></head><body><div id="root"></div></body></html>',
			'utf8'
		)

		const elysiaPath = require.resolve('elysia')
		const { Elysia } = await import(elysiaPath)
		const apiModule = {
			apiRoutes: () => new Elysia().get('/health', () => ({ ok: true })),
		}

		const app = await createProdServer({
			rootDir: dir,
			config: defineConfig({
				api: defineApiConfig({ prefix: '/v1' }),
				server: defineServerConfig({ fonts: { sans: 'Inter' } }),
				build: defineBuildConfig({ outDir: 'dist' }),
			}),
			apiModule,
		})

		const apiRes = await app.handle(new Request('http://localhost/v1/health'))
		expect(apiRes.status).toBe(200)
		expect(await apiRes.json()).toEqual({ ok: true })

		const htmlRes = await app.handle(new Request('http://localhost/', { headers: { accept: 'text/html' } }))
		expect(htmlRes.status).toBe(200)
		const html = await htmlRes.text()
		expect(html).toContain('fonts.googleapis.com')
		expect(html).toContain('Inter')
	})

	it('hoists nested server.subdomains, server.fonts, build.mode, and build.renderStrategy', async () => {
		const dir = await makeTempDir()
		await mkdir(path.join(dir, 'config', 'core'), { recursive: true })
		await writeFile(
			path.join(dir, 'config', 'core', 'index.ts'),
			`export default {
				server: {
					port: 8888,
					subdomains: { blog: '/blog' },
					fonts: { sans: 'Inter' },
				},
				build: {
					mode: 'spa',
					renderStrategy: 'ssg',
					outDir: 'dist',
				},
			}\n`,
			'utf8'
		)

		const cfg = await loadProjectConfig(dir)
		expect(cfg.port).toBe(8888)
		expect(cfg.subdomains).toEqual({ blog: '/blog' })
		expect(cfg.fonts).toEqual({ sans: 'Inter' })
		expect(cfg.mode).toBe('spa')
		expect(cfg.renderStrategy).toBe('ssg')
		expect(cfg.build?.outDir).toBe('dist')
	})
})

describe('@dex/core server composition & plugins', () => {
	it('runs createDevServer in API-only mode (no web/ dir)', async () => {
		const dir = await makeTempDir()
		await mkdir(path.join(dir, 'routes', 'api'), { recursive: true })

		const elysiaPath = require.resolve('elysia')
		await writeFile(
			path.join(dir, 'routes', 'api', 'index.ts'),
			`import { Elysia } from ${JSON.stringify(elysiaPath)}
export const apiRoutes = () => new Elysia().get('/health', () => ({ ok: true }))
`,
			'utf8'
		)

		const app = await createDevServer(dir)

		const healthRes = await app.handle(new Request('http://localhost/api/health'))
		expect(healthRes.status).toBe(200)
		expect(await healthRes.json()).toEqual({ ok: true })

		const rootRes = await app.handle(new Request('http://localhost/', { headers: { accept: 'text/html' } }))
		expect(rootRes.status).toBe(404)
	})

	it('runs createDevServer in frontend-only mode (no routes/api/)', async () => {
		const dir = await makeTempDir()
		await mkdir(path.join(dir, 'web', 'public'), { recursive: true })
		await writeFile(
			path.join(dir, 'web', 'public', 'index.html'),
			'<!DOCTYPE html><html><head><title>Frontend</title></head><body><div id="root"></div></body></html>',
			'utf8'
		)

		const app = await createDevServer(dir)

		const rootRes = await app.handle(new Request('http://localhost/', { headers: { accept: 'text/html' } }))
		expect(rootRes.status).toBe(200)
		const html = await rootRes.text()
		expect(html).toContain('<div id="root"></div>')

		const apiRes = await app.handle(new Request('http://localhost/api/health'))
		expect(apiRes.status).toBe(404)
	})

	it('executes DexPlugin onServer hook to mount custom routes', async () => {
		const dir = await makeTempDir()
		await mkdir(path.join(dir, 'config', 'core'), { recursive: true })

		const plugin: DexPlugin = {
			name: 'custom-metrics',
			onServer: (app, ctx) => {
				return app.get('/__metrics', () => ({ mode: ctx.mode, ok: true }))
			},
		}
		expect(plugin.name).toBe('custom-metrics')

		await writeFile(
			path.join(dir, 'config', 'core', 'index.ts'),
			`export default {
				plugins: [
					{
						name: 'custom-metrics',
						onServer: (app: any, ctx: { rootDir: string; mode: 'dev' | 'prod' }) => {
							return app.get('/__metrics', () => ({ mode: ctx.mode, rootDir: ctx.rootDir }))
						},
					},
				],
			}\n`,
			'utf8'
		)

		const devApp = await createDevServer(dir)
		const devMetrics = await devApp.handle(new Request('http://localhost/__metrics'))
		expect(devMetrics.status).toBe(200)
		expect(await devMetrics.json()).toEqual({ mode: 'dev', rootDir: dir })

		const prodApp = await createProdServer(dir)
		const prodMetrics = await prodApp.handle(new Request('http://localhost/__metrics'))
		expect(prodMetrics.status).toBe(200)
		expect(await prodMetrics.json()).toEqual({ mode: 'prod', rootDir: dir })
	})

	it('streams per-request SSR HTML through createDevServer when routes and renderStrategy=ssr are configured', async () => {
		const dir = await makeTempDir()
		await mkdir(path.join(dir, 'config', 'core'), { recursive: true })
		await mkdir(path.join(dir, 'web', 'public'), { recursive: true })
		await mkdir(path.join(dir, 'web', 'pages'), { recursive: true })
		await mkdir(path.join(dir, '.dex', 'generated'), { recursive: true })

		const { symlink } = await import('node:fs/promises')
		await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(dir, 'node_modules'))

		await writeFile(
			path.join(dir, 'config', 'core', 'index.ts'),
			`export default { build: { renderStrategy: 'ssr' } }\n`,
			'utf8'
		)
		await writeFile(
			path.join(dir, 'web', 'public', 'index.html'),
			'<!DOCTYPE html><html><head><title>App</title></head><body><div id="root"></div></body></html>',
			'utf8'
		)
		await writeFile(
			path.join(dir, 'web', 'pages', 'index.tsx'),
			`import { useLoaderData } from '@dex/router/client'
let hits = 0
export const metadata = { title: 'Live SSR' }
export async function loader() {
	hits++
	return { hits }
}
export default function Page() {
	const data = useLoaderData<{ hits: number }>()
	return <main>SSR Hit #{data.hits}</main>
}
`,
			'utf8'
		)
		await writeFile(
			path.join(dir, '.dex', 'generated', 'routes.ts'),
			`export const routes = [{ file: 'index.tsx', path: '/', segments: [], importPage: () => import('../../web/pages/index.tsx') }]\n`,
			'utf8'
		)

		const app = await createDevServer(dir)
		const res1 = await app.handle(new Request('http://localhost/', { headers: { accept: 'text/html' } }))
		expect(res1.status).toBe(200)
		expect(res1.headers.get('x-dex-render')).toBe('ssr')
		const html1 = await res1.text()
		expect(html1).toContain('SSR Hit #')
		expect(html1).toContain('1')
		expect(html1).toContain('<title>Live SSR</title>')

		const res2 = await app.handle(new Request('http://localhost/', { headers: { accept: 'text/html' } }))
		expect(res2.status).toBe(200)
		const html2 = await res2.text()
		expect(html2).toContain('2')
		expect(html2).not.toBe(html1)
	})
})

describe('@dex/core explicit errors and dev error resilience', () => {
	it('loadProjectConfig throws a descriptive error on broken config', async () => {
		const dir = await makeTempDir()
		await mkdir(path.join(dir, 'config', 'core'), { recursive: true })
		const configPath = path.join(dir, 'config', 'core', 'index.ts')
		await writeFile(configPath, `export default {\n\tport: 8080,\n\t// syntax error\n`, 'utf8')

		let caught: unknown
		try {
			await loadProjectConfig(dir)
		} catch (err) {
			caught = err
		}

		expect(caught).toBeInstanceOf(Error)
		const message = (caught as Error).message
		expect(message).toContain(configPath)
		expect(message).toContain('Fix:')
		expect(message).toContain('https://framework.dexx.systems/docs/configuration')
	})

	it('createDevServer stays alive and serves a 500 dev error HTML page when config/core/index.ts is broken', async () => {
		const dir = await makeTempDir()
		await mkdir(path.join(dir, 'config', 'core'), { recursive: true })
		const configPath = path.join(dir, 'config', 'core', 'index.ts')
		await writeFile(configPath, `throw new Error('Broken dev config boom')\n`, 'utf8')

		const loggedErrors: string[] = []
		const origError = console.error
		console.error = (...args: any[]) => {
			loggedErrors.push(args.map((a) => String(a)).join(' '))
		}
		let app: any
		try {
			app = await createDevServer(dir)
		} finally {
			console.error = origError
		}

		expect(loggedErrors.some((l) => l.includes('Broken dev config boom'))).toBe(true)

		const res = await app.handle(new Request('http://localhost/', { headers: { accept: 'text/html' } }))
		expect(res.status).toBe(500)
		expect(res.headers.get('content-type')).toContain('text/html')
		const html = await res.text()
		expect(html).toContain('Broken dev config boom')
		expect(html).toContain(configPath)
		expect(html).toContain('Suggested Fix')
		expect(html).toContain('https://framework.dexx.systems/docs/configuration')
		expect(html).toContain('Stack Trace')
	})

	it('createDevServer stays alive and serves a 500 dev error HTML page when generated routes.ts is broken', async () => {
		const dir = await makeTempDir()
		await mkdir(path.join(dir, 'web', 'public'), { recursive: true })
		await mkdir(path.join(dir, '.dex', 'generated'), { recursive: true })
		await writeFile(
			path.join(dir, 'web', 'public', 'index.html'),
			'<!DOCTYPE html><html><head><title>App</title></head><body><div id="root"></div></body></html>',
			'utf8'
		)
		await writeFile(
			path.join(dir, '.dex', 'generated', 'routes.ts'),
			`throw new Error('Broken routes module boom')\n`,
			'utf8'
		)

		const loggedErrors: string[] = []
		const origError = console.error
		console.error = (...args: any[]) => {
			loggedErrors.push(args.map((a) => String(a)).join(' '))
		}
		let app: any
		try {
			app = await createDevServer(dir)
		} finally {
			console.error = origError
		}

		expect(loggedErrors.some((l) => l.includes('Broken routes module boom'))).toBe(true)
		const res = await app.handle(new Request('http://localhost/', { headers: { accept: 'text/html' } }))
		expect(res.status).toBe(500)
		const html = await res.text()
		expect(html).toContain('Broken routes module boom')
		expect(html).toContain('https://framework.dexx.systems/docs/configuration')
	})

	it('createProdServer throws when renderStrategy is ssr and no routes are provided', async () => {
		const dir = await makeTempDir()
		await mkdir(path.join(dir, 'build'), { recursive: true })
		await writeFile(
			path.join(dir, 'build', 'index.html'),
			'<!DOCTYPE html><html><head><title>Prod</title></head><body><div id="root"></div></body></html>',
			'utf8'
		)

		await expect(
			createProdServer({
				rootDir: dir,
				config: defineConfig({ build: defineBuildConfig({ renderStrategy: 'ssr' }) }),
			})
		).rejects.toThrow(/renderStrategy='ssr'/)
	})

	it('createProdServer throws when generated routes.ts exists and fails to import', async () => {
		const dir = await makeTempDir()
		await mkdir(path.join(dir, 'build'), { recursive: true })
		await mkdir(path.join(dir, '.dex', 'generated'), { recursive: true })
		await writeFile(
			path.join(dir, 'build', 'index.html'),
			'<!DOCTYPE html><html><head><title>Prod</title></head><body><div id="root"></div></body></html>',
			'utf8'
		)
		await writeFile(
			path.join(dir, '.dex', 'generated', 'routes.ts'),
			`throw new Error('Corrupt prod routes')\n`,
			'utf8'
		)

		await expect(
			createProdServer({
				rootDir: dir,
				config: defineConfig({ build: defineBuildConfig({ renderStrategy: 'ssr' }) }),
			})
		).rejects.toThrow(/Corrupt prod routes/)
	})

	it('startProdServer fails fast on EADDRINUSE instead of silently incrementing ports', async () => {
		const dir = await makeTempDir('dex-prod-eaddrinuse-')
		const blocker = Bun.serve({
			port: 0,
			reusePort: false,
			fetch: () => new Response('busy'),
		})
		const blockedPort = blocker.port!
		const prevPort = process.env.PORT
		delete process.env.PORT

		try {
			const elysiaPath = require.resolve('elysia')
			const { Elysia } = await import(elysiaPath)
			let err: unknown
			try {
				await startProdServer({
					rootDir: dir,
					config: defineConfig({
						server: defineServerConfig({ port: blockedPort, compression: false }),
					}),
					apiModule: {
						api: () => new Elysia().get('/health', () => ({ ok: true })),
					},
				})
				expect.unreachable('Expected startProdServer to fail with EADDRINUSE')
			} catch (caught) {
				err = caught
			}

			expect(err).toBeInstanceOf(Error)
			expect((err as { code?: string }).code).toBe('EADDRINUSE')
			expect((err as Error).message).toMatch(/in use|EADDRINUSE/i)
			// Verify no server silently bound to blockedPort + 1
			await expect(fetch(`http://127.0.0.1:${blockedPort + 1}/api/health`)).rejects.toThrow()
		} finally {
			if (prevPort === undefined) delete process.env.PORT
			else process.env.PORT = prevPort
			blocker.stop(true)
		}
	})

	it('startProdServer binds an open port and serves /api/health over real fetch() until stop(true)', async () => {
		const dir = await makeTempDir('dex-prod-start-ok-')
		const probe = Bun.serve({ port: 0, reusePort: false, fetch: () => new Response('') })
		const openPort = probe.port!
		probe.stop(true)

		const prevPort = process.env.PORT
		delete process.env.PORT

		let app: any
		try {
			const elysiaPath = require.resolve('elysia')
			const { Elysia } = await import(elysiaPath)
			app = await startProdServer({
				rootDir: dir,
				config: defineConfig({
					server: defineServerConfig({ port: openPort, compression: false }),
				}),
				apiModule: {
					api: () => new Elysia().get('/health', () => ({ ok: true, port: openPort })),
				},
			})

			const res = await fetch(`http://127.0.0.1:${openPort}/api/health`)
			expect(res.status).toBe(200)
			expect(await res.json()).toEqual({ ok: true, port: openPort })
		} finally {
			if (app?.server) {
				await app.stop(true).catch(() => {})
			}
			if (prevPort === undefined) delete process.env.PORT
			else process.env.PORT = prevPort
		}
	})

	it('createDevServer mounts dexCsrf when server.csrf is enabled', async () => {
		const dir = await makeTempDir('dex-dev-csrf-')
		await mkdir(path.join(dir, 'config', 'core'), { recursive: true })
		await mkdir(path.join(dir, 'routes', 'api'), { recursive: true })

		await writeFile(
			path.join(dir, 'config', 'core', 'index.ts'),
			`export default {
				server: {
					csrf: { secret: 'dev-csrf-secret-key' },
				},
			}\n`,
			'utf8'
		)

		const elysiaPath = require.resolve('elysia')
		await writeFile(
			path.join(dir, 'routes', 'api', 'index.ts'),
			`import { Elysia } from ${JSON.stringify(elysiaPath)}
export const apiRoutes = () =>
	new Elysia()
		.get('/hello', () => ({ ok: true }))
		.post('/submit', () => ({ saved: true }))
`,
			'utf8'
		)

		const app = await createDevServer(dir)

		// Unauthenticated mutating request without CSRF token must be rejected with 403
		const forbiddenRes = await app.handle(
			new Request('http://localhost/api/submit', { method: 'POST' })
		)
		expect(forbiddenRes.status).toBe(403)
		expect(await forbiddenRes.text()).toBe('Invalid CSRF token')

		// GET issues dex_csrf cookie
		const getRes = await app.handle(new Request('http://localhost/api/hello'))
		expect(getRes.status).toBe(200)
		const setCookie = getRes.headers.get('set-cookie')
		expect(setCookie).toContain('dex_csrf=')
		const token = setCookie!.split(';')[0]!.slice('dex_csrf='.length)

		// Matching cookie + header allows POST
		const okRes = await app.handle(
			new Request('http://localhost/api/submit', {
				method: 'POST',
				headers: {
					cookie: `dex_csrf=${token}`,
					'x-csrf-token': token,
				},
			})
		)
		expect(okRes.status).toBe(200)
		expect(await okRes.json()).toEqual({ saved: true })
	})

	it('runBuild rejects outDir escaping project root (../escape)', async () => {
		const dir = await makeTempDir('dex-build-escape-')
		await mkdir(path.join(dir, 'config', 'core'), { recursive: true })
		await writeFile(
			path.join(dir, 'config', 'core', 'index.ts'),
			`export default {
				build: { outDir: '../escape' },
			}\n`,
			'utf8'
		)

		await expect(runBuild(dir)).rejects.toThrow(/escapes root|path/i)
	})

	it('runBuild runs onBeforeBuild and onAfterBuild plugin hooks in order and emits build artifacts', async () => {
		const dir = await makeTempDir('dex-runbuild-hooks-')
		await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(dir, 'node_modules'))
		await mkdir(path.join(dir, 'config', 'core'), { recursive: true })
		await mkdir(path.join(dir, 'web', 'public'), { recursive: true })
		await mkdir(path.join(dir, 'web', 'pages'), { recursive: true })
		await mkdir(path.join(dir, 'routes', 'api'), { recursive: true })

		await writeFile(
			path.join(dir, 'web', 'public', 'index.html'),
			`<!doctype html><html><body><div id="root"></div><script type="module" src="/assets/client.js"></script></body></html>\n`,
			'utf8'
		)
		await writeFile(
			path.join(dir, 'web', 'pages', 'index.tsx'),
			`export default function Home() { return <main>Build Hooks Home</main> }\n`,
			'utf8'
		)
		const elysiaPath = require.resolve('elysia')
		await writeFile(
			path.join(dir, 'routes', 'api', 'index.ts'),
			`import { Elysia } from ${JSON.stringify(elysiaPath)}\nexport const api = new Elysia().get('/health', () => ({ ok: true }))\n`,
			'utf8'
		)

		const hookLogPath = path.join(dir, 'hook-events.json')
		await writeFile(
			path.join(dir, 'config', 'core', 'index.ts'),
			`import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const logPath = ${JSON.stringify(hookLogPath)}
function pushEvent(entry: Record<string, unknown>) {
	const existing = existsSync(logPath) ? JSON.parse(readFileSync(logPath, 'utf8')) : []
	existing.push(entry)
	writeFileSync(logPath, JSON.stringify(existing), 'utf8')
}

export default {
	build: { outDir: 'dist' },
	plugins: [
		{
			name: 'build-hooks-recorder',
			onBeforeBuild(ctx: { rootDir: string }) {
				pushEvent({
					hook: 'onBeforeBuild',
					rootDir: ctx.rootDir,
					distExistsBefore: existsSync(path.join(ctx.rootDir, 'dist', 'index.html')),
				})
			},
			onAfterBuild(ctx: { rootDir: string; buildDir: string }) {
				pushEvent({
					hook: 'onAfterBuild',
					rootDir: ctx.rootDir,
					buildDir: ctx.buildDir,
					distExistsAfter: existsSync(path.join(ctx.buildDir, 'index.html')),
				})
			},
		},
	],
}\n`,
			'utf8'
		)

		await runBuild(dir)

		const events = JSON.parse(await readFile(hookLogPath, 'utf8')) as Array<Record<string, unknown>>
		expect(events).toHaveLength(2)
		expect(events[0]).toEqual({
			hook: 'onBeforeBuild',
			rootDir: dir,
			distExistsBefore: false,
		})
		expect(events[1]).toEqual({
			hook: 'onAfterBuild',
			rootDir: dir,
			buildDir: path.join(dir, 'dist'),
			distExistsAfter: true,
		})
		expect(existsSync(path.join(dir, 'dist', 'index.html'))).toBe(true)
		expect(existsSync(path.join(dir, 'dist', 'assets', 'client.js'))).toBe(true)
	})

	it('createDevServer and createProdServer serve without web/public/index.html and serve web/public static files cleanly', async () => {
		const dir = await makeTempDir('dex-core-no-index-')
		await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(dir, 'node_modules'))
		await mkdir(path.join(dir, 'web', 'pages'), { recursive: true })
		await mkdir(path.join(dir, 'web', 'public', 'images'), { recursive: true })
		await mkdir(path.join(dir, 'routes', 'api'), { recursive: true })

		// Deliberately NO web/public/index.html
		await writeFile(path.join(dir, 'web', 'public', 'favicon.ico'), 'DEV_PROD_ICO', 'utf8')
		await writeFile(path.join(dir, 'web', 'public', 'images', 'logo.png'), 'DEV_PROD_PNG', 'utf8')
		await writeFile(
			path.join(dir, 'web', 'pages', 'index.tsx'),
			`export default function Home() { return <main>No Index Shell App</main> }\n`,
			'utf8'
		)
		const elysiaPath = require.resolve('elysia')
		await writeFile(
			path.join(dir, 'routes', 'api', 'index.ts'),
			`import { Elysia } from ${JSON.stringify(elysiaPath)}\nexport const api = new Elysia().get('/ping', () => ({ ok: true }))\n`,
			'utf8'
		)

		// 1. Dev server auto-generates .dex/generated/index.html (with /__dev/reload), serves .dex/generated/assets & web/public/*
		await mkdir(path.join(dir, '.dex', 'generated', 'assets'), { recursive: true })
		await writeFile(path.join(dir, '.dex', 'generated', 'assets', 'client.js'), 'console.log("dev-client")', 'utf8')

		const devApp = await createDevServer(dir)
		const devHtmlRes = await devApp.handle(new Request('http://localhost/', { headers: { accept: 'text/html' } }))
		expect(devHtmlRes.status).toBe(200)
		const devHtml = await devHtmlRes.text()
		expect(devHtml).toContain('/__dev/reload')
		expect(devHtml).toContain('/assets/client.js')
		expect(existsSync(path.join(dir, '.dex', 'generated', 'index.html'))).toBe(true)
		expect(existsSync(path.join(dir, 'web', 'public', 'assets'))).toBe(false)

		const devClientRes = await devApp.handle(new Request('http://localhost/assets/client.js'))
		expect(devClientRes.status).toBe(200)
		expect(await devClientRes.text()).toBe('console.log("dev-client")')

		const devFavRes = await devApp.handle(new Request('http://localhost/favicon.ico'))
		expect(devFavRes.status).toBe(200)
		expect(await devFavRes.text()).toBe('DEV_PROD_ICO')

		const devLogoRes = await devApp.handle(new Request('http://localhost/images/logo.png'))
		expect(devLogoRes.status).toBe(200)
		expect(await devLogoRes.text()).toBe('DEV_PROD_PNG')

		const devApiRes = await devApp.handle(new Request('http://localhost/api/ping'))
		expect(devApiRes.status).toBe(200)
		expect(await devApiRes.json()).toEqual({ ok: true })

		// 2. Prod build + prod server: build/index.html NEVER includes /__dev/reload, serves copied static files, hides internals
		await runBuild(dir)
		const prodHtmlDisk = await readFile(path.join(dir, 'build', 'index.html'), 'utf8')
		expect(prodHtmlDisk).not.toContain('/__dev/reload')

		const prodApp = await createProdServer(dir)
		const prodRootRes = await prodApp.handle(new Request('http://localhost/', { headers: { accept: 'text/html' } }))
		expect(prodRootRes.status).toBe(200)
		expect(await prodRootRes.text()).not.toContain('/__dev/reload')

		const prodFavRes = await prodApp.handle(new Request('http://localhost/favicon.ico'))
		expect(prodFavRes.status).toBe(200)
		expect(await prodFavRes.text()).toBe('DEV_PROD_ICO')

		const prodLogoRes = await prodApp.handle(new Request('http://localhost/images/logo.png'))
		expect(prodLogoRes.status).toBe(200)
		expect(await prodLogoRes.text()).toBe('DEV_PROD_PNG')

		const prodIndexRes = await prodApp.handle(new Request('http://localhost/index.html'))
		expect(prodIndexRes.status).toBe(404)

		const prodServerRes = await prodApp.handle(new Request('http://localhost/server', { headers: { accept: 'text/html' } }))
		expect(await prodServerRes.text()).not.toContain('ELF')

		const prodSsgRes = await prodApp.handle(new Request('http://localhost/__ssg/index.html'))
		expect(prodSsgRes.status).toBe(404)
	})

	it('createProdServer uses build/__dex-shell.html for SSR and SPA fallback when / is SSG, and blocks /__dex-shell.html', async () => {
		const dir = await makeTempDir('dex-core-ssg-shell-')
		await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(dir, 'node_modules'))
		await mkdir(path.join(dir, 'web', 'pages'), { recursive: true })

		await writeFile(
			path.join(dir, 'web', 'pages', 'index.tsx'),
			`export const metadata = { renderStrategy: 'ssg' }
export default function Home() { return <main>SSG_ROOT_CONTENT_ONLY</main> }
`,
			'utf8'
		)
		await writeFile(
			path.join(dir, 'web', 'pages', 'live.tsx'),
			`export const metadata = { renderStrategy: 'ssr' }
export default function LivePage() { return <main>SSR_LIVE_CONTENT</main> }
`,
			'utf8'
		)

		await runBuild(dir)

		const shellPath = path.join(dir, 'build', '__dex-shell.html')
		expect(existsSync(shellPath)).toBe(true)
		const shellHtml = await readFile(shellPath, 'utf8')
		expect(shellHtml).toMatch(/\/assets\/client\.js\?v=[a-f0-9]+/)
		expect(shellHtml).not.toContain('SSG_ROOT_CONTENT_ONLY')

		const prodApp = await createProdServer(dir)

		const rootRes = await prodApp.handle(new Request('http://localhost/', { headers: { accept: 'text/html' } }))
		expect(rootRes.status).toBe(200)
		expect(await rootRes.text()).toContain('SSG_ROOT_CONTENT_ONLY')

		const ssrRes = await prodApp.handle(new Request('http://localhost/live', { headers: { accept: 'text/html' } }))
		expect(ssrRes.status).toBe(200)
		const ssrHtml = await ssrRes.text()
		expect(ssrHtml).toContain('SSR_LIVE_CONTENT')
		expect(ssrHtml).not.toContain('SSG_ROOT_CONTENT_ONLY')

		const spaRes = await prodApp.handle(new Request('http://localhost/unmatched', { headers: { accept: 'text/html' } }))
		expect(spaRes.status).toBe(200)
		const spaHtml = await spaRes.text()
		expect(spaHtml).toContain('<div id="root"></div>')
		expect(spaHtml).not.toContain('SSG_ROOT_CONTENT_ONLY')

		const hiddenShellRes = await prodApp.handle(new Request('http://localhost/__dex-shell.html'))
		expect(hiddenShellRes.status).toBe(404)
	})

	it('createDevServer always refreshes .dex/generated/index.html and injects reload script into custom web/public/index.html', async () => {
		const dir = await makeTempDir('dex-core-dev-html-fresh-')
		await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(dir, 'node_modules'))
		await mkdir(path.join(dir, 'web', 'public'), { recursive: true })
		await mkdir(path.join(dir, 'web', 'pages'), { recursive: true })
		await mkdir(path.join(dir, '.dex', 'generated'), { recursive: true })

		// Pre-existing stale .dex/generated/index.html and custom web/public/index.html without reload script
		await writeFile(path.join(dir, '.dex', 'generated', 'index.html'), '<html><body>STALE_HTML</body></html>', 'utf8')
		await writeFile(
			path.join(dir, 'web', 'public', 'index.html'),
			`<!doctype html><html><body><div id="root">CUSTOM_V1</div></body></html>\n`,
			'utf8'
		)

		const app1 = await createDevServer(dir)
		const res1 = await app1.handle(new Request('http://localhost/', { headers: { accept: 'text/html' } }))
		expect(res1.status).toBe(200)
		const html1 = await res1.text()
		expect(html1).toContain('CUSTOM_V1')
		expect(html1).not.toContain('STALE_HTML')
		expect(html1).toContain('/__dev/reload')
		expect(html1.indexOf('/__dev/reload')).toBeLessThan(html1.indexOf('</body>'))

		// Update web/public/index.html (already containing /__dev/reload) and verify refresh without duplication
		await writeFile(
			path.join(dir, 'web', 'public', 'index.html'),
			`<!doctype html><html><body><div id="root">CUSTOM_V2</div><script>new EventSource('/__dev/reload')</script></body></html>\n`,
			'utf8'
		)
		const app2 = await createDevServer(dir)
		const res2 = await app2.handle(new Request('http://localhost/', { headers: { accept: 'text/html' } }))
		const html2 = await res2.text()
		expect(html2).toContain('CUSTOM_V2')
		expect(html2.match(/\/__dev\/reload/g)?.length).toBe(1)

		// Remove web/public/index.html, add web/styles/index.css, and verify default dev shell is refreshed
		await rm(path.join(dir, 'web', 'public', 'index.html'))
		await mkdir(path.join(dir, 'web', 'styles'), { recursive: true })
		await writeFile(path.join(dir, 'web', 'styles', 'index.css'), 'body {}', 'utf8')
		const app3 = await createDevServer(dir)
		const res3 = await app3.handle(new Request('http://localhost/', { headers: { accept: 'text/html' } }))
		const html3 = await res3.text()
		expect(html3).not.toContain('CUSTOM_V2')
		expect(html3).toContain('/assets/styles.css')
		expect(html3).toContain('/__dev/reload')
	})
})
