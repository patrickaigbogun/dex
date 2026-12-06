import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import * as fs from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { generateFsRoutes, watchFsRoutes } from '../src/generate'

const tempDirs: string[] = []

async function makeTempProject(useDexGeneratedLayout = true) {
	const dir = await mkdtemp(path.join(os.tmpdir(), 'dex-watch-cache-test-'))
	tempDirs.push(dir)
	const pagesDir = path.join(dir, 'web/pages')
	const layoutsDir = path.join(dir, 'web/layouts')
	const outDir = useDexGeneratedLayout ? path.join(dir, '.dex/generated') : path.join(dir, '.generated')
	await mkdir(pagesDir, { recursive: true })
	await mkdir(layoutsDir, { recursive: true })
	await mkdir(outDir, { recursive: true })
	return {
		dir,
		pagesDir,
		layoutsDir,
		outDir,
		outTs: path.join(outDir, 'routes.ts'),
		outJson: path.join(outDir, 'manifest.json'),
		outLayoutsTs: path.join(outDir, 'layouts.ts'),
		defaultCacheFile: useDexGeneratedLayout
			? path.join(dir, '.dex/cache/routes-cache.json')
			: path.join(outDir, '.routes-cache.json'),
	}
}

async function waitForFileContains(filePath: string, needle: string, timeoutMs = 3000) {
	const start = Date.now()
	while (Date.now() - start < timeoutMs) {
		try {
			const content = await readFile(filePath, 'utf8')
			if (content.includes(needle)) return content
		} catch {
			// retry
		}
		await new Promise((r) => setTimeout(r, 40))
	}
	return await readFile(filePath, 'utf8')
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!
		await rm(dir, { recursive: true, force: true })
	}
})

