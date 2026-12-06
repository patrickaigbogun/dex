import React, {
	Suspense,
	createContext,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
	useTransition,
	startTransition as reactStartTransition,
} from 'react'

import type {
	LayoutModule,
	LayoutSelector,
	Metadata,
	NavigateOptions,
	PageModule,
	Params,
	PrefetchStrategy,
	Route,
	RouteContext,
	RouteSegment,
} from '../types'

// Module-level caches for instant route and layout resolution
const pageModuleCache = new WeakMap<() => Promise<PageModule>, PageModule | Promise<PageModule>>()
const layoutModuleCache = new WeakMap<() => Promise<LayoutModule>, LayoutModule | Promise<LayoutModule>>()
type LazyRouteCacheEntry = {
	layouts: Record<string, () => Promise<LayoutModule>> | undefined
	Component: React.LazyExoticComponent<React.ComponentType<any>>
}
const lazyRouteViewCache = new WeakMap<Route, LazyRouteCacheEntry>()

function getLazyRouteView(
	route: Route,
	layoutsMap?: Record<string, () => Promise<LayoutModule>>
): React.LazyExoticComponent<React.ComponentType<any>> {
	const cached = lazyRouteViewCache.get(route)
	if (cached && cached.layouts === layoutsMap) {
		return cached.Component
	}

	const Component = React.lazy(async () => {
		const pageMod = await loadPageModule(route)
		const layoutName = resolveLayoutName(pageMod.layout)

		let Layout: React.ComponentType<{ children: React.ReactNode }> | undefined
		if (layoutName && layoutsMap) {
			const layoutMod = await loadLayoutModule(layoutName, layoutsMap)
			if (layoutMod) {
				Layout = getDefaultExport(layoutMod)
			} else {
				console.warn(`[dex-router] unknown layout: ${layoutName}`)
			}
		}

		const Page = pageMod.default
		if (!Page) {
			throw new Error(`Route module missing default export: ${route.file}`)
		}

		function ResolvedRouteView() {
			useHead(pageMod.metadata)

			if (!Layout) {
				return <Page />
			}

			const pageContent = (
				<OutletChildContext.Provider value={null}>
					<Page />
				</OutletChildContext.Provider>
			)
			return (
				<OutletChildContext.Provider value={pageContent}>
					<Layout>{pageContent}</Layout>
				</OutletChildContext.Provider>
			)
		}

		return { default: ResolvedRouteView }
	})

	lazyRouteViewCache.set(route, { layouts: layoutsMap, Component })
	return Component
}

export type RouterState = RouteContext & {
	navigate: (to: string, options?: NavigateOptions) => void
	prefetch: (to: string) => Promise<void>
	resolveHref: (to: string) => string
}

const DEFAULT_SUBDOMAINS: Record<string, string> = {}

function isLocalOrIpHost(hostname: string): boolean {
	return (
		hostname === 'localhost' ||
		/^(\d+\.){3}\d+$/.test(hostname) ||
		hostname.includes(':')
	)
}

function getWindowBaseUrl(): string {
	if (typeof window === 'undefined' || !window.location) return 'http://localhost/'
	if (window.location.href) return window.location.href
	const origin = window.location.origin || 'http://localhost'
	const pathname = window.location.pathname || '/'
	const search = window.location.search || ''
	const hash = window.location.hash || ''
	return `${origin}${pathname}${search}${hash}`
}

export function resolveSubdomainMount(subdomains: Record<string, string> = DEFAULT_SUBDOMAINS): string | null {
	if (typeof window === 'undefined') return null
	const hostname = window.location.hostname.toLowerCase()
	if (isLocalOrIpHost(hostname)) return null
	const parts = hostname.split('.')
	if (parts.length < 3) return null
	const sub = parts[0]
	if (!sub) return null
	const mount = subdomains[sub]
	return mount ? normalizePathname(mount) : null
}

export function toInternalPathname(browserPathname: string, mountPrefix: string | null): string {
	const norm = normalizePathname(browserPathname)
	if (!mountPrefix) return norm
	if (norm === '/') return mountPrefix
	if (norm === mountPrefix || norm.startsWith(mountPrefix + '/')) return norm
	return `${mountPrefix}${norm}`
}

export function toExternalPathname(pathname: string, mountPrefix: string | null): string {
	const norm = normalizePathname(pathname)
	let res = norm
	if (mountPrefix) {
		if (norm === mountPrefix) {
			res = '/'
		} else if (norm.startsWith(mountPrefix + '/')) {
			res = norm.slice(mountPrefix.length) || '/'
		}
	}
	return res.replace(/^\/+/, '/')
}

export function toExternalHref(to?: string, mountPrefix: string | null = null): string {
	if (!to || typeof to !== 'string') return (to as any) || ''
	if (!mountPrefix || typeof window === 'undefined') return to
	try {
		const url = new URL(to, getWindowBaseUrl())
		if (url.origin !== window.location.origin) return to
		const extPath = toExternalPathname(url.pathname, mountPrefix)
		return `${extPath}${url.search}${url.hash}`
	} catch {
		return to
	}
}

export function resolveMainDomainSubdomainRedirect(
	pathname: string,
	search: string,
	hash: string,
	subdomains: Record<string, string> = DEFAULT_SUBDOMAINS
): string | null {
	if (typeof window === 'undefined') return null
	const hostname = window.location.hostname.toLowerCase()
	if (isLocalOrIpHost(hostname) || hostname.endsWith('.localhost')) return null
	const norm = normalizePathname(pathname)
	const configuredSubs = new Set(Object.keys(subdomains).map((s) => s.toLowerCase()))
	for (const [sub, prefix] of Object.entries(subdomains)) {
		const lowerSub = sub.toLowerCase()
		const normPrefix = normalizePathname(prefix)
		if (!hostname.startsWith(`${lowerSub}.`) && (norm === normPrefix || norm.startsWith(normPrefix + '/'))) {
			let baseHost = hostname
			while (true) {
				const hostParts = baseHost.split('.')
				if (hostParts.length <= 2) break
				const lead = hostParts[0]!
				if (lead === 'www' || configuredSubs.has(lead)) {
					baseHost = hostParts.slice(1).join('.')
					continue
				}
				break
			}
			const extPath = toExternalPathname(norm, normPrefix)
			const portPart = window.location.port ? `:${window.location.port}` : ''
			return `${window.location.protocol}//${sub}.${baseHost}${portPart}${extPath}${search}${hash}`
		}
	}
	return null
}

export const RouterContext = createContext<RouterState | null>(null)
export const LoaderDataContext = createContext<any>(undefined)
const LoaderNavigatedContext = createContext<boolean>(false)
const OutletChildContext = createContext<React.ReactNode>(null)
const OutletContext = createContext<any>(null)

/**
 * Create a static RouterState for SSG/SSR prerendering so router hooks and <Link> work without a browser.
 */
export function createStaticRouterState(pathname: string, params: Params = {}): RouterState {
	let normPathname = normalizePathname(pathname || '/')
	let search = ''
	let hash = ''
	try {
		const url = new URL(pathname || '/', 'http://localhost')
		normPathname = normalizePathname(url.pathname)
		search = url.search ?? ''
		hash = url.hash ?? ''
	} catch {
		// keep normalized pathname
	}

	return {
		pathname: normPathname,
		search,
		hash,
		params,
		query: new URLSearchParams(search),
		isNavigating: false,
		navigate: () => {},
		prefetch: async () => {},
		resolveHref: (to: string) => to,
	}
}

