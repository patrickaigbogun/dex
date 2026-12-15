import path from 'node:path'
import { watch, existsSync, lstatSync, realpathSync, statSync, type FSWatcher } from 'node:fs'
import { Elysia, sse } from 'elysia'
import { injectDevConsoleScript } from './dev-console'
import { injectGoogleFonts, type DexFontsConfig } from './fonts'
import { injectHeadMeta, type DexHeadMeta } from './render'

const DEFAULT_DEV_WATCH_FILES = [
	'.dex/generated/assets/client.js',
	'.dex/generated/assets/styles.css',
]

const DEFAULT_DEV_WATCH_DIRS = [
	'.dex/generated/assets',
]

type PrettyLogLevel = 'info' | 'error'

type SafeFileResult =
	| { status: 'ok'; path: string }
	| { status: 'missing' }
	| { status: 'invalid' }
	| { status: 'symlink' }
	| { status: 'escape' }

function resolveSafeFile(baseDir: string, relParts: string[]): SafeFileResult {
	const resolvedBase = path.resolve(baseDir)
	const lexicalTarget = path.resolve(resolvedBase, ...relParts)
	if (!lexicalTarget.startsWith(resolvedBase + path.sep)) {
		return { status: 'invalid' }
	}

	let realBase: string
	try {
		realBase = realpathSync(resolvedBase)
	} catch {
		return { status: 'missing' }
	}

	const joinedRel = path.relative(resolvedBase, lexicalTarget)
	const segments = joinedRel.split(path.sep).filter(Boolean)
	if (segments.length === 0) {
		return { status: 'missing' }
	}

	let current = realBase
	for (const seg of segments) {
		current = path.join(current, seg)
		try {
			if (lstatSync(current).isSymbolicLink()) {
				return { status: 'symlink' }
			}
		} catch {
			return { status: 'missing' }
		}
	}

	let realTarget: string
	try {
		realTarget = realpathSync(current)
	} catch {
		return { status: 'missing' }
	}

	if (!realTarget.startsWith(realBase + path.sep)) {
		return { status: 'escape' }
	}

	try {
		if (!statSync(realTarget).isFile()) {
			return { status: 'missing' }
		}
	} catch {
		return { status: 'missing' }
	}

	return { status: 'ok', path: realTarget }
}

export interface DexAssetsRouteOptions {
	assetsDir: string
	publicDir?: string
	apiPrefix?: string
	cacheControlProd?: string
	cacheControlDev?: string
	cacheControlPublicProd?: string
}

function normalizeStaticApiPrefix(rawPrefix?: string): string {
	if (rawPrefix === undefined) return '/api'
	const trimmed = rawPrefix.trim()
	if (!trimmed) return '/api'
	let normalized = trimmed.startsWith('/') ? trimmed : `/${trimmed}`
	if (normalized.length > 1) {
		normalized = normalized.replace(/\/+$/, '') || '/'
	}
	return normalized
}

/**
 * Serve static assets from `assetsDir` at `/assets/*` and optionally safe root-level static files from `publicDir`.
 */
