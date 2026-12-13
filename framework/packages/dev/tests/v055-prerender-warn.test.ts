import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createDexRenderer } from '@dex/server'
import { dexBuildVercel, dexPrepareProvider } from '../src/deploy'
import { dexPrepareBuild, dexPrerender } from '../src/tasks'

const tempDirs: string[] = []

async function makeTempProject(): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), 'dex-dev-v055-'))
	tempDirs.push(dir)
	return dir
}

async function setupProject(opts: {
	appStrategy?: string
	pages: Array<{ file: string; routePath: string; strategy?: string; code?: string }>
	skipPrepare?: boolean
}): Promise<string> {
	const dir = await makeTempProject()
	await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(dir, 'node_modules'))
	await mkdir(path.join(dir, 'web', 'public'), { recursive: true })
	await mkdir(path.join(dir, 'web', 'pages'), { recursive: true })
	await mkdir(path.join(dir, '.dex', 'generated'), { recursive: true })

	if (opts.appStrategy !== undefined) {
		await mkdir(path.join(dir, 'config', 'core'), { recursive: true })
		await writeFile(
			path.join(dir, 'config', 'core', 'index.ts'),
			`export default {\n\tbuild: { renderStrategy: ${JSON.stringify(opts.appStrategy)} },\n}\n`,
			'utf8'
		)
	}

	await writeFile(
		path.join(dir, 'web', 'public', 'index.html'),
		`<!doctype html>\n<html><head><title>App</title></head><body><div id="root"></div></body></html>\n`,
		'utf8'
	)

	const routeEntries: string[] = []
	for (const p of opts.pages) {
		const metaLine = p.strategy ? `export const metadata = { renderStrategy: ${JSON.stringify(p.strategy)} }\n` : ''
		const body = p.code ?? `${metaLine}export default function Page() { return <main>Page ${p.routePath}</main> }\n`
		await writeFile(path.join(dir, 'web', 'pages', p.file), body, 'utf8')
		routeEntries.push(
			`\t{\n\t\tfile: ${JSON.stringify(p.file)},\n\t\tpath: ${JSON.stringify(p.routePath)},\n\t\tsegments: ${p.routePath === '/' ? '[]' : `[{ kind: 'static', raw: ${JSON.stringify(p.routePath.slice(1))} }]`},\n\t\timportPage: () => import(${JSON.stringify(`../../web/pages/${p.file}`)}),\n\t},`
		)
	}

	await writeFile(
		path.join(dir, '.dex', 'generated', 'routes.ts'),
		`export const routes = [\n${routeEntries.join('\n')}\n]\n`,
		'utf8'
	)
	await writeFile(path.join(dir, '.dex', 'generated', 'layouts.ts'), `export const layouts = {}\n`, 'utf8')

	if (!opts.skipPrepare) {
		await dexPrepareBuild({ rootDir: dir })
	}
	return dir
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!
		await rm(dir, { recursive: true, force: true })
	}
})

