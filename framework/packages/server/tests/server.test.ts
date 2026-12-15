import { afterAll, describe, expect, it, spyOn } from 'bun:test'
import { Elysia } from 'elysia'
import {
	buildGoogleFontsUrl,
	buildGoogleFontsUrls,
	dexAssetsRoute,
	dexDevReloadRouter,
	dexPrettyLogger,
	dexSpaFallback,
	dexStaticAssets,
	generateFontThemeCss,
	injectGoogleFonts,
	injectHeadMeta,
	listenOnAvailablePort,
	registerGracefulShutdown,
} from '../src/index'
import path from 'node:path'
import { mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import os from 'node:os'

describe('dexAssetsRoute', () => {
	const tmpDir = path.join(os.tmpdir(), `dex-test-assets-${Date.now()}`)
	mkdirSync(tmpDir, { recursive: true })
	writeFileSync(path.join(tmpDir, 'test.txt'), 'hello dex static assets')

	afterAll(() => {
		rmSync(tmpDir, { recursive: true, force: true })
	})

	const app = new Elysia().use(
		dexAssetsRoute({
			assetsDir: tmpDir,
		})
	)

	it('serves static assets under /assets/*', async () => {
		const res = await app.handle(new Request('http://localhost/assets/test.txt'))
		expect(res.status).toBe(200)
		const text = await res.text()
		expect(text).toBe('hello dex static assets')
	})

	it('blocks invalid asset paths attempting empty or invalid traversal', async () => {
		const res = await app.handle(new Request('http://localhost/assets/'))
		expect(res.status).toBe(400)

		const resBackslash = await app.handle(new Request('http://localhost/assets/%2e%2e%5csecret.txt'))
		expect(resBackslash.status).toBe(400)
	})
})

describe('dexSpaFallback', () => {
	const tmpDir = path.join(os.tmpdir(), `dex-test-spa-${Date.now()}`)
	mkdirSync(tmpDir, { recursive: true })
	const indexPath = path.join(tmpDir, 'index.html')
	writeFileSync(
		indexPath,
		'<!DOCTYPE html><html><head><title>App</title></head><body><div id="root"></div></body></html>'
	)

	const app = new Elysia().use(
		dexSpaFallback({
			indexHtmlPath: indexPath,
		})
	)

	it('returns index.html for page routes', async () => {
		const res = await app.handle(
			new Request('http://localhost/dashboard/settings', {
				headers: { accept: 'text/html' },
			})
		)
		expect(res.status).toBe(200)
		const html = await res.text()
		expect(html).toContain('<div id="root"></div>')
	})

	it('ignores api routes and assets', async () => {
		const resApi = await app.handle(
			new Request('http://localhost/api/users', {
				headers: { accept: 'text/html' },
			})
		)
		expect(resApi.status).toBe(404)

		const resAsset = await app.handle(
			new Request('http://localhost/assets/bundle.js', {
				headers: { accept: 'text/html' },
			})
		)
		expect(resAsset.status).toBe(404)
	})

	it('serves prerendered SSG file from buildDir or ssgDir before index.html fallback', async () => {
		const ssgTmp = path.join(os.tmpdir(), `dex-test-ssg-${Date.now()}`)
		const ssgDir = path.join(ssgTmp, '__ssg')
		mkdirSync(path.join(ssgTmp, 'about'), { recursive: true })
		mkdirSync(path.join(ssgDir, 'pricing'), { recursive: true })
		mkdirSync(ssgDir, { recursive: true })

		const rootHtml = path.join(ssgTmp, 'index.html')
		writeFileSync(rootHtml, '<!DOCTYPE html><html><head></head><body>SPA Root</body></html>')
		writeFileSync(
			path.join(ssgTmp, 'about', 'index.html'),
			'<!DOCTYPE html><html><head></head><body>SSG About</body></html>'
		)
		writeFileSync(
			path.join(ssgDir, 'pricing', 'index.html'),
			'<!DOCTYPE html><html><head></head><body>SSG Pricing</body></html>'
		)
		writeFileSync(
			path.join(ssgDir, 'index.html'),
			'<!DOCTYPE html><html><head></head><body>SSG Home</body></html>'
		)

		const ssgApp = new Elysia().use(
			dexSpaFallback({
				indexHtmlPath: rootHtml,
				ssgDir,
			})
		)

		try {
			const resHome = await ssgApp.handle(
				new Request('http://localhost/', { headers: { accept: 'text/html' } })
			)
			expect(resHome.status).toBe(200)
			expect(await resHome.text()).toContain('SSG Home')

			const resAbout = await ssgApp.handle(
				new Request('http://localhost/about', { headers: { accept: 'text/html' } })
			)
			expect(resAbout.status).toBe(200)
			expect(await resAbout.text()).toContain('SSG About')

			const resPricing = await ssgApp.handle(
				new Request('http://localhost/pricing/', { headers: { accept: 'text/html' } })
			)
			expect(resPricing.status).toBe(200)
			expect(await resPricing.text()).toContain('SSG Pricing')

			const resFallback = await ssgApp.handle(
				new Request('http://localhost/unknown/route', { headers: { accept: 'text/html' } })
			)
			expect(resFallback.status).toBe(200)
			expect(await resFallback.text()).toContain('SPA Root')
		} finally {
			rmSync(ssgTmp, { recursive: true, force: true })
		}
	})

	it('injects head metadata via injectHeadMeta and resolveHead', async () => {
		const baseHtml = '<!DOCTYPE html><html><head><title>Default</title></head><body></body></html>'
		const injected = injectHeadMeta(baseHtml, {
			title: 'About Us',
			description: 'Learn more about Dex',
			ogImage: 'https://example.com/og.png',
		})
		expect(injected).toContain('<title>About Us</title>')
		expect(injected).not.toContain('<title>Default</title>')
		expect(injected).toContain('<meta name="description" content="Learn more about Dex" />')
		expect(injected).toContain('<meta property="og:image" content="https://example.com/og.png" />')
		expect(injected).toContain('<meta name="twitter:card" content="summary_large_image" />')

		const headApp = new Elysia().use(
			dexSpaFallback({
				indexHtmlPath: indexPath,
				resolveHead: ({ pathname }) => ({
					title: `Page: ${pathname}`,
					description: 'Dynamic description',
				}),
			})
		)

		const res = await headApp.handle(
			new Request('http://localhost/docs', { headers: { accept: 'text/html' } })
		)
		expect(res.status).toBe(200)
		const html = await res.text()
		expect(html).toContain('<title>Page: /docs</title>')
		expect(html).toContain('<meta name="description" content="Dynamic description" />')
	})

	it('performs canonical 308 subdomain redirects when subdomains are configured', async () => {
		const subApp = new Elysia().use(
			dexSpaFallback({
				indexHtmlPath: indexPath,
				subdomains: { blog: '/blog' },
			})
		)

		const resRootToSub = await subApp.handle(
			new Request('https://example.com/blog/hello-world?ref=1', {
				headers: { host: 'example.com', accept: 'text/html' },
			})
		)
		expect(resRootToSub.status).toBe(308)
		expect(resRootToSub.headers.get('location')).toBe('https://blog.example.com/hello-world?ref=1')

		const resSubStripPrefix = await subApp.handle(
			new Request('https://blog.example.com/blog', {
				headers: { host: 'blog.example.com', accept: 'text/html' },
			})
		)
		expect(resSubStripPrefix.status).toBe(308)
		expect(resSubStripPrefix.headers.get('location')).toBe('https://blog.example.com/')

		// Without subdomains configured, /blog serves normal SPA fallback
		const resNoSub = await app.handle(
			new Request('https://example.com/blog', {
				headers: { host: 'example.com', accept: 'text/html' },
			})
		)
		expect(resNoSub.status).toBe(200)
	})

	it('rejects %2e%2e%5c traversal in dexSpaFallback', async () => {
		const res = await app.handle(
			new Request('http://localhost/%2e%2e%5csecret', {
				headers: { accept: 'text/html' },
			})
		)
		expect(res.status).toBe(400)
	})

	it("preserves $' sequences in injectHeadMeta title without corrupting HTML", () => {
		const baseHtml = '<!DOCTYPE html><html><head><title>Old</title></head><body><p>Body</p></body></html>'
		const out = injectHeadMeta(baseHtml, {
			title: "Price $' & $& Special",
			description: "Desc $' here",
		})
		expect(out).toContain("<title>Price $' &amp; $&amp; Special</title>")
		expect(out).toContain('content="Desc $&#39; here"')
		expect(out).toContain('<body><p>Body</p></body>')
	})

	it('handles </head> inside an inline <script> tag safely via HTMLRewriter', () => {
		const htmlWithScript =
			'<!DOCTYPE html><html><head><title>Old</title><script>const tag = "</head>";</script></head><body><div id="root"></div></body></html>'
		const out = injectHeadMeta(htmlWithScript, {
			title: 'Safe Title',
			description: 'Safe Desc',
		})
		expect(out).toContain('<title>Safe Title</title>')
		expect(out).toContain('<script>const tag = "</head>";</script>')
		// Meta tags must be injected before the real </head>, not inside the script literal
		expect(out).toContain('<script>const tag = "</head>";</script>\t\t<meta name="description" content="Safe Desc" />')
		expect(out.indexOf('<meta name="description"')).toBeGreaterThan(out.indexOf('</script>'))
		expect(out.indexOf('<meta name="description"')).toBeLessThan(out.lastIndexOf('</head>'))

		const noTitleHtml =
			'<!DOCTYPE html><html><head><script>const tag = "</head>";</script></head><body></body></html>'
		const outNoTitle = injectHeadMeta(noTitleHtml, { title: 'Added Title' })
		expect(outNoTitle).toContain('<script>const tag = "</head>";</script>\t\t<title>Added Title</title>')
	})

	it('ignores untrusted X-Forwarded-Host unless trustProxy is true', async () => {
		const untrustedApp = new Elysia().use(
			dexSpaFallback({
				indexHtmlPath: indexPath,
				subdomains: { blog: '/blog' },
			})
		)
		const resUntrusted = await untrustedApp.handle(
			new Request('https://example.com/blog/post', {
				headers: {
					host: 'example.com',
					'x-forwarded-host': 'evil.attacker.com',
					'x-forwarded-proto': 'http',
					accept: 'text/html',
				},
			})
		)
		expect(resUntrusted.status).toBe(308)
		expect(resUntrusted.headers.get('location')).toBe('https://blog.example.com/post')

		const trustedApp = new Elysia().use(
			dexSpaFallback({
				indexHtmlPath: indexPath,
				subdomains: { blog: '/blog' },
				trustProxy: true,
			})
		)
		const resTrusted = await trustedApp.handle(
			new Request('https://internal.local/blog/post', {
				headers: {
					host: 'internal.local',
					'x-forwarded-host': 'proxy.example.com',
					'x-forwarded-proto': 'https',
					accept: 'text/html',
				},
			})
		)
		expect(resTrusted.status).toBe(308)
		expect(resTrusted.headers.get('location')).toBe('https://blog.proxy.example.com/post')
	})

	it('resolveHead throws loudly in dev and logs console.error while serving HTML in production', async () => {
		const headErrApp = new Elysia().use(
			dexSpaFallback({
				indexHtmlPath: indexPath,
				resolveHead: async () => {
					throw new Error('OG lookup failed')
				},
			})
		)

		const prevEnv = process.env.NODE_ENV
		const origConsoleError = console.error
		try {
			process.env.NODE_ENV = 'development'
			const devRes = await headErrApp.handle(
				new Request('http://localhost/post/1', {
					headers: { accept: 'text/html' },
				})
			)
			expect(devRes.status).toBe(500)
			expect(await devRes.text()).toContain('OG lookup failed')

			const logged: unknown[][] = []
			console.error = (...args: unknown[]) => {
				logged.push(args)
			}
			process.env.NODE_ENV = 'production'
			const prodRes = await headErrApp.handle(
				new Request('http://localhost/post/1', {
					headers: { accept: 'text/html' },
				})
			)
			expect(prodRes.status).toBe(200)
			expect(await prodRes.text()).toContain('<div id="root"></div>')
			expect(logged.length).toBe(1)
			expect(String(logged[0]![0])).toContain('dexSpaFallback resolveHead failed:')
		} finally {
			process.env.NODE_ENV = prevEnv
			console.error = origConsoleError
		}
	})

	it('returns 404 for /__dex/data when loadRouteData is omitted', async () => {
		const res = await app.handle(
			new Request('http://localhost/__dex/data?path=/dashboard', {
				headers: { accept: 'application/json' },
			})
		)
		expect(res.status).toBe(404)
	})

	it('sanitizes thrown renderRoute and loadRouteData errors in production', async () => {
		const errApp = new Elysia().use(
			dexSpaFallback({
				indexHtmlPath: indexPath,
				renderRoute: async () => {
					throw new Error('SECRET_DB_CONNECTION_STRING_LEAK')
				},
				loadRouteData: async () => {
					throw new Error('SECRET_LOADER_STACK_LEAK')
				},
			})
		)

		const prevEnv = process.env.NODE_ENV
		const origConsoleError = console.error
		const logged: unknown[][] = []
		try {
			console.error = (...args: unknown[]) => {
				logged.push(args)
			}

			process.env.NODE_ENV = 'development'
			const devPageRes = await errApp.handle(
				new Request('http://localhost/boom', { headers: { accept: 'text/html' } })
			)
			expect(devPageRes.status).toBe(500)
			expect(await devPageRes.text()).toContain('SECRET_DB_CONNECTION_STRING_LEAK')

			const devDataRes = await errApp.handle(
				new Request('http://localhost/__dex/data?path=/boom', { headers: { accept: 'application/json' } })
			)
			expect(devDataRes.status).toBe(500)
			expect(await devDataRes.text()).toContain('SECRET_LOADER_STACK_LEAK')

			process.env.NODE_ENV = 'production'
			const prodPageRes = await errApp.handle(
				new Request('http://localhost/boom', { headers: { accept: 'text/html' } })
			)
			expect(prodPageRes.status).toBe(500)
			const prodPageBody = await prodPageRes.text()
			expect(prodPageBody).toBe('Internal Server Error')
			expect(prodPageBody).not.toContain('SECRET_DB_CONNECTION_STRING_LEAK')

			const prodDataRes = await errApp.handle(
				new Request('http://localhost/__dex/data?path=/boom', { headers: { accept: 'application/json' } })
			)
			expect(prodDataRes.status).toBe(500)
			const prodDataBody = await prodDataRes.text()
			expect(JSON.parse(prodDataBody)).toEqual({ error: 'Internal Server Error' })
			expect(prodDataBody).not.toContain('SECRET_LOADER_STACK_LEAK')

			expect(logged.length).toBe(2)
			expect(String(logged[0]![0])).toContain('dexSpaFallback renderRoute failed:')
			expect(String(logged[1]![0])).toContain('dexSpaFallback loadRouteData failed:')
		} finally {
			process.env.NODE_ENV = prevEnv
			console.error = origConsoleError
		}
	})

	it('resets hostHeader when X-Forwarded-Host has an invalid port so evil host does not leak into 308 Location', async () => {
		const proxyApp = new Elysia().use(
			dexSpaFallback({
				indexHtmlPath: indexPath,
				subdomains: { blog: '/blog' },
				trustProxy: true,
				allowedHosts: ['example.com', 'blog.example.com'],
			})
		)

		const res = await proxyApp.handle(
			new Request('https://example.com/blog/post?x=1', {
				headers: {
					host: 'example.com',
					'x-forwarded-host': 'evil.com:99999',
					'x-forwarded-proto': 'https',
					accept: 'text/html',
				},
			})
		)
		expect(res.status).toBe(308)
		const location = res.headers.get('location')
		expect(location).toBe('https://blog.example.com/post?x=1')
		expect(location).not.toContain('evil.com')
		expect(location).not.toContain('99999')

		const resOnSub = await proxyApp.handle(
			new Request('https://blog.example.com/blog/post', {
				headers: {
					host: 'blog.example.com',
					'x-forwarded-host': 'evil.com:99999',
					accept: 'text/html',
				},
			})
		)
		expect(resOnSub.status).toBe(308)
		expect(resOnSub.headers.get('location')).toBe('https://blog.example.com/post')
	})

	it('rewrites subdomain request pathnames to internal prefix for renderRoute and resolveSsgHtmlPath', async () => {
		const subSsgTmp = path.join(os.tmpdir(), `dex-test-sub-ssg-${Date.now()}`)
		const ssgDir = path.join(subSsgTmp, '__ssg')
		mkdirSync(path.join(ssgDir, 'blog', 'hello'), { recursive: true })
		const rootHtml = path.join(subSsgTmp, 'index.html')
		writeFileSync(rootHtml, '<!DOCTYPE html><html><head></head><body>SPA Root</body></html>')
		writeFileSync(
			path.join(ssgDir, 'blog', 'index.html'),
			'<!DOCTYPE html><html><head></head><body>Blog Index SSG</body></html>'
		)
		writeFileSync(
			path.join(ssgDir, 'blog', 'hello', 'index.html'),
			'<!DOCTYPE html><html><head></head><body>Blog Hello SSG</body></html>'
		)

		const seenRenderPaths: string[] = []
		const subApp = new Elysia().use(
			dexSpaFallback({
				indexHtmlPath: rootHtml,
				ssgDir,
				subdomains: { blog: '/blog' },
				renderRoute: async ({ pathname }) => {
					seenRenderPaths.push(pathname)
					if (pathname === '/blog/ssr-post') {
						return new Response(`SSR:${pathname}`, {
							headers: { 'content-type': 'text/html; charset=utf-8' },
						})
					}
					return null
				},
			})
		)

		try {
			const resRoot = await subApp.handle(
				new Request('https://blog.example.com/', {
					headers: { host: 'blog.example.com', accept: 'text/html' },
				})
			)
			expect(resRoot.status).toBe(200)
			expect(await resRoot.text()).toContain('Blog Index SSG')

			const resHello = await subApp.handle(
				new Request('https://blog.example.com/hello', {
					headers: { host: 'blog.example.com', accept: 'text/html' },
				})
			)
			expect(resHello.status).toBe(200)
			expect(await resHello.text()).toContain('Blog Hello SSG')

			const resSsr = await subApp.handle(
				new Request('https://blog.example.com/ssr-post', {
					headers: { host: 'blog.example.com', accept: 'text/html' },
				})
			)
			expect(resSsr.status).toBe(200)
			expect(await resSsr.text()).toBe('SSR:/blog/ssr-post')

			expect(seenRenderPaths).toEqual(['/blog', '/blog/hello', '/blog/ssr-post'])
		} finally {
			rmSync(subSsgTmp, { recursive: true, force: true })
		}
	})
})

describe('dexDevReloadRouter', () => {
	it('handles missing watch paths cleanly and streams SSE in dev vs 404 in prod', async () => {
		const prevEnv = process.env.NODE_ENV
		try {
			process.env.NODE_ENV = 'development'
			const devApp = new Elysia().use(
				dexDevReloadRouter({
					watchDirs: ['/nonexistent/dex-watch-dir'],
					watchFiles: ['/nonexistent/dex-watch-file.js'],
				})
			)
			const devRes = await devApp.handle(new Request('http://localhost/__dev/reload'))
			expect(devRes.status).toBe(200)
			expect(devRes.headers.get('content-type')).toBe('text/event-stream')
			const reader = devRes.body!.getReader()
			const first = await reader.read()
			const rawValue: unknown = !first.done && first.value !== undefined ? first.value : undefined
			const chunk =
				typeof rawValue === 'string'
					? rawValue
					: new TextDecoder().decode(rawValue as Uint8Array | undefined)
			expect(chunk).toContain('retry: 250')
			await reader.cancel()

			process.env.NODE_ENV = 'production'
			const prodApp = new Elysia().use(dexDevReloadRouter())
			const prodRes = await prodApp.handle(new Request('http://localhost/__dev/reload'))
			expect(prodRes.status).toBe(404)

			process.env.NODE_ENV = 'staging'
			const stagingApp = new Elysia().use(dexDevReloadRouter())
			const stagingRes = await stagingApp.handle(new Request('http://localhost/__dev/reload'))
			expect(stagingRes.status).toBe(404)
		} finally {
			process.env.NODE_ENV = prevEnv
		}
	})

	it('emits reload SSE on watched file change and cleans up watchers on stop()', async () => {
		const prevEnv = process.env.NODE_ENV
		const tmpDir = path.join(os.tmpdir(), `dex-test-reload-${Date.now()}`)
		mkdirSync(tmpDir, { recursive: true })
		const watchedFile = path.join(tmpDir, 'client.js')
		writeFileSync(watchedFile, 'console.log(1);')

		const devApp = new Elysia().use(
			dexDevReloadRouter({
				watchDirs: [tmpDir],
				watchFiles: [watchedFile],
			})
		)

		try {
			process.env.NODE_ENV = 'development'
			const basePort = 42100 + Math.floor(Math.random() * 500)
			const port = listenOnAvailablePort(devApp, basePort)
			const res = await fetch(`http://localhost:${port}/__dev/reload`)
			expect(res.status).toBe(200)
			expect(res.headers.get('content-type')).toContain('text/event-stream')

			const reader = res.body!.getReader()
			const decoder = new TextDecoder()
			const first = await reader.read()
			expect(decoder.decode(first.value)).toContain('retry: 250')

			await new Promise((r) => setTimeout(r, 120))
			writeFileSync(watchedFile, 'console.log(2);')

			const second = await Promise.race([
				reader.read(),
				new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Timed out waiting for SSE reload')), 2000)),
			])
			const payload = decoder.decode(second.value)
			expect(payload).toContain('event: reload')
			expect(payload).toContain('data: now')

			await reader.cancel()
		} finally {
			process.env.NODE_ENV = prevEnv
			await devApp.stop(true).catch(() => {})
			rmSync(tmpDir, { recursive: true, force: true })
		}
	})

	it('does not reopen watchers or stream after stop() and keeps stop() idempotent', async () => {
		const prevEnv = process.env.NODE_ENV
		let stopCount = 0
		const devApp = new Elysia()
			.onStop(() => {
				stopCount++
			})
			.use(
				dexDevReloadRouter({
					watchDirs: ['/nonexistent/dex-watch-dir'],
					watchFiles: ['/nonexistent/dex-watch-file.js'],
				})
			)
		try {
			process.env.NODE_ENV = 'development'
			const basePort = 42600 + Math.floor(Math.random() * 500)
			const port = listenOnAvailablePort(devApp, basePort)
			await devApp.stop(true)
			expect(stopCount).toBe(1)

			// Calling handle() after stop() must not reset stopped = false or yield SSE events
			const res = await devApp.handle(new Request(`http://localhost:${port}/__dev/reload`))
			expect(res.status).toBe(200)
			if (res.body) {
				const reader = res.body.getReader()
				const next = await reader.read()
				expect(next.done).toBe(true)
			}
		} finally {
			process.env.NODE_ENV = prevEnv
			if (devApp.server) {
				await devApp.stop(true).catch(() => {})
			}
		}
	})
})

describe('registerGracefulShutdown', () => {
	it('drains in-flight slow requests (50ms) with HTTP 200 when SIGINT fires before stopping and detaching listeners', async () => {
		let markStarted!: () => void
		const requestStarted = new Promise<void>((resolve) => {
			markStarted = resolve
		})

		const app = new Elysia().get('/slow', async () => {
			markStarted()
			await Bun.sleep(50)
			return 'slow-complete'
		})
		const stopSpy = spyOn(app, 'stop')

		const beforeSigint = process.listenerCount('SIGINT')
		const beforeSigterm = process.listenerCount('SIGTERM')
		const cleanup = registerGracefulShutdown(app, { timeoutMs: 2000, exit: false })

		try {
			app.listen(0)
			const port = app.server!.port
			expect(process.listenerCount('SIGINT')).toBe(beforeSigint + 1)
			expect(process.listenerCount('SIGTERM')).toBe(beforeSigterm + 1)

			const fetchPromise = fetch(`http://127.0.0.1:${port}/slow`)
			await requestStarted

			process.emit('SIGINT', 'SIGINT')

			const res = await fetchPromise
			expect(res.status).toBe(200)
			expect(await res.text()).toBe('slow-complete')

			// Allow post-stop microtasks to settle
			await Bun.sleep(20)
			expect(stopSpy).toHaveBeenCalledTimes(1)
			expect(stopSpy).toHaveBeenCalledWith(false)
			expect(process.listenerCount('SIGINT')).toBe(beforeSigint)
			expect(process.listenerCount('SIGTERM')).toBe(beforeSigterm)
			await expect(fetch(`http://127.0.0.1:${port}/slow`)).rejects.toThrow()
		} finally {
			cleanup()
			stopSpy.mockRestore()
			if (app.server) {
				await app.stop(true).catch(() => {})
			}
		}
	})

	it('escalates to app.stop(true) and terminates promptly when a streaming response never ends (timeoutMs: 30)', async () => {
		const app = new Elysia().get('/hang-stream', () => {
			const stream = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(new TextEncoder().encode('initial-chunk'))
					// Intentionally never closes so app.stop(false) cannot drain within 30ms
				},
			})
			return new Response(stream, {
				headers: { 'content-type': 'text/plain; charset=utf-8' },
			})
		})
		const stopSpy = spyOn(app, 'stop')
		const cleanup = registerGracefulShutdown(app, { timeoutMs: 30, exit: false })

		try {
			app.listen(0)
			const port = app.server!.port

			const res = await fetch(`http://127.0.0.1:${port}/hang-stream`)
			expect(res.status).toBe(200)
			const reader = res.body!.getReader()
			const first = await reader.read()
			expect(first.done).toBe(false)
			expect(new TextDecoder().decode(first.value)).toBe('initial-chunk')

			const startedAt = performance.now()
			process.emit('SIGINT', 'SIGINT')

			// Wait for the open stream to terminate once stop(true) forces active connections closed
			let terminated = false
			try {
				while (true) {
					const next = await reader.read()
					if (next.done) {
						terminated = true
						break
					}
				}
			} catch {
				terminated = true
			}
			const elapsedMs = performance.now() - startedAt

			expect(terminated).toBe(true)
			expect(elapsedMs).toBeLessThan(1000)
			expect(stopSpy.mock.calls.map((c) => c[0])).toEqual([false, true])
		} finally {
			cleanup()
			stopSpy.mockRestore()
			if (app.server) {
				await app.stop(true).catch(() => {})
			}
		}
	})
})