const ALLOWED_SCHEMES = new Set(['http', 'https', 'mailto', 'tel'])

export function hasUnsafeScheme(to?: string) {
	if (!to || typeof to !== 'string') return false
	const s = to.replace(/^[\x00-\x1f\s]+/, '').replace(/[\u0000-\u0020\u007f\s]+/g, '').toLowerCase()
	if (s.startsWith('//') || s.startsWith('/\\') || s.startsWith('\\/') || s.startsWith('\\\\')) return true
	const m = /^([a-z0-9+.-]+):/.exec(s)
	if (!m) return false
	return !ALLOWED_SCHEMES.has(m[1]!)
}

function isExternalTo(to?: string) {
	if (!to || typeof to !== 'string' || typeof window === 'undefined') return false
	try {
		const url = new URL(to, getWindowBaseUrl())
		if (url.protocol !== 'http:' && url.protocol !== 'https:') return true
		return url.origin !== window.location.origin
	} catch {
		return false
	}
}

function isDataSaverEnabled(): boolean {
	if (typeof navigator === 'undefined') return false
	const conn = (navigator as any).connection || (navigator as any).mozConnection || (navigator as any).webkitConnection
	return Boolean(conn?.saveData)
}

function normalizeRelForTargetBlank(rel: string | undefined, target: string | undefined) {
	if (target?.toLowerCase() !== '_blank') return rel
	const tokens = new Set(
		(rel ?? '')
			.split(/\s+/g)
			.map((x) => x.trim())
			.filter(Boolean)
	)
	tokens.add('noopener')
	tokens.add('noreferrer')
	return Array.from(tokens).join(' ')
}

export function normalizePathname(p: string): string {
	if (!p) return '/'
	return '/' + p.split('/').filter(Boolean).join('/')
}

export function splitPathname(pathname: string): string[] {
	const p = normalizePathname(pathname)
	if (p === '/') return []
	return p.split('/').filter(Boolean)
}

function safeDecode(val: string): string {
	try {
		return decodeURIComponent(val)
	} catch {
		return val
	}
}

export function matchRoute(segments: RouteSegment[], pathname: string): Params | null {
	const parts = splitPathname(pathname)
	const params: Params = {}

	let i = 0
	for (const seg of segments) {
		if (seg.kind === 'static') {
			if (parts[i] === undefined || safeDecode(parts[i]!) !== seg.value) return null
			i++
			continue
		}

		if (seg.kind === 'param') {
			if (i >= parts.length) return null
			params[seg.name] = safeDecode(parts[i]!)
			i++
			continue
		}

		// catchAll
		params[seg.name] = parts.slice(i).map(safeDecode)
		i = parts.length
		break
	}

	if (i !== parts.length) return null
	return params
}

type RouteLookupIndex = {
	staticMap: Map<string, Route>
	byFirstSegment: Map<string, Route[]>
	dynamicFirst: Route[]
}

const routeIndexCache = new WeakMap<Route[], RouteLookupIndex>()

function buildRouteIndex(routes: Route[]): RouteLookupIndex {
	const staticMap = new Map<string, Route>()
	const byFirstSegment = new Map<string, Route[]>()
	const dynamicFirst: Route[] = []

	for (const r of routes) {
		const isAllStatic = r.segments.every((s) => s.kind === 'static')
		if (isAllStatic) {
			const norm = normalizePathname(r.path)
			if (!staticMap.has(norm)) staticMap.set(norm, r)
			continue
		}

		const first = r.segments[0]
		if (first && first.kind === 'static') {
			let bucket = byFirstSegment.get(first.value)
			if (!bucket) {
				bucket = []
				byFirstSegment.set(first.value, bucket)
			}
			bucket.push(r)
		} else {
			dynamicFirst.push(r)
		}
	}

	return { staticMap, byFirstSegment, dynamicFirst }
}

function getRouteIndex(routes: Route[]): RouteLookupIndex {
	let idx = routeIndexCache.get(routes)
	if (!idx) {
		idx = buildRouteIndex(routes)
		routeIndexCache.set(routes, idx)
	}
	return idx
}

export function findMatchingRoute(routes: Route[], pathname: string): { route: Route; params: Params } | null {
	const norm = normalizePathname(pathname)
	const idx = getRouteIndex(routes)

	// Fast O(1) lookup for exact static routes
	const exactStatic = idx.staticMap.get(norm)
	if (exactStatic) return { route: exactStatic, params: {} }

	const parts = splitPathname(norm)
	if (norm.includes('%') && parts.length > 0) {
		const decodedParts = parts.map(safeDecode)
		if (decodedParts.every((p) => !p.includes('/'))) {
			const decodedStatic = idx.staticMap.get('/' + decodedParts.join('/'))
			if (decodedStatic) return { route: decodedStatic, params: {} }
		}
	}

	// Bucketed lookup by first static segment
	const firstSeg = parts[0] !== undefined ? safeDecode(parts[0]) : undefined
	if (firstSeg !== undefined) {
		const bucket = idx.byFirstSegment.get(firstSeg)
		if (bucket) {
			for (const r of bucket) {
				const params = matchRoute(r.segments, norm)
				if (params) return { route: r, params }
			}
		}
	}

	// Fallback to routes starting with a dynamic param or catch-all segment
	for (const r of idx.dynamicFirst) {
		const params = matchRoute(r.segments, norm)
		if (params) return { route: r, params }
	}

	return null
}

export function isSafeMetaUrl(val?: string): boolean {
	if (!val || typeof val !== 'string') return false
	const cleaned = val.replace(/^[\x00-\x1f\s]+/, '').replace(/[\u0000-\u0020\u007f\s]+/g, '').toLowerCase()
	if (!cleaned) return false
	if (
		cleaned.startsWith('//') ||
		cleaned.startsWith('/\\') ||
		cleaned.startsWith('\\/') ||
		cleaned.startsWith('\\\\')
	) {
		return false
	}
	const m = /^([a-z0-9+.-]+):/.exec(cleaned)
	if (m) {
		return m[1] === 'http' || m[1] === 'https'
	}
	return true
}

function removeDomNode(node: { remove?: () => void; parentNode?: { removeChild?: (child: any) => any } | null }) {
	if (typeof node.remove === 'function') {
		node.remove()
	} else if (node.parentNode && typeof node.parentNode.removeChild === 'function') {
		node.parentNode.removeChild(node)
	}
}

type ModifiedMetaTag = {
	tag: HTMLMetaElement
	prevAttrContent: string | null | undefined
	prevPropContent: string
	appliedValue: string
}