describe('@dex/dev dexPrerender strategy validation and React 19.2 prerender()', () => {
	it('throws explicitly when app default renderStrategy is unknown (no SPA fallback)', async () => {
		const dir = await setupProject({
			appStrategy: 'unknown-mode',
			pages: [{ file: 'index.tsx', routePath: '/' }],
		})

		let caught: unknown
		try {
			await dexPrerender({ rootDir: dir })
		} catch (err) {
			caught = err
		}

		expect(caught).toBeInstanceOf(Error)
		const message = (caught as Error).message
		expect(message).toContain('unknown-mode')
		expect(message).toContain("'spa'")
		expect(message).toContain("'ssg'")
		expect(message).toContain("'ssr'")
		expect(message).toContain("'isr'")
		expect(message).toContain("'ppr'")
		expect(existsSync(path.join(dir, 'build', '__ssg', 'index.html'))).toBe(false)
	})

	it('throws explicitly when a page metadata.renderStrategy is unknown (no SPA fallback)', async () => {
		const dir = await setupProject({
			appStrategy: 'spa',
			pages: [
				{ file: 'index.tsx', routePath: '/', strategy: 'ssg' },
				{ file: 'about.tsx', routePath: '/about', strategy: 'bogus' },
			],
		})

		let caught: unknown
		try {
			await dexPrerender({ rootDir: dir })
		} catch (err) {
			caught = err
		}

		expect(caught).toBeInstanceOf(Error)
		const message = (caught as Error).message
		expect(message).toContain('/about')
		expect(message).toContain('bogus')
		expect(message).toContain("'spa'")
		expect(message).toContain("'ssg'")
	})

	it('does not emit warnings for supported strategies (spa, ssg, ssr, isr, ppr)', async () => {
		const dir = await setupProject({
			appStrategy: 'ssr',
			pages: [
				{ file: 'index.tsx', routePath: '/', strategy: 'ssg' },
				{ file: 'live.tsx', routePath: '/live', strategy: 'ssr' },
				{ file: 'blog.tsx', routePath: '/blog', strategy: 'isr' },
				{ file: 'dash.tsx', routePath: '/dash', strategy: 'ppr' },
			],
		})

		const warnings: string[] = []
		const origWarn = console.warn
		console.warn = (...args: any[]) => {
			warnings.push(args.map((a) => String(a)).join(' '))
		}
		try {
			await dexPrerender({ rootDir: dir })
		} finally {
			console.warn = origWarn
		}

		expect(warnings).toEqual([])
		expect(existsSync(path.join(dir, 'build', '__ssg', 'index.html'))).toBe(true)
		expect(existsSync(path.join(dir, 'build', '__ssg', 'live', 'index.html'))).toBe(false)
		expect(existsSync(path.join(dir, 'build', '__ppr', 'dash', 'prelude.html'))).toBe(true)
	})

	it('throws explicitly when build/index.html is missing', async () => {
		const dir = await setupProject({
			appStrategy: 'ssg',
			pages: [{ file: 'index.tsx', routePath: '/' }],
			skipPrepare: true,
		})

		await expect(dexPrerender({ rootDir: dir })).rejects.toThrow(/index\.html/)
	})

	it('throws explicitly when web/layouts/global.tsx exists and fails to import', async () => {
		const dir = await setupProject({
			appStrategy: 'ssg',
			pages: [{ file: 'index.tsx', routePath: '/' }],
		})
		await mkdir(path.join(dir, 'web', 'layouts'), { recursive: true })
		await writeFile(path.join(dir, 'web', 'layouts', 'global.tsx'), 'export default function Broken( { // syntax error\n', 'utf8')

		await expect(dexPrerender({ rootDir: dir })).rejects.toThrow(/global\.tsx/)
	})

	it('throws explicitly when a page module fails to import', async () => {
		const dir = await setupProject({
			appStrategy: 'ssg',
			pages: [
				{
					file: 'broken.tsx',
					routePath: '/broken',
					code: `import { nope } from './does-not-exist'\nexport default function Page() { return <main>{nope}</main> }\n`,
				},
			],
		})

		await expect(dexPrerender({ rootDir: dir })).rejects.toThrow(/\/broken/)
	})

	it('awaits async Suspense boundaries for SSG via React 19.2 prerender()', async () => {
		const dir = await setupProject({
			appStrategy: 'ssg',
			pages: [
				{
					file: 'async-ssg.tsx',
					routePath: '/async',
					code: `import { Suspense, use } from 'react'
const dataPromise = new Promise<string>((resolve) => setTimeout(() => resolve('Resolved Async SSG Content'), 10))
function AsyncBody() {
	const value = use(dataPromise)
	return <p>{value}</p>
}
export default function AsyncPage() {
	return (
		<main>
			<Suspense fallback={<p>Loading...</p>}>
				<AsyncBody />
			</Suspense>
		</main>
	)
}
`,
				},
			],
		})

		await dexPrerender({ rootDir: dir })
		const html = await readFile(path.join(dir, 'build', '__ssg', 'async', 'index.html'), 'utf8')
		expect(html).toContain('Resolved Async SSG Content')
		expect(html).not.toContain('Loading...')
	})

	it('writes __ppr/<route>/prelude.html and postponed.json for PPR routes and resumes /dash via createDexRenderer', async () => {
		const dir = await setupProject({
			appStrategy: 'ppr',
			pages: [
				{
					file: 'dash.tsx',
					routePath: '/dash',
					code: `import { Suspense } from 'react'
import { useLoaderData } from '@dex/router/client'

export async function loader() {
	await Bun.sleep(15)
	return { message: 'Resumed Dynamic Content' }
}

function DynamicHole() {
	const data = useLoaderData<{ message: string }>()
	return <span data-resumed="true">{data?.message}</span>
}

export default function DashPage() {
	return (
		<main>
			<h1>Static Shell Header</h1>
			<Suspense fallback={<p>Dynamic Skeleton</p>}>
				<DynamicHole />
			</Suspense>
		</main>
	)
}
`,
				},
			],
		})

		await dexPrerender({ rootDir: dir })
		const preludePath = path.join(dir, 'build', '__ppr', 'dash', 'prelude.html')
		const postponedPath = path.join(dir, 'build', '__ppr', 'dash', 'postponed.json')
		expect(existsSync(preludePath)).toBe(true)
		expect(existsSync(postponedPath)).toBe(true)

		const prelude = await readFile(preludePath, 'utf8')
		expect(prelude).toContain('Static Shell Header')
		expect(prelude).toContain('Dynamic Skeleton')

		const postponed = JSON.parse(await readFile(postponedPath, 'utf8'))
		expect(postponed).toBeTruthy()
		expect(typeof postponed).toBe('object')

		const routesMod = await import(
			pathToFileURL(path.join(dir, '.dex', 'generated', 'routes.ts')).href + `?t=${Date.now()}`
		)
		const renderer = createDexRenderer({
			routes: routesMod.routes,
			indexHtmlPath: path.join(dir, 'build', 'index.html'),
			pprDir: path.join(dir, 'build', '__ppr'),
			defaultStrategy: 'ppr',
		})
		const res = await renderer.renderRoute({
			pathname: '/dash',
			url: new URL('http://localhost/dash'),
			request: new Request('http://localhost/dash', { headers: { accept: 'text/html' } }),
		})
		expect(res).not.toBeNull()
		expect(res!.status).toBe(200)
		expect(res!.headers.get('x-dex-render')).toBe('ppr')
		expect(res!.headers.get('x-dex-ppr')).toBe('resume')
		const resumedHtml = await res!.text()
		expect(resumedHtml).toContain('Static Shell Header')
		expect(resumedHtml).toContain('Dynamic Skeleton')
		expect(resumedHtml).toContain('Resumed Dynamic Content')
		expect(resumedHtml).toContain('$RC(')
		expect(resumedHtml).toContain('__dex-loader-data')
	})

	it('dexPrepareProvider throws when package.json exists and is invalid JSON', async () => {
		const dir = await makeTempProject()
		await writeFile(path.join(dir, 'package.json'), '{ invalid json', 'utf8')

		await expect(dexPrepareProvider({ rootDir: dir, provider: 'render' })).rejects.toThrow(/package\.json/)
	})

	it('dexBuildVercel throws when config exists and fails to load', async () => {
		const dir = await makeTempProject()
		await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(dir, 'node_modules'))
		await mkdir(path.join(dir, 'config', 'core'), { recursive: true })
		await writeFile(path.join(dir, 'config', 'core', 'index.ts'), `throw new Error('Broken vercel config')\n`, 'utf8')

		await expect(dexBuildVercel({ rootDir: dir })).rejects.toThrow(/Broken vercel config/)
	})

	it('dexPrerender replaces nested <div> inside <div id="root"> cleanly via HTMLRewriter', async () => {
		const dir = await setupProject({
			appStrategy: 'ssg',
			pages: [
				{
					file: 'index.tsx',
					routePath: '/',
					code: `export default function NestedRootTest() { return <main><h1>Rendered Content</h1></main> }\n`,
				},
			],
			skipPrepare: true,
		})

		await writeFile(
			path.join(dir, 'web', 'public', 'index.html'),
			`<!doctype html>\n<html><head><title>Nested</title></head><body><div id="root"><div class="spinner"><span>Loading...</span></div></div><script type="module" src="/assets/client.js"></script></body></html>\n`,
			'utf8'
		)

		await dexPrepareBuild({ rootDir: dir })
		await dexPrerender({ rootDir: dir })

		const html = await readFile(path.join(dir, 'build', '__ssg', 'index.html'), 'utf8')
		expect(html).toContain('Rendered Content')
		expect(html).toMatch(/<div id="root">[\s\S]*<h1>Rendered Content<\/h1>[\s\S]*<\/div><script/)
		expect(html).not.toContain('spinner')
		expect(html).not.toContain('Loading...')
	})
})
