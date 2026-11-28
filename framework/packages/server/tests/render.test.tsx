import { afterAll, describe, expect, it } from 'bun:test'
import React, { Suspense, createContext, use, useContext } from 'react'
import { Elysia } from 'elysia'
import path from 'node:path'
import os from 'node:os'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { useParams } from '@dex/router/client'
import {
	IsrCache,
	createDexRenderer,
	dexSpaFallback,
	escapeJsonForScript,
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
		const LoaderDataContext = createContext<any>(undefined)
		let counter = 0

		function ShellLayout({ children }: { children: React.ReactNode }) {
			return <main data-layout="global">{children}</main>
		}

		function SsrPage() {
			const data = useContext(LoaderDataContext)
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
			LoaderDataContext,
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
		expect(html1).toContain('<main data-layout="global">')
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
		const LoaderDataContext = createContext<any>(undefined)
		const isrCache = new IsrCache()
		let version = 0

		function PostsPage() {
			const data = useContext(LoaderDataContext)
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
			LoaderDataContext,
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
})
