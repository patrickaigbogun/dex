import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import * as fs from 'node:fs'
import path from 'node:path'

import { DEFAULT_PATHS, loadDexConfig, resolveFromRoot } from './config'

type RouteSegment =
	| { kind: 'static'; value: string }
	| { kind: 'param'; name: string }
	| { kind: 'catchAll'; name: string }

type RouteRecord = {
	file: string
	path: string
	segments: RouteSegment[]
	hasLoader?: boolean
	importPath: string
}

type LayoutRecord = {
	name: string
	file: string
	importPath: string
}

function toPosix(p: string) {
	return p.split(path.sep).join('/')
}

function isIgnoredRouteFile(relPosix: string) {
	const parts = relPosix.split('/')
	return parts.some((p) => p.startsWith('_'))
}

export function parseSegment(seg: string): RouteSegment {
	if (seg.startsWith('[...') && seg.endsWith(']')) {
		return { kind: 'catchAll', name: seg.slice(4, -1) }
	}
	if (seg.startsWith('[') && seg.endsWith(']')) {
		return { kind: 'param', name: seg.slice(1, -1) }
	}
	return { kind: 'static', value: seg }
}

function compareCodePoints(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0
}

export function fileToRoute(relPosixNoExt: string) {
	// Nuxt-like: folder/index => /folder, and root index => /
	let p = relPosixNoExt
	if (p === 'index') p = ''
	if (p.endsWith('/index')) p = p.slice(0, -'/index'.length)

	const urlPath = '/' + p
	const segs = p === '' ? [] : p.split('/').filter(Boolean)
	const segments = segs.map(parseSegment)

	const catchAllIndex = segments.findIndex((s) => s.kind === 'catchAll')
	if (catchAllIndex !== -1 && catchAllIndex !== segments.length - 1) {
		throw new Error(
			`[dex-router] Invalid route "${relPosixNoExt}": catch-all segment must be the final segment.`
		)
	}

	return { path: urlPath === '/' ? '/' : urlPath.replace(/\/+$/g, ''), segments }
}

export function getSegmentScore(seg: RouteSegment): number {
	switch (seg.kind) {
		case 'static':
			return 3
		case 'param':
			return 2
		case 'catchAll':
			return 1
	}
}

export function compareRouteSegments(a: RouteSegment[], b: RouteSegment[]): number {
	const minLen = Math.min(a.length, b.length)
	for (let i = 0; i < minLen; i++) {
		const segA = a[i]!
		const segB = b[i]!

		const scoreA = getSegmentScore(segA)
		const scoreB = getSegmentScore(segB)

		if (scoreA !== scoreB) {
			// Higher score comes first (descending)
			return scoreB - scoreA
		}

		// Same kind
		if (segA.kind === 'static' && segB.kind === 'static') {
			const cmp = compareCodePoints(segA.value, segB.value)
			if (cmp !== 0) return cmp
		} else if (segA.kind === 'param' && segB.kind === 'param') {
			const cmp = compareCodePoints(segA.name, segB.name)
			if (cmp !== 0) return cmp
		} else if (segA.kind === 'catchAll' && segB.kind === 'catchAll') {
			const cmp = compareCodePoints(segA.name, segB.name)
			if (cmp !== 0) return cmp
		}
	}

	// When one route is a prefix of the other, fixed-length routes must precede
	// catch-all siblings sharing that prefix (e.g. /users/[id] before /users/[id]/[...rest]
	// and / before /[...catchAll]), while routes with extra static/param segments come first.
	if (a.length !== b.length) {
		const nextSeg = a.length < b.length ? b[minLen]! : a[minLen]!
		if (nextSeg.kind === 'catchAll') {
			return a.length < b.length ? -1 : 1
		}
		return b.length - a.length
	}

	return 0
}

export function sortRoutesByPrecedence<T extends { segments: RouteSegment[]; path: string }>(routes: T[]): T[] {
	return routes.sort((a, b) => {
		const cmp = compareRouteSegments(a.segments, b.segments)
		if (cmp !== 0) return cmp
		return compareCodePoints(a.path, b.path)
	})
}