export function dexAssetsRoute(opts: DexAssetsRouteOptions) {
	const isProd = process.env.NODE_ENV === 'production'
	const cacheControlProd = opts.cacheControlProd ?? 'public, max-age=31536000, immutable'
	const cacheControlDev = opts.cacheControlDev ?? 'no-store'
	const publicCacheProd = opts.cacheControlPublicProd ?? 'public, max-age=3600'
	const normApiPrefix = normalizeStaticApiPrefix(opts.apiPrefix)
	const publicDir = opts.publicDir

	const app = new Elysia().get('/assets/*', ({ request, set }) => {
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

		const resolved = resolveSafeFile(opts.assetsDir, [normalized])
		if (resolved.status === 'invalid') {
			set.status = 400
			return 'Bad asset path'
		}
		if (resolved.status === 'symlink' || resolved.status === 'escape') {
			set.status = 403
			return 'Forbidden'
		}
		if (resolved.status === 'missing') {
			set.status = 404
			return 'Not Found'
		}

		set.headers['cache-control'] = isProd ? cacheControlProd : cacheControlDev
		return Bun.file(resolved.path)
	})

	if (!publicDir) {
		return app
	}

	return app.onRequest(({ request, set }) => {
		if (request.method !== 'GET' && request.method !== 'HEAD') {
			return
		}

		const url = new URL(request.url)
		const rawPathname = url.pathname
		if (
			rawPathname === '/' ||
			rawPathname === '/assets' ||
			rawPathname.startsWith('/assets/')
		) {
			return
		}

		if (rawPathname.includes('\0') || rawPathname.includes('\\')) {
			set.status = 400
			return 'Bad asset path'
		}

		let decodedPathname: string
		try {
			decodedPathname = decodeURIComponent(rawPathname)
		} catch {
			set.status = 400
			return 'Bad asset path'
		}

		if (decodedPathname.includes('\0') || decodedPathname.includes('\\')) {
			set.status = 400
			return 'Bad asset path'
		}

		const rawSegments = decodedPathname.split('/').filter(Boolean)
		if (rawSegments.length === 0) {
			return
		}
		if (rawSegments.some((seg) => seg === '.' || seg === '..')) {
			set.status = 400
			return 'Bad asset path'
		}

		const normalizedPosix = '/' + rawSegments.join('/')
		if (
			normalizedPosix === '/assets' ||
			normalizedPosix.startsWith('/assets/') ||
			normalizedPosix === '/__dev' ||
			normalizedPosix.startsWith('/__dev/') ||
			normalizedPosix === '/__dex' ||
			normalizedPosix.startsWith('/__dex/')
		) {
			return
		}
		if (
			normApiPrefix !== '/' &&
			(normalizedPosix === normApiPrefix || normalizedPosix.startsWith(`${normApiPrefix}/`))
		) {
			return
		}

		if (rawSegments.some((seg) => seg.startsWith('.'))) {
			set.status = 404
			return 'Not Found'
		}

		const firstLower = rawSegments[0]!.toLowerCase()
		const lastSegmentLower = rawSegments[rawSegments.length - 1]!.toLowerCase()
		if (
			firstLower === '__ssg' ||
			firstLower === '__ppr' ||
			firstLower === 'server' ||
			firstLower === 'server.exe' ||
			lastSegmentLower === 'index.html' ||
			lastSegmentLower === '__dex-shell.html' ||
			lastSegmentLower.endsWith('.map')
		) {
			return
		}

		const resolved = resolveSafeFile(publicDir, rawSegments)
		if (resolved.status === 'invalid') {
			set.status = 400
			return 'Bad asset path'
		}
		if (resolved.status === 'symlink' || resolved.status === 'escape') {
			set.status = 403
			return 'Forbidden'
		}
		if (resolved.status === 'missing') {
			return
		}

		const file = Bun.file(resolved.path)
		const cacheControl = isProd ? publicCacheProd : cacheControlDev
		if (request.method === 'HEAD') {
			const headers = new Headers()
			if (file.type) {
				headers.set('content-type', file.type)
			}
			headers.set('content-length', String(file.size))
			headers.set('cache-control', cacheControl)
			return new Response(null, { status: 200, headers })
		}

		set.headers['cache-control'] = cacheControl
		return file
	})
}

export const dexStaticAssets = dexAssetsRoute

type ReloadClient = {
	pendingReload: boolean
	wake: (() => void) | null
}

function resolveList(base: string, list?: string[]) {
	if (!list || list.length === 0) return []
	return Array.from(new Set(list.map((p) => path.resolve(base, p))))
}

function isDevEnabled(explicit?: boolean): boolean {
	if (explicit !== undefined) return explicit
	return process.env.NODE_ENV === 'development'
}

/**
 * Dev-only SSE endpoint for triggering a client reload.
 *
 * Callers may pass `watchFiles` and `watchDirs` explicitly; omitted values
 * default to `.dex/generated/assets/*` relative to `process.cwd()`.
 */
