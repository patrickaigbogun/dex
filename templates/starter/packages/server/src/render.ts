import React from 'react'
import { renderToReadableStream } from 'react-dom/server'
import * as routerClient from '@dex/router/client'
import {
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
	let out = html
	const title = meta.title || meta.ogTitle
	if (title) {
		const escapedTitle = escapeHtmlText(title)
		if (/<title>[\s\S]*?<\/title>/i.test(out)) {
			out = out.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${escapedTitle}</title>`)
		} else {
			out = out.replace(/<\/head>/i, () => `<title>${escapedTitle}</title>\n\t</head>`)
		}
	}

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

	if (tags.length > 0) {
		out = out.replace(/<\/head>/i, () => `\t\t${tags.join('\n\t\t')}\n\t</head>`)
	}
	return out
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
 * tracking and single-flight background revalidation deduplication.
 */
export class IsrCache {
	private entries = new Map<string, IsrCacheEntry>()
	private inFlight = new Map<string, Promise<void>>()
	private versions = new Map<string, number>()
	private globalVersion = 0

	get(key: string): { html: string; status: 'HIT' | 'STALE' } | null {
		const entry = this.entries.get(key)
		if (!entry) return null
		const status = Date.now() >= entry.expiresAt ? 'STALE' : 'HIT'
		return { html: entry.html, status }
	}

	set(key: string, html: string, revalidateSec: number): void {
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
		try {
			const val = (sel as () => unknown)()
			if (typeof val === 'string') return val
		} catch {
			return undefined
		}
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

function createSplicedHtmlStream(
	prefix: string,
	reactStream: ReadableStream<Uint8Array>,
	suffix: string
): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder()
	let reader: ReadableStreamDefaultReader<Uint8Array> | null = null

	return new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(encoder.encode(prefix))
			reader = reactStream.getReader()
		},
		async pull(controller) {
			if (!reader) {
				controller.close()
				return
			}
			const { done, value } = await reader.read()
			if (done) {
				if (suffix) {
					controller.enqueue(encoder.encode(suffix))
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
 * Create a server-side renderer supporting SSR, ISR, and PPR routes.
 */
export function createDexRenderer(opts: DexRendererOptions) {
	const isrCache = opts.isrCache ?? new IsrCache()
	const defaultRevalidate = opts.defaultRevalidate ?? 60
	const EffectiveLoaderDataContext: React.Context<any> | undefined =
		opts.LoaderDataContext ?? (routerClient as any).LoaderDataContext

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
			return null
		}

		const PageComponent = pageMod?.default ?? pageMod
		if (!PageComponent) return null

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
			let suffix = rawSuffix
			if (loaderData !== undefined) {
				const loaderScript = `<script id="__dex-loader-data" type="application/json">${escapeJsonForScript(loaderData)}</script>`
				if (/<\/body>/i.test(suffix)) {
					suffix = suffix.replace(/<\/body>/i, () => `\t${loaderScript}\n\t</body>`)
				} else {
					suffix = `${suffix}${loaderScript}`
				}
			}
			return { prefix, suffix }
		}

		const runLoader = async (): Promise<unknown> => {
			if (typeof pageMod.loader !== 'function') return undefined
			return await pageMod.loader({
				params: match.params,
				query: url.searchParams,
				request,
				url,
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
			const cacheKey = normalizePathname(pathname)
			const cacheControl = `public, s-maxage=${revalidateSec}, stale-while-revalidate`

			const renderFullIsrHtml = async (): Promise<{ html: string; revalidateSec: number }> => {
				const loaderData = await runLoader()
				const element = buildElement(loaderData)
				const { prefix, suffix } = await prepareShell(loaderData)
				const reactStream = await renderToReadableStream(element, {
					onError(err) {
						console.error('[dex-isr] render error:', err)
					},
				})
				await reactStream.allReady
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

		// SSR or PPR: stream HTML using React 19 renderToReadableStream
		const loaderData = await runLoader()
		const element = buildElement(loaderData)
		const { prefix, suffix } = await prepareShell(loaderData)
		const reactStream = await renderToReadableStream(element, {
			onError(err) {
				console.error(`[dex-${strategy}] render error:`, err)
			},
		})

		const stream = createSplicedHtmlStream(prefix, reactStream, suffix)
		return new Response(stream, {
			headers: {
				'content-type': 'text/html; charset=utf-8',
				'cache-control': 'no-store',
				'x-dex-render': strategy,
			},
		})
	}

	return {
		renderRoute,
		isrCache,
	}
}