describe('generateFsRoutes persistent cache & unchanged write skip', () => {
	it('creates cache on first run, skips rewriting unchanged routes.ts on second run, and reuses cache', async () => {
		const proj = await makeTempProject(true)
		await writeFile(path.join(proj.pagesDir, 'index.tsx'), 'export default function Home() { return null }\n')
		await mkdir(path.join(proj.pagesDir, 'blog'), { recursive: true })
		await writeFile(path.join(proj.pagesDir, 'blog/[slug].tsx'), 'export default function Post() { return null }\n')

		await generateFsRoutes({
			pagesDir: proj.pagesDir,
			outTs: proj.outTs,
			outJson: proj.outJson,
		})

		const cacheRaw = await readFile(proj.defaultCacheFile, 'utf8')
		const cache = JSON.parse(cacheRaw)
		expect(cache.version).toBe(3)
		expect(cache.pagesDir).toBe(proj.pagesDir)
		expect(cache.outTsDir).toBe(proj.outDir)
		expect(Object.keys(cache.entries).sort()).toEqual(['blog/[slug].tsx', 'index.tsx'])
		expect(cache.entries['blog/[slug].tsx'].route.path).toBe('/blog/[slug]')

		const firstRoutesStat = await stat(proj.outTs)
		const firstJsonStat = await stat(proj.outJson)

		// Wait past filesystem mtime resolution so any rewrite would produce a newer mtimeMs
		await new Promise((r) => setTimeout(r, 25))

		// Re-run with unchanged files: verify mtime preservation
		await generateFsRoutes({
			pagesDir: proj.pagesDir,
			outTs: proj.outTs,
			outJson: proj.outJson,
		})

		const secondRoutesStat = await stat(proj.outTs)
		const secondJsonStat = await stat(proj.outJson)
		expect(secondRoutesStat.mtimeMs).toBe(firstRoutesStat.mtimeMs)
		expect(secondJsonStat.mtimeMs).toBe(firstJsonStat.mtimeMs)

		// Mutate cached entry's route.path in-place on disk with matching mtimeMs/size to verify cached RouteRecord reuse without re-parsing
		const tamperedCache = JSON.parse(cacheRaw)
		tamperedCache.entries['index.tsx'].route.path = '/cached-root'
		await writeFile(proj.defaultCacheFile, JSON.stringify(tamperedCache, null, 2))
		await generateFsRoutes({
			pagesDir: proj.pagesDir,
			outTs: proj.outTs,
			outJson: proj.outJson,
		})
		const reusedManifest = JSON.parse(await readFile(proj.outJson, 'utf8'))
		expect(reusedManifest.routes.map((r: any) => r.path)).toContain('/cached-root')
	})

	it('updates routes.ts when pages are added/deleted and prunes deleted entries from cache', async () => {
		const proj = await makeTempProject(false)
		await writeFile(path.join(proj.pagesDir, 'index.tsx'), 'export default function Home() { return null }\n')
		await writeFile(path.join(proj.pagesDir, 'about.tsx'), 'export default function About() { return null }\n')

		await generateFsRoutes({
			pagesDir: proj.pagesDir,
			outTs: proj.outTs,
			outJson: proj.outJson,
		})

		let routesTs = await readFile(proj.outTs, 'utf8')
		expect(routesTs).toContain('"/about"')
		let cache = JSON.parse(await readFile(proj.defaultCacheFile, 'utf8'))
		expect(Object.keys(cache.entries).sort()).toEqual(['about.tsx', 'index.tsx'])

		// Add contact page
		await writeFile(path.join(proj.pagesDir, 'contact.tsx'), 'export default function Contact() { return null }\n')
		await generateFsRoutes({
			pagesDir: proj.pagesDir,
			outTs: proj.outTs,
			outJson: proj.outJson,
		})
		routesTs = await readFile(proj.outTs, 'utf8')
		expect(routesTs).toContain('"/contact"')
		cache = JSON.parse(await readFile(proj.defaultCacheFile, 'utf8'))
		expect(Object.keys(cache.entries).sort()).toEqual(['about.tsx', 'contact.tsx', 'index.tsx'])

		// Delete about page and verify routes.ts + cache pruning
		await rm(path.join(proj.pagesDir, 'about.tsx'))
		await generateFsRoutes({
			pagesDir: proj.pagesDir,
			outTs: proj.outTs,
			outJson: proj.outJson,
		})
		routesTs = await readFile(proj.outTs, 'utf8')
		expect(routesTs).not.toContain('"/about"')
		expect(routesTs).toContain('"/contact"')
		cache = JSON.parse(await readFile(proj.defaultCacheFile, 'utf8'))
		expect(Object.keys(cache.entries).sort()).toEqual(['contact.tsx', 'index.tsx'])
	})

	it('recovers cleanly from corrupt JSON, wrong version, or mismatched pagesDir in cache file', async () => {
		const proj = await makeTempProject(true)
		await writeFile(path.join(proj.pagesDir, 'index.tsx'), 'export default function Home() { return null }\n')

		await mkdir(path.dirname(proj.defaultCacheFile), { recursive: true })
		await writeFile(proj.defaultCacheFile, '{ corrupt json !!!')

		await generateFsRoutes({
			pagesDir: proj.pagesDir,
			outTs: proj.outTs,
			outJson: proj.outJson,
		})

		const routesTs = await readFile(proj.outTs, 'utf8')
		expect(routesTs).toContain('"/"')
		let rebuilt = JSON.parse(await readFile(proj.defaultCacheFile, 'utf8'))
		expect(rebuilt.version).toBe(3)
		expect(Object.keys(rebuilt.entries)).toEqual(['index.tsx'])

		// Wrong version and different pagesDir also recover cleanly
		await writeFile(
			proj.defaultCacheFile,
			JSON.stringify({ version: 99, pagesDir: '/some/other/pages', outTsDir: proj.outDir, entries: { 'stale.tsx': {} } })
		)
		await generateFsRoutes({
			pagesDir: proj.pagesDir,
			outTs: proj.outTs,
			outJson: proj.outJson,
		})
		rebuilt = JSON.parse(await readFile(proj.defaultCacheFile, 'utf8'))
		expect(rebuilt.version).toBe(3)
		expect(rebuilt.pagesDir).toBe(proj.pagesDir)
		expect(rebuilt.outTsDir).toBe(proj.outDir)
		expect(Object.keys(rebuilt.entries)).toEqual(['index.tsx'])
	})

	it('supports custom cacheFile and disabling cache with cache: false', async () => {
		const proj = await makeTempProject(true)
		await writeFile(path.join(proj.pagesDir, 'index.tsx'), 'export default function Home() { return null }\n')
		const customCache = path.join(proj.dir, 'custom-cache/routes.json')

		await generateFsRoutes({
			pagesDir: proj.pagesDir,
			outTs: proj.outTs,
			outJson: proj.outJson,
			cache: false,
			cacheFile: customCache,
		})
		expect(fs.existsSync(customCache)).toBe(false)
		expect(fs.existsSync(proj.defaultCacheFile)).toBe(false)

		await generateFsRoutes({
			pagesDir: proj.pagesDir,
			outTs: proj.outTs,
			outJson: proj.outJson,
			cacheFile: customCache,
		})
		expect(fs.existsSync(customCache)).toBe(true)
	})

	it('invalidates cache when outTs moves to a different directory depth', async () => {
		const proj = await makeTempProject(true)
		await writeFile(path.join(proj.pagesDir, 'index.tsx'), 'export default function Home() { return "home-ok" }\n')
		const sharedCache = path.join(proj.dir, 'shared-routes-cache.json')

		await generateFsRoutes({
			pagesDir: proj.pagesDir,
			outTs: proj.outTs,
			outJson: proj.outJson,
			cacheFile: sharedCache,
		})

		const firstRoutesTs = await readFile(proj.outTs, 'utf8')
		expect(firstRoutesTs).toContain('import("../../web/pages/index.tsx")')
		const firstMod = await import(`${pathToFileURL(proj.outTs).href}?t=${Date.now()}`)
		const firstPage = await firstMod.routes[0].importPage()
		expect(firstPage.default()).toBe('home-ok')

		const deepOutDir = path.join(proj.dir, 'nested/deep/generated')
		const deepOutTs = path.join(deepOutDir, 'routes.ts')
		await generateFsRoutes({
			pagesDir: proj.pagesDir,
			outTs: deepOutTs,
			outJson: proj.outJson,
			cacheFile: sharedCache,
		})

		const deepRoutesTs = await readFile(deepOutTs, 'utf8')
		expect(deepRoutesTs).toContain('import("../../../web/pages/index.tsx")')
		expect(deepRoutesTs).not.toContain('import("../../web/pages/index.tsx")')
		const deepMod = await import(`${pathToFileURL(deepOutTs).href}?t=${Date.now()}`)
		const deepPage = await deepMod.routes[0].importPage()
		expect(deepPage.default()).toBe('home-ok')

		const updatedCache = JSON.parse(await readFile(sharedCache, 'utf8'))
		expect(updatedCache.version).toBe(3)
		expect(updatedCache.outTsDir).toBe(deepOutDir)
	})

	it('detects loader exports and emits hasLoader: true/false in routes.ts', async () => {
		const proj = await makeTempProject(true)
		await writeFile(
			path.join(proj.pagesDir, 'index.tsx'),
			'export async function loader() { return { ok: true } }\nexport default function Home() { return null }\n'
		)
		await writeFile(
			path.join(proj.pagesDir, 'const-loader.tsx'),
			'export const loader = () => ({ ok: true })\nexport default function ConstLoader() { return null }\n'
		)
		await writeFile(
			path.join(proj.pagesDir, 'reexport-loader.tsx'),
			'function loader() { return { ok: true } }\nexport { loader }\nexport default function ReexportLoader() { return null }\n'
		)
		await writeFile(
			path.join(proj.pagesDir, 'about.tsx'),
			'export default function About() { return null }\n'
		)

		await generateFsRoutes({
			pagesDir: proj.pagesDir,
			outTs: proj.outTs,
			outJson: proj.outJson,
		})

		const routesTs = await readFile(proj.outTs, 'utf8')
		expect(routesTs).toMatch(/file:\s*"index\.tsx"[\s\S]*?hasLoader:\s*true/)
		expect(routesTs).toMatch(/file:\s*"const-loader\.tsx"[\s\S]*?hasLoader:\s*true/)
		expect(routesTs).toMatch(/file:\s*"reexport-loader\.tsx"[\s\S]*?hasLoader:\s*true/)
		expect(routesTs).toMatch(/file:\s*"about\.tsx"[\s\S]*?hasLoader:\s*false/)

		const cache = JSON.parse(await readFile(proj.defaultCacheFile, 'utf8'))
		expect(cache.entries['index.tsx'].route.hasLoader).toBe(true)
		expect(cache.entries['about.tsx'].route.hasLoader).toBe(false)
	})
})

