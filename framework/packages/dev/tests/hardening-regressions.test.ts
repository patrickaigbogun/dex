import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { dexBuildVercel } from '../src/deploy'
import { createStripLoaderPlugin, dexBuild, dexBuildClient, dexPrepareBuild } from '../src/tasks'

const NODE_MODULES_SRC = path.resolve(import.meta.dir, '../../../node_modules')
const tempDirs: string[] = []

async function makeTempDir(prefix = 'dex-dev-hardening-'): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
	tempDirs.push(dir)
	return dir
}

async function readBuiltJs(assetsDir: string): Promise<string> {
	let all = await readFile(path.join(assetsDir, 'client.js'), 'utf8')
	const chunksDir = path.join(assetsDir, 'chunks')
	if (existsSync(chunksDir)) {
		for (const file of await readdir(chunksDir)) {
			if (file.endsWith('.js')) {
				all += '\n' + (await readFile(path.join(chunksDir, file), 'utf8'))
			}
		}
	}
	return all
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!
		await rm(dir, { recursive: true, force: true })
	}
})

describe('@dex/dev hardening regressions: loader stripping', () => {
	it('strips Unicode-escaped, destructured, namespace-reexported, and symlinked ESM loaders in dexBuildClient', async () => {
		const outerDir = await makeTempDir('dex-strip-outer-')
		const dir = path.join(outerDir, 'app')
		const sharedPagesDir = path.join(dir, 'web', 'pages', 'shared')
		await mkdir(dir, { recursive: true })
		await mkdir(sharedPagesDir, { recursive: true })
		await symlink(NODE_MODULES_SRC, path.join(outerDir, 'node_modules'))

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
			path.join(dir, 'web', 'server', 'ns-loader.ts'),
			`export const fetchSecret = () => 'NAMESPACE_REEXPORT_SECRET_NEVER_SHIP'\n`,
			'utf8'
		)

		// 1. Unicode escape: export const l\u006fader
		await writeFile(
			path.join(dir, 'web', 'pages', 'unicode.tsx'),
			`const UNICODE_SECRET = 'UNICODE_ESCAPE_SECRET_NEVER_SHIP'
export const l\\u006fader = async () => ({ secret: UNICODE_SECRET })
export default function UnicodePage() {
	return <main>Unicode Escape Safe</main>
}
`,
			'utf8'
		)

		// 2. Destructuring: export const { loader } = ... and mixed export const { keepMe, loader } = ...
		await writeFile(
			path.join(dir, 'web', 'pages', 'destructure-only.tsx'),
			`const ONLY_OBJ = { loader: async () => ({ secret: 'DESTRUCT_ONLY_SECRET_NEVER_SHIP' }) }
export const { loader } = ONLY_OBJ
export default function DestructOnlyPage() {
	return <main>Destruct Only Safe</main>
}
`,
			'utf8'
		)

		await writeFile(
			path.join(dir, 'web', 'pages', 'destructure-mixed.tsx'),
			`const mixedObj = {
	keepMe: 'DESTRUCT_SAFE_VALUE',
	loader: async () => ({ secret: 'DESTRUCT_MIXED_SECRET' }),
}
export const { keepMe, loader } = mixedObj
export default function DestructMixedPage() {
	return <main>{keepMe}</main>
}
`,
			'utf8'
		)

		// 3. Namespace re-export: export * as loader from ...
		await writeFile(
			path.join(dir, 'web', 'pages', 'ns.tsx'),
			`export * as loader from '../server/ns-loader'
export default function NsPage() {
	return <main>Namespace Reexport Safe</main>
}
`,
			'utf8'
		)

		// 4. Symlinked page inside pagesDir (symlinked web/pages/linked.tsx -> file inside pagesDir)
		const linkedTarget = path.join(sharedPagesDir, 'linked-page.tsx')
		await writeFile(
			linkedTarget,
			`const SYMLINK_SECRET = 'SYMLINK_PAGE_SECRET_NEVER_SHIP'
export const loader = async () => ({ secret: SYMLINK_SECRET })
export default function LinkedPage() {
	return <main>Symlinked Page Safe</main>
}
`,
			'utf8'
		)
		await symlink(linkedTarget, path.join(dir, 'web', 'pages', 'linked.tsx'))

		await writeFile(
			path.join(dir, '.dex', 'generated', 'routes.ts'),
			`export const routes = [
	{ file: 'unicode.tsx', path: '/unicode', segments: [{ kind: 'static', raw: 'unicode' }], hasLoader: true, importPage: () => import('../../web/pages/unicode.tsx') },
	{ file: 'destructure-only.tsx', path: '/destructure-only', segments: [{ kind: 'static', raw: 'destructure-only' }], hasLoader: true, importPage: () => import('../../web/pages/destructure-only.tsx') },
	{ file: 'destructure-mixed.tsx', path: '/destructure-mixed', segments: [{ kind: 'static', raw: 'destructure-mixed' }], hasLoader: true, importPage: () => import('../../web/pages/destructure-mixed.tsx') },
	{ file: 'ns.tsx', path: '/ns', segments: [{ kind: 'static', raw: 'ns' }], hasLoader: true, importPage: () => import('../../web/pages/ns.tsx') },
	{ file: 'linked.tsx', path: '/linked', segments: [{ kind: 'static', raw: 'linked' }], hasLoader: true, importPage: () => import('../../web/pages/linked.tsx') },
]
`,
			'utf8'
		)
		await writeFile(path.join(dir, '.dex', 'generated', 'layouts.ts'), `export const layouts = {}\n`, 'utf8')

		await dexBuildClient({ rootDir: dir })

		const built = await readBuiltJs(path.join(dir, 'build', 'assets'))
		expect(built).toContain('Unicode Escape Safe')
		expect(built).toContain('Destruct Only Safe')
		expect(built).toContain('DESTRUCT_SAFE_VALUE')
		expect(built).toContain('Namespace Reexport Safe')
		expect(built).toContain('Symlinked Page Safe')

		expect(built).not.toContain('UNICODE_ESCAPE_SECRET_NEVER_SHIP')
		expect(built).not.toContain('DESTRUCT_ONLY_SECRET_NEVER_SHIP')
		expect(built).not.toContain('NAMESPACE_REEXPORT_SECRET_NEVER_SHIP')
		expect(built).not.toContain('SYMLINK_PAGE_SECRET_NEVER_SHIP')

		// Verify destructure-mixed chunk does not export `loader`
		const chunksDir = path.join(dir, 'build', 'assets', 'chunks')
		const mixedChunk = (await readdir(chunksDir)).find((f) => f.startsWith('destructure-mixed-') && f.endsWith('.js'))
		expect(mixedChunk).toBeDefined()
		const mixedChunkCode = await readFile(path.join(chunksDir, mixedChunk!), 'utf8')
		expect(mixedChunkCode).not.toMatch(/\bas loader\b/)
		expect(mixedChunkCode).not.toMatch(/export\s*\{[^}]*\bloader\b/)
	})

	it('createStripLoaderPlugin strips loader from a symlinked pagesDir and preserves non-loader destructured bindings', async () => {
		const outerDir = await makeTempDir('dex-strip-symdir-')
		const realPagesDir = path.join(outerDir, 'real-pages')
		const pagesSymlink = path.join(outerDir, 'pages')
		const outDir = path.join(outerDir, 'out')
		await mkdir(realPagesDir, { recursive: true })
		await mkdir(outDir, { recursive: true })
		await symlink(realPagesDir, pagesSymlink)

		await writeFile(
			path.join(realPagesDir, 'sym-page.js'),
			`const src = { keepMe: 'SYM_KEEP_OK', loader: () => 'SYM_DIR_SECRET_NEVER_SHIP' }
export const { keepMe, loader } = src
export const pageName = 'SymDirPage'
`,
			'utf8'
		)

		const result = await Bun.build({
			entrypoints: [path.join(pagesSymlink, 'sym-page.js')],
			outdir: outDir,
			target: 'bun',
			format: 'esm',
			minify: false,
			plugins: [createStripLoaderPlugin(pagesSymlink)],
		})
		expect(result.success).toBe(true)

		const mod = await import(pathToFileURL(path.join(outDir, 'sym-page.js')).href + `?t=${Date.now()}`)
		expect(mod.pageName).toBe('SymDirPage')
		expect(mod.keepMe).toBe('SYM_KEEP_OK')
		expect(mod.loader).toBeUndefined()
		expect('loader' in mod).toBe(false)
	})

	it('strips CJS exports.loader, computed module.exports, getter loader(), and unbraced if (cond) exports.loader validly', async () => {
		const dir = await makeTempDir('dex-strip-cjs-')
		const pagesDir = path.join(dir, 'pages')
		const outDir = path.join(dir, 'out')
		await mkdir(pagesDir, { recursive: true })
		await mkdir(outDir, { recursive: true })

		// CJS exports.loader = ...
		await writeFile(
			path.join(pagesDir, 'cjs-direct.js'),
			`exports.safe = 'CJS_DIRECT_SAFE'
exports.loader = function () { return 'CJS_DIRECT_SECRET_NEVER_SHIP' }
`,
			'utf8'
		)

		// Computed module.exports = { ['loader']: ... } and getter get loader() {}
		await writeFile(
			path.join(pagesDir, 'cjs-obj.js'),
			`module.exports = {
	safe: 'CJS_OBJ_SAFE',
	['loader']: () => 'CJS_COMPUTED_SECRET_NEVER_SHIP',
	get loader() { return () => 'CJS_GETTER_SECRET_NEVER_SHIP' },
}
`,
			'utf8'
		)

		// Unbraced if (cond) exports.loader = ... followed by a statement that must still execute unconditionally
		await writeFile(
			path.join(pagesDir, 'cjs-unbraced-if.js'),
			`const cond = false
if (cond) exports.loader = () => 'CJS_UNBRACED_IF_SECRET_NEVER_SHIP'
exports.afterIf = 'AFTER_UNBRACED_IF_SAFE'
`,
			'utf8'
		)

		const entryPath = path.join(dir, 'entry.js')
		await writeFile(
			entryPath,
			`import * as direct from './pages/cjs-direct.js'
import * as obj from './pages/cjs-obj.js'
import * as unbraced from './pages/cjs-unbraced-if.js'
export { direct, obj, unbraced }
`,
			'utf8'
		)

		const result = await Bun.build({
			entrypoints: [entryPath],
			outdir: outDir,
			target: 'bun',
			format: 'esm',
			minify: false,
			plugins: [createStripLoaderPlugin(pagesDir)],
		})

		expect(result.success).toBe(true)
		const outJsPath = path.join(outDir, 'entry.js')
		const bundled = await readFile(outJsPath, 'utf8')

		expect(bundled).not.toContain('CJS_DIRECT_SECRET_NEVER_SHIP')
		expect(bundled).not.toContain('CJS_COMPUTED_SECRET_NEVER_SHIP')
		expect(bundled).not.toContain('CJS_GETTER_SECRET_NEVER_SHIP')
		expect(bundled).not.toContain('CJS_UNBRACED_IF_SECRET_NEVER_SHIP')

		const mod = await import(pathToFileURL(outJsPath).href + `?t=${Date.now()}`)
		expect(mod.direct.safe).toBe('CJS_DIRECT_SAFE')
		expect(mod.direct.loader).toBeUndefined()
		expect(mod.obj.safe).toBe('CJS_OBJ_SAFE')
		expect(mod.obj.loader).toBeUndefined()
		expect(mod.unbraced.afterIf).toBe('AFTER_UNBRACED_IF_SAFE')
		expect(mod.unbraced.loader).toBeUndefined()
	})
})