describe('listenOnAvailablePort', () => {
	it('retries directly on EADDRINUSE without TOCTOU probe and validates basePort', async () => {
		const mockApp = { listen: () => {} }
		expect(() => listenOnAvailablePort(mockApp, 0)).toThrow(RangeError)
		expect(() => listenOnAvailablePort(mockApp, -1)).toThrow(RangeError)
		expect(() => listenOnAvailablePort(mockApp, 65536)).toThrow(RangeError)
		expect(() => listenOnAvailablePort(mockApp, 3.14)).toThrow(RangeError)
		expect(() => listenOnAvailablePort(mockApp, Number.NaN)).toThrow(RangeError)

		const blocker = Bun.serve({ port: 0, reusePort: false, fetch: () => new Response('busy') })
		const app = new Elysia().get('/health', () => 'ok')
		try {
			const boundPort = listenOnAvailablePort(app, blocker.port!, 10)
			expect(boundPort).toBeGreaterThan(blocker.port!)
			const res = await fetch(`http://localhost:${boundPort}/health`)
			expect(res.status).toBe(200)
			expect(await res.text()).toBe('ok')
		} finally {
			await app.stop(true).catch(() => {})
			blocker.stop(true)
		}
	})
})

describe('fonts utilities', () => {
	it('builds Google Fonts CSS2 URL from string shorthand and spec objects', () => {
		const url = buildGoogleFontsUrl({
			sans: 'Inter',
			mono: 'JetBrains Mono',
		})
		expect(url).toBe(
			'https://fonts.googleapis.com/css2?family=Inter:wght@100..900&family=JetBrains+Mono:wght@100..900&display=swap'
		)

		const customUrl = buildGoogleFontsUrl({
			heading: { family: 'Playfair Display', weights: '400;700', ital: true, display: 'optional' },
			local: { family: 'CustomLocal', provider: 'none' },
		})
		expect(customUrl).toBe(
			'https://fonts.googleapis.com/css2?family=Playfair+Display:ital,wght@0,400;0,700;1,400;1,700&display=optional'
		)

		expect(buildGoogleFontsUrl({ local: { family: 'Local', provider: 'none' } })).toBeNull()
	})

	it('injects Google Fonts links and CSS variables into HTML idempotently', () => {
		const html = '<!DOCTYPE html><html><head><title>App</title></head><body></body></html>'
		const out = injectGoogleFonts(html, {
			sans: 'Inter',
			mono: 'JetBrains Mono',
		})
		expect(out).toContain('<link rel="preconnect" href="https://fonts.googleapis.com">')
		expect(out).toContain('<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>')
		expect(out).toContain(
			'<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@100..900&amp;family=JetBrains+Mono:wght@100..900&amp;display=swap">'
		)
		expect(out).toContain('<style id="dex-fonts-theme">')
		expect(out).toContain("--font-sans: 'Inter', sans-serif;")
		expect(out).toContain("--font-mono: 'JetBrains Mono', sans-serif;")
		expect(out).toContain('.font-sans { font-family: var(--font-sans); }')
		expect(out).toContain('.font-mono { font-family: var(--font-mono); }')

		// Idempotent on second call
		expect(injectGoogleFonts(out, { sans: 'Inter' })).toBe(out)
	})

	it('generates Tailwind v4 @theme CSS block', () => {
		const css = generateFontThemeCss({
			sans: 'Inter',
			heading: { family: 'Plus Jakarta Sans' },
			mono: 'JetBrains Mono',
		})
		expect(css).toContain('@theme {')
		expect(css).toContain("--font-sans: 'Inter', sans-serif;")
		expect(css).toContain("--font-heading: 'Plus Jakarta Sans', sans-serif;")
		expect(css).toContain("--font-mono: 'JetBrains Mono', sans-serif;")
	})

	it('sanitizes malicious variable, weights, display, and family CSS characters in injectGoogleFonts', () => {
		const html = '<!DOCTYPE html><html><head><title>App</title></head><body></body></html>'
		const out = injectGoogleFonts(html, {
			sans: {
				family: "Evil'</style><script>alert(1)</script>",
				variable: '</style><script>',
				weights: '400;700&bad=1',
				display: 'swap;evil=1' as any,
			},
		})
		expect(out).not.toContain('</style><script>')
		expect(out).toContain('--font-sans:')
		expect(out).toContain('wght@100..900')
		expect(out).toContain('&amp;display=swap')
	})

	it('rejects malformed weights (.., ;;;), respects per-family display, and uses HTMLRewriter for #dex-fonts-theme', () => {
		const badWeights = buildGoogleFontsUrls({
			a: { family: 'Inter', weights: '..' },
			b: { family: 'Roboto', weights: ';;;' },
			c: { family: 'Lato', weights: '100..900..200' },
		})
		expect(badWeights).toEqual([
			'https://fonts.googleapis.com/css2?family=Inter:wght@100..900&family=Roboto:wght@100..900&family=Lato:wght@100..900&display=swap',
		])

		const multiDisplay = buildGoogleFontsUrls({
			sans: { family: 'Inter', display: 'swap' },
			heading: { family: 'Playfair Display', display: 'optional' },
		})
		expect(multiDisplay).toEqual([
			'https://fonts.googleapis.com/css2?family=Inter:wght@100..900&display=swap',
			'https://fonts.googleapis.com/css2?family=Playfair+Display:wght@100..900&display=optional',
		])

		// False positive string inside script should NOT prevent injection
		const scriptMentionHtml =
			'<!DOCTYPE html><html><head><script>const x = \'id="dex-fonts-theme"\';</script></head><body></body></html>'
		const injected = injectGoogleFonts(scriptMentionHtml, { sans: 'Inter' })
		expect(injected).toContain('<style id="dex-fonts-theme">')

		// Single-quoted real element SHOULD be detected as already present
		const singleQuoted =
			"<!DOCTYPE html><html><head><style id='dex-fonts-theme'></style></head><body></body></html>"
		expect(injectGoogleFonts(singleQuoted, { sans: 'Inter' })).toBe(singleQuoted)
	})
})