export function dexDevReloadRouter(opts?: {
	watchFiles?: string[]
	watchDirs?: string[]
	enabled?: boolean
}) {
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
	let debounceTimer: ReturnType<typeof setTimeout> | null = null
	const RELOAD_DEBOUNCE_MS = 50

	function flushReload() {
		debounceTimer = null
		if (stopped) return

		for (const client of clients) {
			client.pendingReload = true
			if (client.wake) {
				const wake = client.wake
				client.wake = null
				wake()
			}
		}
	}

	function scheduleReload() {
		if (stopped) return
		if (debounceTimer !== null) {
			clearTimeout(debounceTimer)
		}
		debounceTimer = setTimeout(flushReload, RELOAD_DEBOUNCE_MS)
	}

	function attachWatcher(watcher: FSWatcher) {
		watcher.on('error', (err) => {
			console.error('[dex-dev-reload] watcher error:', err)
			watchers.delete(watcher)
			try {
				watcher.close()
			} catch {
				// ignore close errors
			}
		})
		watchers.add(watcher)
	}

	function ensureDevWatcher() {
		if (!isDevEnabled(opts?.enabled) || stopped || devWatcherStarted) return
		devWatcherStarted = true

		for (const dir of watchDirs) {
			if (!existsSync(dir)) continue
			try {
				const watcher = watch(dir, (_event, filename) => {
					if (typeof filename !== 'string') {
						scheduleReload()
						return
					}
					if (filename.endsWith('.js') || filename.endsWith('.css')) scheduleReload()
				})
				attachWatcher(watcher)
			} catch (err) {
				console.error(`[dex-dev-reload] failed to watch dir ${dir}:`, err)
			}
		}

		for (const file of watchFiles) {
			if (!existsSync(file)) continue
			try {
				const watcher = watch(file, () => scheduleReload())
				attachWatcher(watcher)
			} catch (err) {
				console.error(`[dex-dev-reload] failed to watch file ${file}:`, err)
			}
		}
	}

	function stopAll() {
		if (stopped) return
		stopped = true
		devWatcherStarted = false
		if (debounceTimer !== null) {
			clearTimeout(debounceTimer)
			debounceTimer = null
		}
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
			if (!isDevEnabled(opts?.enabled)) {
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
			const resolved = resolveSafeFile(baseDir, [relPath, 'index.html'])
			if (resolved.status === 'ok') {
				return { targetPath: resolved.path, invalid: false }
			}
			if (resolved.status === 'invalid' || resolved.status === 'symlink' || resolved.status === 'escape') {
				return { targetPath: indexHtmlPath, invalid: true }
			}
		}
	} else if (ssgDir) {
		const resolved = resolveSafeFile(ssgDir, ['index.html'])
		if (resolved.status === 'ok') {
			return { targetPath: resolved.path, invalid: false }
		}
		if (resolved.status === 'invalid' || resolved.status === 'symlink' || resolved.status === 'escape') {
			return { targetPath: indexHtmlPath, invalid: true }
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

function parseIpv6Hextets(raw: string): number[] | null {
	const bare = raw.replace(/^\[|\]$/g, '').split('%')[0]!.toLowerCase()
	if (!bare.includes(':')) return null
	if (!/^[0-9a-f:.]+$/.test(bare)) return null
	const halves = bare.split('::')
	if (halves.length > 2) return null

	const parseGroup = (part: string): number[] | null => {
		if (!part) return []
		const tokens = part.split(':')
		const nums: number[] = []
		for (let i = 0; i < tokens.length; i++) {
			const tok = tokens[i]!
			if (tok.includes('.')) {
				if (i !== tokens.length - 1 || (halves.length === 2 && halves[1] !== part)) return null
				const octets = tok.split('.')
				if (octets.length !== 4) return null
				const bytes = octets.map((o) => (/^\d{1,3}$/.test(o) ? Number(o) : -1))
				if (bytes.some((b) => b < 0 || b > 255)) return null
				nums.push((bytes[0]! << 8) | bytes[1]!, (bytes[2]! << 8) | bytes[3]!)
			} else {
				if (!/^[0-9a-f]{1,4}$/.test(tok)) return null
				nums.push(parseInt(tok, 16))
			}
		}
		return nums
	}

	const left = parseGroup(halves[0]!)
	if (!left) return null
	if (halves.length === 1) {
		return left.length === 8 ? left : null
	}
	const right = parseGroup(halves[1]!)
	if (!right) return null
	const missing = 8 - left.length - right.length
	if (missing < 1) return null
	return [...left, ...Array<number>(missing).fill(0), ...right]
}

function isLocalHost(hostname: string): boolean {
	if (hostname === 'localhost' || /^(\d+\.){3}\d+$/.test(hostname)) {
		return true
	}
	const hextets = parseIpv6Hextets(hostname)
	if (!hextets) return false
	// ::1 loopback
	if (
		hextets[0] === 0 &&
		hextets[1] === 0 &&
		hextets[2] === 0 &&
		hextets[3] === 0 &&
		hextets[4] === 0 &&
		hextets[5] === 0 &&
		hextets[6] === 0 &&
		hextets[7] === 1
	) {
		return true
	}
	// fe80::/10 link-local
	if ((hextets[0]! & 0xffc0) === 0xfe80) {
		return true
	}
	// fc00::/7 unique local (fc00::/8 and fd00::/8)
	if ((hextets[0]! & 0xfe00) === 0xfc00) {
		return true
	}
	return false
}

function stripConfiguredSubdomainLabels(hostname: string, configuredSubs: Set<string>): string {
	let cur = hostname.toLowerCase()
	while (true) {
		const dotIdx = cur.indexOf('.')
		if (dotIdx === -1) break
		const label = cur.slice(0, dotIdx)
		const rest = cur.slice(dotIdx + 1)
		if (!rest.includes('.') && rest !== 'localhost') break
		if (label === 'www' || configuredSubs.has(label)) {
			cur = rest
		} else {
			break
		}
	}
	return cur
}

function resolveRequestHost(
	request: Request,
	url: URL,
	trustProxy?: boolean
): { proto: string; hostHeader: string; hostname: string; port: string } {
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
	let port = url.port
	if (isValidHostHeader) {
		try {
			const parsed = new URL(`${proto}://${hostHeader}`)
			hostname = parsed.hostname.toLowerCase()
			port = parsed.port
		} catch {
			hostname = url.hostname.toLowerCase()
			hostHeader = url.host.toLowerCase()
			port = url.port
		}
	}
	return { proto, hostHeader, hostname, port }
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
	const subdomainEntries = Object.entries(subdomains)
		.map(([sub, prefix]) => [sub.toLowerCase(), prefix] as const)
		.filter(([sub]) => sub.length > 0)
	const configuredSubLabels = new Set(subdomainEntries.map(([sub]) => sub))
	const hasSubdomains = subdomainEntries.length > 0
	const fonts: DexFontsConfig | undefined = opts.fonts
	const allowedHostsLower = opts.allowedHosts
		?.map((h) => h.trim().toLowerCase())
		.filter(Boolean)
	const hasAllowedHosts = Boolean(allowedHostsLower && allowedHostsLower.length > 0)

	if (
		process.env.NODE_ENV === 'production' &&
		(hasSubdomains || opts.trustProxy === true) &&
		!hasAllowedHosts
	) {
		throw new Error(
			'dexSpaFallback requires non-empty allowedHosts in production when subdomains or trustProxy is enabled'
		)
	}

	const app = new Elysia()

	if (opts.loadRouteData) {
		app.get('/__dex/data', async ({ request, set }) => {
			const url = new URL(request.url)
			const allowProxyHeaders =
				opts.trustProxy === true && (process.env.NODE_ENV !== 'production' || hasAllowedHosts)
			const { hostname } = resolveRequestHost(request, url, allowProxyHeaders)
			if (hasAllowedHosts && !allowedHostsLower!.includes(hostname)) {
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

		const accept = request.headers.get('accept') ?? ''
		if (accept && !accept.includes('text/html') && !accept.includes('*/*')) {
			set.status = 404
			return 'Not Found'
		}

		const isProd = process.env.NODE_ENV === 'production'
		const allowProxyHeaders = opts.trustProxy === true && (!isProd || hasAllowedHosts)
		const allowSubdomainRedirect = !isProd || hasAllowedHosts
		const { proto, hostHeader, hostname, port } = resolveRequestHost(request, url, allowProxyHeaders)

		if (hasAllowedHosts && !allowedHostsLower!.includes(hostname)) {
			set.status = 403
			return 'Forbidden'
		}

		const isLocal = isLocalHost(hostname)

		let effectivePathname = url.pathname

		if (!isLocal && hostname && hasSubdomains) {
			const baseDomain = stripConfiguredSubdomainLabels(hostname, configuredSubLabels)

			for (const [sub, prefix] of subdomainEntries) {
				const normPrefix =
					!prefix || prefix === '/'
						? '/'
						: prefix.endsWith('/')
							? prefix.slice(0, -1)
							: prefix
				const expectedSubDomain = `${sub}.${baseDomain}`
				const isOnSub =
					hostname === expectedSubDomain &&
					hostname.endsWith(`.${baseDomain}`)

				if (normPrefix !== '/' && allowSubdomainRedirect) {
					const matchesPrefix = url.pathname === normPrefix || url.pathname.startsWith(normPrefix + '/')
					if (matchesPrefix) {
						const strippedPath = url.pathname === normPrefix ? '/' : (url.pathname.slice(normPrefix.length) || '/')
						if (isOnSub) {
							return Response.redirect(`${proto}://${hostHeader}${strippedPath}${url.search}`, 308)
						} else if (!hostname.endsWith('.localhost')) {
							const targetHostAllowed = !hasAllowedHosts || allowedHostsLower!.includes(expectedSubDomain)
							if (targetHostAllowed) {
								const targetHost = port ? `${expectedSubDomain}:${port}` : expectedSubDomain
								return Response.redirect(`${proto}://${targetHost}${strippedPath}${url.search}`, 308)
							}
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
			opts.injectDevConsole === true && process.env.NODE_ENV === 'development'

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

		if (/\.[a-zA-Z0-9]{1,10}$/.test(lastDecodedSeg)) {
			set.status = 404
			return 'Not Found'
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

function sanitizeLogText(value: string): string {
	return value
		.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
		.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
		.replace(/\x1b[@-Z\\-_a-z]/g, '')
		.replace(/\x9b[0-?]*[ -/]*[@-~]/g, '')
		.replace(/[\r\n\u2028\u2029]+/g, ' ')
		.replace(/[\x00-\x1f\x7f-\x9f]/g, '')
}

const SENSITIVE_QUERY_KEY_RE =
	/(?:^|[_.-])(token|secret|password|passwd|pwd|api_?key|apikey|auth|authorization|session|sid|jwt|bearer|credential|credentials|cookie|private_?key|signature|sig|csrf|xsrf|access_?token|refresh_?token|id_?token)(?:$|[_.-])/i

function isSensitiveQueryKey(key: string): boolean {
	return (
		SENSITIVE_QUERY_KEY_RE.test(key) ||
		/(?:token|secret|password|passwd|apiKey|api_key|privateKey|private_key)/i.test(key)
	)
}

function formatSafeQuery(rawSearch: string): string {
	if (!rawSearch || !rawSearch.startsWith('?')) return ''
	const rawPairs = rawSearch.slice(1).split('&').filter(Boolean)
	if (rawPairs.length === 0) return ''
	const safePairs = rawPairs.map((pair) => {
		const eqIdx = pair.indexOf('=')
		if (eqIdx === -1) {
			return sanitizeLogText(pair)
		}
		const rawKey = pair.slice(0, eqIdx)
		let decodedKey = rawKey
		try {
			decodedKey = decodeURIComponent(rawKey)
		} catch {
			// keep rawKey
		}
		if (isSensitiveQueryKey(decodedKey)) {
			return `${sanitizeLogText(rawKey)}=[REDACTED]`
		}
		return `${sanitizeLogText(rawKey)}=${sanitizeLogText(pair.slice(eqIdx + 1))}`
	})
	return `?${safePairs.join('&')}`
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
				const safeMethod = sanitizeLogText(request.method)
				const safePathname = sanitizeLogText(pathname)
				let pathWithQuery = safePathname
				if (includeQuery) {
					const qIdx = request.url.indexOf('?')
					if (qIdx !== -1) {
						const hashIdx = request.url.indexOf('#', qIdx)
						const search = hashIdx === -1 ? request.url.slice(qIdx) : request.url.slice(qIdx, hashIdx)
						pathWithQuery = `${safePathname}${formatSafeQuery(search)}`
					}
				}

				const prefix = formatPrefix('info', useColor)
				const statusText = formatStatus(status, useColor)
				const msText = ms === undefined ? '' : ` ${ms.toFixed(1)}ms`
				console.log(`${prefix} ${safeMethod} ${pathWithQuery} ${statusText}${msText}`)
			})
			.onError(({ request, path: pathname, error, set }) => {
				if (opts?.ignore?.(pathname)) return

				const status = typeof set.status === 'number' ? set.status : 500
				const prefix = formatPrefix('error', useColor)
				const statusText = formatStatus(status, useColor)
				const safeMethod = sanitizeLogText(request.method)
				const safePathname = sanitizeLogText(pathname)
				console.error(`${prefix} ${safeMethod} ${safePathname} ${statusText}`)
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

