import { afterAll, describe, expect, it, spyOn } from 'bun:test'
import React, { Suspense, use } from 'react'
import { prerender } from 'react-dom/static'
import { Elysia } from 'elysia'
import path from 'node:path'
import os from 'node:os'
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import {
	LoaderDataContext,
	RouterContext,
	createStaticRouterState,
	useLoaderData,
	useParams,
} from '@dex/router/client'
import {
	IsrCache,
	createDexRenderer,
	dexSpaFallback,
	escapeJsonForScript,
	injectHeadMeta,
} from '../src/index'

describe('SSR / ISR / PPR server rendering', () => {
	const tmpDir = path.join(os.tmpdir(), `dex-render-test-${Date.now()}`)
	mkdirSync(tmpDir, { recursive: true })
	const indexHtmlPath = path.join(tmpDir, 'index.html')
	writeFileSync(
		indexHtmlPath,
		'<!DOCTYPE html><html><head><title>Default App</title></head><body><div id="root"></div><script type="module" src="/assets/client.js"></script></body></html>'
	)

	afterAll(() => {
		rmSync(tmpDir, { recursive: true, force: true })
	})

	it('escapes dangerous HTML/script characters in escapeJsonForScript', () => {
		const serialized = escapeJsonForScript({
			html: '</script><script>alert(1)</script>',
			amp: 'a&b',
			sep: 'x\u2028y\u2029z',
		})
		expect(serialized).not.toContain('</script>')
		expect(serialized).toContain('\\u003c/script\\u003e')
		expect(serialized).toContain('\\u0026')
		expect(serialized).toContain('\\u2028')
		expect(serialized).toContain('\\u2029')
	})

	it('SSR: runs per-request loader, escapes XSS payload, injects metadata, and sets x-dex-render: ssr', async () => {
		let counter = 0

		function ShellLayout({ children }: { children: React.ReactNode }) {
			return <main data-layout="global">{children}</main>
		}

		function SsrPage() {
			const data = useLoaderData<{ count: number }>()
			const params = useParams<{ id: string }>()
			return (
				<section>
					<h1>Item {params.id}</h1>
					<p data-testid="count">count={data.count}</p>
				</section>
			)
		}

		const routes = [
			{
				file: 'items/[id].tsx',
				path: '/items/:id',
				segments: [
					{ kind: 'static', value: 'items' },
					{ kind: 'param', name: 'id' },
				],
				importPage: async () => ({
					default: SsrPage,
					metadata: {
						title: 'SSR Item Page',
						renderStrategy: 'ssr',
					},
					loader: async ({ params }: any) => {
						counter += 1
						return {
							count: counter,
							id: params.id,
							payload: '</script><script>alert("xss")</script>',
						}
					},
				}),
			},
		]

		const renderer = createDexRenderer({
			routes,
			indexHtmlPath,
			GlobalLayout: ShellLayout,
		})

		const app = new Elysia().use(
			dexSpaFallback({
				indexHtmlPath,
				renderRoute: renderer.renderRoute,
			})
		)

		const res1 = await app.handle(
			new Request('http://localhost/items/42', { headers: { accept: 'text/html' } })
		)
		expect(res1.status).toBe(200)
		expect(res1.headers.get('x-dex-render')).toBe('ssr')
		expect(res1.headers.get('cache-control')).toBe('no-store')
		expect(res1.headers.get('content-type')).toContain('text/html')

		const html1 = await res1.text()
		expect(html1).toContain('<title>SSR Item Page</title>')
		expect(html1).toContain('<main data-layout="global"><!--$-->')
		expect(html1).toContain('Item <!-- -->42</h1>')
		expect(html1).toContain('count=<!-- -->1</p>')
		expect(html1).toContain('<script id="__dex-loader-data" type="application/json">')
		expect(html1).toContain('\\u003c/script\\u003e\\u003cscript\\u003ealert(\\"xss\\")\\u003c/script\\u003e')
		expect(html1).not.toContain('</script><script>alert')

		const res2 = await app.handle(
			new Request('http://localhost/items/42', { headers: { accept: 'text/html' } })
		)
		expect(res2.status).toBe(200)
		expect(res2.headers.get('x-dex-render')).toBe('ssr')
		const html2 = await res2.text()
		expect(html2).toContain('count=<!-- -->2</p>')
	})

	it('ISR: handles MISS -> HIT -> STALE (background regen) -> HIT -> revalidatePath -> MISS', async () => {
		const isrCache = new IsrCache()
		let version = 0

		function PostsPage() {
			const data = useLoaderData<{ version: string }>()
			return <article data-version={data.version}>Version {data.version}</article>
		}

		const routes = [
			{
				file: 'posts.tsx',
				path: '/posts',
				segments: [{ kind: 'static', value: 'posts' }],
				importPage: async () => ({
					default: PostsPage,
					metadata: {
						title: 'ISR Posts',
						renderStrategy: 'isr',
						revalidate: 0.05,
					},
					loader: async () => {
						version += 1
						return { version: `v${version}` }
					},
				}),
			},
		]

		const renderer = createDexRenderer({
			routes,
			indexHtmlPath,
			isrCache,
		})

		const app = new Elysia().use(
			dexSpaFallback({
				indexHtmlPath,
				renderRoute: renderer.renderRoute,
			})
		)

		// Request 1: MISS (v1)
		const res1 = await app.handle(
			new Request('http://localhost/posts', { headers: { accept: 'text/html' } })
		)
		expect(res1.status).toBe(200)
		expect(res1.headers.get('x-dex-render')).toBe('isr')
		expect(res1.headers.get('x-dex-cache')).toBe('MISS')
		expect(res1.headers.get('cache-control')).toContain('s-maxage=0.05')
		expect(await res1.text()).toContain('data-version="v1"')

		// Request 2: HIT (v1)
		const res2 = await app.handle(
			new Request('http://localhost/posts', { headers: { accept: 'text/html' } })
		)
		expect(res2.status).toBe(200)
		expect(res2.headers.get('x-dex-render')).toBe('isr')
		expect(res2.headers.get('x-dex-cache')).toBe('HIT')
		expect(await res2.text()).toContain('data-version="v1"')

		// Wait past revalidate: 0.05s (50ms)
		await Bun.sleep(70)

		// Request 3: STALE (returns v1 immediately and triggers background regen to v2)
		const res3 = await app.handle(
			new Request('http://localhost/posts', { headers: { accept: 'text/html' } })
		)
		expect(res3.status).toBe(200)
		expect(res3.headers.get('x-dex-render')).toBe('isr')
		expect(res3.headers.get('x-dex-cache')).toBe('STALE')
		expect(await res3.text()).toContain('data-version="v1"')

		// Wait ~30ms for background revalidation to finish
		await Bun.sleep(35)

		// Request 4: HIT (v2)
		const res4 = await app.handle(
			new Request('http://localhost/posts', { headers: { accept: 'text/html' } })
		)
		expect(res4.status).toBe(200)
		expect(res4.headers.get('x-dex-render')).toBe('isr')
		expect(res4.headers.get('x-dex-cache')).toBe('HIT')
		expect(await res4.text()).toContain('data-version="v2"')

		// Explicit revalidation -> Request 5 = MISS (v3)
		isrCache.revalidatePath('/posts')
		const res5 = await app.handle(
			new Request('http://localhost/posts', { headers: { accept: 'text/html' } })
		)
		expect(res5.status).toBe(200)
		expect(res5.headers.get('x-dex-render')).toBe('isr')
		expect(res5.headers.get('x-dex-cache')).toBe('MISS')
		expect(await res5.text()).toContain('data-version="v3"')
	})

	it('IsrCache deduplicates concurrent background revalidations', async () => {
		const cache = new IsrCache()
		let invocations = 0

		const fn = async () => {
			invocations += 1
			await Bun.sleep(20)
			return { html: '<html>fresh</html>', revalidateSec: 60 }
		}

		await Promise.all([
			cache.revalidateInBackground('/dedup', fn),
			cache.revalidateInBackground('/dedup', fn),
			cache.revalidateInBackground('/dedup', fn),
		])

		expect(invocations).toBe(1)
		expect(cache.get('/dedup')).toEqual({ html: '<html>fresh</html>', status: 'HIT' })
	})

	it('PPR: streams static shell immediately and streams resolved Suspense dynamic hole over HTTP', async () => {
		function DynamicHole({ promise }: { promise: Promise<string> }) {
			const resolved = use(promise)
			return <div data-hole="resolved">{resolved}</div>
		}

		function PprPage() {
			const asyncHolePromise = new Promise<string>((resolve) => {
				setTimeout(() => resolve('Dynamic Hole Content'), 35)
			})

			return (
				<div>
					<header>Static PPR Shell</header>
					<Suspense fallback={<div>Shell Fallback</div>}>
						<DynamicHole promise={asyncHolePromise} />
					</Suspense>
				</div>
			)
		}

		const routes = [
			{
				file: 'ppr.tsx',
				path: '/ppr',
				segments: [{ kind: 'static', value: 'ppr' }],
				importPage: async () => ({
					default: PprPage,
					metadata: {
						title: 'PPR Page',
						renderStrategy: 'ppr',
					},
				}),
			},
		]

		const renderer = createDexRenderer({
			routes,
			indexHtmlPath,
		})

		const app = new Elysia().use(
			dexSpaFallback({
				indexHtmlPath,
				renderRoute: renderer.renderRoute,
			})
		)

		const res = await app.handle(
			new Request('http://localhost/ppr', { headers: { accept: 'text/html' } })
		)
		expect(res.status).toBe(200)
		expect(res.headers.get('x-dex-render')).toBe('ppr')
		expect(res.headers.get('content-type')).toContain('text/html')

		const reader = res.body!.getReader()
		const decoder = new TextDecoder()
		const chunks: string[] = []
		while (true) {
			const { done, value } = await reader.read()
			if (done) break
			chunks.push(decoder.decode(value, { stream: true }))
		}
		chunks.push(decoder.decode())
		const fullHtml = chunks.join('')

		expect(chunks.length).toBeGreaterThanOrEqual(2)
		expect(fullHtml).toContain('<title>PPR Page</title>')
		expect(fullHtml).toContain('Static PPR Shell')
		expect(fullHtml).toContain('Shell Fallback')
		expect(fullHtml).toContain('Dynamic Hole Content')
		expect(fullHtml.indexOf('Shell Fallback')).toBeLessThan(
			fullHtml.indexOf('Dynamic Hole Content')
		)
	})

	it('PPR: streams shell and resumed Suspense hole over real TCP app.listen(0)', async () => {
		function DynamicHole({ promise }: { promise: Promise<string> }) {
			const resolved = use(promise)
			return <div data-hole="tcp-resolved">{resolved}</div>
		}

		function TcpPprPage() {
			const asyncHolePromise = new Promise<string>((resolve) => {
				setTimeout(() => resolve('TCP Dynamic Content'), 35)
			})

			return (
				<div>
					<header>TCP Static Shell</header>
					<Suspense fallback={<div>TCP Shell Fallback</div>}>
						<DynamicHole promise={asyncHolePromise} />
					</Suspense>
				</div>
			)
		}

		const routes = [
			{
				file: 'ppr-tcp.tsx',
				path: '/ppr-tcp',
				segments: [{ kind: 'static', value: 'ppr-tcp' }],
				importPage: async () => ({
					default: TcpPprPage,
					metadata: {
						title: 'TCP PPR Page',
						renderStrategy: 'ppr',
					},
				}),
			},
		]

		const renderer = createDexRenderer({ routes, indexHtmlPath })
		const app = new Elysia().use(
			dexSpaFallback({
				indexHtmlPath,
				renderRoute: renderer.renderRoute,
			})
		)

		try {
			app.listen(0)
			const port = app.server!.port
			const res = await fetch(`http://127.0.0.1:${port}/ppr-tcp`, {
				headers: { accept: 'text/html' },
			})
			expect(res.status).toBe(200)
			expect(res.headers.get('x-dex-render')).toBe('ppr')
			expect(res.headers.get('content-type')).toContain('text/html')

			const reader = res.body!.getReader()
			const decoder = new TextDecoder()
			const chunks: string[] = []
			while (true) {
				const { done, value } = await reader.read()
				if (done) break
				chunks.push(decoder.decode(value, { stream: true }))
			}
			chunks.push(decoder.decode())
			const fullHtml = chunks.join('')

			expect(chunks.length).toBeGreaterThanOrEqual(2)
			expect(chunks[0]).toContain('TCP Static Shell')
			expect(chunks[0]).toContain('TCP Shell Fallback')
			expect(fullHtml).toContain('<title>TCP PPR Page</title>')
			expect(fullHtml).toContain('TCP Dynamic Content')
			expect(fullHtml.indexOf('TCP Shell Fallback')).toBeLessThan(
				fullHtml.indexOf('TCP Dynamic Content')
			)
		} finally {
			if (app.server) {
				await app.stop(true).catch(() => {})
			}
		}
	})

	it('falls back to SPA index.html when route strategy is spa or unmatched', async () => {
		function SpaPage() {
			return <div>Client Only</div>
		}

		const routes = [
			{
				file: 'spa-only.tsx',
				path: '/spa-only',
				segments: [{ kind: 'static', value: 'spa-only' }],
				importPage: async () => ({
					default: SpaPage,
					metadata: { renderStrategy: 'spa' },
				}),
			},
		]

		const renderer = createDexRenderer({
			routes,
			indexHtmlPath,
		})

		const app = new Elysia().use(
			dexSpaFallback({
				indexHtmlPath,
				renderRoute: renderer.renderRoute,
			})
		)

		const res = await app.handle(
			new Request('http://localhost/spa-only', { headers: { accept: 'text/html' } })
		)
		expect(res.status).toBe(200)
		expect(res.headers.get('x-dex-render')).toBeNull()
		expect(await res.text()).toContain('<div id="root"></div>')
	})

	it('IsrCache enforces maxEntries with LRU eviction and refreshes order on get hit', () => {
		const cache = new IsrCache({ maxEntries: 2 })
		cache.set('/a', '<html>A</html>', 60)
		cache.set('/b', '<html>B</html>', 60)

		// Access /a so /b becomes the least recently used entry
		expect(cache.get('/a')).toEqual({ html: '<html>A</html>', status: 'HIT' })

		// Adding /c evicts /b while keeping /a and /c
		cache.set('/c', '<html>C</html>', 60)
		expect(cache.get('/b')).toBeNull()
		expect(cache.get('/a')?.html).toBe('<html>A</html>')
		expect(cache.get('/c')?.html).toBe('<html>C</html>')

		// Updating an existing key refreshes it without evicting /a
		cache.set('/c', '<html>C2</html>', 60)
		expect(cache.get('/a')?.html).toBe('<html>A</html>')
		expect(cache.get('/c')?.html).toBe('<html>C2</html>')
	})

	it('PPR (build-time shell): streams prelude.html and resumes Suspense holes via React 19.2 resume()', async () => {
		function DynamicGreeting() {
			const data = useLoaderData<{ user: string }>()
			return <div data-resumed="true">Welcome back, {data?.user}</div>
		}

		function PrerenderedPprPage() {
			return (
				<div>
					<header>Build-time Static Shell</header>
					<Suspense fallback={<div>Loading greeting...</div>}>
						<DynamicGreeting />
					</Suspense>
				</div>
			)
		}

		// Simulate build-time React 19.2 prerender() with aborted unresolved Suspense
		const pprDir = path.join(tmpDir, 'ppr-shells')
		const routeShellDir = path.join(pprDir, 'ppr-resume')
		mkdirSync(routeShellDir, { recursive: true })

		const ac = new AbortController()
		setTimeout(() => ac.abort(), 5)
		const buildTree = (
			<RouterContext.Provider value={createStaticRouterState('/ppr-resume', {})}>
				<LoaderDataContext.Provider value={new Promise(() => {})}>
					<Suspense fallback={null}>
						<PrerenderedPprPage />
					</Suspense>
				</LoaderDataContext.Provider>
			</RouterContext.Provider>
		)
		const { prelude, postponed } = await prerender(buildTree, {
			signal: ac.signal,
			onError(err) {
				if ((err as any)?.name !== 'AbortError') console.error(err)
			},
		})
		expect(postponed).not.toBeNull()
		const preludeHtml = await new Response(prelude).text()
		writeFileSync(path.join(routeShellDir, 'prelude.html'), preludeHtml)
		writeFileSync(path.join(routeShellDir, 'postponed.json'), JSON.stringify(postponed))

		let reqCount = 0
		const routes = [
			{
				file: 'ppr-resume.tsx',
				path: '/ppr-resume',
				segments: [{ kind: 'static', value: 'ppr-resume' }],
				importPage: async () => ({
					default: PrerenderedPprPage,
					metadata: {
						title: 'PPR Resumed Page',
						renderStrategy: 'ppr',
					},
					loader: async () => {
						reqCount += 1
						await Bun.sleep(20)
						return { user: `Alice#${reqCount}` }
					},
				}),
			},
		]

		const renderer = createDexRenderer({
			routes,
			indexHtmlPath,
			pprDir,
		})

		const app = new Elysia().use(
			dexSpaFallback({
				indexHtmlPath,
				renderRoute: renderer.renderRoute,
			})
		)

		const res = await app.handle(
			new Request('http://localhost/ppr-resume', { headers: { accept: 'text/html' } })
		)
		expect(res.status).toBe(200)
		expect(res.headers.get('x-dex-render')).toBe('ppr')
		expect(res.headers.get('x-dex-ppr')).toBe('resume')

		const reader = res.body!.getReader()
		const decoder = new TextDecoder()
		const chunks: string[] = []
		while (true) {
			const { done, value } = await reader.read()
			if (done) break
			chunks.push(decoder.decode(value, { stream: true }))
		}
		chunks.push(decoder.decode())
		const fullHtml = chunks.join('')

		expect(chunks.length).toBeGreaterThanOrEqual(2)
		expect(chunks[0]).toContain('Build-time Static Shell')
		expect(chunks[0]).toContain('Loading greeting...')
		expect(fullHtml).toContain('<title>PPR Resumed Page</title>')
		expect(fullHtml).toContain('Welcome back, <!-- -->Alice#1')
		expect(fullHtml).toContain('$RC(')
		expect(fullHtml).toContain('__dex-loader-data')
	})

	it('PPR (dev mode without pprDir): does not block static shell on slow loader()', async () => {
		function SlowHole() {
			const data = use(useLoaderData<Promise<{ text: string }>>())
			return <p>{data.text}</p>
		}

		function DevPprPage() {
			return (
				<div>
					<header>Immediate Dev Shell</header>
					<Suspense fallback={<span>Skeleton</span>}>
						<SlowHole />
					</Suspense>
				</div>
			)
		}

		const routes = [
			{
				file: 'ppr-dev.tsx',
				path: '/ppr-dev',
				segments: [{ kind: 'static', value: 'ppr-dev' }],
				importPage: async () => ({
					default: DevPprPage,
					metadata: { renderStrategy: 'ppr' },
					loader: async () => {
						await Bun.sleep(60)
						return { text: 'Loaded After Shell' }
					},
				}),
			},
		]

		const renderer = createDexRenderer({ routes, indexHtmlPath })
		const startedAt = performance.now()
		const res = await renderer.renderRoute({
			pathname: '/ppr-dev',
			url: new URL('http://localhost/ppr-dev'),
			request: new Request('http://localhost/ppr-dev'),
		})
		const headersElapsedMs = performance.now() - startedAt
		expect(res).not.toBeNull()
		expect(headersElapsedMs).toBeLessThan(45)

		const html = await res!.text()
		expect(html).toContain('Immediate Dev Shell')
		expect(html).toContain('Skeleton')
		expect(html).toContain('Loaded After Shell')
	})

	it('/__dex/data?path=... returns loader JSON, handles no-loader routes, and rejects missing path', async () => {
		const routes = [
			{
				file: 'items/[id].tsx',
				path: '/items/:id',
				segments: [
					{ kind: 'static', value: 'items' },
					{ kind: 'param', name: 'id' },
				],
				importPage: async () => ({
					default: () => <div>Item</div>,
					metadata: { renderStrategy: 'ssr' },
					loader: async ({ params, query }: any) => ({
						id: params.id,
						tab: query.get('tab'),
					}),
				}),
			},
			{
				file: 'static-page.tsx',
				path: '/static-page',
				segments: [{ kind: 'static', value: 'static-page' }],
				importPage: async () => ({
					default: () => <div>Static</div>,
					metadata: { renderStrategy: 'ssr' },
				}),
			},
		]

		const renderer = createDexRenderer({ routes, indexHtmlPath })
		const app = new Elysia().use(
			dexSpaFallback({
				indexHtmlPath,
				renderRoute: renderer.renderRoute,
				loadRouteData: renderer.loadRouteData,
			})
		)

		const resWithLoader = await app.handle(
			new Request('http://localhost/__dex/data?path=%2Fitems%2F99%3Ftab%3Dspecs', {
				headers: { accept: 'application/json' },
			})
		)
		expect(resWithLoader.status).toBe(200)
		expect(await resWithLoader.json()).toEqual({
			hasLoader: true,
			data: { id: '99', tab: 'specs' },
		})

		const resNoLoader = await app.handle(
			new Request('http://localhost/__dex/data?path=/static-page', {
				headers: { accept: 'application/json' },
			})
		)
		expect(resNoLoader.status).toBe(200)
		expect(await resNoLoader.json()).toEqual({ hasLoader: false })

		const resMissingRoute = await app.handle(
			new Request('http://localhost/__dex/data?path=/nonexistent')
		)
		expect(resMissingRoute.status).toBe(404)
		expect(await resMissingRoute.json()).toEqual({ hasLoader: false })

		const resMissingQuery = await app.handle(new Request('http://localhost/__dex/data'))
		expect(resMissingQuery.status).toBe(400)

		const resExternalOrigin = await app.handle(
			new Request('http://localhost/__dex/data?path=https://evil.com/foo')
		)
		expect(resExternalOrigin.status).toBe(400)

		const resProtocolRelative = await app.handle(
			new Request('http://localhost/__dex/data?path=//evil.com/foo')
		)
		expect(resProtocolRelative.status).toBe(400)

		const resMalformedUrl = await app.handle(
			new Request('http://localhost/__dex/data?path=http://[::1')
		)
		expect(resMalformedUrl.status).toBe(400)

		const directBad = await renderer.loadRouteData({
			pathname: '/__dex/data',
			url: new URL('http://localhost/__dex/data?path=https://evil.com/foo'),
			request: new Request('http://localhost/__dex/data?path=https://evil.com/foo'),
		})
		expect(directBad.status).toBe(400)
	})

	it('ISR: separates cache entries by allowlisted query string, strips unallowlisted params by default, and cleans up versions on LRU eviction', async () => {
		const isrCache = new IsrCache({ maxEntries: 2 })
		let calls = 0

		function ItemsPage() {
			const data = useLoaderData<{ page: string; utm: string | null; seq: number }>()
			return (
				<div data-page={data.page} data-utm={data.utm ?? 'none'} data-seq={data.seq}>
					Page {data.page}
				</div>
			)
		}

		const routes = [
			{
				file: 'items.tsx',
				path: '/items',
				segments: [{ kind: 'static', value: 'items' }],
				importPage: async () => ({
					default: ItemsPage,
					metadata: { renderStrategy: 'isr', revalidate: 60 },
					loader: async ({ query }: any) => {
						calls += 1
						return {
							page: query.get('page') ?? 'none',
							utm: query.get('utm_source'),
							seq: calls,
						}
					},
				}),
			},
		]

		// Default renderer (no isrCacheQueryParams) strips all query strings to prevent cache-eviction DoS
		const defaultIsrCache = new IsrCache({ maxEntries: 2 })
		const defaultRenderer = createDexRenderer({ routes, indexHtmlPath, isrCache: defaultIsrCache })
		const defaultApp = new Elysia().use(
			dexSpaFallback({ indexHtmlPath, renderRoute: defaultRenderer.renderRoute })
		)

		const dRes1 = await defaultApp.handle(
			new Request('http://localhost/items?page=1&cb=alpha', { headers: { accept: 'text/html' } })
		)
		expect(dRes1.status).toBe(200)
		expect(dRes1.headers.get('x-dex-cache')).toBe('MISS')
		const dHtml1 = await dRes1.text()
		expect(dHtml1).toContain('data-page="none"')
		expect(dHtml1).toContain('data-utm="none"')

		// Arbitrary cache-busting query string hits the same cached entry instead of evicting
		const dRes2 = await defaultApp.handle(
			new Request('http://localhost/items?page=99&cb=beta&utm_source=ads', {
				headers: { accept: 'text/html' },
			})
		)
		expect(dRes2.status).toBe(200)
		expect(dRes2.headers.get('x-dex-cache')).toBe('HIT')
		expect(calls).toBe(1)

		// Explicit allowlist separates cache entries only for allowlisted params
		calls = 0
		const renderer = createDexRenderer({
			routes,
			indexHtmlPath,
			isrCache,
			isrCacheQueryParams: ['page'],
		})
		const app = new Elysia().use(
			dexSpaFallback({ indexHtmlPath, renderRoute: renderer.renderRoute })
		)

		const res1 = await app.handle(
			new Request('http://localhost/items?page=1&utm_source=evil1', {
				headers: { accept: 'text/html' },
			})
		)
		expect(res1.status).toBe(200)
		expect(res1.headers.get('x-dex-cache')).toBe('MISS')
		const html1 = await res1.text()
		expect(html1).toContain('data-page="1"')
		expect(html1).toContain('data-utm="none"')

		const res2 = await app.handle(
			new Request('http://localhost/items?page=2&utm_source=evil2', {
				headers: { accept: 'text/html' },
			})
		)
		expect(res2.status).toBe(200)
		expect(res2.headers.get('x-dex-cache')).toBe('MISS')
		expect(await res2.text()).toContain('data-page="2"')

		const res1Hit = await app.handle(
			new Request('http://localhost/items?page=1&utm_source=different', {
				headers: { accept: 'text/html' },
			})
		)
		expect(res1Hit.headers.get('x-dex-cache')).toBe('HIT')
		expect(await res1Hit.text()).toContain('data-page="1"')

		const res2Hit = await app.handle(
			new Request('http://localhost/items?page=2', { headers: { accept: 'text/html' } })
		)
		expect(res2Hit.headers.get('x-dex-cache')).toBe('HIT')
		expect(await res2Hit.text()).toContain('data-page="2"')
		expect(calls).toBe(2)

		// Revalidate /items?page=2 observably: next request misses cache and re-runs loader
		isrCache.revalidatePath('/items?page=2')
		expect(isrCache.get('localhost/items?page=2')).toBeNull()
		const res2Revalidated = await app.handle(
			new Request('http://localhost/items?page=2', { headers: { accept: 'text/html' } })
		)
		expect(res2Revalidated.status).toBe(200)
		expect(res2Revalidated.headers.get('x-dex-cache')).toBe('MISS')
		expect(await res2Revalidated.text()).toContain('data-page="2"')
		expect(calls).toBe(3)

		// Refresh page=1 so page=2 is LRU, then render page=3 to evict page=2 (maxEntries=2)
		const res1Refresh = await app.handle(
			new Request('http://localhost/items?page=1', { headers: { accept: 'text/html' } })
		)
		expect(res1Refresh.headers.get('x-dex-cache')).toBe('HIT')

		const res3 = await app.handle(
			new Request('http://localhost/items?page=3', { headers: { accept: 'text/html' } })
		)
		expect(res3.status).toBe(200)
		expect(res3.headers.get('x-dex-cache')).toBe('MISS')
		expect(await res3.text()).toContain('data-page="3"')
		expect(calls).toBe(4)

		// Observable LRU state: page=1 and page=3 are still cached (HIT), page=2 was evicted (MISS)
		expect(
			(await app.handle(new Request('http://localhost/items?page=1', { headers: { accept: 'text/html' } }))).headers.get('x-dex-cache')
		).toBe('HIT')
		expect(
			(await app.handle(new Request('http://localhost/items?page=3', { headers: { accept: 'text/html' } }))).headers.get('x-dex-cache')
		).toBe('HIT')
		const res2Evicted = await app.handle(
			new Request('http://localhost/items?page=2', { headers: { accept: 'text/html' } })
		)
		expect(res2Evicted.headers.get('x-dex-cache')).toBe('MISS')
		expect(calls).toBe(5)

		// Revalidating while getOrRender is in-flight prevents stale render from populating cache
		let releaseInFlight!: () => void
		const inFlightGate = new Promise<void>((resolve) => {
			releaseInFlight = resolve
		})
		const pendingRender = isrCache.getOrRender('localhost/items?page=99', async () => {
			await inFlightGate
			return { html: '<html>stale-99</html>', revalidateSec: 60 }
		})
		isrCache.revalidatePath('/items?page=99')
		releaseInFlight()
		await pendingRender
		expect(isrCache.get('localhost/items?page=99')).toBeNull()
	})

	it('throws explicit errors on unknown renderStrategy, missing default export, dynamic layout error, and loader failure', async () => {
		const routes = [
			{
				file: 'bad-strategy.tsx',
				path: '/bad-strategy',
				segments: [{ kind: 'static', value: 'bad-strategy' }],
				importPage: async () => ({
					default: () => <div />,
					metadata: { renderStrategy: 'unknown-mode' },
				}),
			},
			{
				file: 'no-default.tsx',
				path: '/no-default',
				segments: [{ kind: 'static', value: 'no-default' }],
				importPage: async () => ({
					metadata: { renderStrategy: 'ssr' },
				}),
			},
			{
				file: 'bad-layout.tsx',
				path: '/bad-layout',
				segments: [{ kind: 'static', value: 'bad-layout' }],
				importPage: async () => ({
					default: () => <div />,
					metadata: { renderStrategy: 'ssr' },
					layout: () => {
						throw new Error('layout selector exploded')
					},
				}),
			},
			{
				file: 'boom-ssr.tsx',
				path: '/boom-ssr',
				segments: [{ kind: 'static', value: 'boom-ssr' }],
				importPage: async () => ({
					default: () => <div />,
					metadata: { renderStrategy: 'ssr' },
					loader: async () => {
						throw new Error('SSR loader failed')
					},
				}),
			},
			{
				file: 'boom-isr.tsx',
				path: '/boom-isr',
				segments: [{ kind: 'static', value: 'boom-isr' }],
				importPage: async () => ({
					default: () => <div />,
					metadata: { renderStrategy: 'isr' },
					loader: async () => {
						throw new Error('ISR loader failed')
					},
				}),
			},
		]

		const renderer = createDexRenderer({ routes, indexHtmlPath })
		const app = new Elysia().use(
			dexSpaFallback({
				indexHtmlPath,
				renderRoute: renderer.renderRoute,
			})
		)

		await expect(
			renderer.renderRoute({
				pathname: '/bad-strategy',
				url: new URL('http://localhost/bad-strategy'),
				request: new Request('http://localhost/bad-strategy'),
			})
		).rejects.toThrow('Unknown renderStrategy "unknown-mode"')

		const badStrategyRes = await app.handle(
			new Request('http://localhost/bad-strategy', { headers: { accept: 'text/html' } })
		)
		expect(badStrategyRes.status).toBe(500)

		await expect(
			renderer.renderRoute({
				pathname: '/no-default',
				url: new URL('http://localhost/no-default'),
				request: new Request('http://localhost/no-default'),
			})
		).rejects.toThrow('Missing default component export')

		const noDefaultRes = await app.handle(
			new Request('http://localhost/no-default', { headers: { accept: 'text/html' } })
		)
		expect(noDefaultRes.status).toBe(500)

		const errorSpy = spyOn(console, 'error').mockImplementation(() => {})
		try {
			await expect(
				renderer.renderRoute({
					pathname: '/bad-layout',
					url: new URL('http://localhost/bad-layout'),
					request: new Request('http://localhost/bad-layout'),
				})
			).rejects.toThrow('layout selector exploded')

			const badLayoutRes = await app.handle(
				new Request('http://localhost/bad-layout', { headers: { accept: 'text/html' } })
			)
			expect(badLayoutRes.status).toBe(500)

			await expect(
				renderer.renderRoute({
					pathname: '/boom-ssr',
					url: new URL('http://localhost/boom-ssr'),
					request: new Request('http://localhost/boom-ssr'),
				})
			).rejects.toThrow('SSR loader failed')

			const boomSsrRes = await app.handle(
				new Request('http://localhost/boom-ssr', { headers: { accept: 'text/html' } })
			)
			expect(boomSsrRes.status).toBe(500)

			await expect(
				renderer.renderRoute({
					pathname: '/boom-isr',
					url: new URL('http://localhost/boom-isr'),
					request: new Request('http://localhost/boom-isr'),
				})
			).rejects.toThrow('ISR loader failed')

			const boomIsrRes = await app.handle(
				new Request('http://localhost/boom-isr', { headers: { accept: 'text/html' } })
			)
			expect(boomIsrRes.status).toBe(500)
		} finally {
			errorSpy.mockRestore()
		}
	})

	it('SSR: returns HTTP 500 (not 200) when a page component throws during render', async () => {
		const errorSpy = spyOn(console, 'error').mockImplementation(() => {})
		const prevEnv = process.env.NODE_ENV
		try {
			function BrokenSsrPage() {
				throw new Error('SSR component render crash')
			}

			const routes = [
				{
					file: 'broken-ssr.tsx',
					path: '/broken-ssr',
					segments: [{ kind: 'static', value: 'broken-ssr' }],
					importPage: async () => ({
						default: BrokenSsrPage,
						metadata: { renderStrategy: 'ssr' },
					}),
				},
			]

			const renderer = createDexRenderer({ routes, indexHtmlPath })
			await expect(
				renderer.renderRoute({
					pathname: '/broken-ssr',
					url: new URL('http://localhost/broken-ssr'),
					request: new Request('http://localhost/broken-ssr'),
				})
			).rejects.toThrow('SSR component render crash')

			const app = new Elysia().use(
				dexSpaFallback({
					indexHtmlPath,
					renderRoute: renderer.renderRoute,
				})
			)

			process.env.NODE_ENV = 'production'
			const prodRes = await app.handle(
				new Request('http://localhost/broken-ssr', { headers: { accept: 'text/html' } })
			)
			expect(prodRes.status).toBe(500)
			expect(prodRes.status).not.toBe(200)

			process.env.NODE_ENV = 'development'
			const devRes = await app.handle(
				new Request('http://localhost/broken-ssr', { headers: { accept: 'text/html' } })
			)
			expect(devRes.status).toBe(500)
		} finally {
			process.env.NODE_ENV = prevEnv
			errorSpy.mockRestore()
		}
	})

	it('PPR: resolvePprArtifacts rejects symlinked route directories and symlinked artifact files escaping pprDir', async () => {
		const outsideDir = path.join(tmpDir, 'ppr-outside')
		const pprDir = path.join(tmpDir, 'ppr-safe-root')
		mkdirSync(outsideDir, { recursive: true })
		mkdirSync(path.join(pprDir, 'file-sym'), { recursive: true })

		writeFileSync(path.join(outsideDir, 'prelude.html'), '<div>OUTSIDE_SECRET_PRELUDE</div>')
		writeFileSync(path.join(outsideDir, 'postponed.json'), 'null')

		// Case 1: symlinked route directory inside pprDir
		symlinkSync(outsideDir, path.join(pprDir, 'dir-sym'))
		// Case 2: real route directory with symlinked prelude.html and postponed.json
		symlinkSync(path.join(outsideDir, 'prelude.html'), path.join(pprDir, 'file-sym', 'prelude.html'))
		symlinkSync(path.join(outsideDir, 'postponed.json'), path.join(pprDir, 'file-sym', 'postponed.json'))

		function SafePprPage() {
			return <div>SAFE_FALLBACK_RENDER</div>
		}

		const routes = [
			{
				file: 'dir-sym.tsx',
				path: '/dir-sym',
				segments: [{ kind: 'static', value: 'dir-sym' }],
				importPage: async () => ({
					default: SafePprPage,
					metadata: { renderStrategy: 'ppr' },
				}),
			},
			{
				file: 'file-sym.tsx',
				path: '/file-sym',
				segments: [{ kind: 'static', value: 'file-sym' }],
				importPage: async () => ({
					default: SafePprPage,
					metadata: { renderStrategy: 'ppr' },
				}),
			},
		]

		const renderer = createDexRenderer({ routes, indexHtmlPath, pprDir })

		for (const routePath of ['/dir-sym', '/file-sym']) {
			const res = await renderer.renderRoute({
				pathname: routePath,
				url: new URL(`http://localhost${routePath}`),
				request: new Request(`http://localhost${routePath}`),
			})
			expect(res).not.toBeNull()
			expect(res!.status).toBe(200)
			expect(res!.headers.get('x-dex-ppr')).toBeNull()
			const html = await res!.text()
			expect(html).not.toContain('OUTSIDE_SECRET_PRELUDE')
			expect(html).toContain('SAFE_FALLBACK_RENDER')
		}
	})

	it('ISR: strips Cookie/Authorization/Proxy-Authorization headers and deduplicates concurrent MISS requests', async () => {
		const isrCache = new IsrCache()
		let loaderRuns = 0
		const seenHeaders: Array<{ cookie: string | null; auth: string | null; proxyAuth: string | null; accept: string | null }> = []

		function DedupPage() {
			const data = useLoaderData<{ runs: number }>()
			return <div data-runs={data.runs}>Runs: {data.runs}</div>
		}

		const routes = [
			{
				file: 'dedup.tsx',
				path: '/dedup-miss',
				segments: [{ kind: 'static', value: 'dedup-miss' }],
				importPage: async () => ({
					default: DedupPage,
					metadata: { renderStrategy: 'isr', revalidate: 60 },
					loader: async ({ request, cookies }: any) => {
						loaderRuns += 1
						seenHeaders.push({
							cookie: request.headers.get('cookie'),
							auth: request.headers.get('authorization'),
							proxyAuth: request.headers.get('proxy-authorization'),
							accept: request.headers.get('accept'),
						})
						expect(cookies.get('session')).toBeNull()
						await Bun.sleep(25)
						return { runs: loaderRuns }
					},
				}),
			},
		]

		const renderer = createDexRenderer({ routes, indexHtmlPath, isrCache })
		const app = new Elysia().use(
			dexSpaFallback({ indexHtmlPath, renderRoute: renderer.renderRoute })
		)

		const responses = await Promise.all(
			Array.from({ length: 4 }, (_, i) =>
				app.handle(
					new Request('http://localhost/dedup-miss', {
						headers: {
							accept: 'text/html',
							cookie: `session=secret-cookie-${i}`,
							authorization: `Bearer secret-jwt-${i}`,
							'proxy-authorization': `Basic secret-proxy-${i}`,
						},
					})
				)
			)
		)

		expect(loaderRuns).toBe(1)
		expect(seenHeaders).toHaveLength(1)
		expect(seenHeaders[0]).toEqual({
			cookie: null,
			auth: null,
			proxyAuth: null,
			accept: 'text/html',
		})

		for (const res of responses) {
			expect(res.status).toBe(200)
			expect(res.headers.get('x-dex-cache')).toBe('MISS')
			const html = await res.text()
			expect(html).toContain('data-runs="1"')
			expect(html).not.toContain('secret-cookie')
			expect(html).not.toContain('secret-jwt')
			expect(html).not.toContain('secret-proxy')
		}
	})

	it('escapeJsonForScript safely handles BigInt, circular references, non-finite numbers, and __proto__', () => {
		const circular: Record<string, unknown> = {
			id: 9007199254740993n,
			badNum: Number.NaN,
			inf: Number.POSITIVE_INFINITY,
		}
		circular.self = circular
		const withProto = JSON.parse('{"__proto__":{"polluted":true},"ok":"yes"}')
		circular.nested = withProto

		const serialized = escapeJsonForScript(circular)
		const parsed = JSON.parse(serialized)
		expect(parsed.id).toBe('9007199254740993')
		expect(parsed.self).toBe('[Circular]')
		expect(parsed.badNum).toBeNull()
		expect(parsed.inf).toBeNull()
		expect(parsed.nested).toEqual({ ok: 'yes' })
		expect(({} as Record<string, unknown>).polluted).toBeUndefined()
	})

	it('splitIndexHtml handles nested <div> elements inside #root without misplacing closing tags', async () => {
		const nestedIndexPath = path.join(tmpDir, 'nested-root.html')
		writeFileSync(
			nestedIndexPath,
			'<!DOCTYPE html><html><head><title>Nested</title></head><body><div id="root"><div class="spinner"><div>Loading</div></div></div><script type="module" src="/assets/client.js"></script></body></html>'
		)

		const routes = [
			{
				file: 'nested-root.tsx',
				path: '/nested-root',
				segments: [{ kind: 'static', value: 'nested-root' }],
				importPage: async () => ({
					default: () => <main>Rendered App</main>,
					metadata: { renderStrategy: 'ssr' },
					loader: async () => ({ ready: true }),
				}),
			},
		]

		const renderer = createDexRenderer({ routes, indexHtmlPath: nestedIndexPath })
		const res = await renderer.renderRoute({
			pathname: '/nested-root',
			url: new URL('http://localhost/nested-root'),
			request: new Request('http://localhost/nested-root'),
		})
		expect(res).not.toBeNull()
		const html = await res!.text()
		expect(html).toContain('<div id="root"><!--$--><main>Rendered App</main><!--/$--></div><script type="module" src="/assets/client.js"></script>')
		expect(html).toContain('__dex-loader-data')
		expect(html).not.toContain('Loading</div></div><main>')
	})

	it('injectHeadMeta enforces strict http:/https: allowlist via isSafeMetaUrl', () => {
		const baseHtml = '<!DOCTYPE html><html><head><title>App</title></head><body></body></html>'

		const safeOut = injectHeadMeta(baseHtml, {
			url: 'https://example.com/posts/1',
			ogImage: 'http://cdn.example.com/cover.png',
			ogVideo: 'https://cdn.example.com/clip.mp4',
		})
		expect(safeOut).toContain('property="og:url" content="https://example.com/posts/1"')
		expect(safeOut).toContain('property="og:image" content="http://cdn.example.com/cover.png"')
		expect(safeOut).toContain('property="og:video" content="https://cdn.example.com/clip.mp4"')

		const unsafeOut = injectHeadMeta(baseHtml, {
			url: 'javascript:alert(1)',
			ogImage: 'data:text/html,<script>alert(1)</script>',
			ogVideo: 'vbscript:msgbox(1)',
		})
		expect(unsafeOut).not.toContain('og:url')
		expect(unsafeOut).not.toContain('og:image')
		expect(unsafeOut).not.toContain('twitter:image')
		expect(unsafeOut).not.toContain('og:video')
		expect(unsafeOut).not.toContain('javascript:')
		expect(unsafeOut).not.toContain('data:text/html')
		expect(unsafeOut).not.toContain('vbscript:')

		const controlAndRelativeOut = injectHeadMeta(baseHtml, {
			url: 'file:///etc/passwd',
			ogImage: '//evil.com/img.png',
			ogVideo: 'https://example.com/\nclip.mp4',
		})
		expect(controlAndRelativeOut).not.toContain('og:url')
		expect(controlAndRelativeOut).not.toContain('og:image')
		expect(controlAndRelativeOut).not.toContain('og:video')
	})
})