describe('@dex/dev hardening regressions: safe outDir and assetsignore', () => {
	it('rejects build.outDir: ".." and outDir: "." before any rm() runs', async () => {
		const outerDir = await makeTempDir('dex-outdir-guard-')
		const appDir = path.join(outerDir, 'app')
		await mkdir(path.join(appDir, 'web', 'public'), { recursive: true })
		await symlink(NODE_MODULES_SRC, path.join(appDir, 'node_modules'))
		await writeFile(
			path.join(appDir, 'web', 'public', 'index.html'),
			`<!doctype html><html><body><div id="root"></div></body></html>\n`,
			'utf8'
		)

		const parentCanary = path.join(outerDir, 'parent-canary.txt')
		const rootCanary = path.join(appDir, 'root-canary.txt')
		await writeFile(parentCanary, 'DO_NOT_DELETE_PARENT', 'utf8')
		await writeFile(rootCanary, 'DO_NOT_DELETE_ROOT', 'utf8')

		await mkdir(path.join(appDir, 'config', 'core'), { recursive: true })
		for (const badOutDir of ['..', '.']) {
			await writeFile(
				path.join(appDir, 'config', 'core', 'index.ts'),
				`export default { build: { outDir: ${JSON.stringify(badOutDir)} } }\n`,
				'utf8'
			)

			await expect(dexPrepareBuild({ rootDir: appDir })).rejects.toThrow(/escapes|must not equal|invalid|outside/i)
			await expect(dexBuildClient({ rootDir: appDir })).rejects.toThrow(/escapes|must not equal|invalid|outside/i)
			await expect(dexBuild({ rootDir: appDir })).rejects.toThrow(/escapes|must not equal|invalid|outside/i)
			await expect(dexBuildVercel({ rootDir: appDir })).rejects.toThrow(/escapes|must not equal|invalid|outside/i)
		}

		// Reset config to valid and verify direct option overrides are also rejected before rm()
		await writeFile(path.join(appDir, 'config', 'core', 'index.ts'), `export default {}\n`, 'utf8')
		await expect(dexBuildClient({ rootDir: appDir, outdir: '..' })).rejects.toThrow(/escapes|must not equal|invalid|outside/i)
		await expect(dexBuildClient({ rootDir: appDir, outdir: '.' })).rejects.toThrow(/escapes|must not equal|invalid|outside/i)
		await expect(dexBuildVercel({ rootDir: appDir, outDir: '..' })).rejects.toThrow(/escapes|must not equal|invalid|outside/i)
		await expect(dexBuildVercel({ rootDir: appDir, outDir: '.' })).rejects.toThrow(/escapes|must not equal|invalid|outside/i)

		expect(await readFile(parentCanary, 'utf8')).toBe('DO_NOT_DELETE_PARENT')
		expect(await readFile(rootCanary, 'utf8')).toBe('DO_NOT_DELETE_ROOT')
	})

	it('dexBuild automatically emits build/.assetsignore when wrangler.toml exists', async () => {
		const dir = await makeTempDir('dex-build-wrangler-')
		await symlink(NODE_MODULES_SRC, path.join(dir, 'node_modules'))
		await mkdir(path.join(dir, 'web', 'public'), { recursive: true })
		await mkdir(path.join(dir, 'web', 'pages'), { recursive: true })
		await mkdir(path.join(dir, 'routes', 'api'), { recursive: true })

		await writeFile(
			path.join(dir, 'wrangler.toml'),
			`name = "cf-auto-ignore"\ncompatibility_date = "2025-01-01"\n[assets]\n  directory = "build"\n`,
			'utf8'
		)
		await writeFile(
			path.join(dir, 'web', 'public', 'index.html'),
			`<!doctype html><html><body><div id="root"></div><script type="module" src="/assets/client.js"></script></body></html>\n`,
			'utf8'
		)
		await writeFile(
			path.join(dir, 'web', 'pages', 'index.tsx'),
			`export default function Home() { return <main>CF Home</main> }\n`,
			'utf8'
		)
		await writeFile(
			path.join(dir, 'routes', 'api', 'index.ts'),
			`import { Elysia } from 'elysia'\nexport const apiRoutes = new Elysia().get('/health', () => ({ ok: true }))\n`,
			'utf8'
		)

		await dexBuild({ rootDir: dir })

		const assetsIgnorePath = path.join(dir, 'build', '.assetsignore')
		expect(existsSync(assetsIgnorePath)).toBe(true)
		const content = await readFile(assetsIgnorePath, 'utf8')
		expect(content).toContain('server')
		expect(content).toContain('server.exe')
		expect(content).toContain('__ssg')
		expect(content).toContain('__ppr/')
		expect(content).toContain('*.map')
	})
})