async function walk(dirAbs: string): Promise<string[]> {
	const out: string[] = []
	const entries = await readdir(dirAbs, { withFileTypes: true })
	for (const e of entries) {
		if (e.isSymbolicLink()) continue
		const abs = path.join(dirAbs, e.name)
		if (e.isDirectory()) {
			out.push(...(await walk(abs)))
			continue
		}
		out.push(abs)
	}
	return out
}

async function walkIfExists(dirAbs: string): Promise<string[]> {
	try {
		return await walk(dirAbs)
	} catch (err: any) {
		if (err?.code !== 'ENOENT') {
			console.warn('[dex-router] watch warning: failed to read directory', dirAbs, err)
		}
		return []
	}
}

export function fileToLayoutName(relPosixNoExt: string) {
	let n = relPosixNoExt
	if (n.endsWith('/index')) n = n.slice(0, -'/index'.length)
	return n
}

function isLayoutModuleFile(absPath: string) {
	if (absPath.endsWith('.d.ts')) return false
	return absPath.endsWith('.tsx') || absPath.endsWith('.ts')
}

function stripTsOrTsxExtension(relPosix: string) {
	return relPosix.replace(/\.(tsx|ts)$/i, '')
}

type RouteCacheEntry = {
	mtimeMs: number
	size: number
	route: RouteRecord
}

const ROUTE_CACHE_VERSION = 3

/**
 * Detect whether a route module exports a `loader` binding using Bun's AST transpiler scanner.
 */
export function detectLoaderExport(src: string, filePath: string): boolean {
	const lowerPath = filePath.toLowerCase()
	const loader = lowerPath.endsWith('.tsx')
		? 'tsx'
		: lowerPath.endsWith('.jsx')
			? 'jsx'
			: lowerPath.endsWith('.ts')
				? 'ts'
				: 'js'
	try {
		return new Bun.Transpiler({ loader }).scan(src).exports.includes('loader')
	} catch {
		return false
	}
}

type RouteCache = {
	version: typeof ROUTE_CACHE_VERSION
	pagesDir: string
	outTsDir: string
	entries: Record<string, RouteCacheEntry>
}

function isValidRouteSegment(seg: unknown): seg is RouteSegment {
	if (!seg || typeof seg !== 'object') return false
	const s = seg as Record<string, unknown>
	if (s.kind === 'static') return typeof s.value === 'string'
	if (s.kind === 'param' || s.kind === 'catchAll') return typeof s.name === 'string'
	return false
}

function isValidRouteRecord(route: unknown): route is RouteRecord {
	if (!route || typeof route !== 'object') return false
	const r = route as Record<string, unknown>
	return (
		typeof r.file === 'string' &&
		typeof r.path === 'string' &&
		typeof r.importPath === 'string' &&
		typeof r.hasLoader === 'boolean' &&
		Array.isArray(r.segments) &&
		r.segments.every(isValidRouteSegment)
	)
}

function resolveRouteCachePath(root: string, outTsAbs: string, cacheFileOpt?: string): string {
	if (cacheFileOpt) {
		return resolveFromRoot(root, cacheFileOpt)
	}
	const outDir = path.dirname(outTsAbs)
	if (path.basename(outDir) === 'generated' && path.basename(path.dirname(outDir)) === '.dex') {
		return path.resolve(outDir, '../cache/routes-cache.json')
	}
	return path.join(outDir, '.routes-cache.json')
}

async function loadRouteCache(cachePath: string, pagesDirAbs: string, outTsDirAbs: string): Promise<RouteCache> {
	const empty: RouteCache = {
		version: ROUTE_CACHE_VERSION,
		pagesDir: pagesDirAbs,
		outTsDir: outTsDirAbs,
		entries: {},
	}
	try {
		const raw = await readFile(cachePath, 'utf8')
		const parsed = JSON.parse(raw)
		if (
			!parsed ||
			typeof parsed !== 'object' ||
			parsed.version !== ROUTE_CACHE_VERSION ||
			parsed.pagesDir !== pagesDirAbs ||
			parsed.outTsDir !== outTsDirAbs ||
			!parsed.entries ||
			typeof parsed.entries !== 'object' ||
			Array.isArray(parsed.entries)
		) {
			return empty
		}
		return {
			version: ROUTE_CACHE_VERSION,
			pagesDir: pagesDirAbs,
			outTsDir: outTsDirAbs,
			entries: parsed.entries as Record<string, RouteCacheEntry>,
		}
	} catch {
		return empty
	}
}