describe('security and routing hardening regressions', () => {
	it('blocks symlink escapes in dexAssetsRoute and resolveSsgHtmlPath', async () => {
		const tmpDir = path.join(os.tmpdir(), `dex-symlink-sec-${Date.now()}`)
		const assetsDir = path.join(tmpDir, 'assets')
		const ssgDir = path.join(tmpDir, 'ssg')
		const outsideDir = path.join(tmpDir, 'outside-dir')
		const outsideFile = path.join(tmpDir, 'secret.txt')
		const outsideHtml = path.join(tmpDir, 'secret.html')
		mkdirSync(assetsDir, { recursive: true })
		mkdirSync(path.join(ssgDir, 'about'), { recursive: true })
		mkdirSync(outsideDir, { recursive: true })
		writeFileSync(outsideFile, 'TOP_SECRET_FILE')
		writeFileSync(outsideHtml, '<html><body>SECRET_HTML</body></html>')
		writeFileSync(path.join(outsideDir, 'nested.js'), 'SECRET_DIR_FILE')
		writeFileSync(path.join(outsideDir, 'index.html'), '<html><body>SECRET_DIR_HTML</body></html>')
		writeFileSync(path.join(tmpDir, 'index.html'), '<html><body>SPA</body></html>')
		symlinkSync(outsideFile, path.join(assetsDir, 'leak.txt'))
		symlinkSync(outsideDir, path.join(assetsDir, 'dir-escape'))
		symlinkSync(outsideHtml, path.join(ssgDir, 'about', 'index.html'))
		symlinkSync(outsideDir, path.join(ssgDir, 'dir-escape'))

		try {
			const assetsApp = new Elysia().use(dexAssetsRoute({ assetsDir }))
			const assetRes = await assetsApp.handle(new Request('http://localhost/assets/leak.txt'))
			expect(assetRes.status).toBe(403)
			expect(await assetRes.text()).not.toContain('TOP_SECRET_FILE')

			const assetDirRes = await assetsApp.handle(
				new Request('http://localhost/assets/dir-escape/nested.js')
			)
			expect(assetDirRes.status).toBe(403)
			expect(await assetDirRes.text()).not.toContain('SECRET_DIR_FILE')

			const spaApp = new Elysia().use(
				dexSpaFallback({
					indexHtmlPath: path.join(tmpDir, 'index.html'),
					ssgDir,
				})
			)
			const ssgRes = await spaApp.handle(
				new Request('http://localhost/about', { headers: { accept: 'text/html' } })
			)
			expect(ssgRes.status).toBe(400)
			expect(await ssgRes.text()).not.toContain('SECRET_HTML')

			const ssgDirRes = await spaApp.handle(
				new Request('http://localhost/dir-escape', { headers: { accept: 'text/html' } })
			)
			expect(ssgDirRes.status).toBe(400)
			expect(await ssgDirRes.text()).not.toContain('SECRET_DIR_HTML')
		} finally {
			rmSync(tmpDir, { recursive: true, force: true })
		}
	})

	it('hardens dexSpaFallback subdomain redirects, allowedHosts in prod, IPv6 isLocal, and dotted route rendering', async () => {
		const tmpDir = path.join(os.tmpdir(), `dex-spa-sec-${Date.now()}`)
		mkdirSync(tmpDir, { recursive: true })
		const indexPath = path.join(tmpDir, 'index.html')
		writeFileSync(indexPath, '<!DOCTYPE html><html><head></head><body>SPA</body></html>')

		const prevEnv = process.env.NODE_ENV
		try {
			process.env.NODE_ENV = 'production'
			expect(() =>
				dexSpaFallback({
					indexHtmlPath: indexPath,
					subdomains: { blog: '/blog' },
				})
			).toThrow()
			expect(() =>
				dexSpaFallback({
					indexHtmlPath: indexPath,
					trustProxy: true,
				})
			).toThrow()

			const prodApp = new Elysia().use(
				dexSpaFallback({
					indexHtmlPath: indexPath,
					subdomains: { Blog: '/blog', Docs: '/docs' },
					allowedHosts: [
						'example.com',
						'blog.example.com',
						'docs.example.com',
						'blog.com',
						'blog.blog.com',
					],
					renderRoute: ({ pathname }) => {
						if (pathname === '/users/john.doe' || pathname === '/releases/v1.2') {
							return new Response(`RENDERED:${pathname}`, {
								headers: { 'content-type': 'text/html; charset=utf-8' },
							})
						}
						return null
					},
				})
			)

			// Strips ALL configured subdomain labels (docs.) and lowercases sub (Blog -> blog)
			const docsToBlog = await prodApp.handle(
				new Request('https://docs.example.com/blog/post', {
					headers: { host: 'docs.example.com', accept: 'text/html' },
				})
			)
			expect(docsToBlog.status).toBe(308)
			expect(docsToBlog.headers.get('location')).toBe('https://blog.example.com/post')

			// Does not treat registrable domain blog.com as subdomain of .com
			const blogComRes = await prodApp.handle(
				new Request('https://blog.com/blog/post', {
					headers: { host: 'blog.com', accept: 'text/html' },
				})
			)
			expect(blogComRes.status).toBe(308)
			expect(blogComRes.headers.get('location')).toBe('https://blog.blog.com/post')

			// renderRoute runs BEFORE static-extension 404 heuristic
			const dottedUser = await prodApp.handle(
				new Request('https://example.com/users/john.doe', {
					headers: { host: 'example.com', accept: 'text/html' },
				})
			)
			expect(dottedUser.status).toBe(200)
			expect(await dottedUser.text()).toBe('RENDERED:/users/john.doe')

			const dottedDocs = await prodApp.handle(
				new Request('https://example.com/releases/v1.2', {
					headers: { host: 'example.com', accept: 'text/html' },
				})
			)
			expect(dottedDocs.status).toBe(200)
			expect(await dottedDocs.text()).toBe('RENDERED:/releases/v1.2')

			// Unmatched static extension still returns 404
			const missingIcon = await prodApp.handle(
				new Request('https://example.com/favicon.ico', {
					headers: { host: 'example.com', accept: 'text/html' },
				})
			)
			expect(missingIcon.status).toBe(404)

			// IPv6 isLocal check: ::1, fe80::1, fc00::1 skip subdomain redirect; public 2001:db8::1 does not crash
			process.env.NODE_ENV = 'development'
			const ipv6App = new Elysia().use(
				dexSpaFallback({
					indexHtmlPath: indexPath,
					subdomains: { blog: '/blog' },
				})
			)
			for (const host of ['[::1]', '[fe80::1]', '[fc00::1]', '[fd12::1]']) {
				const r = await ipv6App.handle(
					new Request(`http://${host}/blog/post`, {
						headers: { host, accept: 'text/html' },
					})
				)
				expect(r.status).toBe(200)
			}
		} finally {
			process.env.NODE_ENV = prevEnv
			rmSync(tmpDir, { recursive: true, force: true })
		}
	})

	it('sanitizes dexPrettyLogger method/pathname and redacts sensitive query params', async () => {
		const logs: string[] = []
		const origLog = console.log
		const prevNoColor = process.env.NO_COLOR
		process.env.NO_COLOR = '1'
		console.log = (...args: unknown[]) => {
			logs.push(args.map(String).join(' '))
		}
		try {
			const app = new Elysia()
				.use(dexPrettyLogger({ includeQuery: true }))
				.get('*', () => 'ok')

			const req = new Request(
				'http://localhost/test?token=secret123&apiKey=mykey&page=2&password=pw'
			)
			Object.defineProperty(req, 'method', { value: 'GET\x1b[31m\r\nFORGED' })
			await app.handle(req)
			await new Promise((r) => setTimeout(r, 10))
			expect(logs.length).toBe(1)
			const line = logs[0]!
			expect(line).not.toContain('\r')
			expect(line).not.toContain('\n')
			expect(line).not.toContain('\x1b[')
			expect(line).toContain('GET FORGED')
			expect(line).not.toContain('secret123')
			expect(line).not.toContain('mykey')
			expect(line).not.toContain('=pw')
			expect(line).toContain('token=[REDACTED]')
			expect(line).toContain('apiKey=[REDACTED]')
			expect(line).toContain('password=[REDACTED]')
			expect(line).toContain('page=2')
		} finally {
			console.log = origLog
			if (prevNoColor === undefined) delete process.env.NO_COLOR
			else process.env.NO_COLOR = prevNoColor
		}
	})
})