describe('watchFsRoutes recursive watcher', () => {
	it('starts with recursive handles, detects new nested page files, and cleans up on AbortController.abort()', async () => {
		const proj = await makeTempProject(true)
		const nestedDir = path.join(proj.pagesDir, 'docs/guides')
		await mkdir(nestedDir, { recursive: true })
		await writeFile(path.join(proj.pagesDir, 'index.tsx'), 'export default function Home() { return null }\n')
		await writeFile(path.join(nestedDir, 'intro.tsx'), 'export default function Intro() { return null }\n')
		await writeFile(path.join(proj.layoutsDir, 'main.tsx'), 'export default function Main({ children }: any) { return children }\n')

		const sigintBefore = process.listenerCount('SIGINT')
		const sigtermBefore = process.listenerCount('SIGTERM')

		const watchSpy = spyOn(fs, 'watch')
		const controller = new AbortController()

		try {
			const handle = await watchFsRoutes({
				pagesDir: proj.pagesDir,
				layoutsDir: proj.layoutsDir,
				outRoutesTs: proj.outTs,
				outRoutesJson: proj.outJson,
				outLayoutsTs: proj.outLayoutsTs,
				signal: controller.signal,
			})

			expect(typeof handle.stop).toBe('function')
			// Only 2 recursive handles (one for pagesDir, one for layoutsDir) despite nested subdirectories
			expect(watchSpy).toHaveBeenCalledTimes(2)
			expect(watchSpy.mock.calls[0]?.[0]).toBe(proj.pagesDir)
			expect(watchSpy.mock.calls[0]?.[1] as unknown).toEqual({ recursive: true })
			expect(watchSpy.mock.calls[1]?.[0]).toBe(proj.layoutsDir)
			expect(watchSpy.mock.calls[1]?.[1] as unknown).toEqual({ recursive: true })

			const initialTs = await readFile(proj.outTs, 'utf8')
			expect(initialTs).toContain('"/docs/guides/intro"')

			// Add a new file inside nested subdir and verify routes.ts regenerates
			await writeFile(path.join(nestedDir, 'advanced.tsx'), 'export default function Advanced() { return null }\n')
			const updatedTs = await waitForFileContains(proj.outTs, '"/docs/guides/advanced"')
			expect(updatedTs).toContain('"/docs/guides/advanced"')

			// Abort and verify teardown
			controller.abort()
			expect(process.listenerCount('SIGINT')).toBe(sigintBefore)
			expect(process.listenerCount('SIGTERM')).toBe(sigtermBefore)

			await writeFile(path.join(nestedDir, 'after-abort.tsx'), 'export default function AfterAbort() { return null }\n')
			await new Promise((r) => setTimeout(r, 250))
			const finalTs = await readFile(proj.outTs, 'utf8')
			expect(finalTs).not.toContain('"/docs/guides/after-abort"')
		} finally {
			controller.abort()
			watchSpy.mockRestore()
		}
	})

	it('falls back to per-directory watching when recursive watch throws ERR_FEATURE_UNAVAILABLE_ON_PLATFORM', async () => {
		const proj = await makeTempProject(true)
		const subDir = path.join(proj.pagesDir, 'blog')
		await mkdir(subDir, { recursive: true })
		await writeFile(path.join(proj.pagesDir, 'index.tsx'), 'export default function Home() { return null }\n')

		const origWatch = fs.watch
		const watchSpy = spyOn(fs, 'watch').mockImplementation(((
			filename: any,
			optionsOrListener?: any,
			listener?: any
		) => {
			if (typeof optionsOrListener === 'object' && optionsOrListener?.recursive === true) {
				const err: any = new Error('Recursive watch unsupported')
				err.code = 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM'
				throw err
			}
			return origWatch(filename, optionsOrListener, listener)
		}) as any)

		const controller = new AbortController()
		try {
			await watchFsRoutes({
				pagesDir: proj.pagesDir,
				layoutsDir: proj.layoutsDir,
				outRoutesTs: proj.outTs,
				outRoutesJson: proj.outJson,
				outLayoutsTs: proj.outLayoutsTs,
				signal: controller.signal,
			})

			// Fallback watches pagesDir, pagesDir/blog, and layoutsDir individually
			const watchedPaths = watchSpy.mock.calls.map((c) => c[0])
			expect(watchedPaths).toContain(proj.pagesDir)
			expect(watchedPaths).toContain(subDir)
			expect(watchedPaths).toContain(proj.layoutsDir)

			await writeFile(path.join(subDir, 'post.tsx'), 'export default function Post() { return null }\n')
			const updatedTs = await waitForFileContains(proj.outTs, '"/blog/post"')
			expect(updatedTs).toContain('"/blog/post"')
		} finally {
			controller.abort()
			watchSpy.mockRestore()
		}
	})
})