function upsertMetaTag(
	attr: 'name' | 'property',
	key: string,
	value: string,
	createdTags?: HTMLMetaElement[],
	modifiedTags?: ModifiedMetaTag[]
) {
	if (typeof document === 'undefined') return
	const selector = `meta[${attr}="${key}"]`
	let tag = document.querySelector?.(selector) as HTMLMetaElement | null
	if (!tag) {
		if (typeof document.createElement !== 'function' || !document.head) return
		tag = document.createElement('meta')
		if (typeof tag.setAttribute === 'function') {
			tag.setAttribute(attr, key)
		} else {
			;(tag as any)[attr] = key
		}
		document.head.appendChild(tag)
		createdTags?.push(tag)
	} else if (modifiedTags) {
		const alreadyTracked = createdTags?.includes(tag) || modifiedTags.some((entry) => entry.tag === tag)
		if (!alreadyTracked) {
			const prevAttrContent = typeof tag.getAttribute === 'function' ? tag.getAttribute('content') : undefined
			modifiedTags.push({
				tag,
				prevAttrContent,
				prevPropContent: tag.content,
				appliedValue: value,
			})
		} else {
			const existing = modifiedTags.find((entry) => entry.tag === tag)
			if (existing) existing.appliedValue = value
		}
	}
	if (typeof tag.setAttribute === 'function') {
		tag.setAttribute('content', value)
	}
	tag.content = value
}

function applyMetadataInternal(
	meta?: Metadata,
	createdTags?: HTMLMetaElement[],
	modifiedTags?: ModifiedMetaTag[]
): string | undefined {
	if (!meta || typeof document === 'undefined') return undefined
	const title = typeof meta.title === 'string' ? meta.title : meta.ogTitle
	if (typeof title === 'string') {
		document.title = title
	}

	if (typeof meta.description === 'string') {
		upsertMetaTag('name', 'description', meta.description, createdTags, modifiedTags)
	}

	const ogTitle = typeof meta.ogTitle === 'string' ? meta.ogTitle : meta.title
	if (typeof ogTitle === 'string') {
		upsertMetaTag('property', 'og:title', ogTitle, createdTags, modifiedTags)
	}

	const ogDescription = typeof meta.ogDescription === 'string' ? meta.ogDescription : meta.description
	if (typeof ogDescription === 'string') {
		upsertMetaTag('property', 'og:description', ogDescription, createdTags, modifiedTags)
	}

	if (typeof meta.ogImage === 'string' && isSafeMetaUrl(meta.ogImage)) {
		upsertMetaTag('property', 'og:image', meta.ogImage, createdTags, modifiedTags)
	}

	if (typeof meta.ogVideo === 'string' && isSafeMetaUrl(meta.ogVideo)) {
		upsertMetaTag('property', 'og:video', meta.ogVideo, createdTags, modifiedTags)
	}

	if (typeof meta.ogType === 'string') {
		upsertMetaTag('property', 'og:type', meta.ogType, createdTags, modifiedTags)
	}

	if (typeof meta.url === 'string' && isSafeMetaUrl(meta.url)) {
		upsertMetaTag('property', 'og:url', meta.url, createdTags, modifiedTags)
	}

	if (typeof meta.twitterCard === 'string') {
		upsertMetaTag('name', 'twitter:card', meta.twitterCard, createdTags, modifiedTags)
	}

	return typeof title === 'string' ? title : undefined
}

/**
 * Apply route or dynamic head metadata to `document.title` and `<meta>` tags.
 */
export function applyMetadata(meta?: Metadata) {
	applyMetadataInternal(meta)
}

export type HeadProps = Metadata & {
	canonical?: string
	children?: React.ReactNode
}

/**
 * Imperatively update `document.title` and `<meta>` tags from a component effect,
 * cleaning up any `<meta>` tags created by this hook and restoring modified tags on unmount.
 */
export function useHead(meta?: Metadata): void {
	useEffect(() => {
		if (!meta || typeof document === 'undefined') return
		const createdTags: HTMLMetaElement[] = []
		const modifiedTags: ModifiedMetaTag[] = []
		const prevTitle = document.title
		const appliedTitle = applyMetadataInternal(meta, createdTags, modifiedTags)
		return () => {
			for (const tag of createdTags) {
				removeDomNode(tag)
			}
			for (const entry of modifiedTags) {
				const currentAttr =
					typeof entry.tag.getAttribute === 'function' ? entry.tag.getAttribute('content') : undefined
				if (entry.tag.content === entry.appliedValue || currentAttr === entry.appliedValue) {
					if (entry.prevAttrContent !== undefined && entry.prevAttrContent !== null) {
						if (typeof entry.tag.setAttribute === 'function') {
							entry.tag.setAttribute('content', entry.prevAttrContent)
						}
						entry.tag.content = entry.prevAttrContent
					} else {
						if (typeof entry.tag.removeAttribute === 'function') {
							entry.tag.removeAttribute('content')
						}
						entry.tag.content = entry.prevPropContent ?? ''
					}
				}
			}
			if (typeof appliedTitle === 'string' && document.title === appliedTitle) {
				document.title = prevTitle
			}
		}
	}, [
		meta?.title,
		meta?.description,
		meta?.ogTitle,
		meta?.ogDescription,
		meta?.ogImage,
		meta?.ogVideo,
		meta?.ogType,
		meta?.url,
		meta?.twitterCard,
	])
}

/**
 * Declarative head metadata component powered by React 19 native `<title>`, `<meta>`, and `<link>` hoisting.
 */
export function Head(props: HeadProps) {
	const title = typeof props.title === 'string' ? props.title : props.ogTitle
	const description = typeof props.description === 'string' ? props.description : undefined
	const ogTitle = typeof props.ogTitle === 'string' ? props.ogTitle : props.title
	const ogDescription = typeof props.ogDescription === 'string' ? props.ogDescription : props.description
	const ogImage = typeof props.ogImage === 'string' && isSafeMetaUrl(props.ogImage) ? props.ogImage : undefined
	const ogVideo = typeof props.ogVideo === 'string' && isSafeMetaUrl(props.ogVideo) ? props.ogVideo : undefined
	const ogType = typeof props.ogType === 'string' ? props.ogType : undefined
	const ogUrl = typeof props.url === 'string' && isSafeMetaUrl(props.url) ? props.url : undefined
	const canonicalUrl =
		props.canonical !== undefined
			? typeof props.canonical === 'string' && isSafeMetaUrl(props.canonical)
				? props.canonical
				: undefined
			: ogUrl
	const twitterCard = typeof props.twitterCard === 'string' ? props.twitterCard : undefined

	return (
		<>
			{typeof title === 'string' ? <title>{title}</title> : null}
			{typeof description === 'string' ? <meta name="description" content={description} /> : null}
			{typeof ogTitle === 'string' ? <meta property="og:title" content={ogTitle} /> : null}
			{typeof ogDescription === 'string' ? <meta property="og:description" content={ogDescription} /> : null}
			{ogImage ? <meta property="og:image" content={ogImage} /> : null}
			{ogVideo ? <meta property="og:video" content={ogVideo} /> : null}
			{ogType ? <meta property="og:type" content={ogType} /> : null}
			{ogUrl ? <meta property="og:url" content={ogUrl} /> : null}
			{canonicalUrl ? <link rel="canonical" href={canonicalUrl} /> : null}
			{twitterCard ? <meta name="twitter:card" content={twitterCard} /> : null}
			{props.children}
		</>
	)
}

export function resolveLayoutName(sel: LayoutSelector | undefined): string | undefined {
	if (!sel) return
	if (typeof sel === 'string') return sel
	if (typeof sel === 'function') {
		const v = sel()
		if (typeof v === 'string') return v
	}
}

