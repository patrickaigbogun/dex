import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { dexBuild, dexBuildClient, dexBuildServer, dexPrepareBuild, dexPrerender, generateIndexHtml } from '../src/tasks'

const tempDirs: string[] = []

async function makeTempProject(): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), 'dex-dev-v051-'))
	tempDirs.push(dir)
	return dir
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!
		await rm(dir, { recursive: true, force: true })
	}
})

describe('@dex/dev v0.5.1 build correctness', () => {
	it('honors config.build.outDir, inlines PUBLIC_* env vars, and hydrates/prerenders with nested server.fonts', async () => {
		const dir = await makeTempProject()
		await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(dir, 'node_modules'))
		await mkdir(path.join(dir, 'config', 'core'), { recursive: true })
		await mkdir(path.join(dir, 'web', 'public'), { recursive: true })
		await mkdir(path.join(dir, 'web', 'pages'), { recursive: true })
		await mkdir(path.join(dir, '.dex', 'generated'), { recursive: true })

		// Split config with custom outDir + nested server.fonts + nested build.renderStrategy
		await writeFile(
			path.join(dir, 'config', 'core', 'index.ts'),
			`export default {
				server: {
					port: 8123,
					fonts: { sans: 'Inter' },
				},
				build: {
					outDir: 'dist',
					renderStrategy: 'ssg',
				},
			}\n`,
			'utf8'
		)

		await writeFile(
			path.join(dir, '.env'),
			`PUBLIC_APP_NAME="DexRealBuildTest"\nSECRET_API_KEY="super-secret-never-inline"\n`,
			'utf8'
		)

		await writeFile(
			path.join(dir, 'web', 'public', 'index.html'),
			`<!doctype html>
<html>
	<head><title>Test</title></head>
	<body>
		<div id="root"></div>
		<script>new EventSource('/__dev/reload')</script>
		<script type="module" src="/assets/client.js"></script>
	</body>
</html>
`,
			'utf8'
		)

		await writeFile(
			path.join(dir, 'web', 'pages', 'index.tsx'),
			`export const metadata = { title: 'Home SSG', description: 'Prerendered page' }
export default function HomePage() {
	return <main data-env={process.env.PUBLIC_APP_NAME}>Hello SSG World</main>
}
`,
			'utf8'
		)

		await writeFile(
			path.join(dir, '.dex', 'generated', 'routes.ts'),
			`export const routes = [
	{
		file: 'index.tsx',
		path: '/',
		segments: [],
		importPage: () => import('../../web/pages/index.tsx'),
	},
]
`,
			'utf8'
		)

		await writeFile(
			path.join(dir, '.dex', 'generated', 'layouts.ts'),
			`export const layouts = {}\n`,
			'utf8'
		)

		// 1. dexPrepareBuild writes to dist/ (NOT build/) and strips /__dev/reload
		await dexPrepareBuild({ rootDir: dir })
		expect(existsSync(path.join(dir, 'dist', 'index.html'))).toBe(true)
		expect(existsSync(path.join(dir, 'build'))).toBe(false)
		const preparedHtml = await readFile(path.join(dir, 'dist', 'index.html'), 'utf8')
		expect(preparedHtml).not.toContain('/__dev/reload')

		// 2. dexPrerender reads nested build.renderStrategy & server.fonts and writes to dist/__ssg/
		await dexPrerender({ rootDir: dir })
		const ssgHtml = await readFile(path.join(dir, 'dist', '__ssg', 'index.html'), 'utf8')
		expect(ssgHtml).toContain('Hello SSG World')
		expect(ssgHtml).toContain('<title>Home SSG</title>')
		expect(ssgHtml).toContain('fonts.googleapis.com')
		expect(ssgHtml).toContain('Inter')

		// 3. dexBuildClient writes to dist/assets/client.js and inlines PUBLIC_* (but NOT SECRET_*)
		await dexBuildClient({ rootDir: dir })
		const clientJsPath = path.join(dir, 'dist', 'assets', 'client.js')
		expect(existsSync(clientJsPath)).toBe(true)
		const clientJs = await readFile(clientJsPath, 'utf8')
		// Also check chunk files since code splitting puts the page in a chunk
		const chunksDir = path.join(dir, 'dist', 'assets', 'chunks')
		let allBuiltJs = clientJs
		if (existsSync(chunksDir)) {
			const { readdir } = await import('node:fs/promises')
			for (const f of await readdir(chunksDir)) {
				if (f.endsWith('.js')) {
					allBuiltJs += '\n' + (await readFile(path.join(chunksDir, f), 'utf8'))
				}
			}
		}
		expect(allBuiltJs).toContain('DexRealBuildTest')
		expect(allBuiltJs).not.toContain('super-secret-never-inline')
	})

	it('dexBuildClient uses in-process Bun.build() and strips loader() exports and server-only secrets/imports', async () => {
		const dir = await makeTempProject()
		await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(dir, 'node_modules'))
		await mkdir(path.join(dir, 'web', 'public'), { recursive: true })
		await mkdir(path.join(dir, 'web', 'pages'), { recursive: true })
		await mkdir(path.join(dir, '.dex', 'generated'), { recursive: true })

		await writeFile(
			path.join(dir, 'web', 'public', 'index.html'),
			`<!doctype html><html><body><div id="root"></div><script type="module" src="/assets/client.js"></script></body></html>\n`,
			'utf8'
		)

		await writeFile(
			path.join(dir, 'web', 'pages', 'index.tsx'),
			`import { Database } from 'bun:sqlite'

const SERVER_ONLY_TOKEN = 'SECRET_SERVER_DB_TOKEN_NEVER_SHIP'

export async function loader({ params }: { params: Record<string, string> }): Promise<{ ok: boolean; token: string }> {
	const db = new Database(':memory:')
	const rows = db.query('SELECT 1 as n').all()
	const regexCheck = /\\{secret\\}/g
	return { ok: rows.length > 0 && regexCheck.test('{secret}'), token: \`\${SERVER_ONLY_TOKEN}-\${params.id ?? '0'}\` }
}

export default function SecretPage() {
	return <main>Client Safe View</main>
}
`,
			'utf8'
		)

		await writeFile(
			path.join(dir, 'web', 'pages', 'about.tsx'),
			`const ANOTHER_SECRET = 'CONST_LOADER_SECRET_XYZ'

export const loader = async () => ({
	secret: ANOTHER_SECRET,
})

export default function AboutPage() {
	return <main>About Client Safe</main>
}
`,
			'utf8'
		)

		await writeFile(
			path.join(dir, '.dex', 'generated', 'routes.ts'),
			`export const routes = [
	{
		file: 'index.tsx',
		path: '/',
		segments: [],
		hasLoader: true,
		importPage: () => import('../../web/pages/index.tsx'),
	},
	{
		file: 'about.tsx',
		path: '/about',
		segments: [{ kind: 'static', value: 'about' }],
		hasLoader: true,
		importPage: () => import('../../web/pages/about.tsx'),
	},
]
`,
			'utf8'
		)

		await writeFile(path.join(dir, '.dex', 'generated', 'layouts.ts'), `export const layouts = {}\n`, 'utf8')

		await dexBuildClient({ rootDir: dir })

		const assetsDir = path.join(dir, 'build', 'assets')
		expect(existsSync(path.join(assetsDir, 'client.js'))).toBe(true)

		let allBuiltJs = await readFile(path.join(assetsDir, 'client.js'), 'utf8')
		const chunksDir = path.join(assetsDir, 'chunks')
		if (existsSync(chunksDir)) {
			const { readdir } = await import('node:fs/promises')
			for (const f of await readdir(chunksDir)) {
				if (f.endsWith('.js')) {
					allBuiltJs += '\n' + (await readFile(path.join(chunksDir, f), 'utf8'))
				}
			}
		}

		expect(allBuiltJs).toContain('Client Safe View')
		expect(allBuiltJs).toContain('About Client Safe')
		expect(allBuiltJs).not.toContain('SECRET_SERVER_DB_TOKEN_NEVER_SHIP')
		expect(allBuiltJs).not.toContain('CONST_LOADER_SECRET_XYZ')
		expect(allBuiltJs).not.toContain('bun:sqlite')
	})

	it('dexBuildClient strips loader() after JSX unescaped apostrophe, mixed declarations, and re-exports', async () => {
		const dir = await makeTempProject()
		await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(dir, 'node_modules'))
		await mkdir(path.join(dir, 'web', 'public'), { recursive: true })
		await mkdir(path.join(dir, 'web', 'pages'), { recursive: true })
		await mkdir(path.join(dir, 'web', 'server'), { recursive: true })
		await mkdir(path.join(dir, '.dex', 'generated'), { recursive: true })

		await writeFile(
			path.join(dir, 'web', 'public', 'index.html'),
			`<!doctype html><html><body><div id="root"></div><script type="module" src="/assets/client.js"></script></body></html>\n`,
			'utf8'
		)

		await writeFile(
			path.join(dir, 'web', 'server', 'helpers.ts'),
			`export const clientSafeHelper = 'CLIENT_SAFE_REEXPORT_VALUE'
export async function serverLoader() {
	return { secret: 'REEXPORT_SECRET_NEVER_SHIP' }
}
`,
			'utf8'
		)

		await writeFile(
			path.join(dir, 'web', 'server', 'only-loader.ts'),
			`export async function onlyServerLoader() {
	return { secret: 'ONLY_REEXPORT_SECRET_NEVER_SHIP' }
}
`,
			'utf8'
		)

		await writeFile(
			path.join(dir, 'web', 'pages', 'apostrophe.tsx'),
			`const APOSTROPHE_PAGE_SECRET = 'APOSTROPHE_LOADER_SECRET_NEVER_SHIP'

export default function ApostrophePage() {
	return <div>It's working!</div>
}

export async function loader(): Promise<{ a: string }[]> {
	return [{ a: APOSTROPHE_PAGE_SECRET }]
}
`,
			'utf8'
		)

		await writeFile(
			path.join(dir, 'web', 'pages', 'mixed.tsx'),
			`const MIXED_LOADER_SECRET = 'MIXED_LOADER_SECRET_NEVER_SHIP'

export const pageTag = 'MIXED_PAGE_TAG_OK', loader = async () => ({ secret: MIXED_LOADER_SECRET })

export default function MixedPage() {
	return <main>{pageTag}</main>
}
`,
			'utf8'
		)

		await writeFile(
			path.join(dir, 'web', 'pages', 'reexport-partial.tsx'),
			`export { clientSafeHelper, serverLoader as loader } from '../server/helpers'

export default function ReexportPartialPage() {
	return <main>Partial Reexport Safe</main>
}
`,
			'utf8'
		)

		await writeFile(
			path.join(dir, 'web', 'pages', 'reexport-only.tsx'),
			`export { onlyServerLoader as loader } from '../server/only-loader'

export default function ReexportOnlyPage() {
	return <main>Reexport Only Safe</main>
}
`,
			'utf8'
		)

		await writeFile(
			path.join(dir, '.dex', 'generated', 'routes.ts'),
			`export const routes = [
	{
		file: 'apostrophe.tsx',
		path: '/apostrophe',
		segments: [{ kind: 'static', value: 'apostrophe' }],
		hasLoader: true,
		importPage: () => import('../../web/pages/apostrophe.tsx'),
	},
	{
		file: 'mixed.tsx',
		path: '/mixed',
		segments: [{ kind: 'static', value: 'mixed' }],
		hasLoader: true,
		importPage: () => import('../../web/pages/mixed.tsx'),
	},
	{
		file: 'reexport-partial.tsx',
		path: '/reexport-partial',
		segments: [{ kind: 'static', value: 'reexport-partial' }],
		hasLoader: true,
		importPage: () => import('../../web/pages/reexport-partial.tsx'),
	},
	{
		file: 'reexport-only.tsx',
		path: '/reexport-only',
		segments: [{ kind: 'static', value: 'reexport-only' }],
		hasLoader: true,
		importPage: () => import('../../web/pages/reexport-only.tsx'),
	},
]
`,
			'utf8'
		)

		await writeFile(path.join(dir, '.dex', 'generated', 'layouts.ts'), `export const layouts = {}\n`, 'utf8')

		await dexBuildClient({ rootDir: dir })

		const assetsDir = path.join(dir, 'build', 'assets')
		let allBuiltJs = await readFile(path.join(assetsDir, 'client.js'), 'utf8')
		const chunksDir = path.join(assetsDir, 'chunks')
		if (existsSync(chunksDir)) {
			const { readdir } = await import('node:fs/promises')
			for (const f of await readdir(chunksDir)) {
				if (f.endsWith('.js')) {
					allBuiltJs += '\n' + (await readFile(path.join(chunksDir, f), 'utf8'))
				}
			}
		}

		expect(allBuiltJs).toContain("It's working!")
		expect(allBuiltJs).toContain('MIXED_PAGE_TAG_OK')
		expect(allBuiltJs).toContain('CLIENT_SAFE_REEXPORT_VALUE')
		expect(allBuiltJs).toContain('Partial Reexport Safe')
		expect(allBuiltJs).toContain('Reexport Only Safe')
		expect(allBuiltJs).not.toContain('APOSTROPHE_LOADER_SECRET_NEVER_SHIP')
		expect(allBuiltJs).not.toContain('MIXED_LOADER_SECRET_NEVER_SHIP')
		expect(allBuiltJs).not.toContain('REEXPORT_SECRET_NEVER_SHIP')
		expect(allBuiltJs).not.toContain('ONLY_REEXPORT_SECRET_NEVER_SHIP')
	})

	it('dexBuildClient throws a descriptive Error containing build logs on failure', async () => {
		const dir = await makeTempProject()
		await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(dir, 'node_modules'))
		await mkdir(path.join(dir, 'web', 'pages'), { recursive: true })
		await mkdir(path.join(dir, '.dex', 'generated'), { recursive: true })

		await writeFile(
			path.join(dir, 'web', 'pages', 'index.tsx'),
			`import { missingSymbol } from './non-existent-dep'\nexport default function Broken() { return <div>{missingSymbol}</div> }\n`,
			'utf8'
		)
		await writeFile(
			path.join(dir, '.dex', 'generated', 'routes.ts'),
			`export const routes = [{ file: 'index.tsx', path: '/', segments: [], importPage: () => import('../../web/pages/index.tsx') }]\n`,
			'utf8'
		)
		await writeFile(path.join(dir, '.dex', 'generated', 'layouts.ts'), `export const layouts = {}\n`, 'utf8')

		await expect(dexBuildClient({ rootDir: dir })).rejects.toThrow(/Client build failed:[\s\S]*non-existent-dep/)
	})

	it('dexBuildServer compiles a standalone server binary via in-process Bun.build({ compile })', async () => {
		const dir = await makeTempProject()
		await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(dir, 'node_modules'))
		await mkdir(path.join(dir, 'config', 'core'), { recursive: true })
		await mkdir(path.join(dir, 'routes', 'api'), { recursive: true })
		await mkdir(path.join(dir, '.dex', 'generated'), { recursive: true })

		await writeFile(
			path.join(dir, 'config', 'core', 'index.ts'),
			`export default {
				build: {
					outDir: 'dist',
				},
			}\n`,
			'utf8'
		)

		await writeFile(
			path.join(dir, 'routes', 'api', 'index.ts'),
			`import { Elysia } from 'elysia'
export const apiRoutes = new Elysia().get('/health', () => ({ ok: true }))
`,
			'utf8'
		)

		await writeFile(path.join(dir, '.dex', 'generated', 'routes.ts'), `export const routes = []\n`, 'utf8')
		await writeFile(path.join(dir, '.dex', 'generated', 'layouts.ts'), `export const layouts = {}\n`, 'utf8')

		await dexBuildServer({ rootDir: dir })

		const outBin = path.join(dir, 'dist', 'server')
		expect(existsSync(outBin)).toBe(true)
		const info = await stat(outBin)
		expect(info.isFile()).toBe(true)
		expect(info.size).toBeGreaterThan(0)
		expect(info.mode & 0o111).toBeGreaterThan(0)

		const probe = Bun.serve({ port: 0, reusePort: false, fetch: () => new Response('x') })
		const freePort = probe.port!
		probe.stop(true)

		const proc = Bun.spawn([outBin], {
			cwd: dir,
			env: { ...process.env, PORT: String(freePort) },
			stdout: 'pipe',
			stderr: 'pipe',
		})

		try {
			const url = `http://127.0.0.1:${freePort}/api/health`
			let healthRes: Response | null = null
			const deadline = Date.now() + 5000

			while (Date.now() < deadline) {
				if (proc.exitCode !== null) {
					const stderrText = await new Response(proc.stderr).text()
					throw new Error(`Compiled server exited early with code ${proc.exitCode}: ${stderrText}`)
				}
				try {
					healthRes = await fetch(url)
					break
				} catch {
					await new Promise((r) => setTimeout(r, 25))
				}
			}

			expect(healthRes).not.toBeNull()
			expect(healthRes!.status).toBe(200)
			expect(await healthRes!.json()).toEqual({ ok: true })
		} finally {
			proc.kill('SIGTERM')
			await proc.exited
		}
	})

	it('dexBuildServer throws a descriptive Error containing build logs on failure', async () => {
		const dir = await makeTempProject()
		await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(dir, 'node_modules'))
		await mkdir(path.join(dir, 'routes', 'api'), { recursive: true })
		await mkdir(path.join(dir, '.dex', 'generated'), { recursive: true })

		await writeFile(
			path.join(dir, 'routes', 'api', 'index.ts'),
			`import { missingApiDep } from './missing-server-dep'
export const apiRoutes = missingApiDep
`,
			'utf8'
		)
		await writeFile(path.join(dir, '.dex', 'generated', 'routes.ts'), `export const routes = []\n`, 'utf8')
		await writeFile(path.join(dir, '.dex', 'generated', 'layouts.ts'), `export const layouts = {}\n`, 'utf8')

		await expect(dexBuildServer({ rootDir: dir })).rejects.toThrow(/Server build failed:[\s\S]*missing-server-dep/)
	})

	it('generateIndexHtml emits dev reload script only when dev: true and styles link when hasStyles !== false', () => {
		const devHtml = generateIndexHtml({ dev: true, hasStyles: true })
		expect(devHtml).toContain('<!doctype html>')
		expect(devHtml).toContain('<div id="root"></div>')
		expect(devHtml).toContain('/__dev/reload')
		expect(devHtml).toContain('/assets/styles.css')
		expect(devHtml).toContain('/assets/client.js')

		const prodHtml = generateIndexHtml({ dev: false, hasStyles: false })
		expect(prodHtml).toContain('<!doctype html>')
		expect(prodHtml).toContain('<div id="root"></div>')
		expect(prodHtml).not.toContain('/__dev/reload')
		expect(prodHtml).not.toContain('/assets/styles.css')
		expect(prodHtml).toContain('/assets/client.js')
	})

	it('dexBuild builds without web/public/index.html, copies safe web/public static files, and omits /__dev/reload', async () => {
		const outerDir = await makeTempProject()
		const dir = path.join(outerDir, 'app')
		await mkdir(dir, { recursive: true })
		await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(dir, 'node_modules'))
		await mkdir(path.join(dir, 'web', 'pages'), { recursive: true })
		await mkdir(path.join(dir, 'web', 'public', 'images'), { recursive: true })
		await mkdir(path.join(dir, 'web', 'public', 'assets'), { recursive: true })
		await mkdir(path.join(dir, 'routes', 'api'), { recursive: true })

		// Deliberately NO web/public/index.html
		await writeFile(path.join(dir, 'web', 'public', 'favicon.ico'), 'ICO_BYTES', 'utf8')
		await writeFile(path.join(dir, 'web', 'public', 'robots.txt'), 'User-agent: *\nAllow: /\n', 'utf8')
		await writeFile(path.join(dir, 'web', 'public', 'images', 'logo.png'), 'PNG_BYTES', 'utf8')
		await writeFile(path.join(dir, 'web', 'public', '.gitkeep'), '', 'utf8')
		await writeFile(path.join(dir, 'web', 'public', '.env'), 'SECRET=1', 'utf8')
		await writeFile(path.join(dir, 'web', 'public', 'assets', 'stale.js'), 'stale', 'utf8')

		const outsideSecret = path.join(outerDir, 'outside-secret.txt')
		await writeFile(outsideSecret, 'OUTSIDE_SECRET', 'utf8')
		await symlink(outsideSecret, path.join(dir, 'web', 'public', 'escaped.txt'))

		await writeFile(
			path.join(dir, 'web', 'pages', 'index.tsx'),
			`export const metadata = { renderStrategy: 'ssg', title: 'No Index Shell' }
export default function Home() {
	return <main>Built Without index.html</main>
}
`,
			'utf8'
		)
		await writeFile(
			path.join(dir, 'routes', 'api', 'index.ts'),
			`import { Elysia } from 'elysia'
export const apiRoutes = new Elysia().get('/health', () => ({ ok: true }))
`,
			'utf8'
		)

		await dexBuild({ rootDir: dir })

		const buildIndexPath = path.join(dir, 'build', 'index.html')
		expect(existsSync(buildIndexPath)).toBe(true)
		const buildIndexHtml = await readFile(buildIndexPath, 'utf8')
		expect(buildIndexHtml).not.toContain('/__dev/reload')
		expect(buildIndexHtml).toMatch(/\/assets\/client\.js\?v=[a-f0-9]+/)
		expect(buildIndexHtml).not.toContain('/assets/styles.css')
		expect(buildIndexHtml).toContain('Built Without index.html')

		// Static user files copied; dotfiles, old public/assets/, and escaping symlinks skipped
		expect(await readFile(path.join(dir, 'build', 'favicon.ico'), 'utf8')).toBe('ICO_BYTES')
		expect(await readFile(path.join(dir, 'build', 'robots.txt'), 'utf8')).toBe('User-agent: *\nAllow: /\n')
		expect(await readFile(path.join(dir, 'build', 'images', 'logo.png'), 'utf8')).toBe('PNG_BYTES')
		expect(existsSync(path.join(dir, 'build', '.gitkeep'))).toBe(false)
		expect(existsSync(path.join(dir, 'build', '.env'))).toBe(false)
		expect(existsSync(path.join(dir, 'build', 'escaped.txt'))).toBe(false)
		expect(existsSync(path.join(dir, 'build', 'assets', 'stale.js'))).toBe(false)
		expect(existsSync(path.join(dir, 'build', 'assets', 'client.js'))).toBe(true)
		expect(existsSync(path.join(dir, 'build', 'server'))).toBe(true)
	})

	it('dexPrepareBuild strips only the dev reload <script> without crossing </script> boundaries', async () => {
		const dir = await makeTempProject()
		await mkdir(path.join(dir, 'web', 'public'), { recursive: true })
		await writeFile(
			path.join(dir, 'web', 'public', 'index.html'),
			`<!doctype html>
<html>
	<head><script>window.HEAD_SCRIPT = true</script></head>
	<body>
		<div id="root"></div>
		<script>window.KEEP_BEFORE = 1</script>
		<script>
			const es = new EventSource('/__dev/reload')
			es.addEventListener('reload', () => location.reload())
		</script>
		<script type="module" src="/assets/client.js"></script>
	</body>
</html>
`,
			'utf8'
		)

		await dexPrepareBuild({ rootDir: dir })

		const outHtml = await readFile(path.join(dir, 'build', 'index.html'), 'utf8')
		expect(outHtml).not.toContain('/__dev/reload')
		expect(outHtml).toContain('<script>window.HEAD_SCRIPT = true</script>')
		expect(outHtml).toContain('<script>window.KEEP_BEFORE = 1</script>')
		expect(outHtml).toContain('<script type="module" src="/assets/client.js"></script>')
	})

	it('dexBuild cache-busts __ppr/*/prelude.html and writes clean cache-busted __dex-shell.html', async () => {
		const dir = await makeTempProject()
		await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(dir, 'node_modules'))
		await mkdir(path.join(dir, 'web', 'pages'), { recursive: true })

		await writeFile(
			path.join(dir, 'web', 'pages', 'index.tsx'),
			`export const metadata = { renderStrategy: 'ssg' }
export default function Home() { return <main>HOME_SSG_MARKER</main> }
`,
			'utf8'
		)
		await writeFile(
			path.join(dir, 'web', 'pages', 'dash.tsx'),
			`import { Suspense, use } from 'react'
const pending = new Promise<string>(() => {})
export const metadata = { renderStrategy: 'ppr' }
function Hole() { return <span>{use(pending)}</span> }
export default function Dash() {
	return <main><h1>PPR_HEADER</h1><Suspense fallback={<p>Loading...</p>}><Hole /></Suspense></main>
}
`,
			'utf8'
		)

		await dexBuild({ rootDir: dir })

		const preludePath = path.join(dir, 'build', '__ppr', 'dash', 'prelude.html')
		expect(existsSync(preludePath)).toBe(true)
		const preludeHtml = await readFile(preludePath, 'utf8')
		expect(preludeHtml).toMatch(/\/assets\/client\.js\?v=[a-f0-9]+/)
		expect(preludeHtml).toContain('PPR_HEADER')

		const shellPath = path.join(dir, 'build', '__dex-shell.html')
		expect(existsSync(shellPath)).toBe(true)
		const shellHtml = await readFile(shellPath, 'utf8')
		expect(shellHtml).toMatch(/\/assets\/client\.js\?v=[a-f0-9]+/)
		expect(shellHtml).not.toContain('/__dev/reload')
		expect(shellHtml).not.toContain('HOME_SSG_MARKER')
	})
})
