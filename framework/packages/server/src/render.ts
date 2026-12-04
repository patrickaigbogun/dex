import { existsSync } from 'node:fs'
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

function isSafeMetaUrl(val: string): boolean {
	const cleaned = val.replace(/[\u0000-\u0020\u007f]+/g, '').toLowerCase()
	const m = /^([a-z0-9+.-]+):/.exec(cleaned)
	if (m) {
		return m[1] !== 'javascript' && m[1] !== 'data' && m[1] !== 'vbscript'
	}
	return true
}

/**
 * Inject head title, description, Open Graph, and Twitter metadata into HTML before </head>.
 */
export function injectHeadMeta(html: string, meta: DexHeadMeta): string {
	const title = meta.title || meta.ogTitle
	const tags: string[] = []
	const desc = meta.description || meta.ogDescription
	if (desc) {
		tags.push(`<meta name="description" content="${escapeHtmlAttr(desc)}" />`)
		tags.push(`<meta property="og:description" content="${escapeHtmlAttr(desc)}" />`)
		tags.push(`<meta name="twitter:description" content="${escapeHtmlAttr(desc)}" />`)
	}
	const ogTitle = meta.ogTitle || meta.title
	if (ogTitle) {
		tags.push(`<meta property="og:title" content="${escapeHtmlAttr(ogTitle)}" />`)
		tags.push(`<meta name="twitter:title" content="${escapeHtmlAttr(ogTitle)}" />`)
	}
	if (meta.ogType) {
		tags.push(`<meta property="og:type" content="${escapeHtmlAttr(meta.ogType)}" />`)
	}
	if (meta.url && isSafeMetaUrl(meta.url)) {
		tags.push(`<meta property="og:url" content="${escapeHtmlAttr(meta.url)}" />`)
	}
	const safeOgImage = meta.ogImage && isSafeMetaUrl(meta.ogImage) ? meta.ogImage : null
	if (safeOgImage) {
		tags.push(`<meta property="og:image" content="${escapeHtmlAttr(safeOgImage)}" />`)
		tags.push(`<meta name="twitter:image" content="${escapeHtmlAttr(safeOgImage)}" />`)
	}
	if (meta.ogVideo && isSafeMetaUrl(meta.ogVideo)) {
		tags.push(`<meta property="og:video" content="${escapeHtmlAttr(meta.ogVideo)}" />`)
		tags.push(`<meta property="og:video:secure_url" content="${escapeHtmlAttr(meta.ogVideo)}" />`)
		tags.push(`<meta property="og:video:type" content="video/mp4" />`)
	}
	const twitterCard = meta.twitterCard || (safeOgImage ? 'summary_large_image' : 'summary')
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

/**
 * Serialize data to JSON safely for embedding inside an HTML `<script>` element.
 */
export function escapeJsonForScript(data: unknown): string {
	const json = JSON.stringify(data) ?? 'null'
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
}

/**
 * In-memory Incremental Static Regeneration (ISR) cache with stale-while-revalidate
 * tracking, single-flight background revalidation deduplication, and LRU eviction.
 */
export class IsrCache {
	private entries = new Map<string, IsrCacheEntry>()
	private inFlight = new Map<string, Promise<void>>()
	private versions = new Map<string, number>()
	private globalVersion = 0
	private readonly maxEntries: number

	constructor(opts?: { maxEntries?: number }) {
		const raw = opts?.maxEntries ?? 500
		this.maxEntries = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 500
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
		if (this.entries.has(key)) {
			this.entries.delete(key)
		} else if (this.entries.size >= this.maxEntries) {
			const oldestKey = this.entries.keys().next().value
			if (oldestKey !== undefined) {
				this.entries.delete(oldestKey)
				this.versions.delete(oldestKey)
			}
		}
		const ttlMs = Math.max(0, revalidateSec) * 1000
		this.entries.set(key, {
			html,
			expiresAt: Date.now() + ttlMs,
			revalidateSec,
		})
	}

	revalidatePath(pathname: string): void {
		const normalized = normalizePathname(pathname)
		const keys = normalized === pathname ? [pathname] : [pathname, normalized]
		for (const key of keys) {
			this.entries.delete(key)
			this.inFlight.delete(key)
			this.versions.set(key, (this.versions.get(key) ?? 0) + 1)
		}
		if (!pathname.includes('?')) {
			const queryPrefix = `${normalized}?`
			const matchedQueryKeys = new Set<string>()
			for (const key of this.entries.keys()) {
				if (key.startsWith(queryPrefix)) matchedQueryKeys.add(key)
			}
			for (const key of this.inFlight.keys()) {
				if (key.startsWith(queryPrefix)) matchedQueryKeys.add(key)
			}
			for (const key of matchedQueryKeys) {
				this.entries.delete(key)
				this.inFlight.delete(key)
				this.versions.set(key, (this.versions.get(key) ?? 0) + 1)
			}
		}
	}

	clear(): void {
		this.entries.clear()
		this.inFlight.clear()
		this.versions.clear()
		this.globalVersion++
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
	LoaderDataContext?: React.Context<any>
}

export type DexRenderRouteContext = {
	pathname: string
	url: URL
	request: Request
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
		meta.title ||
			meta.description ||
			meta.ogTitle ||
			meta.ogDescription ||
			meta.ogImage ||
			meta.ogVideo ||
			meta.ogType ||
			meta.url ||
			meta.twitterCard
	)
}

function splitIndexHtml(indexHtml: string): { prefix: string; suffix: string } {
	const emptyRootMatch = /<div\b[^>]*\bid=["']root["'][^>]*>\s*<\/div>/i.exec(indexHtml)
	if (emptyRootMatch && emptyRootMatch.index !== undefined) {
		const full = emptyRootMatch[0]
		const closeIdx = full.lastIndexOf('</div>')
		return {
			prefix: indexHtml.slice(0, emptyRootMatch.index) + full.slice(0, closeIdx),
			suffix: '</div>' + indexHtml.slice(emptyRootMatch.index + full.length),
		}
	}

	const openMatch = /<div\b[^>]*\bid=["']root["'][^>]*>/i.exec(indexHtml)
	if (openMatch && openMatch.index !== undefined) {
		const afterOpen = openMatch.index + openMatch[0].length
		const closeIdx = indexHtml.indexOf('</div>', afterOpen)
		if (closeIdx !== -1) {
			return {
				prefix: indexHtml.slice(0, afterOpen),
				suffix: indexHtml.slice(closeIdx),
			}
		}
	}

	throw new Error('Could not find <div id="root"> in index.html')
}

function injectLoaderDataScript(suffix: string, loaderData: unknown): string {
	if (loaderData === undefined) return suffix
	const loaderScript = `<script id="__dex-loader-data" type="application/json">${escapeJsonForScript(loaderData)}</script>`
	if (/<\/body>/i.test(suffix)) {
		return suffix.replace(/<\/body>/i, () => `\t${loaderScript}\n\t</body>`)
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

function resolvePprArtifacts(
	pprDir: string | undefined,
	pathname: string,
	routePath?: string
): { preludePath: string; postponedPath: string } | null {
	if (!pprDir) return null
	const resolvedBase = path.resolve(pprDir)

	const candidates: string[] = []
	const normPathname = normalizePathname(pathname).replace(/^\/+|\/+$/g, '')
	candidates.push(normPathname)
	if (normPathname === '') {
		candidates.push('index')
	}
	if (routePath) {
		const normRoute = normalizePathname(routePath).replace(/^\/+|\/+$/g, '')
		if (!candidates.includes(normRoute)) {
			candidates.push(normRoute)
		}
	}

	for (const rel of candidates) {
		const candidateDir = rel ? path.resolve(resolvedBase, rel) : resolvedBase
		if (candidateDir !== resolvedBase && !candidateDir.startsWith(resolvedBase + path.sep)) {
			continue
		}
		const preludePath = path.join(candidateDir, 'prelude.html')
		const postponedPath = path.join(candidateDir, 'postponed.json')
		if (existsSync(preludePath) && existsSync(postponedPath)) {
			return { preludePath, postponedPath }
		}
	}
	return null
}

function createSplicedHtmlStream(
	prefix: string,
	reactStream: ReadableStream<Uint8Array>,
	suffix: string,
	getTrailingLoaderData?: () => unknown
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
			const { done, value } = await reader.read()
			if (done) {
				let finalSuffix = suffix
				if (getTrailingLoaderData) {
					const trailingData = getTrailingLoaderData()
					if (trailingData !== undefined) {
						finalSuffix = injectLoaderDataScript(finalSuffix, trailingData)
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
			}
		},
		async cancel(reason) {
			if (reader) {
				await reader.cancel(reason)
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
	const EffectiveLoaderDataContext: React.Context<any> | undefined =
		opts.LoaderDataContext ?? DefaultLoaderDataContext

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

		const buildElement = (loaderData: unknown): React.ReactElement => {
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
				const staticState = createStaticRouterState(pathname + url.search, match.params)
				element = React.createElement(RouterContext.Provider, { value: staticState }, element)
			}
			return element
		}

		const prepareShell = async (loaderData: unknown) => {
			let html = await Bun.file(opts.indexHtmlPath).text()
			if (hasHeadMeta(pageMod?.metadata)) {
				html = injectHeadMeta(html, pageMod.metadata)
			}
			if (opts.fonts && Object.keys(opts.fonts).length > 0) {
				html = injectGoogleFonts(html, opts.fonts)
			}
			const { prefix, suffix: rawSuffix } = splitIndexHtml(html)
			const suffix = injectLoaderDataScript(rawSuffix, loaderData)
			return { prefix, suffix }
		}

		const runLoader = async (): Promise<unknown> => {
			if (typeof pageMod.loader !== 'function') return undefined
			const cookies =
				strategy === 'isr'
					? new Bun.CookieMap('')
					: new Bun.CookieMap(request.headers.get('cookie') ?? '')
			return await pageMod.loader({
				params: match.params,
				query: url.searchParams,
				request,
				url,
				cookies,
			})
		}

		if (strategy === 'isr') {
			const rawRevalidate =
				(pageMod?.metadata as any)?.revalidate ??
				(pageMod as any)?.revalidate ??
				defaultRevalidate
			const revalidateSec =
				typeof rawRevalidate === 'number' && Number.isFinite(rawRevalidate)
					? rawRevalidate
					: defaultRevalidate
			const cacheKey = `${normalizePathname(pathname)}${url.search}`
			const cacheControl = `public, s-maxage=${revalidateSec}, stale-while-revalidate`

			const renderFullIsrHtml = async (): Promise<{ html: string; revalidateSec: number }> => {
				const loaderData = await runLoader()
				const element = buildElement(loaderData)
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

			const rendered = await renderFullIsrHtml()
			isrCache.set(cacheKey, rendered.html, rendered.revalidateSec)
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
			let loaderError: unknown = null
			let hasResolvedLoaderData = false
			let resolvedLoaderData: unknown = undefined

			const loaderPromise = typeof pageMod.loader === 'function' ? runLoader() : undefined
			if (loaderPromise) {
				loaderPromise.then(
					(data) => {
						hasResolvedLoaderData = true
						resolvedLoaderData = data
					},
					(err) => {
						loaderFailed = true
						loaderError = err
						console.error('[dex-ppr] loader error:', err)
					}
				)
			}

			const element = buildElement(loaderPromise)
			let reactSawError = false
			const trailingDataHook = () => {
				if (!reactSawError && loaderFailed) {
					throw loaderError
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
						reactSawError = true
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
					reactSawError = true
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
		const reactStream = await renderToReadableStream(element, {
			onError(err) {
				console.error('[dex-ssr] render error:', err)
			},
		})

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
		let targetUrl: URL
		try {
			targetUrl = new URL(rawTarget, ctx.url.origin)
		} catch {
			return Response.json(
				{ error: 'Bad Path' },
				{ status: 400, headers: { 'cache-control': 'no-store' } }
			)
		}
		if (targetUrl.origin !== ctx.url.origin) {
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

		const pageMod: any = await importer()
		if (typeof pageMod?.loader !== 'function') {
			return Response.json(
				{ hasLoader: false },
				{ headers: { 'cache-control': 'no-store' } }
			)
		}

		const cookies = new Bun.CookieMap(ctx.request.headers.get('cookie') ?? '')
		const data = await pageMod.loader({
			params: match.params,
			query: targetUrl.searchParams,
			request: ctx.request,
			url: targetUrl,
			cookies,
		})

		return Response.json(
			{ hasLoader: true, data },
			{ headers: { 'cache-control': 'no-store' } }
		)
	}

	return {
		renderRoute,
		loadRouteData,
		isrCache,
	}
}