function getDefaultExport(mod: any) {
	return mod?.default ?? mod
}

async function loadPageModule(route: Route): Promise<any> {
	const cached = pageModuleCache.get(route.importPage)
	if (cached) return cached

	const promise = route
		.importPage()
		.then((mod) => {
			pageModuleCache.set(route.importPage, mod)
			return mod
		})
		.catch((err) => {
			pageModuleCache.delete(route.importPage)
			throw err
		})
	pageModuleCache.set(route.importPage, promise)
	return promise
}

async function loadLayoutModule(
	name: string,
	layoutsMap?: Record<string, () => Promise<LayoutModule>>
): Promise<any> {
	if (!layoutsMap || !layoutsMap[name]) return undefined

	const loader = layoutsMap[name]!
	const cached = layoutModuleCache.get(loader)
	if (cached) return cached

	const promise = loader()
		.then((mod) => {
			layoutModuleCache.set(loader, mod)
			return mod
		})
		.catch((err) => {
			layoutModuleCache.delete(loader)
			throw err
		})
	layoutModuleCache.set(loader, promise)
	return promise
}

/**
 * Access route params from the current match.
 */
export function useParams<T extends Params = Params>(): T {
	const ctx = useContext(RouterContext)
	if (!ctx) throw new Error('useParams must be used within <FileRouter />')
	return ctx.params as T
}

/**
 * Access the current URL query params as a standard URLSearchParams object.
 */
export function useQuery(): URLSearchParams {
	const ctx = useContext(RouterContext)
	if (!ctx) throw new Error('useQuery must be used within <FileRouter />')
	return ctx.query
}

/**
 * Access the current location (pathname, search, hash).
 */
export function useLocation(): { pathname: string; search: string; hash: string } {
	const ctx = useContext(RouterContext)
	if (!ctx) throw new Error('useLocation must be used within <FileRouter />')
	return { pathname: ctx.pathname, search: ctx.search, hash: ctx.hash }
}

/**
 * Returns true if a route transition is actively loading in the background.
 */
export function useIsNavigating(): boolean {
	const ctx = useContext(RouterContext)
	if (!ctx) throw new Error('useIsNavigating must be used within <FileRouter />')
	return ctx.isNavigating
}

/**
 * Returns the entire current router state.
 */
export function useRouterState(): RouterState {
	const ctx = useContext(RouterContext)
	if (!ctx) throw new Error('useRouterState must be used within <FileRouter />')
	return ctx
}

/**
 * Programmatic navigation within the file router.
 */
export function useNavigate(): (to: string, options?: NavigateOptions) => void {
	const ctx = useContext(RouterContext)
	if (!ctx) throw new Error('useNavigate must be used within <FileRouter />')
	return ctx.navigate
}

/**
 * Prefetch a route ahead of time into memory.
 */
export function usePrefetch(): (to: string) => Promise<void> {
	const ctx = useContext(RouterContext)
	if (!ctx) throw new Error('usePrefetch must be used within <FileRouter />')
	return ctx.prefetch
}

/**
 * Outlet component for nested layout rendering.
 */
export function Outlet<T = any>(props: { context?: T }) {
	const currentChild = useContext(OutletChildContext)
	if (currentChild == null) return null
	if (props.context !== undefined) {
		return <OutletContext.Provider value={props.context}>{currentChild}</OutletContext.Provider>
	}
	return currentChild
}

/**
 * Access context passed to an `<Outlet context={...} />`.
 */
export function useOutletContext<T = any>(): T {
	return useContext(OutletContext) as T
}

/**
 * Clear the initial SSR/ISR/PPR `#__dex-loader-data` script tag on client-side navigation
 * so stale loader data from the previous route is never reused.
 */
function clearHydratedLoaderDataScript(): void {
	if (typeof document === 'undefined' || typeof document.getElementById !== 'function') {
		return
	}
	const script = document.getElementById('__dex-loader-data')
	if (!script) return
	script.textContent = ''
	if (typeof script.remove === 'function') {
		script.remove()
	} else if (script.parentNode && typeof script.parentNode.removeChild === 'function') {
		script.parentNode.removeChild(script)
	}
}

async function fetchRouteLoaderData(
	pathWithSearch: string,
	signal?: AbortSignal
): Promise<{ hasLoader: boolean; data?: any }> {
	if (typeof fetch !== 'function' || typeof window === 'undefined') {
		return { hasLoader: false }
	}
	const res = await fetch(`/__dex/data?path=${encodeURIComponent(pathWithSearch)}`, {
		headers: { accept: 'application/json' },
		...(signal ? { signal } : {}),
	})
	const isOk = res && (typeof res.ok === 'boolean' ? res.ok : res.status >= 200 && res.status < 300)
	if (!isOk) {
		if (res && res.status === 404) {
			return { hasLoader: false }
		}
		const status = res ? res.status : 'unknown'
		throw new Error(`[dex-router] Failed to load route data (${status}) for "${pathWithSearch}"`)
	}
	const json = await res.json()
	if (json && json.hasLoader === true) {
		return { hasLoader: true, data: json.data }
	}
	return { hasLoader: false }
}

/**
 * Read hydrated loader JSON from `<script id="__dex-loader-data" type="application/json">` on the client.
 */
export function readHydratedLoaderData<T = any>(): T | undefined {
	if (typeof document === 'undefined' || typeof document.getElementById !== 'function') {
		return undefined
	}
	const script = document.getElementById('__dex-loader-data')
	const raw = script?.textContent
	if (!raw || !raw.trim()) {
		return undefined
	}
	try {
		return JSON.parse(raw) as T
	} catch (err) {
		if (!isProductionEnv()) {
			const causeMsg = err instanceof Error ? err.message : String(err)
			throw new Error(
				`[dex-router] Failed to parse hydrated loader data from <script id="__dex-loader-data">: ${causeMsg}`,
				{ cause: err }
			)
		}
		console.error('[dex-router] Failed to parse hydrated loader data from <script id="__dex-loader-data">:', err)
		return undefined
	}
}

/**
 * Access route loader data from `LoaderDataContext` (SSR or client navigation fetch) or hydrated DOM script (initial client mount).
 */
export function useLoaderData<T = any>(): T {
	const ctxData = useContext(LoaderDataContext)
	if (ctxData !== undefined) {
		if (ctxData != null && typeof (ctxData as any).then === 'function') {
			return React.use(ctxData as Promise<T>)
		}
		return ctxData as T
	}
	const hasNavigated = useContext(LoaderNavigatedContext)
	if (hasNavigated) {
		return undefined as T
	}
	return readHydratedLoaderData<T>() as T
}

export type LinkProps = React.AnchorHTMLAttributes<HTMLAnchorElement> & {
	to?: string
	href?: string
	replace?: boolean
	prefetch?: PrefetchStrategy
	activeClassName?: string
	exact?: boolean
}

