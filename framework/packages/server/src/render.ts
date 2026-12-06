import { lstatSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import React from 'react'
import { renderToReadableStream, resume as serverResume } from 'react-dom/server'
import {
	LoaderDataContext as DefaultLoaderDataContext,
	createStaticRouterState,
	findMatchingRoute,
	normalizePathname,
	RouterContext,
} from '@dex/router/client'
import { injectGoogleFonts, type DexFontsConfig } from './fonts'

export type DexRenderStrategy = 'spa' | 'ssg' | 'ssr' | 'isr' | 'ppr'

export interface DexHeadMeta {
	title?: string | null
	description?: string | null
	ogTitle?: string | null
	ogDescription?: string | null
	ogImage?: string | null
	ogVideo?: string | null
	ogType?: string | null
	url?: string | null
	twitterCard?: 'summary' | 'summary_large_image' | 'player' | null
}

function escapeHtmlAttr(val: string): string {
	return val
		.replace(/&/g, '&amp;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
}

function escapeHtmlText(val: string): string {
	return val.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function isSafeMetaUrl(val: unknown): val is string {
	if (typeof val !== 'string') return false
	const trimmed = val.trim()
	if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return false
	try {
		const parsed = new URL(trimmed)
		return parsed.protocol === 'http:' || parsed.protocol === 'https:'
	} catch {
		return false
	}
}

function asNonEmptyString(val: unknown): string | undefined {
	return typeof val === 'string' && val.length > 0 ? val : undefined
}

/**
 * Inject head title, description, Open Graph, and Twitter metadata into HTML before </head>.
 */
export function injectHeadMeta(html: string, meta: DexHeadMeta): string {
	const rawTitle = asNonEmptyString(meta.title)
	const rawOgTitle = asNonEmptyString(meta.ogTitle)
	const title = rawTitle ?? rawOgTitle
	const tags: string[] = []
	const desc = asNonEmptyString(meta.description) ?? asNonEmptyString(meta.ogDescription)
	if (desc) {
		tags.push(`<meta name="description" content="${escapeHtmlAttr(desc)}" />`)
		tags.push(`<meta property="og:description" content="${escapeHtmlAttr(desc)}" />`)
		tags.push(`<meta name="twitter:description" content="${escapeHtmlAttr(desc)}" />`)
	}
	const ogTitle = rawOgTitle ?? rawTitle
	if (ogTitle) {
		tags.push(`<meta property="og:title" content="${escapeHtmlAttr(ogTitle)}" />`)
		tags.push(`<meta name="twitter:title" content="${escapeHtmlAttr(ogTitle)}" />`)
	}
	const ogType = asNonEmptyString(meta.ogType)
	if (ogType) {
		tags.push(`<meta property="og:type" content="${escapeHtmlAttr(ogType)}" />`)
	}
	if (isSafeMetaUrl(meta.url)) {
		tags.push(`<meta property="og:url" content="${escapeHtmlAttr(meta.url.trim())}" />`)
	}
	const safeOgImage = isSafeMetaUrl(meta.ogImage) ? meta.ogImage.trim() : null
	if (safeOgImage) {
		tags.push(`<meta property="og:image" content="${escapeHtmlAttr(safeOgImage)}" />`)
		tags.push(`<meta name="twitter:image" content="${escapeHtmlAttr(safeOgImage)}" />`)
	}
	if (isSafeMetaUrl(meta.ogVideo)) {
		const safeOgVideo = meta.ogVideo.trim()
		tags.push(`<meta property="og:video" content="${escapeHtmlAttr(safeOgVideo)}" />`)
		tags.push(`<meta property="og:video:secure_url" content="${escapeHtmlAttr(safeOgVideo)}" />`)
		tags.push(`<meta property="og:video:type" content="video/mp4" />`)
	}
	const twitterCard =
		asNonEmptyString(meta.twitterCard) ?? (safeOgImage ? 'summary_large_image' : 'summary')
	tags.push(`<meta name="twitter:card" content="${escapeHtmlAttr(twitterCard)}" />`)

	let hasTitle = false
	const rewriter = new HTMLRewriter()

	if (title) {
		rewriter.on('head > title', {
			element(el) {
				if (!hasTitle) {
					hasTitle = true
					el.setInnerContent(title, { html: false })
				}
			},
		})
	}

	rewriter.on('head', {
		element(el) {
			el.onEndTag((endTag) => {
				const parts: string[] = []
				if (title && !hasTitle) {
					parts.push(`<title>${escapeHtmlText(title)}</title>`)
				}
				if (tags.length > 0) {
					parts.push(...tags)
				}
				if (parts.length > 0) {
					endTag.before(`\t\t${parts.join('\n\t\t')}\n\t`, { html: true })
				}
			})
		},
	})

	return rewriter.transform(html)
}

const MAX_SCRIPT_JSON_DEPTH = 64

function sanitizeForScriptJson(
	value: unknown,
	ancestors: WeakSet<object>,
	depth: number
): unknown {
	if (value === null || value === undefined) return value
	const t = typeof value
	if (t === 'string' || t === 'boolean') return value
	if (t === 'number') return Number.isFinite(value as number) ? value : null
	if (t === 'bigint') return String(value)
	if (t === 'function' || t === 'symbol') return undefined

	if (depth >= MAX_SCRIPT_JSON_DEPTH) return '[MaxDepth]'
	const obj = value as object
	if (ancestors.has(obj)) return '[Circular]'

	ancestors.add(obj)
	try {
		const toJson = (obj as { toJSON?: unknown }).toJSON
		if (typeof toJson === 'function') {
			try {
				const jsonVal = (toJson as () => unknown).call(obj)
				if (jsonVal !== obj) {
					return sanitizeForScriptJson(jsonVal, ancestors, depth + 1)
				}
			} catch {
				return '[Unserializable]'
			}
		}

		if (Array.isArray(obj)) {
			return obj.map((item) => {
				const sanitized = sanitizeForScriptJson(item, ancestors, depth + 1)
				return sanitized === undefined ? null : sanitized
			})
		}

		const out: Record<string, unknown> = {}
		for (const key of Object.keys(obj)) {
			if (key === '__proto__') continue
			try {
				const prop = (obj as Record<string, unknown>)[key]
				const sanitized = sanitizeForScriptJson(prop, ancestors, depth + 1)
				if (sanitized !== undefined) {
					out[key] = sanitized
				}
			} catch {
				out[key] = '[Unserializable]'
			}
		}
		return out
	} finally {
		ancestors.delete(obj)
	}
}

/**
 * Serialize data to JSON safely for embedding inside an HTML `<script>` element.
 */
export function escapeJsonForScript(data: unknown): string {
	let json: string
	try {
		const safe = sanitizeForScriptJson(data, new WeakSet<object>(), 0)
		json = JSON.stringify(safe) ?? 'null'
	} catch {
		json = 'null'
	}
	return json
		.replace(/</g, '\\u003c')
		.replace(/>/g, '\\u003e')
		.replace(/&/g, '\\u0026')
		.replace(/\u2028/g, '\\u2028')
		.replace(/\u2029/g, '\\u2029')
}

type IsrCacheEntry = {
	html: string
	expiresAt: number
	revalidateSec: number
	byteLength: number
}

const DEFAULT_ISR_MAX_BYTES = 50 * 1024 * 1024

function extractIsrKeyPath(key: string): string {
	if (key.startsWith('/')) return key
	const slashIdx = key.indexOf('/')
	return slashIdx !== -1 ? key.slice(slashIdx) : key
}

/**
 * In-memory Incremental Static Regeneration (ISR) cache with stale-while-revalidate
 * tracking, single-flight background and cold-miss deduplication, and LRU + byte-size eviction.
 */
export class IsrCache {
	private entries = new Map<string, IsrCacheEntry>()
	private inFlight = new Map<string, Promise<void>>()
	private missInFlight = new Map<string, Promise<{ html: string; revalidateSec: number }>>()
	private versions = new Map<string, number>()
	private globalVersion = 0
	private totalBytes = 0
	private readonly maxEntries: number
	private readonly maxBytes: number
	private readonly maxVersions: number

	constructor(opts?: { maxEntries?: number; maxBytes?: number }) {
		const raw = opts?.maxEntries ?? 500
		this.maxEntries = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 500
		const rawBytes = opts?.maxBytes ?? DEFAULT_ISR_MAX_BYTES
		this.maxBytes =
			Number.isFinite(rawBytes) && rawBytes > 0 ? Math.floor(rawBytes) : DEFAULT_ISR_MAX_BYTES
		this.maxVersions = Math.max(this.maxEntries * 2, 1000)
	}

	private bumpVersion(key: string): void {
		const next = (this.versions.get(key) ?? 0) + 1
		this.versions.delete(key)
		this.versions.set(key, next)
		this.pruneVersions()
	}

	private pruneVersions(): void {
		if (this.versions.size <= this.maxVersions) return
		for (const key of this.versions.keys()) {
			if (this.versions.size <= this.maxVersions) break
			if (!this.entries.has(key) && !this.inFlight.has(key) && !this.missInFlight.has(key)) {
				this.versions.delete(key)
			}
		}
		while (this.versions.size > this.maxVersions) {
			const oldest = this.versions.keys().next().value
			if (oldest === undefined) break
			this.versions.delete(oldest)
		}
	}

	get(key: string): { html: string; status: 'HIT' | 'STALE' } | null {
		const entry = this.entries.get(key)
		if (!entry) return null
		// Refresh LRU key order on cache hit
		this.entries.delete(key)
		this.entries.set(key, entry)
		const status = Date.now() >= entry.expiresAt ? 'STALE' : 'HIT'
		return { html: entry.html, status }
	}

	set(key: string, html: string, revalidateSec: number): void {
		const safeRevalidate =
			typeof revalidateSec === 'number' && Number.isFinite(revalidateSec)
				? Math.max(0, revalidateSec)
				: 0
		const byteLength = Buffer.byteLength(html, 'utf8')

		const existing = this.entries.get(key)
		if (existing) {
			this.totalBytes = Math.max(0, this.totalBytes - existing.byteLength)
			this.entries.delete(key)
		}

		if (byteLength > this.maxBytes) {
			return
		}

		while (
			this.entries.size >= this.maxEntries ||
			this.totalBytes + byteLength > this.maxBytes
		) {
			const oldestEntry = this.entries.entries().next().value as
				| [string, IsrCacheEntry]
				| undefined
			if (!oldestEntry) break
			const [oldestKey, oldestVal] = oldestEntry
			this.entries.delete(oldestKey)
			this.totalBytes = Math.max(0, this.totalBytes - oldestVal.byteLength)
			this.versions.delete(oldestKey)
		}

		const ttlMs = safeRevalidate * 1000
		this.entries.set(key, {
			html,
			expiresAt: Date.now() + ttlMs,
			revalidateSec: safeRevalidate,
			byteLength,
		})
		this.totalBytes += byteLength
	}

	revalidatePath(pathname: string): void {
		const normalized = normalizePathname(pathname)
		const hasQuery = pathname.includes('?')
		const queryPrefix = `${normalized}?`
		const matchedKeys = new Set<string>()

		const collectMatches = (keys: Iterable<string>) => {
			for (const key of keys) {
				const keyPath = extractIsrKeyPath(key)
				if (
					key === pathname ||
					key === normalized ||
					keyPath === pathname ||
					keyPath === normalized ||
					(!hasQuery && keyPath.startsWith(queryPrefix))
				) {
					matchedKeys.add(key)
				}
			}
		}

		collectMatches(this.entries.keys())
		collectMatches(this.inFlight.keys())
		collectMatches(this.missInFlight.keys())

		for (const key of matchedKeys) {
			const entry = this.entries.get(key)
			if (entry) {
				this.totalBytes = Math.max(0, this.totalBytes - entry.byteLength)
				this.entries.delete(key)
			}
			this.inFlight.delete(key)
			this.missInFlight.delete(key)
			this.bumpVersion(key)
		}
	}

	clear(): void {
		this.entries.clear()
		this.inFlight.clear()
		this.missInFlight.clear()
		this.versions.clear()
		this.totalBytes = 0
		this.globalVersion++
	}

	getOrRender(
		key: string,
		fn: () => Promise<{ html: string; revalidateSec: number }>
	): Promise<{ html: string; revalidateSec: number }> {
		const existing = this.missInFlight.get(key)
		if (existing) return existing

		const startGlobalVersion = this.globalVersion
		const startKeyVersion = this.versions.get(key) ?? 0

		let promise: Promise<{ html: string; revalidateSec: number }> | undefined
		promise = (async () => {
			try {
				const result = await fn()
				const safeRevalidate =
					typeof result.revalidateSec === 'number' && Number.isFinite(result.revalidateSec)
						? Math.max(0, result.revalidateSec)
						: 0
				if (
					this.globalVersion === startGlobalVersion &&
					(this.versions.get(key) ?? 0) === startKeyVersion
				) {
					this.set(key, result.html, safeRevalidate)
				}
				return { html: result.html, revalidateSec: safeRevalidate }
			} finally {
				if (this.missInFlight.get(key) === promise) {
					this.missInFlight.delete(key)
				}
			}
		})()

		this.missInFlight.set(key, promise)
		return promise
	}

	revalidateInBackground(
		key: string,
		fn: () => Promise<{ html: string; revalidateSec: number }>
	): Promise<void> {
		const existing = this.inFlight.get(key)
		if (existing) return existing

		const startGlobalVersion = this.globalVersion
		const startKeyVersion = this.versions.get(key) ?? 0

		let promise: Promise<void> | undefined
		promise = (async () => {
			try {
				const result = await fn()
				if (
					this.globalVersion === startGlobalVersion &&
					(this.versions.get(key) ?? 0) === startKeyVersion
				) {
					this.set(key, result.html, result.revalidateSec)
				}
			} catch (err) {
				console.error(`[dex-isr] background revalidation failed for ${key}:`, err)
			} finally {
				if (this.inFlight.get(key) === promise) {
					this.inFlight.delete(key)
				}
			}
		})()

		this.inFlight.set(key, promise)
		return promise
	}
}

export type DexRendererOptions = {
	routes: any[]
	layouts?: Record<string, () => Promise<any>>
	GlobalLayout?: React.ComponentType<{ children: React.ReactNode }>
	indexHtmlPath: string
	pprDir?: string
	defaultStrategy?: DexRenderStrategy
	defaultRevalidate?: number
	fonts?: DexFontsConfig
	isrCache?: IsrCache
	isrCacheQueryParams?: string[]
	loaderTimeoutMs?: number
	LoaderDataContext?: React.Context<any>
}

export type DexRenderRouteContext = {
	pathname: string
	url: URL
	hostname?: string
	request: Request
}

const DEFAULT_LOADER_TIMEOUT_MS = 15000

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined
	return new Promise<T>((resolve, reject) => {
		timer = setTimeout(() => {
			reject(new Error(`${label} timed out after ${timeoutMs}ms`))
		}, timeoutMs)
		promise.then(
			(val) => {
				if (timer !== undefined) clearTimeout(timer)
				resolve(val)
			},
			(err) => {
				if (timer !== undefined) clearTimeout(timer)
				reject(err)
			}
		)
	})
}

function inspectPathname(pathname: string): { hasTraversal: boolean } {
	if (pathname.includes('\0') || pathname.includes('\\')) {
		return { hasTraversal: true }
	}
	const rawSegs = pathname.split('/').filter(Boolean)
	for (const seg of rawSegs) {
		try {
			const dec = decodeURIComponent(seg)
			if (
				dec === '.' ||
				dec === '..' ||
				dec.includes('\\') ||
				dec.includes('\0') ||
				dec.includes('/')
			) {
				return { hasTraversal: true }
			}
		} catch {
			return { hasTraversal: true }
		}
	}
	return { hasTraversal: false }
}

function createSanitizedIsrRequest(request: Request, targetUrl: URL): Request {
	const sanitizedHeaders = new Headers(request.headers)
	sanitizedHeaders.delete('cookie')
	sanitizedHeaders.delete('authorization')
	sanitizedHeaders.delete('proxy-authorization')
	return new Request(targetUrl.toString(), {
		method: request.method,
		headers: sanitizedHeaders,
	})
}

function resolveLayoutName(sel: unknown): string | undefined {
	if (!sel) return undefined
	if (typeof sel === 'string') return sel
	if (typeof sel === 'function') {
		const val = (sel as () => unknown)()
		if (typeof val === 'string') return val
	}
	return undefined
}

function hasHeadMeta(meta: any): meta is DexHeadMeta {
	if (!meta || typeof meta !== 'object') return false
	return Boolean(
		asNonEmptyString(meta.title) ||
			asNonEmptyString(meta.description) ||
			asNonEmptyString(meta.ogTitle) ||
			asNonEmptyString(meta.ogDescription) ||
			asNonEmptyString(meta.ogImage) ||
			asNonEmptyString(meta.ogVideo) ||
			asNonEmptyString(meta.ogType) ||
			asNonEmptyString(meta.url) ||
			asNonEmptyString(meta.twitterCard)
	)
}

function splitIndexHtml(indexHtml: string): { prefix: string; suffix: string } {
	const openMatch =
		/<div\b(?:[^>"']|"[^"]*"|'[^']*')*\bid=(?:"root"|'root'|root(?=\s|>))(?:[^>"']|"[^"]*"|'[^']*')*>/i.exec(
			indexHtml
		)
	if (!openMatch || openMatch.index === undefined) {
		throw new Error('Could not find <div id="root"> in index.html')
	}

	const afterOpen = openMatch.index + openMatch[0].length
	if (openMatch[0].endsWith('/>')) {
		throw new Error('Could not find closing </div> for <div id="root"> in index.html')
	}

	const tokenRe = /<!--[\s\S]*?-->|<div\b(?:[^>"']|"[^"]*"|'[^']*')*>|<\/div\s*>/gi
	tokenRe.lastIndex = afterOpen
	let depth = 1
	let match: RegExpExecArray | null
	while ((match = tokenRe.exec(indexHtml)) !== null) {
		const token = match[0]
		if (token.startsWith('<!--')) continue
		if (token.toLowerCase().startsWith('</div')) {
			depth -= 1
			if (depth === 0) {
				return {
					prefix: indexHtml.slice(0, afterOpen),
					suffix: indexHtml.slice(match.index),
				}
			}
		} else if (!token.endsWith('/>')) {
			depth += 1
		}
	}

	throw new Error('Could not find <div id="root"> in index.html')
}

function injectLoaderDataScript(suffix: string, loaderData: unknown): string {
	if (loaderData === undefined) return suffix
	const loaderScript = `<script id="__dex-loader-data" type="application/json">${escapeJsonForScript(loaderData)}</script>`
	const bodyCloseRe = /<\/body\s*>/gi
	let lastMatch: RegExpExecArray | null = null
	let match: RegExpExecArray | null
	while ((match = bodyCloseRe.exec(suffix)) !== null) {
		lastMatch = match
	}
	if (lastMatch && lastMatch.index !== undefined) {
		const idx = lastMatch.index
		return `${suffix.slice(0, idx)}\t${loaderScript}\n\t${suffix.slice(idx)}`
	}
	return `${suffix}${loaderScript}`
}

let cachedResume: typeof serverResume | null = null

async function getReactResume(): Promise<typeof serverResume> {
	if (cachedResume) return cachedResume
	if (typeof serverResume === 'function') {
		cachedResume = serverResume
		return cachedResume
	}
	// react-dom@19.2.3 server.bun.js leaves `resume` undefined; server.edge exports the Web Streams `resume()`.
	const edgeMod = (await import('react-dom/server.edge' as string)) as {
		resume?: typeof serverResume
	}
	if (typeof edgeMod.resume === 'function') {
		cachedResume = edgeMod.resume
		return cachedResume
	}
	throw new Error('[dex-server] React DOM `resume()` is unavailable in this react-dom build.')
}

function resolveSafeArtifactFile(canonicalBase: string, candidatePath: string): string | null {
	try {
		const lst = lstatSync(candidatePath)
		if (lst.isSymbolicLink() || !lst.isFile()) {
			return null
		}
		const canonicalFile = realpathSync(candidatePath)
		if (!canonicalFile.startsWith(canonicalBase + path.sep)) {
			return null
		}
		const st = statSync(canonicalFile)
		if (!st.isFile()) {
			return null
		}
		return canonicalFile
	} catch {
		return null
	}
}

function resolvePprArtifacts(
	pprDir: string | undefined,
	pathname: string,
	routePath?: string
): { preludePath: string; postponedPath: string } | null {
	if (!pprDir) return null
	let canonicalBase: string
	try {
		canonicalBase = realpathSync(path.resolve(pprDir))
	} catch {
		return null
	}

	const candidates: string[] = []
	if (!inspectPathname(pathname).hasTraversal) {
		const normPathname = normalizePathname(pathname).replace(/^\/+|\/+$/g, '')
		candidates.push(normPathname)
		if (normPathname === '') {
			candidates.push('index')
		}
	}
	if (routePath && !inspectPathname(routePath).hasTraversal) {
		const normRoute = normalizePathname(routePath).replace(/^\/+|\/+$/g, '')
		if (!candidates.includes(normRoute)) {
			candidates.push(normRoute)
		}
	}

	for (const rel of candidates) {
		const candidateDir = rel ? path.resolve(canonicalBase, rel) : canonicalBase
		if (candidateDir !== canonicalBase && !candidateDir.startsWith(canonicalBase + path.sep)) {
			continue
		}
		let canonicalDir: string
		try {
			const dirLst = lstatSync(candidateDir)
			if (dirLst.isSymbolicLink() || !dirLst.isDirectory()) {
				continue
			}
			canonicalDir = realpathSync(candidateDir)
		} catch {
			continue
		}
		if (canonicalDir !== canonicalBase && !canonicalDir.startsWith(canonicalBase + path.sep)) {
			continue
		}

		const preludePath = resolveSafeArtifactFile(
			canonicalBase,
			path.join(canonicalDir, 'prelude.html')
		)
		const postponedPath = resolveSafeArtifactFile(
			canonicalBase,
			path.join(canonicalDir, 'postponed.json')
		)
		if (preludePath && postponedPath) {
			return { preludePath, postponedPath }
		}
	}
	return null
}

function createSplicedHtmlStream(
	prefix: string,
	reactStream: ReadableStream<Uint8Array>,
	suffix: string,
	getTrailingLoaderData?: () => Promise<unknown> | unknown
): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder()
	let reader: ReadableStreamDefaultReader<Uint8Array> | null = null

	return new ReadableStream<Uint8Array>({
		start(controller) {
			if (prefix) {
				controller.enqueue(encoder.encode(prefix))
			}
			reader = reactStream.getReader()
		},
		async pull(controller) {
			if (!reader) {
				controller.close()
				return
			}
			let shouldRelease = false
			try {
				while (true) {
					const { done, value } = await reader.read()
					if (done) {
						shouldRelease = true
						let finalSuffix = suffix
						if (getTrailingLoaderData) {
							try {
								const trailingData = await getTrailingLoaderData()
								if (trailingData !== undefined) {
									finalSuffix = injectLoaderDataScript(finalSuffix, trailingData)
								}
							} catch (err) {
								console.error('[dex-server] trailing loader data error:', err)
							}
						}
						if (finalSuffix) {
							controller.enqueue(encoder.encode(finalSuffix))
						}
						controller.close()
						return
					}
					if (value && value.byteLength > 0) {
						controller.enqueue(value)
						return
					}
				}
			} catch (err) {
				shouldRelease = true
				console.error('[dex-server] stream read error:', err)
				if (suffix) {
					try {
						controller.enqueue(encoder.encode(suffix))
					} catch {
						// controller may already be closed
					}
				}
				try {
					controller.close()
				} catch {
					// controller may already be closed
				}
			} finally {
				if (shouldRelease && reader) {
					try {
						reader.releaseLock()
					} catch {
						// ignore lock release error
					}
					reader = null
				}
			}
		},
		async cancel(reason) {
			if (reader) {
				try {
					await reader.cancel(reason)
				} catch {
					// ignore cancel error
				} finally {
					try {
						reader.releaseLock()
					} catch {
						// ignore lock release error
					}
					reader = null
				}
			}
		},
	})
}

/**
 * Create a server-side renderer supporting SSR, ISR, PPR, and `/__dex/data` loading.
 */
export function createDexRenderer(opts: DexRendererOptions) {
	const isrCache = opts.isrCache ?? new IsrCache()
	const defaultRevalidate = opts.defaultRevalidate ?? 60
	const loaderTimeoutMs =
		typeof opts.loaderTimeoutMs === 'number' &&
		Number.isFinite(opts.loaderTimeoutMs) &&
		opts.loaderTimeoutMs > 0
			? Math.floor(opts.loaderTimeoutMs)
			: DEFAULT_LOADER_TIMEOUT_MS
	const isrQueryAllowlist =
		opts.isrCacheQueryParams && opts.isrCacheQueryParams.length > 0
			? new Set(opts.isrCacheQueryParams)
			: null
	const EffectiveLoaderDataContext: React.Context<any> | undefined =
		opts.LoaderDataContext ?? DefaultLoaderDataContext

	let cachedProdIndexHtml: string | null = null
	const cachedProdShells = new Map<string, { prefix: string; suffix: string }>()

	const renderRoute = async (ctx: DexRenderRouteContext): Promise<Response | null> => {
		const { pathname, url, request } = ctx
		const match = findMatchingRoute(opts.routes, pathname)
		if (!match) return null

		const importer = match.route.importPage ?? (match.route as any).component
		if (typeof importer !== 'function') return null

		const pageMod: any = await importer()
		const strategy: string =
			(pageMod?.metadata as any)?.renderStrategy ?? opts.defaultStrategy ?? 'spa'

		if (strategy === 'spa' || strategy === 'ssg') {
			return null
		}
		if (strategy !== 'ssr' && strategy !== 'isr' && strategy !== 'ppr') {
			throw new Error(
				`[dex-server] Unknown renderStrategy "${String(strategy)}" for route "${pathname}" (file: "${match.route.file ?? 'unknown'}"). Expected one of: spa, ssg, ssr, isr, ppr.`
			)
		}

		const PageComponent = typeof pageMod === 'function' ? pageMod : pageMod?.default
		if (!PageComponent) {
			throw new Error(
				`[dex-server] Missing default component export for route "${pathname}" (file: "${match.route.file ?? 'unknown'}").`
			)
		}

		const layoutName = resolveLayoutName(pageMod?.layout)
		let PageLayout: React.ComponentType<{ children: React.ReactNode }> | undefined
		if (layoutName && opts.layouts && opts.layouts[layoutName]) {
			const layoutMod = await opts.layouts[layoutName]!()
			PageLayout = layoutMod?.default ?? layoutMod
		}

		const buildElement = (loaderData: unknown, routerPath = pathname + url.search): React.ReactElement => {
			let element: React.ReactElement = React.createElement(PageComponent)
			if (PageLayout) {
				element = React.createElement(PageLayout, null, element)
			}
			element = React.createElement(React.Suspense, { fallback: null }, element)
			if (opts.GlobalLayout) {
				element = React.createElement(opts.GlobalLayout, null, element)
			}
			if (EffectiveLoaderDataContext) {
				element = React.createElement(
					EffectiveLoaderDataContext.Provider,
					{ value: loaderData },
					element
				)
			}
			if (RouterContext) {
				const staticState = createStaticRouterState(routerPath, match.params)
				element = React.createElement(RouterContext.Provider, { value: staticState }, element)
			}
			return element
		}

		const prepareShell = async (loaderData: unknown) => {
			const isProd = (Bun.env.NODE_ENV ?? process.env.NODE_ENV) === 'production'
			const hasMeta = hasHeadMeta(pageMod?.metadata)
			if (isProd) {
				let metaKey = ''
				if (hasMeta) {
					try {
						metaKey = JSON.stringify(pageMod.metadata) ?? ''
					} catch {
						metaKey = ''
					}
				}
				const cached = metaKey !== '' || !hasMeta ? cachedProdShells.get(metaKey) : undefined
				if (cached) {
					return {
						prefix: cached.prefix,
						suffix: injectLoaderDataScript(cached.suffix, loaderData),
					}
				}
				if (cachedProdIndexHtml === null) {
					cachedProdIndexHtml = await Bun.file(opts.indexHtmlPath).text()
				}
				let html = cachedProdIndexHtml
				if (hasMeta) {
					html = injectHeadMeta(html, pageMod.metadata)
				}
				if (opts.fonts && Object.keys(opts.fonts).length > 0) {
					html = injectGoogleFonts(html, opts.fonts)
				}
				const parsed = splitIndexHtml(html)
				if ((!hasMeta || metaKey !== '') && cachedProdShells.size < 200) {
					cachedProdShells.set(metaKey, parsed)
				}
				return {
					prefix: parsed.prefix,
					suffix: injectLoaderDataScript(parsed.suffix, loaderData),
				}
			}

			let html = await Bun.file(opts.indexHtmlPath).text()
			if (hasMeta) {
				html = injectHeadMeta(html, pageMod.metadata)
			}
			if (opts.fonts && Object.keys(opts.fonts).length > 0) {
				html = injectGoogleFonts(html, opts.fonts)
			}
			const { prefix, suffix: rawSuffix } = splitIndexHtml(html)
			const suffix = injectLoaderDataScript(rawSuffix, loaderData)
			return { prefix, suffix }
		}

		const runLoader = async (override?: { request: Request; url: URL }): Promise<unknown> => {
			if (typeof pageMod.loader !== 'function') return undefined
			const targetRequest = override?.request ?? request
			const targetUrl = override?.url ?? url
			const cookies =
				strategy === 'isr'
					? new Bun.CookieMap('')
					: new Bun.CookieMap(targetRequest.headers.get('cookie') ?? '')
			return await withTimeout(
				Promise.resolve(
					pageMod.loader({
						params: match.params,
						query: targetUrl.searchParams,
						request: targetRequest,
						url: targetUrl,
						cookies,
					})
				),
				loaderTimeoutMs,
				`[dex-server] loader for "${pathname}"`
			)
		}

		if (strategy === 'isr') {
			const rawRevalidate =
				(pageMod?.metadata as any)?.revalidate ??
				(pageMod as any)?.revalidate ??
				defaultRevalidate
			const revalidateSec =
				typeof rawRevalidate === 'number' && Number.isFinite(rawRevalidate)
					? Math.max(0, rawRevalidate)
					: Math.max(0, defaultRevalidate)

			const normPath = normalizePathname(pathname)
			let cacheSearch = ''
			if (isrQueryAllowlist) {
				const allowedPairs: Array<[string, string]> = []
				for (const [k, v] of url.searchParams.entries()) {
					if (isrQueryAllowlist.has(k)) {
						allowedPairs.push([k, v])
					}
				}
				allowedPairs.sort((a, b) =>
					a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0
				)
				if (allowedPairs.length > 0) {
					const filtered = new URLSearchParams()
					for (const [k, v] of allowedPairs) {
						filtered.append(k, v)
					}
					cacheSearch = `?${filtered.toString()}`
				}
			}

			const isrUrl = new URL(`${url.origin}${normPath}${cacheSearch}`)
			const sanitizedIsrRequest = createSanitizedIsrRequest(request, isrUrl)
			const effectiveHostname = (ctx.hostname || url.hostname || 'localhost').toLowerCase()
			const cacheKey = `${effectiveHostname}${normPath}${cacheSearch}`
			const cacheControl = `public, s-maxage=${revalidateSec}, stale-while-revalidate`

			const renderFullIsrHtml = async (): Promise<{ html: string; revalidateSec: number }> => {
				const loaderData = await runLoader({ request: sanitizedIsrRequest, url: isrUrl })
				const element = buildElement(loaderData, `${normPath}${cacheSearch}`)
				const { prefix, suffix } = await prepareShell(loaderData)
				let renderErrored = false
				let renderError: unknown = null
				const reactStream = await renderToReadableStream(element, {
					onError(err) {
						renderErrored = true
						renderError = err
						console.error('[dex-isr] render error:', err)
					},
				})
				await reactStream.allReady
				if (renderErrored) {
					throw renderError !== undefined && renderError !== null
						? renderError
						: new Error('[dex-isr] Render failed')
				}
				const bodyHtml = await new Response(reactStream).text()
				return {
					html: `${prefix}${bodyHtml}${suffix}`,
					revalidateSec,
				}
			}

			const cached = isrCache.get(cacheKey)
			if (cached) {
				if (cached.status === 'STALE') {
					void isrCache.revalidateInBackground(cacheKey, renderFullIsrHtml)
				}
				return new Response(cached.html, {
					headers: {
						'content-type': 'text/html; charset=utf-8',
						'cache-control': cacheControl,
						'x-dex-render': 'isr',
						'x-dex-cache': cached.status,
					},
				})
			}

			const rendered = await isrCache.getOrRender(cacheKey, renderFullIsrHtml)
			return new Response(rendered.html, {
				headers: {
					'content-type': 'text/html; charset=utf-8',
					'cache-control': cacheControl,
					'x-dex-render': 'isr',
					'x-dex-cache': 'MISS',
				},
			})
		}

		if (strategy === 'ppr') {
			// Do not block the static shell on `await runLoader()` before starting the stream.
			let loaderFailed = false
			let hasResolvedLoaderData = false
			let resolvedLoaderData: unknown = undefined

			const loaderPromise = typeof pageMod.loader === 'function' ? runLoader() : undefined
			const trackedLoaderPromise = loaderPromise?.then(
				(data) => {
					hasResolvedLoaderData = true
					resolvedLoaderData = data
					return data
				},
				(err) => {
					loaderFailed = true
					console.error('[dex-ppr] loader error:', err)
					return undefined
				}
			)

			const element = buildElement(loaderPromise)
			const trailingDataHook = async (): Promise<unknown> => {
				if (trackedLoaderPromise && !hasResolvedLoaderData && !loaderFailed) {
					await trackedLoaderPromise
				}
				return hasResolvedLoaderData ? resolvedLoaderData : undefined
			}

			const pprArtifacts = resolvePprArtifacts(opts.pprDir, pathname, match.route.path)
			if (pprArtifacts) {
				const [preludeHtml, postponedRaw] = await Promise.all([
					Bun.file(pprArtifacts.preludePath).text(),
					Bun.file(pprArtifacts.postponedPath).text(),
				])
				const postponed = JSON.parse(postponedRaw)
				const isFullHtml = /^\s*(?:<!doctype\b|<html\b)/i.test(preludeHtml)

				let preStream: string
				let postStream: string
				if (isFullHtml) {
					const bodyCloseIdx = preludeHtml.lastIndexOf('</body>')
					if (bodyCloseIdx !== -1) {
						preStream = preludeHtml.slice(0, bodyCloseIdx)
						postStream = preludeHtml.slice(bodyCloseIdx)
					} else {
						preStream = preludeHtml
						postStream = ''
					}
				} else {
					const shell = await prepareShell(undefined)
					preStream = `${shell.prefix}${preludeHtml}`
					postStream = shell.suffix
				}

				if (postponed == null) {
					const trailingData = await trailingDataHook()
					if (trailingData !== undefined) {
						postStream = injectLoaderDataScript(postStream, trailingData)
					}
					return new Response(`${preStream}${postStream}`, {
						headers: {
							'content-type': 'text/html; charset=utf-8',
							'cache-control': 'no-store',
							'x-dex-render': 'ppr',
						},
					})
				}

				const resumeFn = await getReactResume()
				const resumedStream = await resumeFn(element, postponed, {
					onError(err) {
						console.error('[dex-ppr] resume error:', err)
					},
				})
				const stream = createSplicedHtmlStream(preStream, resumedStream, postStream, trailingDataHook)
				return new Response(stream, {
					headers: {
						'content-type': 'text/html; charset=utf-8',
						'cache-control': 'no-store',
						'x-dex-render': 'ppr',
						'x-dex-ppr': 'resume',
					},
				})
			}

			const { prefix, suffix } = await prepareShell(undefined)
			const reactStream = await renderToReadableStream(element, {
				onError(err) {
					console.error('[dex-ppr] render error:', err)
				},
			})
			const stream = createSplicedHtmlStream(prefix, reactStream, suffix, trailingDataHook)
			return new Response(stream, {
				headers: {
					'content-type': 'text/html; charset=utf-8',
					'cache-control': 'no-store',
					'x-dex-render': 'ppr',
				},
			})
		}

		// SSR: await loader, render HTML stream using React 19 renderToReadableStream
		const loaderData = await runLoader()
		const element = buildElement(loaderData)
		const { prefix, suffix } = await prepareShell(loaderData)
		let shellErrored = false
		let shellError: unknown = null
		const reactStream = await renderToReadableStream(element, {
			onError(err) {
				if (!shellErrored) {
					shellErrored = true
					shellError = err
				}
				console.error('[dex-ssr] render error:', err)
			},
		})
		if (shellErrored) {
			await reactStream.cancel().catch(() => {})
			throw shellError !== undefined && shellError !== null
				? shellError
				: new Error('[dex-ssr] Render failed')
		}

		const stream = createSplicedHtmlStream(prefix, reactStream, suffix)
		return new Response(stream, {
			headers: {
				'content-type': 'text/html; charset=utf-8',
				'cache-control': 'no-store',
				'x-dex-render': 'ssr',
			},
		})
	}

	const loadRouteData = async (ctx: DexRenderRouteContext): Promise<Response> => {
		const rawTarget = ctx.url.searchParams.get('path') ?? ctx.pathname
		if (!rawTarget.startsWith('/') || rawTarget.startsWith('//') || rawTarget.startsWith('/\\')) {
			return Response.json(
				{ error: 'Bad Path' },
				{ status: 400, headers: { 'cache-control': 'no-store' } }
			)
		}
		const rawTargetPath = rawTarget.split(/[?#]/, 1)[0] ?? ''
		if (inspectPathname(rawTargetPath).hasTraversal) {
			return Response.json(
				{ error: 'Bad Path' },
				{ status: 400, headers: { 'cache-control': 'no-store' } }
			)
		}
		let targetUrl: URL
		try {
			targetUrl = new URL(rawTarget, ctx.url.origin)
		} catch {
			return Response.json(
				{ error: 'Bad Path' },
				{ status: 400, headers: { 'cache-control': 'no-store' } }
			)
		}
		if (targetUrl.origin !== ctx.url.origin || inspectPathname(targetUrl.pathname).hasTraversal) {
			return Response.json(
				{ error: 'Bad Path' },
				{ status: 400, headers: { 'cache-control': 'no-store' } }
			)
		}
		const match = findMatchingRoute(opts.routes, targetUrl.pathname)
		if (!match) {
			return Response.json(
				{ hasLoader: false },
				{ status: 404, headers: { 'cache-control': 'no-store' } }
			)
		}

		const importer = match.route.importPage ?? (match.route as any).component
		if (typeof importer !== 'function') {
			return Response.json(
				{ hasLoader: false },
				{ status: 404, headers: { 'cache-control': 'no-store' } }
			)
		}

		try {
			const pageMod: any = await importer()
			if (typeof pageMod?.loader !== 'function') {
				return Response.json(
					{ hasLoader: false },
					{ headers: { 'cache-control': 'no-store' } }
				)
			}

			const cookies = new Bun.CookieMap(ctx.request.headers.get('cookie') ?? '')
			const data = await withTimeout(
				Promise.resolve(
					pageMod.loader({
						params: match.params,
						query: targetUrl.searchParams,
						request: ctx.request,
						url: targetUrl,
						cookies,
					})
				),
				loaderTimeoutMs,
				`[dex-server] loader for "${targetUrl.pathname}"`
			)

			return Response.json(
				{ hasLoader: true, data },
				{ headers: { 'cache-control': 'no-store' } }
			)
		} catch (err) {
			console.error('[dex-server] loadRouteData error:', err)
			return Response.json(
				{ error: 'Internal Server Error' },
				{ status: 500, headers: { 'cache-control': 'no-store' } }
			)
		}
	}

	return {
		renderRoute,
		loadRouteData,
		isrCache,
	}
}