describe('@dex/dev hardening regressions: dexBuildVercel', () => {
	it('supports export const api and excludes __ppr/ from .vercel/output/static', async () => {
		const dir = await makeTempDir('dex-vercel-api-ppr-')
		await symlink(NODE_MODULES_SRC, path.join(dir, 'node_modules'))
		await mkdir(path.join(dir, 'web', 'public'), { recursive: true })
		await mkdir(path.join(dir, 'web', 'pages'), { recursive: true })
		await mkdir(path.join(dir, 'routes', 'api'), { recursive: true })

		await writeFile(
			path.join(dir, 'web', 'public', 'index.html'),
			`<!doctype html><html><body><div id="root"></div><script type="module" src="/assets/client.js"></script></body></html>\n`,
			'utf8'
		)
		await writeFile(
			path.join(dir, 'web', 'pages', 'dash.tsx'),
			`import { Suspense, use } from 'react'
const pending = new Promise<string>(() => {})
export const metadata = { renderStrategy: 'ppr' }
function Hole() { return <span>{use(pending)}</span> }
export default function DashPage() {
	return <main><h1>PPR Shell</h1><Suspense fallback={<p>Loading</p>}><Hole /></Suspense></main>
}
`,
			'utf8'
		)
		await writeFile(
			path.join(dir, 'routes', 'api', 'index.ts'),
			`import { Elysia } from 'elysia'\nexport const api = new Elysia().get('/ping', () => ({ pong: true, via: 'export-const-api' }))\n`,
			'utf8'
		)

		const { outputDir, config } = await dexBuildVercel({ rootDir: dir })

		// __ppr/ was generated in build/ by dexPrerender, cache-busted, and MUST be excluded from .vercel/output/static/
		const buildPreludePath = path.join(dir, 'build', '__ppr', 'dash', 'prelude.html')
		expect(existsSync(buildPreludePath)).toBe(true)
		expect(await readFile(buildPreludePath, 'utf8')).toMatch(/\/assets\/client\.js\?v=[a-f0-9]+/)
		const funcPreludePath = path.join(outputDir, 'functions', 'api.func', '__dex', '__ppr', 'dash', 'prelude.html')
		expect(existsSync(funcPreludePath)).toBe(true)
		expect(await readFile(funcPreludePath, 'utf8')).toMatch(/\/assets\/client\.js\?v=[a-f0-9]+/)
		expect(existsSync(path.join(outputDir, 'static', '__ppr'))).toBe(false)
		expect(existsSync(path.join(outputDir, 'static', '__ssg'))).toBe(false)
		expect(existsSync(path.join(outputDir, 'static', '__dex-shell.html'))).toBe(false)
		expect(existsSync(path.join(outputDir, 'static', 'server'))).toBe(false)

		const fsIdx = config.routes.findIndex((r) => r.handle === 'filesystem')
		const catchAllIdx = config.routes.findIndex((r) => r.src === '/(.*)' && r.dest === '/api')
		expect(fsIdx).toBeGreaterThanOrEqual(0)
		expect(catchAllIdx).toBeGreaterThan(fsIdx)

		const funcEntryPath = path.join(outputDir, 'functions', 'api.func', 'index.mjs')
		const funcMod = await import(pathToFileURL(funcEntryPath).href + `?t=${Date.now()}`)
		const res = await funcMod.default.fetch(new Request('http://localhost/api/ping'))
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ pong: true, via: 'export-const-api' })

		const dashRes = await funcMod.default.fetch(
			new Request('http://localhost/dash', { headers: { accept: 'text/html' } })
		)
		expect(dashRes.status).toBe(200)
		expect(dashRes.headers.get('x-dex-render')).toBe('ppr')
	})

	it('rejects apiPrefix: "/" for Vercel builds', async () => {
		const dir = await makeTempDir('dex-vercel-root-prefix-')
		await symlink(NODE_MODULES_SRC, path.join(dir, 'node_modules'))
		await mkdir(path.join(dir, 'config', 'core'), { recursive: true })
		await writeFile(path.join(dir, 'config', 'core', 'index.ts'), `export default { api: { prefix: '/' } }\n`, 'utf8')

		await expect(dexBuildVercel({ rootDir: dir })).rejects.toThrow(/non-root apiPrefix/)
	})

	it('supports bun:sqlite imports when targeting Vercel bun1.x serverless runtime', async () => {
		const dir = await makeTempDir('dex-vercel-bun-sqlite-')
		await symlink(NODE_MODULES_SRC, path.join(dir, 'node_modules'))
		await mkdir(path.join(dir, 'routes', 'api'), { recursive: true })
		await writeFile(
			path.join(dir, 'routes', 'api', 'index.ts'),
			`import { Elysia } from 'elysia'
import { Database } from 'bun:sqlite'
export const api = new Elysia().get('/db', () => {
	const db = new Database(':memory:')
	return db.query('SELECT 1 as ok').get()
})
`,
			'utf8'
		)

		const { outputDir } = await dexBuildVercel({ rootDir: dir })
		const vcConfig = JSON.parse(
			await readFile(path.join(outputDir, 'functions', 'api.func', '.vc-config.json'), 'utf8')
		)
		expect(vcConfig.runtime).toBe('bun1.x')

		const funcEntryPath = path.join(outputDir, 'functions', 'api.func', 'index.mjs')
		const funcMod = await import(pathToFileURL(funcEntryPath).href + `?t=${Date.now()}`)
		const res = await funcMod.default.fetch(new Request('http://localhost/api/db'))
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ ok: 1 })
	})
})