function extractTargetPathname(to: string, fallbackPathname: string): string {
	if (to.startsWith('#')) return fallbackPathname
	try {
		const base =
			typeof window !== 'undefined'
				? getWindowBaseUrl()
				: `http://localhost${normalizePathname(fallbackPathname)}`
		const url = new URL(to, base)
		return normalizePathname(url.pathname)
	} catch {
		return normalizePathname(to.split(/[?#]/)[0] || '/')
	}
}

function isExternalLinkTarget(to: string): boolean {
	if (typeof window !== 'undefined') return isExternalTo(to)
	return /^[a-z][a-z0-9+.-]*:/i.test(to)
}

function isLinkActive(ctx: RouterState | null, to: string, unsafe: boolean, exact: boolean): boolean {
	if (!ctx || unsafe || isExternalLinkTarget(to)) return false
	const currentPath = normalizePathname(ctx.pathname)
	const targetPath = extractTargetPathname(to, currentPath)
	const resolvedCurrentPath = extractTargetPathname(ctx.resolveHref(ctx.pathname), currentPath)
	const resolvedTargetPath = extractTargetPathname(ctx.resolveHref(to), resolvedCurrentPath)

	const matches = (cur: string, tgt: string) => {
		if (exact) return cur === tgt
		if (tgt === '/') return true
		return cur === tgt || cur.startsWith(`${tgt}/`)
	}

	return matches(currentPath, targetPath) || matches(resolvedCurrentPath, resolvedTargetPath)
}

export type RedirectProps = {
	to: string
	replace?: boolean
	external?: boolean
}

/**
 * Declaratively navigate to another route on mount (defaults to `replace: true`).
 */
export function Redirect({ to, replace = true, external }: RedirectProps) {
	const ctx = useContext(RouterContext)
	const navigateRef = useRef(ctx?.navigate)
	navigateRef.current = ctx?.navigate

	useEffect(() => {
		navigateRef.current?.(to, external !== undefined ? { replace, external } : { replace })
	}, [to, replace, external])

	return null
}

/**
 * Client-side link that routes via the FileRouter context with automatic prefetching.
 */
export function Link(props: LinkProps) {
	const ctx = useContext(RouterContext)
	const {
		to: rawTo,
		href: rawHref,
		replace,
		prefetch = 'intent',
		activeClassName,
		exact = true,
		className,
		onClick,
		onMouseEnter,
		onMouseLeave,
		onFocus,
		target,
		rel,
		'aria-current': ariaCurrentProp,
		...rest
	} = props
	const to = rawTo ?? rawHref

	if (to === undefined || to === null || typeof to !== 'string') {
		throw new Error('[dex-router] <Link> requires a valid "to" or "href" destination prop.')
	}

	const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

	const unsafe = hasUnsafeScheme(to)
	const resolvedTo = !unsafe && ctx ? ctx.resolveHref(to) : to
	const href = unsafe ? '#' : resolvedTo
	const finalRel = normalizeRelForTargetBlank(rel, target)
	const active = isLinkActive(ctx, to, unsafe, exact)
	const mergedClassName = [className, active ? activeClassName : undefined].filter(Boolean).join(' ') || undefined
	const ariaCurrent = ariaCurrentProp ?? (active ? 'page' : undefined)

	const shouldPrefetch = prefetch !== 'none' && prefetch !== false && !isDataSaverEnabled()

	const doPrefetch = () => {
		if (shouldPrefetch && ctx && !unsafe && !isExternalTo(to)) {
			ctx.prefetch(to).catch(() => {})
		}
	}

	useEffect(() => {
		if (prefetch === 'render' && shouldPrefetch) {
			doPrefetch()
		}
		return () => {
			if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current)
		}
	}, [to, prefetch, shouldPrefetch, unsafe, ctx])

	const handleMouseEnter = (e: React.MouseEvent<HTMLAnchorElement>) => {
		onMouseEnter?.(e)
		if (shouldPrefetch && prefetch !== 'render') {
			// Debounce hover prefetch by 65ms to ignore rapid mouse sweeping
			if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current)
			hoverTimerRef.current = setTimeout(() => {
				doPrefetch()
			}, 65)
		}
	}

	const handleMouseLeave = (e: React.MouseEvent<HTMLAnchorElement>) => {
		onMouseLeave?.(e)
		if (hoverTimerRef.current) {
			clearTimeout(hoverTimerRef.current)
			hoverTimerRef.current = null
		}
	}

	const handleFocus = (e: React.FocusEvent<HTMLAnchorElement>) => {
		onFocus?.(e)
		if (shouldPrefetch) {
			doPrefetch()
		}
	}

	const handleClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
		onClick?.(e)
		if (e.defaultPrevented) return
		if (unsafe) {
			e.preventDefault()
			return
		}
		// If no router is mounted (e.g. SSG/SSR render), behave like a normal <a>.
		if (!ctx) return
		if (isExternalTo(to)) return
		if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
		if (target && target !== '_self') return

		e.preventDefault()
		ctx.navigate(to, { replace })
	}

	return (
		<a
			{...rest}
			className={mergedClassName}
			aria-current={ariaCurrent}
			data-active={active ? 'true' : undefined}
			target={target}
			rel={finalRel}
			href={href}
			onClick={handleClick}
			onMouseEnter={handleMouseEnter}
			onMouseLeave={handleMouseLeave}
			onFocus={handleFocus}
		/>
	)
}

/**
 * Client-only render boundary.
 *
 * Useful for SSG pages that contain dynamic/browser-only components.
 * Renders fallback on the server/initial paint, then switches to children after mount.
 */
export function ClientOnly(props: { children: React.ReactNode; fallback?: React.ReactNode }) {
	const { children, fallback = null } = props
	const [mounted, setMounted] = useState(false)
	useEffect(() => setMounted(true), [])
	return mounted ? <>{children}</> : <>{fallback}</>
}

/**
 * Wrap a component so it only renders on the client.
 */
export function clientOnly<P extends {}>(Component: React.ComponentType<P>, fallback?: React.ReactNode) {
	return function ClientOnlyWrapped(props: P) {
		return (
			<ClientOnly fallback={fallback}>
				<Component {...props} />
			</ClientOnly>
		)
	}
}

export type RouterErrorBoundaryProps = {
	children: React.ReactNode
	fallback?:
		| React.ComponentType<{ error: unknown; reset: () => void }>
		| React.ComponentType<{ error: unknown; reset?: () => void }>
	resetKey?: string
	onReset?: () => void
}

type RouterErrorBoundaryState = {
	hasError: boolean
	error: unknown
	prevResetKey?: string
}

function isProductionEnv(): boolean {
	return typeof process !== 'undefined' && process.env?.NODE_ENV === 'production'
}

