import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { dexBuildClient, dexPrepareBuild, dexPrerender } from '../src/tasks'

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
})
