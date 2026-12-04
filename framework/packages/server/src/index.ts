import path from 'node:path'
import { watch, existsSync, statSync, type FSWatcher } from 'node:fs'
import { Elysia, sse } from 'elysia'
import { injectDevConsoleScript } from './dev-console'
import { injectGoogleFonts, type DexFontsConfig } from './fonts'
import { injectHeadMeta, type DexHeadMeta } from './render'

const DEFAULT_DEV_WATCH_FILES = [
	'web/public/assets/client.js',
	'web/public/assets/styles.css',
]

const DEFAULT_DEV_WATCH_DIRS = [
	'web/public/assets',
]

type PrettyLogLevel = 'info' | 'error'

/**
 * Serve static assets from a directory at `/assets/*`.
 */
export function dexAssetsRoute(opts: {
	assetsDir: string
	cacheControlProd?: string
	cacheControlDev?: string
}) {
	const isProd = process.env.NODE_ENV === 'production'
	const cacheControlProd = opts.cacheControlProd ?? 'public, max-age=31536000, immutable'
	const cacheControlDev = opts.cacheControlDev ?? 'no-store'

	return new Elysia().get('/assets/*', ({ request, set }) => {
		const url = new URL(request.url)
		const rawRel = url.pathname.replace(/^\/assets\//, '')
		let decoded = rawRel
		try {
			decoded = decodeURIComponent(rawRel)
		} catch {
			set.status = 400
			return 'Bad asset path'
		}
		if (
			rawRel.includes('\0') ||
			rawRel.includes('\\') ||
			decoded.includes('\0') ||
			decoded.includes('\\') ||
			decoded.split('/').includes('..')
		) {
			set.status = 400
			return 'Bad asset path'
		}
		const normalized = path.posix.normalize('/' + decoded).slice(1)
		if (!normalized || normalized.startsWith('..') || normalized.includes('..')) {
			set.status = 400
			return 'Bad asset path'
		}

		const baseDir = path.resolve(opts.assetsDir)
		const filePath = path.resolve(baseDir, normalized)
		if (!filePath.startsWith(baseDir + path.sep)) {
			set.status = 400
			return 'Bad asset path'
		}
		let isFile = false
		try {
			isFile = existsSync(filePath) && statSync(filePath).isFile()
		} catch {
			isFile = false
		}
		if (!isFile) {
			set.status = 404
			return 'Not Found'
		}
		set.headers['cache-control'] = isProd ? cacheControlProd : cacheControlDev
		return Bun.file(filePath)
	})
}

type ReloadClient = {
	pendingReload: boolean
	wake: (() => void) | null
}

function resolveList(base: string, list?: string[]) {
	if (!list || list.length === 0) return []
	return Array.from(new Set(list.map((p) => path.resolve(base, p))))
}

/**
 * Dev-only SSE endpoint for triggering a client reload.
 *
 * Callers may pass `watchFiles` and `watchDirs` explicitly; omitted values
 * default to `web/public/assets/*` relative to `process.cwd()`.
 */
export function dexDevReloadRouter(opts?: {
	watchFiles?: string[]
	watchDirs?: string[]
	pollIntervalMs?: number
}) {
	const isProd = process.env.NODE_ENV === 'production'
	const cwd = path.resolve(process.cwd())

	const fromUserFiles = resolveList(cwd, opts?.watchFiles)
	const watchFiles = fromUserFiles.length > 0
		? fromUserFiles
		: resolveList(cwd, DEFAULT_DEV_WATCH_FILES)

	const fromUserDirs = resolveList(cwd, opts?.watchDirs)
	const watchDirs = fromUserDirs.length > 0
		? fromUserDirs
		: resolveList(cwd, DEFAULT_DEV_WATCH_DIRS)

	const clients = new Set<ReloadClient>()
	const watchers = new Set<FSWatcher>()
	let devWatcherStarted = false
	let stopped = false
	let lastReloadAt = 0

	function broadcastReload() {
		if (stopped) return
		const now = Date.now()
		if (now - lastReloadAt < 100) return
		lastReloadAt = now

		for (const client of clients) {
			client.pendingReload = true
			if (client.wake) {
				const wake = client.wake
				client.wake = null
				wake()
			}
		}
	}

	function ensureDevWatcher() {
		if (isProd || stopped || devWatcherStarted) return
		devWatcherStarted = true

		for (const dir of watchDirs) {
			if (!existsSync(dir)) continue
			try {
				const watcher = watch(dir, (_event, filename) => {
					if (typeof filename !== 'string') {
						broadcastReload()
						return
					}
					if (filename.endsWith('.js') || filename.endsWith('.css')) broadcastReload()
				})
				watchers.add(watcher)
			} catch (err) {
				console.error(`[dex-dev-reload] failed to watch dir ${dir}:`, err)
			}
		}

		for (const file of watchFiles) {
			if (!existsSync(file)) continue
			try {
				const watcher = watch(file, () => broadcastReload())
				watchers.add(watcher)
			} catch (err) {
				console.error(`[dex-dev-reload] failed to watch file ${file}:`, err)
			}
		}
	}

	function stopAll() {
		if (stopped) return
		stopped = true
		devWatcherStarted = false
		for (const watcher of watchers) {
			try {
				watcher.close()
			} catch {
				// ignore close errors during shutdown
			}
		}
		watchers.clear()
		for (const client of clients) {
			if (client.wake) {
				const wake = client.wake
				client.wake = null
				wake()
			}
		}
		clients.clear()
	}

	return new Elysia()
		.onStop(stopAll)
		.get('/__dev/reload', async function* ({ request, set }) {
			if (isProd) {
				set.status = 404
				return 'Not found'
			}
			if (stopped) return
			ensureDevWatcher()

			const client: ReloadClient = {
				pendingReload: false,
				wake: null,
			}
			clients.add(client)

			const onAbort = () => {
				clients.delete(client)
				if (client.wake) {
					const wake = client.wake
					client.wake = null
					wake()
				}
			}
			request.signal.addEventListener('abort', onAbort, { once: true })

			try {
				yield sse({ retry: 250 })

				while (!stopped && !request.signal.aborted) {
					if (!client.pendingReload) {
						await new Promise<void>((resolve) => {
							if (stopped || request.signal.aborted || client.pendingReload) {
								resolve()
								return
							}
							client.wake = resolve
						})
					}
					if (stopped || request.signal.aborted) break
					if (client.pendingReload) {
						client.pendingReload = false
						yield sse({ event: 'reload', data: 'now' })
					}
				}
			} finally {
				request.signal.removeEventListener('abort', onAbort)
				clients.delete(client)
				client.wake = null
			}
		})
}

function resolveSsgHtmlPath(
	pathname: string,
	indexHtmlPath: string,
	ssgDir?: string
): { targetPath: string; invalid: boolean } {
	if (pathname.includes('\0') || pathname.includes('\\')) {
		return { targetPath: indexHtmlPath, invalid: true }
	}
	let decoded = pathname
	try {
		decoded = decodeURIComponent(pathname)
	} catch {
		return { targetPath: indexHtmlPath, invalid: true }
	}
	if (decoded.includes('\0') || decoded.includes('\\')) {
		return { targetPath: indexHtmlPath, invalid: true }
	}

	const rawSegments = decoded.split(/[\\/]/).filter(Boolean)
	if (rawSegments.some((seg) => seg === '.' || seg === '..')) {
		return { targetPath: indexHtmlPath, invalid: true }
	}

	const normalized = path.posix.normalize('/' + decoded)
	const relPath = normalized.replace(/^\/+|\/+$/g, '')

	if (relPath) {
		const baseDirs: string[] = []
		if (ssgDir) {
			baseDirs.push(ssgDir)
		}
		baseDirs.push(path.dirname(indexHtmlPath))

		for (const baseDir of baseDirs) {
			const resolvedBase = path.resolve(baseDir)
			const candidate = path.resolve(resolvedBase, relPath, 'index.html')
			if (!candidate.startsWith(resolvedBase + path.sep)) {
				return { targetPath: indexHtmlPath, invalid: true }
			}
			if (existsSync(candidate)) {
				return { targetPath: candidate, invalid: false }
			}
		}
	} else if (ssgDir) {
		const resolvedSsg = path.resolve(ssgDir)
		const rootSsg = path.resolve(resolvedSsg, 'index.html')
		if (rootSsg.startsWith(resolvedSsg + path.sep) && existsSync(rootSsg)) {
			return { targetPath: rootSsg, invalid: false }
		}
	}

	return { targetPath: indexHtmlPath, invalid: false }
}

function inspectPathname(pathname: string): { hasTraversal: boolean; lastDecodedSeg: string } {
	const rawSegs = pathname.split('/').filter(Boolean)
	let hasTraversal = pathname.includes('\0') || pathname.includes('\\')
	let lastDecodedSeg = ''
	for (const seg of rawSegs) {
		try {
			const dec = decodeURIComponent(seg)
			if (dec === '.' || dec === '..' || dec.includes('\\') || dec.includes('\0') || dec.includes('/')) {
				hasTraversal = true
				break
			}
			lastDecodedSeg = dec
		} catch {
			hasTraversal = true
			break
		}
	}
	return { hasTraversal, lastDecodedSeg }
}

function resolveRequestHost(
	request: Request,
	url: URL,
	trustProxy?: boolean
): { proto: string; hostHeader: string; hostname: string } {
	const rawProto = trustProxy === true
		? (request.headers.get('x-forwarded-proto') || url.protocol).split(',')[0]!.trim().replace(/:$/, '').toLowerCase()
		: url.protocol.replace(/:$/, '').toLowerCase()
	const proto = rawProto === 'http' || rawProto === 'https' ? rawProto : 'https'

	const rawHostHeader = trustProxy === true
		? (request.headers.get('x-forwarded-host') || request.headers.get('host') || url.host || '')
		: (request.headers.get('host') || url.host || '')
	const hostCandidate = rawHostHeader.split(',')[0]!.trim().toLowerCase()
	const isValidHostHeader =
		hostCandidate.length > 0 &&
		/^[a-z0-9.:\-[\]]+$/.test(hostCandidate) &&
		!hostCandidate.includes('@') &&
		!hostCandidate.includes('/')
	let hostHeader = isValidHostHeader ? hostCandidate : url.host.toLowerCase()

	let hostname = url.hostname.toLowerCase()
	if (isValidHostHeader) {
		try {
			hostname = new URL(`${proto}://${hostHeader}`).hostname.toLowerCase()
		} catch {
			hostname = url.hostname.toLowerCase()
			hostHeader = url.host.toLowerCase()
		}
	}
	return { proto, hostHeader, hostname }
}

/**
 * SPA fallback that serves prerendered SSG pages, SSR/ISR/PPR routes, `/__dex/data`, or index HTML.
 */
export function dexSpaFallback(opts: {
	indexHtmlPath: string
	ssgDir?: string
	subdomains?: Record<string, string>
	fonts?: DexFontsConfig
	trustProxy?: boolean
	allowedHosts?: string[]
	injectDevConsole?: boolean
	resolveHead?: (ctx: {
		pathname: string
		url: URL
		hostname: string
		request: Request
	}) => Promise<DexHeadMeta | null> | DexHeadMeta | null
	renderRoute?: (ctx: {
		pathname: string
		url: URL
		hostname: string
		request: Request
	}) => Promise<Response | null> | Response | null
	loadRouteData?: (ctx: {
		pathname: string
		url: URL
		hostname: string
		request: Request
	}) => Promise<Response | null> | Response | null
}) {
	const subdomains: Record<string, string> = opts.subdomains ?? {}
	const fonts: DexFontsConfig | undefined = opts.fonts
	const allowedHostsLower = opts.allowedHosts?.map((h) => h.toLowerCase())

	const app = new Elysia()

	if (opts.loadRouteData) {
		app.get('/__dex/data', async ({ request, set }) => {
			const url = new URL(request.url)
			const { hostname } = resolveRequestHost(request, url, opts.trustProxy)
			if (allowedHostsLower && allowedHostsLower.length > 0 && !allowedHostsLower.includes(hostname)) {
				set.status = 403
				return 'Forbidden'
			}

			const targetParam = url.searchParams.get('path')
			if (!targetParam) {
				set.status = 400
				return Response.json({ error: 'Missing path query parameter' }, { status: 400 })
			}
			if (!targetParam.startsWith('/') || targetParam.startsWith('//')) {
				set.status = 400
				return 'Bad Path'
			}

			const targetPathname = targetParam.split(/[?#]/)[0] || '/'
			if (inspectPathname(targetPathname).hasTraversal) {
				set.status = 400
				return 'Bad Path'
			}

			try {
				const res = await opts.loadRouteData!({
					pathname: targetPathname,
					url,
					hostname,
					request,
				})
				if (!res) {
					set.status = 404
					return Response.json({ hasLoader: false }, { status: 404 })
				}
				return res
			} catch (err) {
				if (process.env.NODE_ENV !== 'production') {
					throw err
				}
				console.error('dexSpaFallback loadRouteData failed:', err)
				set.status = 500
				return Response.json({ error: 'Internal Server Error' }, { status: 500 })
			}
		})
	}

	return app.get('*', async ({ request, set }) => {
		if (request.method !== 'GET' && request.method !== 'HEAD') {
			set.status = 405
			return 'Method Not Allowed'
		}

		const url = new URL(request.url)
		if (
			url.pathname.startsWith('/api/') ||
			url.pathname.startsWith('/assets/') ||
			url.pathname.startsWith('/__dev/') ||
			url.pathname.startsWith('/__dex/')
		) {
			set.status = 404
			return 'Not Found'
		}

		const { hasTraversal, lastDecodedSeg } = inspectPathname(url.pathname)
		if (hasTraversal) {
			set.status = 400
			return 'Bad Path'
		}
		if (/\.[a-zA-Z0-9]{1,10}$/.test(lastDecodedSeg)) {
			set.status = 404
			return 'Not Found'
		}

		const accept = request.headers.get('accept') ?? ''
		if (accept && !accept.includes('text/html') && !accept.includes('*/*')) {
			set.status = 404
			return 'Not Found'
		}

		const { proto, hostHeader, hostname } = resolveRequestHost(request, url, opts.trustProxy)

		if (allowedHostsLower && allowedHostsLower.length > 0 && !allowedHostsLower.includes(hostname)) {
			set.status = 403
			return 'Forbidden'
		}

		const isLocal =
			hostname === 'localhost' ||
			hostname === '[::1]' ||
			hostname === '::1' ||
			/^(\d+\.){3}\d+$/.test(hostname) ||
			hostname.includes(':')

		let effectivePathname = url.pathname

		if (!isLocal && hostname) {
			for (const [sub, prefix] of Object.entries(subdomains)) {
				const normPrefix =
					!prefix || prefix === '/'
						? '/'
						: prefix.endsWith('/')
							? prefix.slice(0, -1)
							: prefix
				const isOnSub = hostname.startsWith(`${sub}.`)

				if (normPrefix !== '/') {
					const matchesPrefix = url.pathname === normPrefix || url.pathname.startsWith(normPrefix + '/')
					if (matchesPrefix) {
						const strippedPath = url.pathname === normPrefix ? '/' : (url.pathname.slice(normPrefix.length) || '/')
						if (isOnSub) {
							return Response.redirect(`${proto}://${hostHeader}${strippedPath}${url.search}`, 308)
						} else if (!hostname.endsWith('.localhost')) {
							const baseHost = hostHeader.replace(/^www\./i, '')
							return Response.redirect(`${proto}://${sub}.${baseHost}${strippedPath}${url.search}`, 308)
						}
					}
				}

				if (isOnSub) {
					if (normPrefix !== '/') {
						effectivePathname = url.pathname === '/' ? normPrefix : `${normPrefix}${url.pathname}`
					}
					break
				}
			}
		}

		const shouldInjectDevConsole =
			opts.injectDevConsole === true && process.env.NODE_ENV !== 'production'

		if (opts.renderRoute) {
			try {
				const rendered = await opts.renderRoute({
					pathname: effectivePathname,
					url,
					hostname,
					request,
				})
				if (rendered) {
					if (
						shouldInjectDevConsole &&
						request.method !== 'HEAD' &&
						rendered.status >= 200 &&
						rendered.status < 300 &&
						(rendered.headers.get('content-type') ?? '').toLowerCase().includes('text/html')
					) {
						return injectDevConsoleScript(rendered)
					}
					return rendered
				}
			} catch (err) {
				if (process.env.NODE_ENV !== 'production') {
					throw err
				}
				console.error('dexSpaFallback renderRoute failed:', err)
				set.status = 500
				return new Response('Internal Server Error', { status: 500 })
			}
		}

		const { targetPath, invalid } = resolveSsgHtmlPath(effectivePathname, opts.indexHtmlPath, opts.ssgDir)
		if (invalid) {
			set.status = 400
			return 'Bad Path'
		}

		let meta: DexHeadMeta | null = null
		if (opts.resolveHead) {
			try {
				meta = await opts.resolveHead({
					pathname: effectivePathname,
					url,
					hostname,
					request,
				})
			} catch (err) {
				if (process.env.NODE_ENV !== 'production') {
					throw err
				}
				console.error('dexSpaFallback resolveHead failed:', err)
			}
		}

		const hasFonts = Boolean(fonts && Object.keys(fonts).length > 0)
		if (meta || hasFonts || shouldInjectDevConsole) {
			let html = await Bun.file(targetPath).text()
			if (meta) {
				html = injectHeadMeta(html, meta)
			}
			if (hasFonts) {
				html = injectGoogleFonts(html, fonts)
			}
			if (shouldInjectDevConsole && request.method !== 'HEAD') {
				html = injectDevConsoleScript(html)
			}
			return new Response(html, {
				headers: { 'content-type': 'text/html; charset=utf-8' },
			})
		}

		return Bun.file(targetPath)
	})
}

function shouldUseColor() {
	if (process.env.NO_COLOR) return false
	if (process.env.NODE_ENV === 'production') return false
	return Bun.enableANSIColors
}

function formatPrefix(level: PrettyLogLevel, useColor: boolean) {
	const ts = new Date().toISOString()
	if (!useColor) return `[${ts}]`

	const dim = '\x1b[2m'
	const reset = '\x1b[0m'
	const levelColor = level === 'error' ? '\x1b[31m' : '\x1b[36m'
	return `${dim}[${ts}]${reset} ${levelColor}${level.toUpperCase()}${reset}`
}

function formatStatus(status: number, useColor: boolean) {
	if (!useColor) return String(status)
	const reset = '\x1b[0m'
	const color = status >= 500 ? '\x1b[31m' : status >= 400 ? '\x1b[33m' : '\x1b[32m'
	return `${color}${status}${reset}`
}

/**
 * Pretty request logger for Elysia apps.
 */
export function dexPrettyLogger(opts?: {
	ignore?: (pathname: string) => boolean
	includeQuery?: boolean
}) {
	const useColor = shouldUseColor()
	const includeQuery = opts?.includeQuery ?? false
	const starts = new WeakMap<Request, number>()

	// Use a function-plugin so hooks attach to the parent app.
	return (app: Elysia) =>
		app
			.onRequest(({ request }) => {
				starts.set(request, performance.now())
			})
			.onAfterResponse(({ request, path: pathname, set }) => {
				if (opts?.ignore?.(pathname)) return

				const start = starts.get(request)
				const ms = start === undefined ? undefined : Math.max(0, performance.now() - start)
				const status = typeof set.status === 'number' ? set.status : 200
				let pathWithQuery = pathname
				if (includeQuery) {
					const qIdx = request.url.indexOf('?')
					if (qIdx !== -1) {
						const hashIdx = request.url.indexOf('#', qIdx)
						const search = hashIdx === -1 ? request.url.slice(qIdx) : request.url.slice(qIdx, hashIdx)
						pathWithQuery = `${pathname}${search}`
					}
				}

				const prefix = formatPrefix('info', useColor)
				const statusText = formatStatus(status, useColor)
				const msText = ms === undefined ? '' : ` ${ms.toFixed(1)}ms`
				console.log(`${prefix} ${request.method} ${pathWithQuery} ${statusText}${msText}`)
			})
			.onError(({ request, path: pathname, error, set }) => {
				if (opts?.ignore?.(pathname)) return

				const status = typeof set.status === 'number' ? set.status : 500
				const prefix = formatPrefix('error', useColor)
				const statusText = formatStatus(status, useColor)
				console.error(`${prefix} ${request.method} ${pathname} ${statusText}`)
				console.error(error)
			})
}

export * from './env'
export * from './port'
export * from './fonts'
export * from './render'
export * from './csrf'
export * from './compression'
export * from './dev-console'
export * from './logger'