function DefaultErrorView(props: { error: unknown; reset?: () => void }) {
	const { error, reset } = props
	const isProd = isProductionEnv()

	if (isProd) {
		return (
			<div
				role="alert"
				style={{
					padding: '2rem',
					maxWidth: '36rem',
					margin: '3rem auto',
					fontFamily: 'system-ui, -apple-system, sans-serif',
					color: '#111827',
				}}
			>
				<h2 style={{ fontSize: '1.25rem', fontWeight: 600, margin: '0 0 0.5rem' }}>
					Something went wrong
				</h2>
				<p style={{ fontSize: '0.9375rem', color: '#4b5563', margin: '0 0 1.25rem' }}>
					An unexpected error occurred. Please try again.
				</p>
				{reset ? (
					<button
						type="button"
						onClick={reset}
						style={{
							padding: '0.5rem 1rem',
							fontSize: '0.875rem',
							fontWeight: 500,
							borderRadius: '0.375rem',
							border: '1px solid #d1d5db',
							background: '#ffffff',
							color: '#111827',
							cursor: 'pointer',
						}}
					>
						Try again
					</button>
				) : null}
			</div>
		)
	}

	const errorName = error instanceof Error && error.name ? error.name : 'Error'
	const message =
		error instanceof Error ? error.message : String(error ?? 'Unexpected application error')
	const stack = error instanceof Error ? error.stack : undefined

	return (
		<div
			role="alert"
			data-dex-error-overlay="true"
			style={{
				position: 'fixed',
				inset: 0,
				zIndex: 99999,
				backgroundColor: 'rgba(17, 24, 39, 0.75)',
				padding: '2rem',
				overflow: 'auto',
				fontFamily: 'system-ui, -apple-system, sans-serif',
			}}
		>
			<div
				style={{
					maxWidth: '48rem',
					margin: '2rem auto',
					backgroundColor: '#ffffff',
					color: '#111827',
					borderRadius: '0.5rem',
					border: '1px solid #fecaca',
					boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.2)',
					padding: '1.5rem',
				}}
			>
				<p
					style={{
						fontSize: '0.75rem',
						fontWeight: 600,
						textTransform: 'uppercase',
						letterSpacing: '0.04em',
						color: '#b91c1c',
						margin: '0 0 0.25rem',
					}}
				>
					{errorName}
				</p>
				<h2 style={{ fontSize: '1.25rem', fontWeight: 600, margin: '0 0 1rem' }}>
					{message}
				</h2>
				{stack ? (
					<pre
						style={{
							backgroundColor: '#f9fafb',
							border: '1px solid #e5e7eb',
							borderRadius: '0.375rem',
							padding: '1rem',
							overflowX: 'auto',
							fontSize: '0.8125rem',
							lineHeight: 1.5,
							margin: '0 0 1rem',
						}}
					>
						<code>{stack}</code>
					</pre>
				) : null}
				{reset ? (
					<button
						type="button"
						onClick={reset}
						style={{
							padding: '0.5rem 1rem',
							fontSize: '0.875rem',
							fontWeight: 500,
							borderRadius: '0.375rem',
							border: '1px solid #d1d5db',
							background: '#111827',
							color: '#ffffff',
							cursor: 'pointer',
						}}
					>
						Try again
					</button>
				) : null}
			</div>
		</div>
	)
}

function DefaultNotFound() {
	return (
		<div
			role="status"
			style={{
				minHeight: '60vh',
				display: 'flex',
				flexDirection: 'column',
				alignItems: 'center',
				justifyContent: 'center',
				padding: '2rem',
				textAlign: 'center',
				fontFamily: 'system-ui, -apple-system, sans-serif',
				color: '#111827',
			}}
		>
			<p style={{ fontSize: '0.875rem', fontWeight: 600, color: '#6b7280', margin: '0 0 0.5rem' }}>
				404
			</p>
			<h1 style={{ fontSize: '1.5rem', fontWeight: 600, margin: '0 0 0.5rem' }}>
				Page not found
			</h1>
			<p style={{ fontSize: '0.9375rem', color: '#4b5563', margin: '0 0 1.25rem', maxWidth: '28rem' }}>
				The page you are looking for does not exist or has been moved.
			</p>
			<Link
				to="/"
				style={{
					fontSize: '0.875rem',
					fontWeight: 500,
					color: '#111827',
					textDecoration: 'underline',
				}}
			>
				Go home
			</Link>
		</div>
	)
}

function DefaultLoading() {
	return (
		<div
			role="status"
			aria-live="polite"
			style={{
				minHeight: '40vh',
				display: 'flex',
				alignItems: 'center',
				justifyContent: 'center',
				padding: '2rem',
				fontFamily: 'system-ui, -apple-system, sans-serif',
				fontSize: '0.9375rem',
				color: '#6b7280',
			}}
		>
			Loading...
		</div>
	)
}

/**
 * Delays rendering a `<Suspense>` loading fallback until `delayMs` (default 150ms) elapses
 * so fast route transitions or module resolutions do not flash a spinner.
 */
export function DelayedFallback(props: { delayMs?: number; children?: React.ReactNode }) {
	const delayMs = props.delayMs ?? 150
	const [show, setShow] = useState(() => delayMs <= 0)

	useEffect(() => {
		if (delayMs <= 0) {
			setShow(true)
			return
		}
		setShow(false)
		const timer = setTimeout(() => {
			setShow(true)
		}, delayMs)
		return () => clearTimeout(timer)
	}, [delayMs])

	return show ? <>{props.children ?? <DefaultLoading />}</> : null
}

function RouteCommitEffect(props: { locKey: string; onCommit: () => void }) {
	const onCommitRef = useRef(props.onCommit)
	onCommitRef.current = props.onCommit

	useEffect(() => {
		onCommitRef.current()
	}, [props.locKey])

	return null
}

/**
 * Error boundary wrapping rendered router views and layouts.
 */
export class RouterErrorBoundary extends React.Component<RouterErrorBoundaryProps, RouterErrorBoundaryState> {
	constructor(props: RouterErrorBoundaryProps) {
		super(props)
		this.state = { hasError: false, error: null, prevResetKey: props.resetKey }
	}

	static getDerivedStateFromError(error: unknown): Partial<RouterErrorBoundaryState> {
		return { hasError: true, error }
	}

	static getDerivedStateFromProps(
		props: RouterErrorBoundaryProps,
		state: RouterErrorBoundaryState
	): Partial<RouterErrorBoundaryState> | null {
		if (props.resetKey !== state.prevResetKey) {
			return { hasError: false, error: null, prevResetKey: props.resetKey }
		}
		return null
	}

	componentDidCatch(error: unknown, errorInfo: React.ErrorInfo) {
		console.error('[dex-router] uncaught render error:', error, errorInfo)
	}

	reset = () => {
		this.setState({ hasError: false, error: null })
		this.props.onReset?.()
	}

	render() {
		if (this.state.hasError) {
			if (this.props.fallback) {
				return React.createElement(this.props.fallback as React.ComponentType<{ error: unknown; reset: () => void }>, {
					error: this.state.error,
					reset: this.reset,
				})
			}
			return <DefaultErrorView error={this.state.error} reset={this.reset} />
		}
		return this.props.children
	}
}

type PendingScroll =
	| { type: 'top' }
	| { type: 'hash'; hash: string }
	| { type: 'restore'; y: number }
	| { type: 'none' }

type RouterLocationState = {
	pathname: string
	search: string
	hash: string
	hasNavigated: boolean
}

const MAX_SCROLL_POSITIONS = 100

/**
 * Props for the file-based router runtime.
 */
export type FileRouterProps = {
	routes: Route[]
	layouts?: Record<string, () => Promise<LayoutModule>>
	GlobalLayout?: React.ComponentType<{ children: React.ReactNode }>
	notFound?: React.ReactNode
	loading?: React.ReactNode
	loadingDelayMs?: number
	error?: React.ComponentType<{ error: unknown; reset?: () => void }>
	errorBoundary?: React.ComponentType<{ error: unknown; reset: () => void }>
	subdomains?: Record<string, string>
}