async function writeFileIfChanged(filePath: string, content: string): Promise<boolean> {
	try {
		const existing = await readFile(filePath, 'utf8')
		if (existing === content) {
			return false
		}
	} catch {
		// Target does not exist or could not be read; write it
	}
	await mkdir(path.dirname(filePath), { recursive: true })
	const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`
	try {
		await writeFile(tmpPath, content, 'utf8')
		await rename(tmpPath, filePath)
	} catch (err) {
		try {
			await unlink(tmpPath)
		} catch {
			// ignore cleanup failure
		}
		throw err
	}
	return true
}

function warnWatchError(err: any, dirAbs: string) {
	const code = err?.code
	if (code === 'EMFILE' || code === 'ENOSPC') {
		console.warn(
			`[dex-router] watch warning: file watcher limit reached (${code}) on ${dirAbs}. ` +
				`On Linux, increase fs.inotify.max_user_watches (e.g. sudo sysctl -w fs.inotify.max_user_watches=524288) ` +
				`or run with --no-watch in CI.`
		)
	} else {
		console.warn('[dex-router] watch warning: failed to watch directory', dirAbs, err)
	}
}

/**
 * Generate layout loader map from the layouts directory.
 */
export async function generateLayouts(opts?: {
	layoutsDir?: string
	outTs?: string
	bypassConfigCache?: boolean
}) {
	const { config, root } = await loadDexConfig(undefined, { bypassCache: opts?.bypassConfigCache })

	const layoutsDirInput = opts?.layoutsDir ?? config.layoutsDir ?? DEFAULT_PATHS.layoutsDir
	const outTsInput = opts?.outTs ?? config.outLayoutsTs ?? DEFAULT_PATHS.outLayoutsTs

	const layoutsDirAbs = resolveFromRoot(root, layoutsDirInput)
	const outTsAbs = resolveFromRoot(root, outTsInput)

	const filesAbs = (await walkIfExists(layoutsDirAbs)).filter(isLayoutModuleFile)

	const layouts: LayoutRecord[] = []
	for (const abs of filesAbs) {
		const rel = toPosix(path.relative(layoutsDirAbs, abs))
		if (isIgnoredRouteFile(rel)) continue

		const relNoExt = stripTsOrTsxExtension(rel)
		const name = fileToLayoutName(relNoExt)
		if (!name) continue

		const importPath = toPosix(path.relative(path.dirname(outTsAbs), abs))
		const importPathNormalized = importPath.startsWith('.') ? importPath : './' + importPath

		layouts.push({ name, file: rel, importPath: importPathNormalized })
	}

	layouts.sort((a, b) => compareCodePoints(a.name, b.name))

	const ts = `/* eslint-disable */\n// AUTO-GENERATED. DO NOT EDIT.\n// Source: ${toPosix(path.relative(root, layoutsDirAbs))}\n\nimport type { LayoutModule } from '@dex/router'\n\nexport const layouts: Record<string, () => Promise<LayoutModule>> = {\n${layouts
		.map((l) => `  ${JSON.stringify(l.name)}: () => import(${JSON.stringify(l.importPath)}),`)
		.join('\n')}\n}\n`

	await writeFileIfChanged(outTsAbs, ts)
}

/**
 * Generate file-system based routes from the pages directory.
 */
export async function generateFsRoutes(opts?: {
	pagesDir?: string
	outTs?: string
	outJson?: string
	cache?: boolean
	cacheFile?: string
	bypassConfigCache?: boolean
}) {
	const { config, root } = await loadDexConfig(undefined, { bypassCache: opts?.bypassConfigCache })

	const pagesDirInput = opts?.pagesDir ?? config.pagesDir ?? DEFAULT_PATHS.pagesDir
	const outTsInput = opts?.outTs ?? config.outRoutesTs ?? DEFAULT_PATHS.outRoutesTs
	const outJsonInput = opts?.outJson ?? config.outRoutesJson ?? DEFAULT_PATHS.outRoutesJson

	const pagesDirAbs = resolveFromRoot(root, pagesDirInput)
	const outTsAbs = resolveFromRoot(root, outTsInput)
	const outTsDirAbs = path.dirname(outTsAbs)
	const outJsonAbs = resolveFromRoot(root, outJsonInput)
	const cacheEnabled = opts?.cache !== false
	const cachePathAbs = cacheEnabled ? resolveRouteCachePath(root, outTsAbs, opts?.cacheFile) : undefined

	const filesAbs = (await walkIfExists(pagesDirAbs)).filter((f) => f.endsWith('.tsx'))
	const prevCache = cachePathAbs ? await loadRouteCache(cachePathAbs, pagesDirAbs, outTsDirAbs) : undefined

	const candidateFiles: Array<{ abs: string; rel: string }> = []
	for (const abs of filesAbs) {
		const rel = toPosix(path.relative(pagesDirAbs, abs))
		if (isIgnoredRouteFile(rel)) continue
		candidateFiles.push({ abs, rel })
	}

	const stats = cacheEnabled
		? await Promise.all(
				candidateFiles.map(async ({ abs }) => {
					try {
						return await stat(abs)
					} catch (err: any) {
						if (err?.code === 'ENOENT') return null
						throw err
					}
				})
			)
		: undefined

	const routes: RouteRecord[] = []
	const nextEntries: Record<string, RouteCacheEntry> = {}

	for (let i = 0; i < candidateFiles.length; i++) {
		const { abs, rel } = candidateFiles[i]!
		const fileStat = stats ? stats[i] : undefined
		if (cacheEnabled && !fileStat) continue

		const cached = prevCache?.entries[rel]
		let route: RouteRecord
		if (
			cacheEnabled &&
			fileStat &&
			cached &&
			typeof cached.mtimeMs === 'number' &&
			typeof cached.size === 'number' &&
			cached.mtimeMs === fileStat.mtimeMs &&
			cached.size === fileStat.size &&
			isValidRouteRecord(cached.route)
		) {
			route = cached.route
		} else {
			const relNoExt = rel.replace(/\.tsx$/i, '')
			const { path: routePath, segments } = fileToRoute(relNoExt)
			const importPath = toPosix(path.relative(outTsDirAbs, abs))
			const importPathNormalized = importPath.startsWith('.') ? importPath : './' + importPath
			const source = await readFile(abs, 'utf8')
			const hasLoader = detectLoaderExport(source, abs)
			route = { file: rel, path: routePath, segments, hasLoader, importPath: importPathNormalized }
		}

		if (cacheEnabled && fileStat) {
			nextEntries[rel] = { mtimeMs: fileStat.mtimeMs, size: fileStat.size, route }
		}
		routes.push(route)
	}

	sortRoutesByPrecedence(routes)

	const ts = `/* eslint-disable */\n// AUTO-GENERATED. DO NOT EDIT.\n// Source: ${toPosix(path.relative(root, pagesDirAbs))}\n\nimport type { Route } from '@dex/router'\n\nexport const routes: Route[] = [\n${routes
		.map(
			(r) =>
				`  {\n    file: ${JSON.stringify(r.file)},\n    path: ${JSON.stringify(r.path)},\n    segments: ${JSON.stringify(r.segments)},\n    hasLoader: ${Boolean(r.hasLoader)},\n    importPage: () => import(${JSON.stringify(r.importPath)}),\n  }`
		)
		.join(',\n')}\n]\n`

	const json = JSON.stringify(
		{
			source: toPosix(path.relative(root, pagesDirAbs)),
			routes: routes.map(({ file, path, segments }) => ({ file, path, segments })),
		},
		null,
		2
	)

	await writeFileIfChanged(outTsAbs, ts)
	await writeFileIfChanged(outJsonAbs, json)

	if (cachePathAbs) {
		const nextCache: RouteCache = {
			version: ROUTE_CACHE_VERSION,
			pagesDir: pagesDirAbs,
			outTsDir: outTsDirAbs,
			entries: nextEntries,
		}
		await writeFileIfChanged(cachePathAbs, JSON.stringify(nextCache, null, 2))
	}
}

export type WatchFsRoutesOptions = {
	pagesDir?: string
	layoutsDir?: string
	outRoutesTs?: string
	outRoutesJson?: string
	outLayoutsTs?: string
	outTs?: string
	outJson?: string
	cache?: boolean
	cacheFile?: string
	signal?: AbortSignal
}

function findNearestExistingAncestor(dirAbs: string): string | null {
	let cur = path.dirname(dirAbs)
	while (true) {
		if (fs.existsSync(cur)) return cur
		const parent = path.dirname(cur)
		if (parent === cur) return null
		cur = parent
	}
}

/**
 * Watch pages/layouts and regenerate routes on change.
 */
export async function watchAndGenerate(opts?: WatchFsRoutesOptions): Promise<{ stop: () => void }> {
	if (opts?.signal?.aborted) {
		return { stop: () => {} }
	}

	let scheduled: ReturnType<typeof setTimeout> | undefined
	let running = false
	let needsRerun = false
	let pendingRescan = false
	let stopped = false
	let warnedMissingPages = false
	const watchers = new Map<string, fs.FSWatcher>()
	const fallbackRoots = new Set<string>()

	const { config, root } = await loadDexConfig(undefined, { bypassCache: true })
	if (opts?.signal?.aborted) {
		return { stop: () => {} }
	}

	const pagesDirInput = opts?.pagesDir ?? config.pagesDir ?? DEFAULT_PATHS.pagesDir
	const layoutsDirInput = opts?.layoutsDir ?? config.layoutsDir ?? DEFAULT_PATHS.layoutsDir
	const outRoutesTs = opts?.outRoutesTs ?? opts?.outTs
	const outRoutesJson = opts?.outRoutesJson ?? opts?.outJson

	const pagesRoot = resolveFromRoot(root, pagesDirInput)
	const layoutsRoot = resolveFromRoot(root, layoutsDirInput)

	const stop = () => {
		if (stopped) return
		stopped = true
		if (scheduled) {
			clearTimeout(scheduled)
			scheduled = undefined
		}
		for (const w of watchers.values()) {
			try {
				w.close()
			} catch (err) {
				console.warn('[dex-router] watch warning: failed to close watcher:', err)
			}
		}
		watchers.clear()
		process.off('SIGINT', onSignal)
		process.off('SIGTERM', onSignal)
		opts?.signal?.removeEventListener('abort', stop)
	}

	const onSignal = () => {
		stop()
	}

	process.on('SIGINT', onSignal)
	process.on('SIGTERM', onSignal)
	opts?.signal?.addEventListener('abort', stop, { once: true })

	const attachWatcher = (dirAbs: string, w: fs.FSWatcher) => {
		w.on('error', (err) => {
			console.warn('[dex-router] watcher error on', dirAbs, err)
			try {
				w.close()
			} catch {
				// ignore
			}
			watchers.delete(dirAbs)
		})
		watchers.set(dirAbs, w)
	}

	const onWatchEvent = (isFallback: boolean) => (_event: string, filename: string | Buffer | null) => {
		if (stopped) return
		if (filename == null || typeof filename !== 'string') {
			schedule(isFallback)
			return
		}
		const normalized = toPosix(filename)
		if (normalized.split('/').some((part) => part.startsWith('.'))) {
			return
		}
		if (!/\.(tsx|ts)$/i.test(normalized) || normalized.endsWith('.d.ts')) {
			schedule(isFallback)
			return
		}
		schedule()
	}

	const ensureWatched = async () => {
		if (stopped) return
		const seen = new Set<string>()

		const walkDirs = async (dirAbs: string) => {
			if (stopped) return
			seen.add(dirAbs)
			if (!watchers.has(dirAbs)) {
				try {
					const w = fs.watch(dirAbs, onWatchEvent(true))
					attachWatcher(dirAbs, w)
				} catch (err: any) {
					warnWatchError(err, dirAbs)
				}
			}

			try {
				const entries = await readdir(dirAbs, { withFileTypes: true })
				for (const e of entries) {
					if (stopped) return
					if (!e.isDirectory()) continue
					if (e.name.startsWith('.')) continue
					await walkDirs(path.join(dirAbs, e.name))
				}
			} catch (err: any) {
				if (err?.code !== 'ENOENT') {
					console.warn('[dex-router] watch warning: failed to read directory', dirAbs, err)
				}
			}
		}

		for (const rootDir of [pagesRoot, layoutsRoot]) {
			if (stopped) return
			if (!fs.existsSync(rootDir)) {
				if (rootDir === pagesRoot) {
					if (!warnedMissingPages) {
						console.warn(`[dex-router] watch warning: pages directory does not exist: ${rootDir}`)
						warnedMissingPages = true
					}
					const ancestor = findNearestExistingAncestor(rootDir)
					if (ancestor) {
						seen.add(ancestor)
						if (!watchers.has(ancestor)) {
							const relFromAncestor = toPosix(path.relative(ancestor, rootDir))
							const expectedChild = relFromAncestor.split('/')[0]
							try {
								const w = fs.watch(ancestor, (_event, filename) => {
									if (stopped) return
									if (
										filename == null ||
										typeof filename !== 'string' ||
										toPosix(filename).split('/')[0] === expectedChild ||
										fs.existsSync(rootDir)
									) {
										schedule(true)
									}
								})
								attachWatcher(ancestor, w)
							} catch (err: any) {
								warnWatchError(err, ancestor)
							}
						}
					}
				}
				continue
			}

			if (rootDir === pagesRoot) {
				warnedMissingPages = false
			}

			if (fallbackRoots.has(rootDir)) {
				try {
					await walkDirs(rootDir)
				} catch (err) {
					console.warn('[dex-router] watch warning: failed to scan directory', rootDir, err)
				}
				continue
			}

			seen.add(rootDir)
			if (!watchers.has(rootDir)) {
				try {
					const w = fs.watch(rootDir, { recursive: true }, onWatchEvent(false))
					attachWatcher(rootDir, w)
				} catch (err: any) {
					const code = err?.code
					if (code === 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM' || code === 'EINVAL') {
						fallbackRoots.add(rootDir)
						try {
							await walkDirs(rootDir)
						} catch (scanErr) {
							console.warn('[dex-router] watch warning: failed to scan directory', rootDir, scanErr)
						}
					} else {
						warnWatchError(err, rootDir)
					}
				}
			}
		}

		for (const [dir, w] of watchers) {
			if (seen.has(dir)) continue
			try {
				w.close()
			} catch (err) {
				console.warn('[dex-router] watch warning: failed to close stale watcher on', dir, err)
			}
			watchers.delete(dir)
		}
	}

	const schedule = (rescanDirs = false) => {
		if (stopped) return
		if (rescanDirs) pendingRescan = true
		if (scheduled) clearTimeout(scheduled)
		scheduled = setTimeout(async () => {
			scheduled = undefined
			if (stopped) return
			if (running) {
				needsRerun = true
				return
			}
			running = true
			const shouldRescan = pendingRescan
			pendingRescan = false
			try {
				if (shouldRescan) await ensureWatched()
				if (stopped) return
				if (fs.existsSync(pagesRoot)) {
					await generateFsRoutes({
						pagesDir: opts?.pagesDir,
						outTs: outRoutesTs,
						outJson: outRoutesJson,
						cache: opts?.cache,
						cacheFile: opts?.cacheFile,
						bypassConfigCache: true,
					})
				}
				if (stopped) return
				await generateLayouts({
					layoutsDir: opts?.layoutsDir,
					outTs: opts?.outLayoutsTs,
					bypassConfigCache: true,
				})
				console.log('[dex-router] regenerated routes/layouts')
			} catch (err) {
				console.error('[dex-router] generation failed', err)
			} finally {
				running = false
				if (!stopped && needsRerun) {
					needsRerun = false
					schedule()
				}
			}
		}, 120)
	}

	try {
		await ensureWatched()
		if (stopped) {
			stop()
			return { stop }
		}
		if (fs.existsSync(pagesRoot)) {
			await generateFsRoutes({
				pagesDir: opts?.pagesDir,
				outTs: outRoutesTs,
				outJson: outRoutesJson,
				cache: opts?.cache,
				cacheFile: opts?.cacheFile,
				bypassConfigCache: true,
			})
		}
		await generateLayouts({
			layoutsDir: opts?.layoutsDir,
			outTs: opts?.outLayoutsTs,
			bypassConfigCache: true,
		})
		if (stopped) {
			stop()
			return { stop }
		}
		console.log('[dex-router] watching pages/layouts for changes')
	} catch (err) {
		stop()
		throw err
	}

	return { stop }
}

/**
 * Watch pages/layouts and regenerate routes on change.
 */
export const watchFsRoutes = watchAndGenerate