describe('dexStaticAssets root publicDir serving and security', () => {
	it('serves publicDir root files, protects build internals, blocks traversal/symlink escapes, and falls through to SPA/API', async () => {
		const tmpDir = path.join(os.tmpdir(), `dex-public-static-${Date.now()}`)
		const buildDir = path.join(tmpDir, 'build')
		const assetsDir = path.join(buildDir, 'assets')
		const publicSubImages = path.join(buildDir, 'images')
		const ssgDir = path.join(buildDir, '__ssg')
		const pprDir = path.join(buildDir, '__ppr', 'dash')
		const outsideFile = path.join(tmpDir, 'outside-secret.txt')

		mkdirSync(assetsDir, { recursive: true })
		mkdirSync(publicSubImages, { recursive: true })
		mkdirSync(ssgDir, { recursive: true })
		mkdirSync(pprDir, { recursive: true })

		writeFileSync(path.join(assetsDir, 'client.js'), 'console.log("client")')
		writeFileSync(path.join(buildDir, 'index.html'), '<!doctype html><html><body>SPA SHELL</body></html>')
		writeFileSync(path.join(buildDir, '__dex-shell.html'), '<!doctype html><html><body>CLEAN SHELL</body></html>')
		writeFileSync(path.join(buildDir, 'favicon.ico'), 'FAVICON_OK')
		writeFileSync(path.join(buildDir, 'robots.txt'), 'User-agent: *')
		writeFileSync(path.join(buildDir, 'app.js.map'), '{"mappings":""}')
		writeFileSync(path.join(publicSubImages, 'logo.png'), 'LOGO_PNG_OK')
		writeFileSync(path.join(publicSubImages, 'index.html'), 'NESTED_INDEX_SECRET')
		writeFileSync(path.join(publicSubImages, 'logo.png.map'), '{"mappings":"nested"}')
		writeFileSync(path.join(publicSubImages, '__dex-shell.html'), 'NESTED_SHELL_SECRET')
		writeFileSync(path.join(publicSubImages, '.hidden'), 'HIDDEN_NESTED')
		writeFileSync(path.join(buildDir, '.env'), 'SECRET=1')
		writeFileSync(path.join(buildDir, '.assetsignore'), 'server')
		writeFileSync(path.join(buildDir, 'server'), 'BINARY_SECRET')
		writeFileSync(path.join(buildDir, 'server.exe'), 'BINARY_EXE_SECRET')
		writeFileSync(path.join(ssgDir, 'index.html'), 'SSG_INTERNAL')
		writeFileSync(path.join(pprDir, 'prelude.html'), 'PPR_INTERNAL')
		writeFileSync(outsideFile, 'OUTSIDE_SECRET')
		symlinkSync(outsideFile, path.join(buildDir, 'escape.txt'))
		// Even if an api/ folder existed inside publicDir, API prefix routes must not be shadowed
		mkdirSync(path.join(buildDir, 'api'), { recursive: true })
		writeFileSync(path.join(buildDir, 'api', 'health'), 'STATIC_SHADOW')

		try {
			// Standalone dexStaticAssets checks
			const standalone = new Elysia().use(
				dexStaticAssets({
					assetsDir,
					publicDir: buildDir,
					apiPrefix: '/api',
				})
			)

			const favRes = await standalone.handle(new Request('http://localhost/favicon.ico'))
			expect(favRes.status).toBe(200)
			expect(await favRes.text()).toBe('FAVICON_OK')

			const headFavRes = await standalone.handle(new Request('http://localhost/favicon.ico', { method: 'HEAD' }))
			expect(headFavRes.status).toBe(200)
			expect(await headFavRes.text()).toBe('')
			expect(headFavRes.headers.get('content-length')).toBe(String(Buffer.byteLength('FAVICON_OK')))
			expect(headFavRes.headers.get('content-type')).toBeTruthy()
			expect(headFavRes.headers.get('cache-control')).toBe('no-store')

			const logoRes = await standalone.handle(new Request('http://localhost/images/logo.png'))
			expect(logoRes.status).toBe(200)
			expect(await logoRes.text()).toBe('LOGO_PNG_OK')

			const headLogoRes = await standalone.handle(
				new Request('http://localhost/images/logo.png', { method: 'HEAD' })
			)
			expect(headLogoRes.status).toBe(200)
			expect(await headLogoRes.text()).toBe('')
			expect(headLogoRes.headers.get('content-length')).toBe(String(Buffer.byteLength('LOGO_PNG_OK')))
			expect(headLogoRes.headers.get('content-type')).toContain('image/png')
			expect(headLogoRes.headers.get('cache-control')).toBe('no-store')

			const clientRes = await standalone.handle(new Request('http://localhost/assets/client.js'))
			expect(clientRes.status).toBe(200)
			expect(await clientRes.text()).toBe('console.log("client")')

			// Internal build artifacts, nested index.html, sourcemaps, and dotfiles MUST NOT be exposed
			for (const hiddenPath of [
				'/index.html',
				'/images/index.html',
				'/__dex-shell.html',
				'/images/__dex-shell.html',
				'/app.js.map',
				'/images/logo.png.map',
				'/server',
				'/server.exe',
				'/__ssg/index.html',
				'/__ppr/dash/prelude.html',
				'/.env',
				'/.assetsignore',
				'/images/.hidden',
				'/api/health',
			]) {
				const res = await standalone.handle(new Request(`http://localhost${hiddenPath}`))
				expect(res.status).toBe(404)
			}

			// Symlink escape -> 403; traversal/null/backslash -> 400
			const escapeRes = await standalone.handle(new Request('http://localhost/escape.txt'))
			expect(escapeRes.status).toBe(403)
			expect(await escapeRes.text()).not.toContain('OUTSIDE_SECRET')

			for (const badPath of ['/%2e%2e%5coutside-secret.txt', '/images/%5clogo.png', '/foo%00bar.txt']) {
				const badRes = await standalone.handle(new Request(`http://localhost${badPath}`))
				expect(badRes.status).toBe(400)
			}
			const normTraversalRes = await standalone.handle(new Request('http://localhost/%2e%2e/outside-secret.txt'))
			expect(normTraversalRes.status).toBe(404)
			expect(await normTraversalRes.text()).not.toContain('OUTSIDE_SECRET')

			// Composed with API routes and dexSpaFallback: non-matching paths fall through cleanly
			const fullApp = new Elysia()
				.get('/api/health', () => ({ ok: true }))
				.use(dexStaticAssets({ assetsDir, publicDir: buildDir, apiPrefix: '/api' }))
				.use(dexSpaFallback({ indexHtmlPath: path.join(buildDir, 'index.html'), ssgDir }))

			expect(await (await fullApp.handle(new Request('http://localhost/favicon.ico'))).text()).toBe('FAVICON_OK')
			expect(await (await fullApp.handle(new Request('http://localhost/images/logo.png'))).text()).toBe('LOGO_PNG_OK')
			expect(await (await fullApp.handle(new Request('http://localhost/api/health'))).json()).toEqual({ ok: true })
			const spaRes = await fullApp.handle(
				new Request('http://localhost/dashboard', { headers: { accept: 'text/html' } })
			)
			expect(spaRes.status).toBe(200)
			expect(await spaRes.text()).toContain('SPA SHELL')

			const serverSpaRes = await fullApp.handle(
				new Request('http://localhost/server', { headers: { accept: 'text/html' } })
			)
			expect(await serverSpaRes.text()).not.toContain('BINARY_SECRET')

			for (const blockedFallbackPath of ['/images/index.html', '/app.js.map', '/__dex-shell.html']) {
				const res = await fullApp.handle(
					new Request(`http://localhost${blockedFallbackPath}`, { headers: { accept: 'text/html' } })
				)
				expect(res.status).toBe(404)
			}
		} finally {
			rmSync(tmpDir, { recursive: true, force: true })
		}
	})
})