/**
 * File-based router that renders pages and layouts with React 19 `React.lazy` + `<Suspense>`
 * concurrent transitions and client-side loader data refresh.
 */
export function FileRouter(props: FileRouterProps) {
	const rawSubdomains = props.subdomains
	const subdomainsKey = useMemo(() => {
		if (!rawSubdomains) return ''
		return JSON.stringify(
			Object.keys(rawSubdomains)
				.sort()
				.map((k) => [k, rawSubdomains[k]])
		)
	}, [rawSubdomains])
	const subdomains = useMemo(
		() => (rawSubdomains ? { ...rawSubdomains } : DEFAULT_SUBDOMAINS),
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[subdomainsKey]
	)
	const mountPrefix = useMemo(() => resolveSubdomainMount(subdomains), [subdomains])
	const loadingDelayMs = props.loadingDelayMs ?? 150

	const [routerLoc, setRouterLoc] = useState<RouterLocationState>(() => ({
		pathname:
			typeof window !== 'undefined'
				? toInternalPathname(window.location.pathname, mountPrefix)
				: '/',
		search: typeof window !== 'undefined' ? (window.location.search ?? '') : '',
		hash: typeof window !== 'undefined' ? (window.location.hash ?? '') : '',
		hasNavigated: false,
	}))

	const [isPending, startTransition] = useTransition?.() ?? [false, reactStartTransition]
	const [retryNonce, setRetryNonce] = useState(0)

	const scrollPositionsRef = useRef<Map<string, number>>(new Map())
	const pendingScrollRef = useRef<PendingScroll | null>(null)
	const scrollKeySeqRef = useRef(0)
	const currentScrollKeyRef = useRef<string>(
		typeof window !== 'undefined' &&
			window.history?.state &&
			typeof window.history.state === 'object' &&
			typeof window.history.state.__dexScrollKey === 'string'
			? window.history.state.__dexScrollKey
			: routerLoc.pathname
	)
	const latestPathnameRef = useRef(routerLoc.pathname)
	latestPathnameRef.current = routerLoc.pathname

	const setScrollPosition = (key: string, y: number) => {
		const map = scrollPositionsRef.current
		if (map.has(key)) {
			map.delete(key)
		}
		map.set(key, y)
		while (map.size > MAX_SCROLL_POSITIONS) {
			const oldestKey = map.keys().next().value
			if (oldestKey === undefined) break
			map.delete(oldestKey)
		}
	}

	const saveCurrentScroll = (pathnameForFallback: string) => {
		if (typeof window === 'undefined') return
		const y = typeof window.scrollY === 'number' ? window.scrollY : 0
		if (currentScrollKeyRef.current) {
			setScrollPosition(currentScrollKeyRef.current, y)
		}
		setScrollPosition(pathnameForFallback, y)
	}

	useEffect(() => {
		if (routerLoc.hasNavigated) {
			clearHydratedLoaderDataScript()
		}
	}, [routerLoc.hasNavigated])

	useEffect(() => {
		if (typeof window === 'undefined') return

		// If visiting main domain at a subdomain prefix, redirect to <sub.domain>/*
		const redirectUrl = resolveMainDomainSubdomainRedirect(
			window.location.pathname,
			window.location.search ?? '',
			window.location.hash ?? '',
			subdomains
		)
		if (redirectUrl) {
			window.location.replace(redirectUrl)
			return
		}

		// Ensure initial history entry has a unique scroll key
		const existingState =
			window.history?.state && typeof window.history.state === 'object' ? window.history.state : {}
		let initialKey =
			typeof (existingState as any).__dexScrollKey === 'string'
				? (existingState as any).__dexScrollKey
				: undefined
		if (!initialKey) {
			initialKey = `dex-${++scrollKeySeqRef.current}`
		}
		currentScrollKeyRef.current = initialKey

		// If on subdomain and URL bar has the mount prefix, normalize URL bar to /*
		if (mountPrefix) {
			const rawNorm = normalizePathname(window.location.pathname)
			if (rawNorm === mountPrefix || rawNorm.startsWith(mountPrefix + '/')) {
				const cleanExt = toExternalPathname(rawNorm, mountPrefix)
				try {
					window.history?.replaceState?.(
						{ ...existingState, __dexScrollKey: initialKey },
						'',
						`${cleanExt}${window.location.search ?? ''}${window.location.hash ?? ''}`
					)
				} catch {
					// ignore history errors in restricted environments
				}
			}
		} else if (
			typeof (existingState as any).__dexScrollKey !== 'string' &&
			typeof window.history?.replaceState === 'function'
		) {
			try {
				window.history.replaceState(
					{ ...existingState, __dexScrollKey: initialKey },
					'',
					`${window.location.pathname}${window.location.search ?? ''}${window.location.hash ?? ''}`
				)
			} catch {
				// ignore history errors in restricted environments
			}
		}

		const onScroll = () => {
			saveCurrentScroll(latestPathnameRef.current)
		}

		const onPop = (e: PopStateEvent) => {
			const nextInternalPath = toInternalPathname(window.location.pathname, mountPrefix)
			const nextSearch = window.location.search ?? ''
			const nextHash = window.location.hash ?? ''
			const popKey =
				e?.state && typeof e.state === 'object' && typeof (e.state as any).__dexScrollKey === 'string'
					? ((e.state as any).__dexScrollKey as string)
					: undefined
			const savedY =
				(popKey ? scrollPositionsRef.current.get(popKey) : undefined) ??
				scrollPositionsRef.current.get(nextInternalPath)
			pendingScrollRef.current = savedY !== undefined ? { type: 'restore', y: savedY } : null
			currentScrollKeyRef.current = popKey ?? nextInternalPath
			latestPathnameRef.current = nextInternalPath

			startTransition(() => {
				setRouterLoc((prev) => {
					const pathChanged = `${nextInternalPath}${nextSearch}` !== `${prev.pathname}${prev.search}`
					return {
						pathname: nextInternalPath,
						search: nextSearch,
						hash: nextHash,
						hasNavigated: prev.hasNavigated || pathChanged,
					}
				})
			})
		}
		window.addEventListener?.('scroll', onScroll, { passive: true })
		window.addEventListener('popstate', onPop)
		return () => {
			window.removeEventListener?.('scroll', onScroll)
			window.removeEventListener('popstate', onPop)
		}
	}, [mountPrefix, subdomains])

	const resolveHref = (to: string): string => {
		return toExternalHref(to, mountPrefix)
	}

	const navigate = (to: string, options?: NavigateOptions) => {
		if (typeof window === 'undefined') return
		if (hasUnsafeScheme(to)) return

		let url: URL
		try {
			url = new URL(to, getWindowBaseUrl())
		} catch {
			return
		}

		if (url.origin !== window.location.origin) {
			if (!options?.external) {
				console.warn(
					`[dex-router] Blocked cross-origin navigation to "${to}". Pass { external: true } to allow external redirects.`
				)
				return
			}
			if (url.protocol === 'http:' || url.protocol === 'https:') {
				window.location.assign(url.href)
			}
			return
		}

		const redirectUrl = resolveMainDomainSubdomainRedirect(
			url.pathname,
			url.search ?? '',
			url.hash ?? '',
			subdomains
		)
		if (redirectUrl) {
			window.location.assign(redirectUrl)
			return
		}

		saveCurrentScroll(latestPathnameRef.current)

		const internalPath = toInternalPathname(url.pathname, mountPrefix)
		const externalPath = toExternalPathname(internalPath, mountPrefix)
		const nextSearch = url.search ?? ''
		const nextHash = url.hash ?? ''
		const externalUrl = `${externalPath}${nextSearch}${nextHash}`
		latestPathnameRef.current = internalPath

		if (options?.replace) {
			const existingState =
				window.history?.state && typeof window.history.state === 'object' ? window.history.state : {}
			const nextKey = currentScrollKeyRef.current || `dex-${++scrollKeySeqRef.current}`
			currentScrollKeyRef.current = nextKey
			window.history?.replaceState?.({ ...existingState, __dexScrollKey: nextKey }, '', externalUrl)
		} else {
			const nextKey = `dex-${++scrollKeySeqRef.current}`
			currentScrollKeyRef.current = nextKey
			window.history?.pushState?.({ __dexScrollKey: nextKey }, '', externalUrl)
		}

		if (options?.scroll === false) {
			pendingScrollRef.current = { type: 'none' }
		} else if (nextHash) {
			pendingScrollRef.current = { type: 'hash', hash: nextHash }
		} else {
			pendingScrollRef.current = { type: 'top' }
		}

		startTransition(() => {
			setRouterLoc((prev) => {
				const pathChanged = `${internalPath}${nextSearch}` !== `${prev.pathname}${prev.search}`
				return {
					pathname: internalPath,
					search: nextSearch,
					hash: nextHash,
					hasNavigated: prev.hasNavigated || pathChanged,
				}
			})
		})
	}

	const prefetch = async (to: string): Promise<void> => {
		try {
			const url = new URL(to, typeof window !== 'undefined' ? getWindowBaseUrl() : 'http://localhost/')
			const targetPath = toInternalPathname(url.pathname, mountPrefix)
			const match = findMatchingRoute(props.routes, targetPath)
			if (!match) return

			const pageMod = await loadPageModule(match.route)
			const layoutName = resolveLayoutName(pageMod.layout)
			if (layoutName && props.layouts) {
				await loadLayoutModule(layoutName, props.layouts)
			}
		} catch {
			// Silent prefetch failure
		}
	}

	const match = useMemo(() => {
		return findMatchingRoute(props.routes, routerLoc.pathname)
	}, [routerLoc.pathname, props.routes])

	const LazyRouteView = useMemo(() => {
		if (!match) return null
		return getLazyRouteView(match.route, props.layouts)
	}, [match?.route, props.layouts, retryNonce])

	const pathWithSearch = `${routerLoc.pathname}${routerLoc.search}`
	const hasMatch = Boolean(match)
	const routeHasLoader = match?.route.hasLoader
	const loaderAbortRef = useRef<AbortController | null>(null)
	const loaderPromise = useMemo(() => {
		if (loaderAbortRef.current) {
			loaderAbortRef.current.abort()
			loaderAbortRef.current = null
		}
		if (!routerLoc.hasNavigated || !hasMatch || routeHasLoader === false) return undefined
		const controller = typeof AbortController === 'function' ? new AbortController() : null
		loaderAbortRef.current = controller
		const p = fetchRouteLoaderData(pathWithSearch, controller?.signal).then((res) =>
			res.hasLoader ? res.data : undefined
		)
		p.catch(() => {})
		return p
	}, [routerLoc.hasNavigated, pathWithSearch, hasMatch, routeHasLoader, retryNonce])

	useEffect(() => {
		return () => {
			if (loaderAbortRef.current) {
				loaderAbortRef.current.abort()
				loaderAbortRef.current = null
			}
		}
	}, [])

	const loaderContextValue = routerLoc.hasNavigated ? loaderPromise : undefined

	const flushPendingScroll = () => {
		if (typeof window === 'undefined') return
		const action = pendingScrollRef.current
		if (!action) return

		pendingScrollRef.current = null
		if (action.type === 'none') return

		if (action.type === 'restore') {
			window.scrollTo?.(0, action.y)
			return
		}

		if (action.type === 'hash') {
			const rawId = action.hash.startsWith('#') ? action.hash.slice(1) : action.hash
			const decodedId = safeDecode(rawId)
			const target =
				(decodedId && typeof document !== 'undefined' ? document.getElementById(decodedId) : null) ??
				(rawId && rawId !== decodedId && typeof document !== 'undefined'
					? document.getElementById(rawId)
					: null)
			if (target && typeof target.scrollIntoView === 'function') {
				target.scrollIntoView()
				return
			}
			window.scrollTo?.(0, 0)
			return
		}

		window.scrollTo?.(0, 0)
	}

	const query = useMemo(() => new URLSearchParams(routerLoc.search), [routerLoc.search])

	const ctxValue: RouterState = useMemo(
		() => ({
			pathname: routerLoc.pathname,
			search: routerLoc.search,
			hash: routerLoc.hash,
			params: match?.params ?? {},
			query,
			isNavigating: isPending,
			navigate,
			prefetch,
			resolveHref,
		}),
		[routerLoc.pathname, routerLoc.search, routerLoc.hash, match?.params, query, isPending, mountPrefix]
	)

	const GlobalLayout = props.GlobalLayout
	const locKey = `${routerLoc.pathname}${routerLoc.search}${routerLoc.hash}`

	const resetLoadError = () => {
		if (match) {
			pageModuleCache.delete(match.route.importPage)
			lazyRouteViewCache.delete(match.route)
		}
		if (props.layouts) {
			for (const loader of Object.values(props.layouts)) {
				layoutModuleCache.delete(loader)
			}
		}
		setRetryNonce((n) => n + 1)
	}

	const fallbackElement = (
		<DelayedFallback delayMs={loadingDelayMs}>{props.loading ?? <DefaultLoading />}</DelayedFallback>
	)

	const body =
		!match || !LazyRouteView ? (
			<>
				{props.notFound ?? <DefaultNotFound />}
				<RouteCommitEffect locKey={locKey} onCommit={flushPendingScroll} />
			</>
		) : (
			<Suspense fallback={fallbackElement}>
				<LazyRouteView />
				<RouteCommitEffect locKey={locKey} onCommit={flushPendingScroll} />
			</Suspense>
		)

	const layoutContent = GlobalLayout ? (
		<Suspense fallback={fallbackElement}>
			<GlobalLayout>{body}</GlobalLayout>
		</Suspense>
	) : (
		body
	)

	return (
		<RouterContext.Provider value={ctxValue}>
			<LoaderNavigatedContext.Provider value={routerLoc.hasNavigated}>
				<LoaderDataContext.Provider value={loaderContextValue}>
					<RouterErrorBoundary
						fallback={props.errorBoundary ?? props.error}
						resetKey={`${routerLoc.pathname}${routerLoc.search}`}
						onReset={resetLoadError}
					>
						{layoutContent}
					</RouterErrorBoundary>
				</LoaderDataContext.Provider>
			</LoaderNavigatedContext.Provider>
		</RouterContext.Provider>
	)
}
