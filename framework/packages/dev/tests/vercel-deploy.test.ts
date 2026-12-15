import { describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { dexBuildVercel, dexPrepareProvider } from '../src/deploy'

const REPO_ROOT = path.resolve(import.meta.dir, '../../../..')
const STARTER_DIR = path.join(REPO_ROOT, 'templates', 'starter')
const FRAMEWORK_PACKAGES_DIR = path.join(REPO_ROOT, 'framework', 'packages')

describe('Vercel Build Output API v3 adapter', () => {
	test(
		'dexBuildVercel builds templates/starter into valid .vercel/output',
		async () => {
			const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'dex-vercel-deploy-'))
			try {
				await cp(STARTER_DIR, tmpDir, {
					recursive: true,
					filter: (src) => {
						const rel = path.relative(STARTER_DIR, src)
						if (!rel) return true
						const top = rel.split(path.sep)[0]
						return top !== 'node_modules' && top !== 'build'
					},
				})

				// Sync current framework workspace packages into tmpDir/packages/
				const packagesDir = path.join(tmpDir, 'packages')
				await mkdir(packagesDir, { recursive: true })
				for (const pkgName of ['shared', 'core', 'router', 'server', 'pie', 'dev', 'validation']) {
					const dstPkg = path.join(packagesDir, pkgName)
					const srcPkg = path.join(FRAMEWORK_PACKAGES_DIR, pkgName)
					await rm(dstPkg, { recursive: true, force: true })
					await cp(srcPkg, dstPkg, {
						recursive: true,
						filter: (src) => {
							const rel = path.relative(srcPkg, src)
							if (!rel) return true
							const top = rel.split(path.sep)[0]
							return top !== 'node_modules' && top !== 'tests'
						},
					})
				}

				const installProc = Bun.spawn(['bun', 'install', '--no-progress'], {
					cwd: tmpDir,
					stdout: 'pipe',
					stderr: 'pipe',
				})
				const installCode = await installProc.exited
				if (installCode !== 0) {
					const stderr = await new Response(installProc.stderr).text()
					throw new Error(`bun install failed (${installCode}): ${stderr}`)
				}

				const { outputDir, config } = await dexBuildVercel({ rootDir: tmpDir })

				// 1. config.json assertions
				const configPath = path.join(outputDir, 'config.json')
				expect(existsSync(configPath)).toBe(true)
				const parsedConfig = JSON.parse(await readFile(configPath, 'utf8'))
				expect(parsedConfig.version).toBe(3)
				expect(config.version).toBe(3)

				const routes = parsedConfig.routes as Array<Record<string, any>>
				const assetsIdx = routes.findIndex((r) => r.src === '/assets/(.*)')
				const devIdx = routes.findIndex((r) => r.src === '/__dev/(.*)' && r.status === 404)
				const apiIdx = routes.findIndex((r) => r.src === '/api/(.*)' && r.dest === '/api')
				const fsIdx = routes.findIndex((r) => r.handle === 'filesystem')
				const spaIdx = routes.findIndex((r) => r.src === '/(.*)' && r.dest === '/index.html')

				expect(assetsIdx).toBeGreaterThanOrEqual(0)
				expect(devIdx).toBeGreaterThan(assetsIdx)
				expect(apiIdx).toBeGreaterThan(devIdx)
				expect(fsIdx).toBeGreaterThan(apiIdx)
				expect(spaIdx).toBeGreaterThan(fsIdx)

				// 2. static HTML and cache-busting assertions
				const indexHtmlPath = path.join(outputDir, 'static', 'index.html')
				expect(existsSync(indexHtmlPath)).toBe(true)
				const indexHtml = await readFile(indexHtmlPath, 'utf8')
				expect(indexHtml).toMatch(/\/assets\/client\.js\?v=[a-f0-9]+/)
				expect(indexHtml).toMatch(/\/assets\/styles\.css\?v=[a-f0-9]+/)
				expect(indexHtml).not.toContain('/__dev/reload')

				// 3. client bundle & ESM chunks assertions
				const clientJsPath = path.join(outputDir, 'static', 'assets', 'client.js')
				expect(existsSync(clientJsPath)).toBe(true)
				const chunksDir = path.join(outputDir, 'static', 'assets', 'chunks')
				expect(existsSync(chunksDir)).toBe(true)
				const chunkFiles = await readdir(chunksDir)
				expect(chunkFiles.some((f) => f.endsWith('.js'))).toBe(true)

				// 4. serverless function metadata & bundle assertions
				const vcConfigPath = path.join(outputDir, 'functions', 'api.func', '.vc-config.json')
				const funcPkgPath = path.join(outputDir, 'functions', 'api.func', 'package.json')
				const funcEntryPath = path.join(outputDir, 'functions', 'api.func', 'index.mjs')
				expect(existsSync(vcConfigPath)).toBe(true)
				expect(existsSync(funcPkgPath)).toBe(true)
				expect(existsSync(funcEntryPath)).toBe(true)

				const vcConfig = JSON.parse(await readFile(vcConfigPath, 'utf8'))
				expect(vcConfig.runtime).toBe('bun1.x')
				expect(vcConfig.handler).toBe('index.mjs')
				expect(vcConfig.launcherType).toBe('Nodejs')
				expect(vcConfig.shouldAddHelpers).toBe(true)

				// 5. Dynamic import & invoke API handler
				const funcMod = await import(pathToFileURL(funcEntryPath).href + `?t=${Date.now()}`)
				expect(typeof funcMod.fetch).toBe('function')
				expect(typeof funcMod.default).toBe('object')
				expect(typeof funcMod.default?.fetch).toBe('function')

				const res = await funcMod.default.fetch(new Request('http://localhost/api/v1/health'))
				expect(res.status).toBe(200)
				const body = await res.json()
				expect(body).toEqual({ ok: true })

				const resNamed = await funcMod.fetch(new Request('http://localhost/api/v1/health'))
				expect(resNamed.status).toBe(200)
				expect(await resNamed.json()).toEqual({ ok: true })

				const dataRes = await funcMod.default.fetch(new Request('http://localhost/__dex/data?path=%2F'))
				expect(dataRes.status).toBe(200)
				expect(await dataRes.json()).toEqual({ hasLoader: false })
			} finally {
				await rm(tmpDir, { recursive: true, force: true })
			}
		},
		120_000
	)

	test('dexPrepareProvider generates isolated config files and .env.example for each non-vercel provider', async () => {
		const makeProviderDir = async () => {
			const dir = await mkdtemp(path.join(os.tmpdir(), 'dex-providers-test-'))
			await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: '@acme/my-dex-app' }), 'utf8')
			return dir
		}

		// Netlify (isolated dir)
		const netlifyDir = await makeProviderDir()
		try {
			const netlifyRes = await dexPrepareProvider({ rootDir: netlifyDir, provider: 'netlify' })
			expect(netlifyRes.filesWritten).toEqual(['netlify.toml', '.env.example'])
			const netlifyTomlRaw = await readFile(path.join(netlifyDir, 'netlify.toml'), 'utf8')
			expect(netlifyTomlRaw).not.toContain('/.netlify/functions/api')
			const netlify = Bun.TOML.parse(netlifyTomlRaw) as Record<string, any>
			expect(netlify.build.publish).toBe('build')
			expect(netlify.redirects[0].to).toBe('/index.html')
		} finally {
			await rm(netlifyDir, { recursive: true, force: true })
		}

		// Cloudflare (isolated dir)
		const cfDir = await makeProviderDir()
		try {
			const cfRes = await dexPrepareProvider({ rootDir: cfDir, provider: 'cloudflare' })
			expect(cfRes.filesWritten).toEqual(['wrangler.toml', 'build/.assetsignore', '.env.example'])
			const wrangler = Bun.TOML.parse(await readFile(path.join(cfDir, 'wrangler.toml'), 'utf8')) as Record<string, any>
			expect(wrangler.name).toBe('my-dex-app')
			expect(wrangler.assets.directory).toBe('build')
			const assetsIgnore = await readFile(path.join(cfDir, 'build', '.assetsignore'), 'utf8')
			expect(assetsIgnore).toContain('server')
			expect(assetsIgnore).toContain('server.exe')
			expect(assetsIgnore).toContain('__ssg')
		} finally {
			await rm(cfDir, { recursive: true, force: true })
		}

		// Railway (isolated dir)
		const railwayDir = await makeProviderDir()
		try {
			const railwayRes = await dexPrepareProvider({ rootDir: railwayDir, provider: 'railway' })
			expect(railwayRes.filesWritten).toEqual(['railway.toml', 'Dockerfile', '.dockerignore', '.env.example'])
			const railway = Bun.TOML.parse(await readFile(path.join(railwayDir, 'railway.toml'), 'utf8')) as Record<string, any>
			expect(railway.deploy.healthcheckPath).toBe('/api/v1/health')
			expect(existsSync(path.join(railwayDir, 'Dockerfile'))).toBe(true)
			expect(existsSync(path.join(railwayDir, '.dockerignore'))).toBe(true)
		} finally {
			await rm(railwayDir, { recursive: true, force: true })
		}

		// Render (isolated dir - Dockerfile & .dockerignore NOT masked by Railway)
		const renderDir = await makeProviderDir()
		try {
			const renderRes = await dexPrepareProvider({ rootDir: renderDir, provider: 'render' })
			expect(renderRes.filesWritten).toEqual(['render.yaml', 'Dockerfile', '.dockerignore', '.env.example'])
			const renderYaml = Bun.YAML.parse(await readFile(path.join(renderDir, 'render.yaml'), 'utf8')) as Record<string, any>
			expect(renderYaml.services[0].healthCheckPath).toBe('/api/v1/health')
			expect(existsSync(path.join(renderDir, 'Dockerfile'))).toBe(true)
			expect(existsSync(path.join(renderDir, '.dockerignore'))).toBe(true)
		} finally {
			await rm(renderDir, { recursive: true, force: true })
		}

		// Docker (isolated dir - Dockerfile & .dockerignore NOT masked by earlier providers)
		const dockerDir = await makeProviderDir()
		try {
			const dockerRes = await dexPrepareProvider({ rootDir: dockerDir, provider: 'docker' })
			expect(dockerRes.filesWritten).toEqual(['Dockerfile', 'docker-compose.yml', '.dockerignore', '.env.example'])
			const dockerfile = await readFile(path.join(dockerDir, 'Dockerfile'), 'utf8')
			expect(dockerfile).toContain('bun run build')
			expect(dockerfile).toContain('RUN chown -R dex:dex /app')
			expect(dockerfile).toContain('CMD ["./build/server"]')
			expect(dockerfile).toContain('http://127.0.0.1:${PORT:-7990}/api/v1/health')
			const compose = Bun.YAML.parse(await readFile(path.join(dockerDir, 'docker-compose.yml'), 'utf8')) as Record<string, any>
			expect(compose.services.app.build.dockerfile).toBe('Dockerfile')
			const dockerignore = await readFile(path.join(dockerDir, '.dockerignore'), 'utf8')
			expect(dockerignore).toContain('*.sqlite*')
			expect(dockerignore).toContain('.dex/')
		} finally {
			await rm(dockerDir, { recursive: true, force: true })
		}
	})

	test('dexPrepareProvider reports actual generated Vercel files in filesWritten and serves /__dex/data loader JSON', async () => {
		const appDir = await mkdtemp(path.join(os.tmpdir(), 'dex-prepare-vercel-'))
		try {
			const { symlink } = await import('node:fs/promises')
			await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(appDir, 'node_modules'))
			await mkdir(path.join(appDir, 'web', 'public'), { recursive: true })
			await mkdir(path.join(appDir, 'web', 'pages'), { recursive: true })
			await mkdir(path.join(appDir, 'routes', 'api'), { recursive: true })
			await writeFile(
				path.join(appDir, 'web', 'public', 'index.html'),
				`<!doctype html><html><body><div id="root"></div><script type="module" src="/assets/client.js"></script></body></html>\n`,
				'utf8'
			)
			await writeFile(
				path.join(appDir, 'web', 'pages', 'index.tsx'),
				`export async function loader({ query }: { query: URLSearchParams }) { return { greeting: 'hi-' + (query.get('name') ?? 'world') } }
export default function Home() { return <main>Vercel Home</main> }\n`,
				'utf8'
			)
			await writeFile(
				path.join(appDir, 'routes', 'api', 'index.ts'),
				`import { Elysia } from 'elysia'\nexport const api = new Elysia().get('/health', () => ({ ok: true }))\n`,
				'utf8'
			)

			const res = await dexPrepareProvider({ rootDir: appDir, provider: 'vercel' })
			expect(res.filesWritten).toContain('.vercel/output/config.json')
			expect(res.filesWritten).toContain('.vercel/output/functions/api.func/.vc-config.json')
			expect(res.filesWritten).toContain('.vercel/output/functions/api.func/index.mjs')
			expect(res.filesWritten).toContain('.vercel/output/functions/api.func/package.json')
			expect(res.filesWritten).toContain('.vercel/output/static/index.html')
			expect(res.filesWritten).toContain('.vercel/output/static/assets/client.js')
			expect(res.filesWritten).toContain('.env.example')
			expect(res.warnings.some((w) => w.includes('logs/dex.log') && w.includes('Observability'))).toBe(true)
			expect(existsSync(path.join(appDir, 'logs', 'dex.log'))).toBe(false)
			for (const rel of res.filesWritten) {
				expect(existsSync(path.join(appDir, rel))).toBe(true)
			}

			const funcEntryPath = path.join(appDir, '.vercel', 'output', 'functions', 'api.func', 'index.mjs')
			const funcMod = await import(pathToFileURL(funcEntryPath).href + `?t=${Date.now()}`)

			const dataRes = await funcMod.default.fetch(
				new Request('http://localhost/__dex/data?path=%2F%3Fname%3Ddex')
			)
			expect(dataRes.status).toBe(200)
			expect(await dataRes.json()).toEqual({ hasLoader: true, data: { greeting: 'hi-dex' } })

			const badOriginRes = await funcMod.default.fetch(
				new Request('http://localhost/__dex/data?path=https://evil.example/foo')
			)
			expect(badOriginRes.status).toBe(400)

			const missingRes = await funcMod.default.fetch(
				new Request('http://localhost/__dex/data?path=%2Fnonexistent')
			)
			expect(missingRes.status).toBe(404)
		} finally {
			await rm(appDir, { recursive: true, force: true })
		}
	})

	test('dexBuildVercel mounts SSR renderer and routes /(.*) -> /api when SSR routes exist, with structured JSON logging', async () => {
		const appDir = await mkdtemp(path.join(os.tmpdir(), 'dex-vercel-ssr-'))
		try {
			const { symlink } = await import('node:fs/promises')
			await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(appDir, 'node_modules'))
			await mkdir(path.join(appDir, 'web', 'public'), { recursive: true })
			await mkdir(path.join(appDir, 'web', 'pages'), { recursive: true })
			await writeFile(
				path.join(appDir, 'web', 'public', 'index.html'),
				`<!doctype html><html><body><div id="root"></div><script type="module" src="/assets/client.js"></script></body></html>\n`,
				'utf8'
			)
			await writeFile(
				path.join(appDir, 'web', 'pages', 'ssr.tsx'),
				`import { useLoaderData } from '@dex/router/client'
export const metadata = { renderStrategy: 'ssr' }
export async function loader() {
	return { msg: 'hello-vercel-ssr' }
}
export default function SsrPage() {
	const data = useLoaderData<{ msg: string }>()
	return <main><h1>SSR: {data?.msg}</h1></main>
}
`,
				'utf8'
			)

			const { outputDir, config } = await dexBuildVercel({ rootDir: appDir })
			const routes = config.routes
			const fsIdx = routes.findIndex((r) => r.handle === 'filesystem')
			const fallbackIdx = routes.findIndex((r) => r.src === '/(.*)' && r.dest === '/api')
			expect(fsIdx).toBeGreaterThanOrEqual(0)
			expect(fallbackIdx).toBeGreaterThan(fsIdx)

			const funcEntryPath = path.join(outputDir, 'functions', 'api.func', 'index.mjs')
			const funcMod = await import(pathToFileURL(funcEntryPath).href + `?t=${Date.now()}`)

			// Capture stdout to verify structured JSON log line is emitted without creating logs/dex.log
			const origStdoutWrite = process.stdout.write.bind(process.stdout)
			const loggedChunks: string[] = []
			process.stdout.write = ((chunk: string | Uint8Array, ...args: any[]) => {
				loggedChunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
				return origStdoutWrite(chunk, ...args)
			}) as typeof process.stdout.write

			let ssrRes: Response
			let html = ''
			try {
				ssrRes = await funcMod.default.fetch(
					new Request('http://localhost/ssr', { headers: { accept: 'text/html' } })
				)
				html = await ssrRes.text()
				await Bun.sleep(10)
			} finally {
				process.stdout.write = origStdoutWrite
			}

			expect(ssrRes.status).toBe(200)
			expect(ssrRes.headers.get('x-dex-render')).toBe('ssr')
			expect(html).toContain('hello-vercel-ssr')
			expect(existsSync(path.join(appDir, 'logs', 'dex.log'))).toBe(false)

			const jsonLogLines = loggedChunks
				.join('')
				.split('\n')
				.map((l) => l.trim())
				.filter((l) => l.startsWith('{'))
				.map((l) => JSON.parse(l))
			expect(jsonLogLines.some((entry) => entry.msg === 'request completed' && entry.path === '/ssr')).toBe(true)
		} finally {
			await rm(appDir, { recursive: true, force: true })
		}
	})

	test('dexBuildVercel rejects outDir equal to or escaping rootDir', async () => {
		const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'dex-vercel-outdir-'))
		try {
			await expect(dexBuildVercel({ rootDir: tmpDir, outDir: '.' })).rejects.toThrow(
				/escapes|must not equal|invalid|outside/i
			)
			await expect(dexBuildVercel({ rootDir: tmpDir, outDir: '../outside' })).rejects.toThrow(
				/escapes|must not equal|invalid|outside/i
			)
		} finally {
			await rm(tmpDir, { recursive: true, force: true })
		}
	})

	test('excludes static/index.html when root is SSR, and cache-busts __ssg/ HTML when root is SSG alongside SSR routes', async () => {
		// Case A: Root is SSR -> static/index.html must be excluded so GET / hits /api
		const ssrRootDir = await mkdtemp(path.join(os.tmpdir(), 'dex-vercel-root-ssr-'))
		try {
			await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(ssrRootDir, 'node_modules'))
			await mkdir(path.join(ssrRootDir, 'web', 'public'), { recursive: true })
			await mkdir(path.join(ssrRootDir, 'web', 'pages'), { recursive: true })
			await writeFile(
				path.join(ssrRootDir, 'web', 'public', 'index.html'),
				`<!doctype html><html><body><div id="root"></div><script type="module" src="/assets/client.js"></script></body></html>\n`,
				'utf8'
			)
			await writeFile(
				path.join(ssrRootDir, 'web', 'pages', 'index.tsx'),
				`export const metadata = { renderStrategy: 'ssr' }
export async function loader() { return { title: 'root-ssr-ok' } }
import { useLoaderData } from '@dex/router/client'
export default function Home() {
	const d = useLoaderData<{ title: string }>()
	return <main>{d?.title}</main>
}
`,
				'utf8'
			)

			const { outputDir } = await dexBuildVercel({ rootDir: ssrRootDir })
			expect(existsSync(path.join(outputDir, 'static', 'index.html'))).toBe(false)
			expect(existsSync(path.join(outputDir, 'functions', 'api.func', '__dex', 'index.html'))).toBe(true)

			const funcMod = await import(
				pathToFileURL(path.join(outputDir, 'functions', 'api.func', 'index.mjs')).href + `?t=${Date.now()}`
			)
			const res = await funcMod.default.fetch(new Request('http://localhost/', { headers: { accept: 'text/html' } }))
			expect(res.status).toBe(200)
			expect(res.headers.get('x-dex-render')).toBe('ssr')
			expect(await res.text()).toContain('root-ssr-ok')
		} finally {
			await rm(ssrRootDir, { recursive: true, force: true })
		}

		// Case B: Root is SSG alongside an SSR route -> static/index.html exists and __ssg/index.html is cache-busted
		const ssgAndSsrDir = await mkdtemp(path.join(os.tmpdir(), 'dex-vercel-ssg-cachebust-'))
		try {
			await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(ssgAndSsrDir, 'node_modules'))
			await mkdir(path.join(ssgAndSsrDir, 'web', 'public'), { recursive: true })
			await mkdir(path.join(ssgAndSsrDir, 'web', 'pages'), { recursive: true })
			await writeFile(
				path.join(ssgAndSsrDir, 'web', 'public', 'index.html'),
				`<!doctype html><html><body><div id="root"></div><script type="module" src="/assets/client.js"></script></body></html>\n`,
				'utf8'
			)
			await writeFile(
				path.join(ssgAndSsrDir, 'web', 'pages', 'index.tsx'),
				`export const metadata = { renderStrategy: 'ssg' }
export default function Home() { return <main>SSG Root</main> }
`,
				'utf8'
			)
			await writeFile(
				path.join(ssgAndSsrDir, 'web', 'pages', 'live.tsx'),
				`export const metadata = { renderStrategy: 'ssr' }
export default function Live() { return <main>SSR Live</main> }
`,
				'utf8'
			)

			const { outputDir } = await dexBuildVercel({ rootDir: ssgAndSsrDir })
			expect(existsSync(path.join(outputDir, 'static', 'index.html'))).toBe(true)
			const funcSsgIndex = path.join(outputDir, 'functions', 'api.func', '__dex', '__ssg', 'index.html')
			expect(existsSync(funcSsgIndex)).toBe(true)
			const ssgHtml = await readFile(funcSsgIndex, 'utf8')
			expect(ssgHtml).toMatch(/\/assets\/client\.js\?v=[a-f0-9]+/)
		} finally {
			await rm(ssgAndSsrDir, { recursive: true, force: true })
		}
	})

	test('mounts dexCsrf and passes trustProxy to dexCsrf and dexLoggerPlugin', async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), 'dex-vercel-csrf-'))
		try {
			await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(dir, 'node_modules'))
			await mkdir(path.join(dir, 'routes', 'api'), { recursive: true })
			await mkdir(path.join(dir, 'config', 'core'), { recursive: true })
			await writeFile(
				path.join(dir, 'config', 'core', 'index.ts'),
				`export default { server: { trustProxy: true, csrf: { secret: 'vercel-test-secret' } } }\n`,
				'utf8'
			)
			await writeFile(
				path.join(dir, 'routes', 'api', 'index.ts'),
				`import { Elysia } from 'elysia'
export const api = new Elysia()
	.get('/ping', () => ({ ok: true }))
	.post('/submit', () => ({ submitted: true }))
`,
				'utf8'
			)

			const { outputDir } = await dexBuildVercel({ rootDir: dir })
			const funcMod = await import(
				pathToFileURL(path.join(outputDir, 'functions', 'api.func', 'index.mjs')).href + `?t=${Date.now()}`
			)

			// GET via trusted proxy https sets Secure dex_csrf cookie and echoes x-request-id
			const reqId = '11111111-2222-4333-8444-555555555555'
			const getRes = await funcMod.default.fetch(
				new Request('http://localhost/api/ping', {
					headers: {
						'x-forwarded-proto': 'https',
						'x-request-id': reqId,
					},
				})
			)
			expect(getRes.status).toBe(200)
			expect(getRes.headers.get('x-request-id')).toBe(reqId)
			const setCookie = getRes.headers.get('set-cookie') ?? ''
			expect(setCookie).toContain('dex_csrf=')
			expect(setCookie).toContain('Secure')

			const tokenMatch = setCookie.match(/dex_csrf=([^;]+)/)
			expect(tokenMatch).not.toBeNull()
			const csrfToken = tokenMatch![1]!

			// POST without CSRF token is rejected with 403
			const blockedRes = await funcMod.default.fetch(
				new Request('http://localhost/api/submit', { method: 'POST' })
			)
			expect(blockedRes.status).toBe(403)

			// POST with valid CSRF cookie + header succeeds
			const okRes = await funcMod.default.fetch(
				new Request('http://localhost/api/submit', {
					method: 'POST',
					headers: {
						cookie: `dex_csrf=${csrfToken}`,
						'x-csrf-token': csrfToken,
					},
				})
			)
			expect(okRes.status).toBe(200)
			expect(await okRes.json()).toEqual({ submitted: true })
		} finally {
			await rm(dir, { recursive: true, force: true })
		}
	})

	test('omits Edge subdomain rewrites when hasServerRoutes is true so dexSpaFallback handles subdomains without 308 loop', async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), 'dex-vercel-subdomains-ssr-'))
		try {
			await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(dir, 'node_modules'))
			await mkdir(path.join(dir, 'web', 'public'), { recursive: true })
			await mkdir(path.join(dir, 'web', 'pages', 'admin'), { recursive: true })
			await mkdir(path.join(dir, 'config', 'core'), { recursive: true })
			await writeFile(
				path.join(dir, 'config', 'core', 'index.ts'),
				`export default {
	server: {
		subdomains: { admin: '/admin' },
		allowedHosts: ['example.com', 'admin.example.com'],
	},
}\n`,
				'utf8'
			)
			await writeFile(
				path.join(dir, 'web', 'public', 'index.html'),
				`<!doctype html><html><body><div id="root"></div><script type="module" src="/assets/client.js"></script></body></html>\n`,
				'utf8'
			)
			await writeFile(
				path.join(dir, 'web', 'pages', 'admin', 'index.tsx'),
				`export const metadata = { renderStrategy: 'ssr' }
export default function AdminHome() { return <main>Admin SSR Home</main> }
`,
				'utf8'
			)

			const { outputDir, config } = await dexBuildVercel({ rootDir: dir })
			expect(config.routes.some((r) => r.continue === true && Array.isArray(r.has))).toBe(false)

			const funcMod = await import(
				pathToFileURL(path.join(outputDir, 'functions', 'api.func', 'index.mjs')).href + `?t=${Date.now()}`
			)
			const subRes = await funcMod.default.fetch(
				new Request('https://admin.example.com/', {
					headers: { host: 'admin.example.com', accept: 'text/html' },
				})
			)
			expect(subRes.status).toBe(200)
			expect(await subRes.text()).toContain('Admin SSR Home')

			const canonRes = await funcMod.default.fetch(
				new Request('https://example.com/admin', {
					headers: { host: 'example.com', accept: 'text/html' },
				})
			)
			expect(canonRes.status).toBe(308)
			expect(canonRes.headers.get('location')).toBe('https://admin.example.com/')
		} finally {
			await rm(dir, { recursive: true, force: true })
		}
	})

	test('non-SSR /__dex/data passes cookies to loader, rejects traversal/backslashes/null bytes, and returns 500 JSON on loader error', async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), 'dex-vercel-data-hardening-'))
		try {
			await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(dir, 'node_modules'))
			await mkdir(path.join(dir, 'web', 'public'), { recursive: true })
			await mkdir(path.join(dir, 'web', 'pages'), { recursive: true })
			await writeFile(
				path.join(dir, 'web', 'public', 'index.html'),
				`<!doctype html><html><body><div id="root"></div><script type="module" src="/assets/client.js"></script></body></html>\n`,
				'utf8'
			)
			await writeFile(
				path.join(dir, 'web', 'pages', 'index.tsx'),
				`export async function loader({ cookies }: { cookies: Bun.CookieMap }) {
	return { session: cookies.get('session') ?? null }
}
export default function Home() { return <main>Home</main> }
`,
				'utf8'
			)
			await writeFile(
				path.join(dir, 'web', 'pages', 'boom.tsx'),
				`export async function loader() { throw new Error('loader exploded') }
export default function Boom() { return <main>Boom</main> }
`,
				'utf8'
			)

			const { outputDir } = await dexBuildVercel({ rootDir: dir })
			const funcMod = await import(
				pathToFileURL(path.join(outputDir, 'functions', 'api.func', 'index.mjs')).href + `?t=${Date.now()}`
			)

			const cookieRes = await funcMod.default.fetch(
				new Request('http://localhost/__dex/data?path=%2F', {
					headers: { cookie: 'session=abc-123' },
				})
			)
			expect(cookieRes.status).toBe(200)
			expect(await cookieRes.json()).toEqual({ hasLoader: true, data: { session: 'abc-123' } })

			for (const badPath of ['/a/../b', '/%2e%2e/secret', '/a\\b', '/a%5cb', '/a%00b']) {
				const badRes = await funcMod.default.fetch(
					new Request(`http://localhost/__dex/data?path=${encodeURIComponent(badPath)}`)
				)
				expect(badRes.status).toBe(400)
			}

			const errRes = await funcMod.default.fetch(
				new Request('http://localhost/__dex/data?path=%2Fboom')
			)
			expect(errRes.status).toBe(500)
			expect(await errRes.json()).toEqual({ error: 'Internal Server Error' })
		} finally {
			await rm(dir, { recursive: true, force: true })
		}
	})

	test('dexBuildVercel builds cleanly without web/public/index.html and copies public static files', async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), 'dex-vercel-no-html-'))
		try {
			await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(dir, 'node_modules'))
			await mkdir(path.join(dir, 'web', 'pages'), { recursive: true })
			await mkdir(path.join(dir, 'web', 'public', 'images'), { recursive: true })

			await writeFile(path.join(dir, 'web', 'public', 'favicon.ico'), 'FAVICON_DATA', 'utf8')
			await writeFile(path.join(dir, 'web', 'public', 'images', 'logo.png'), 'LOGO_DATA', 'utf8')
			await writeFile(
				path.join(dir, 'web', 'pages', 'index.tsx'),
				`export default function Home() { return <main>Vercel Without IndexHtml</main> }\n`,
				'utf8'
			)

			const { outputDir } = await dexBuildVercel({ rootDir: dir })
			const staticIndexHtml = path.join(outputDir, 'static', 'index.html')
			expect(existsSync(staticIndexHtml)).toBe(true)
			const html = await readFile(staticIndexHtml, 'utf8')
			expect(html).not.toContain('/__dev/reload')
			expect(html).toMatch(/\/assets\/client\.js\?v=[a-f0-9]+/)
			expect(await readFile(path.join(outputDir, 'static', 'favicon.ico'), 'utf8')).toBe('FAVICON_DATA')
			expect(await readFile(path.join(outputDir, 'static', 'images', 'logo.png'), 'utf8')).toBe('LOGO_DATA')
			expect(existsSync(path.join(outputDir, 'static', 'assets', 'client.js'))).toBe(true)
		} finally {
			await rm(dir, { recursive: true, force: true })
		}
	})

	test('hasServerRoutes + hasSubdomains excludes only SSG HTML paths and preserves custom web/public/*.html', async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), 'dex-vercel-custom-html-subdomains-'))
		try {
			await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(dir, 'node_modules'))
			await mkdir(path.join(dir, 'config', 'core'), { recursive: true })
			await mkdir(path.join(dir, 'web', 'public', 'legal'), { recursive: true })
			await mkdir(path.join(dir, 'web', 'pages', 'blog'), { recursive: true })
			await mkdir(path.join(dir, 'web', 'pages', 'admin'), { recursive: true })

			await writeFile(
				path.join(dir, 'config', 'core', 'index.ts'),
				`export default {
	server: {
		subdomains: { blog: '/blog' },
		allowedHosts: ['example.com', 'blog.example.com'],
	},
}\n`,
				'utf8'
			)
			await writeFile(
				path.join(dir, 'web', 'public', 'google-verify.html'),
				'google-site-verification: abc123',
				'utf8'
			)
			await writeFile(
				path.join(dir, 'web', 'public', 'legal', 'terms.html'),
				'<!doctype html><html><body>Custom Terms HTML</body></html>',
				'utf8'
			)
			await writeFile(
				path.join(dir, 'web', 'pages', 'index.tsx'),
				`export const metadata = { renderStrategy: 'ssg' }
export default function Home() { return <main>SSG Root</main> }
`,
				'utf8'
			)
			await writeFile(
				path.join(dir, 'web', 'pages', 'blog', 'index.tsx'),
				`export const metadata = { renderStrategy: 'ssg' }
export default function Blog() { return <main>SSG Blog</main> }
`,
				'utf8'
			)
			await writeFile(
				path.join(dir, 'web', 'pages', 'admin', 'index.tsx'),
				`export const metadata = { renderStrategy: 'ssr' }
export default function Admin() { return <main>SSR Admin</main> }
`,
				'utf8'
			)

			const { outputDir } = await dexBuildVercel({ rootDir: dir })

			// SSG HTML paths (index.html and blog/index.html) and internal __dex-shell.html must be excluded
			expect(existsSync(path.join(outputDir, 'static', 'index.html'))).toBe(false)
			expect(existsSync(path.join(outputDir, 'static', 'blog', 'index.html'))).toBe(false)
			expect(existsSync(path.join(outputDir, 'static', '__dex-shell.html'))).toBe(false)

			// Custom static HTML files from web/public/ must remain served in static/
			expect(await readFile(path.join(outputDir, 'static', 'google-verify.html'), 'utf8')).toBe(
				'google-site-verification: abc123'
			)
			expect(await readFile(path.join(outputDir, 'static', 'legal', 'terms.html'), 'utf8')).toBe(
				'<!doctype html><html><body>Custom Terms HTML</body></html>'
			)
		} finally {
			await rm(dir, { recursive: true, force: true })
		}
	})
})
