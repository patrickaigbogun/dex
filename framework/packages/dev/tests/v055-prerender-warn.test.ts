import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { dexPrepareBuild, dexPrerender } from '../src/tasks'

const tempDirs: string[] = []

async function makeTempProject(): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), 'dex-dev-v055-'))
	tempDirs.push(dir)
	return dir
}

async function setupProject(opts: {
	appStrategy?: string
	pages: Array<{ file: string; routePath: string; strategy?: string }>
}): Promise<string> {
	const dir = await makeTempProject()
	await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(dir, 'node_modules'))
	await mkdir(path.join(dir, 'web', 'public'), { recursive: true })
	await mkdir(path.join(dir, 'web', 'pages'), { recursive: true })
	await mkdir(path.join(dir, '.dex', 'generated'), { recursive: true })

	if (opts.appStrategy !== undefined) {
		await writeFile(
			path.join(dir, 'dex.config.ts'),
			`export default {\n\trenderStrategy: ${JSON.stringify(opts.appStrategy)},\n}\n`,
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
		await writeFile(
			path.join(dir, 'web', 'pages', p.file),
			`${metaLine}export default function Page() { return <main>Page ${p.routePath}</main> }\n`,
			'utf8'
		)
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

	await dexPrepareBuild({ rootDir: dir })
	return dir
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!
		await rm(dir, { recursive: true, force: true })
	}
})

describe('@dex/dev dexPrerender strategy validation warnings', () => {
	it('emits console.warn when app default renderStrategy is unknown', async () => {
		const dir = await setupProject({
			appStrategy: 'unknown-mode',
			pages: [{ file: 'index.tsx', routePath: '/' }],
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

		expect(warnings.length).toBeGreaterThanOrEqual(1)
		const combined = warnings.join('\n')
		expect(combined).toContain('unknown-mode')
		expect(combined).toContain("'spa'")
		expect(combined).toContain("'ssg'")
		expect(combined.toLowerCase()).toContain('falling back')
		expect(existsSync(path.join(dir, 'build', '__ssg', 'index.html'))).toBe(false)
	})

	it('emits console.warn when a page metadata.renderStrategy is unknown', async () => {
		const dir = await setupProject({
			appStrategy: 'spa',
			pages: [
				{ file: 'index.tsx', routePath: '/', strategy: 'ssg' },
				{ file: 'about.tsx', routePath: '/about', strategy: 'bogus' },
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

		expect(warnings.length).toBe(1)
		expect(warnings[0]).toContain('/about')
		expect(warnings[0]).toContain('bogus')
		expect(warnings[0]).toContain("'spa'")
		expect(warnings[0]).toContain("'ssg'")
		expect(warnings[0]!.toLowerCase()).toContain('falling back')
		expect(existsSync(path.join(dir, 'build', '__ssg', 'index.html'))).toBe(true)
		expect(existsSync(path.join(dir, 'build', '__ssg', 'about', 'index.html'))).toBe(false)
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
	})
})
