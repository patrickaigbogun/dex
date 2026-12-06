import { afterEach, describe, expect, it } from 'bun:test'
import React from 'react'
import { renderToReadableStream, renderToStaticMarkup } from 'react-dom/server'
import {
	FileRouter,
	Link,
	LoaderDataContext,
	RouterContext,
	RouterErrorBoundary,
	createStaticRouterState,
	hasUnsafeScheme,
	isSafeMetaUrl,
	normalizePathname,
	resolveLayoutName,
	resolveMainDomainSubdomainRedirect,
	resolveSubdomainMount,
	toExternalHref,
	toExternalPathname,
	toInternalPathname,
	useLoaderData,
	useLocation,
	useParams,
	useQuery,
	type RouterState,
} from '../src/client/router'
import type { Route } from '../src/types'

const originalWindow = (globalThis as any).window
const originalDocument = (globalThis as any).document
const originalFetch = globalThis.fetch
const originalNodeEnv = process.env.NODE_ENV
const originalConsoleError = console.error

function withMockWindow(loc: Partial<Location>, fn: () => void) {
	;(globalThis as any).window = {
		location: {
			protocol: 'https:',
			hostname: 'example.com',
			port: '',
			origin: 'https://example.com',
			pathname: '/',
			search: '',
			hash: '',
			...loc,
		},
	}
	try {
		fn()
	} finally {
		if (originalWindow === undefined) {
			delete (globalThis as any).window
		} else {
			;(globalThis as any).window = originalWindow
		}
	}
}

afterEach(() => {
	if (originalWindow === undefined) {
		delete (globalThis as any).window
	} else {
		;(globalThis as any).window = originalWindow
	}
	if (originalDocument === undefined) {
		delete (globalThis as any).document
	} else {
		;(globalThis as any).document = originalDocument
	}
	globalThis.fetch = originalFetch
	if (originalNodeEnv === undefined) {
		delete process.env.NODE_ENV
	} else {
		process.env.NODE_ENV = originalNodeEnv
	}
	console.error = originalConsoleError
	;(LoaderDataContext as any)._currentValue = undefined
})

describe('Subdomain routing helpers', () => {
	it('resolveSubdomainMount returns null when window is undefined or on localhost/IP', () => {
		expect(resolveSubdomainMount({ blog: '/blog' })).toBeNull()

		withMockWindow({ hostname: 'localhost' }, () => {
			expect(resolveSubdomainMount({ blog: '/blog' })).toBeNull()
		})

		withMockWindow({ hostname: '127.0.0.1' }, () => {
			expect(resolveSubdomainMount({ blog: '/blog' })).toBeNull()
		})
	})

	it('resolveSubdomainMount defaults to empty subdomains and honors explicit subdomains', () => {
		withMockWindow({ hostname: 'blog.example.com' }, () => {
			expect(resolveSubdomainMount()).toBeNull()
			expect(resolveSubdomainMount({ blog: '/blog/' })).toBe('/blog')
			expect(resolveSubdomainMount({ docs: '/docs' })).toBeNull()
		})
	})

	it('toInternalPathname prefixes browser paths when mounted on subdomain', () => {
		expect(toInternalPathname('/', null)).toBe('/')
		expect(toInternalPathname('/about/', null)).toBe('/about')
		expect(toInternalPathname('/', '/blog')).toBe('/blog')
		expect(toInternalPathname('/hello', '/blog')).toBe('/blog/hello')
		expect(toInternalPathname('/blog', '/blog')).toBe('/blog')
		expect(toInternalPathname('/blog/hello', '/blog')).toBe('/blog/hello')
	})

	it('toExternalPathname strips mountPrefix when mounted on subdomain', () => {
		expect(toExternalPathname('/blog/', null)).toBe('/blog')
		expect(toExternalPathname('/blog', '/blog')).toBe('/')
		expect(toExternalPathname('/blog/hello', '/blog')).toBe('/hello')
		expect(toExternalPathname('/other', '/blog')).toBe('/other')
		expect(toExternalPathname('/blog//evil.com', '/blog')).toBe('/evil.com')
	})

	it('toExternalHref rewrites same-origin URLs using mountPrefix', () => {
		expect(toExternalHref(undefined, '/blog')).toBe('')
		expect(toExternalHref('/blog/post?x=1#top', '/blog')).toBe('/blog/post?x=1#top')

		withMockWindow({ origin: 'https://blog.example.com', hostname: 'blog.example.com' }, () => {
			expect(toExternalHref('/blog/post?x=1#top', '/blog')).toBe('/post?x=1#top')
			expect(toExternalHref('/blog', '/blog')).toBe('/')
			expect(toExternalHref('https://other.example.com/blog/post', '/blog')).toBe(
				'https://other.example.com/blog/post'
			)
		})
	})

	it('resolveMainDomainSubdomainRedirect redirects matching prefix on main domain only', () => {
		expect(resolveMainDomainSubdomainRedirect('/blog/post', '', '', { blog: '/blog' })).toBeNull()

		withMockWindow({ protocol: 'https:', hostname: 'example.com', port: '' }, () => {
			expect(resolveMainDomainSubdomainRedirect('/blog/post', '?q=1', '#sec')).toBeNull()
			expect(resolveMainDomainSubdomainRedirect('/blog/post', '?q=1', '#sec', { blog: '/blog' })).toBe(
				'https://blog.example.com/post?q=1#sec'
			)
			expect(resolveMainDomainSubdomainRedirect('/about', '', '', { blog: '/blog' })).toBeNull()
		})

		withMockWindow({ protocol: 'http:', hostname: 'www.example.com', port: '3000' }, () => {
			expect(resolveMainDomainSubdomainRedirect('/blog', '', '', { blog: '/blog' })).toBe(
				'http://blog.example.com:3000/'
			)
		})

		withMockWindow({ protocol: 'https:', hostname: 'blog.example.com', port: '' }, () => {
			expect(resolveMainDomainSubdomainRedirect('/blog/post', '', '', { blog: '/blog' })).toBeNull()
		})

		withMockWindow({ protocol: 'http:', hostname: 'app.localhost', port: '' }, () => {
			expect(resolveMainDomainSubdomainRedirect('/blog', '', '', { blog: '/blog' })).toBeNull()
		})

		withMockWindow({ protocol: 'https:', hostname: 'app.example.com', port: '' }, () => {
			expect(
				resolveMainDomainSubdomainRedirect('/admin/settings', '?tab=security', '#top', {
					app: '/app',
					admin: '/admin',
				})
			).toBe('https://admin.example.com/settings?tab=security#top')
		})
	})

	it('normalizePathname strips multiple trailing slashes', () => {
		expect(normalizePathname('/users///')).toBe('/users')
		expect(normalizePathname('///')).toBe('/')
	})
})

describe('createStaticRouterState', () => {
	it('creates a static RouterState supporting hooks and Link during SSR/SSG', async () => {
		const state = createStaticRouterState('/posts/42/?sort=asc#comments', { id: '42' })
		expect(state.pathname).toBe('/posts/42')
		expect(state.search).toBe('?sort=asc')
		expect(state.hash).toBe('#comments')
		expect(state.params).toEqual({ id: '42' })
		expect(state.query.get('sort')).toBe('asc')
		expect(state.isNavigating).toBe(false)
		expect(state.resolveHref('/about')).toBe('/about')
		await expect(state.prefetch('/about')).resolves.toBeUndefined()
		expect(() => state.navigate('/about')).not.toThrow()
		expect(state.pathname).toBe('/posts/42')
		expect(state.search).toBe('?sort=asc')
		expect(state.hash).toBe('#comments')

		function PrerenderedPage() {
			const loc = useLocation()
			const params = useParams<{ id: string }>()
			const query = useQuery()
			return (
				<div>
					<span>{`${loc.pathname}:${params.id}:${query.get('sort')}`}</span>
					<Link to="/home">Home</Link>
				</div>
			)
		}

		const html = renderToStaticMarkup(
			<RouterContext.Provider value={state}>
				<PrerenderedPage />
			</RouterContext.Provider>
		)

		expect(html).toContain('/posts/42:42:asc')
		expect(html).toContain('<a href="/home">Home</a>')
	})
})

describe('<Link> prop validation', () => {
	it('throws when both to and href are missing or non-string', () => {
		expect(() => renderToStaticMarkup(<Link>Broken</Link>)).toThrow(
			'[dex-router] <Link> requires a valid "to" or "href" destination prop.'
		)
		expect(() => renderToStaticMarkup(<Link to={123 as any}>Broken</Link>)).toThrow(
			'[dex-router] <Link> requires a valid "to" or "href" destination prop.'
		)
	})

	it('accepts either to or href and neutralizes unsafe schemes', () => {
		expect(renderToStaticMarkup(<Link to="/about">About</Link>)).toBe('<a href="/about">About</a>')
		expect(renderToStaticMarkup(<Link href="/docs">Docs</Link>)).toBe('<a href="/docs">Docs</a>')
		expect(renderToStaticMarkup(<Link to="javascript:alert(1)">XSS</Link>)).toBe('<a href="#">XSS</a>')
		expect(hasUnsafeScheme('java\tscript:alert(1)')).toBe(true)
		expect(hasUnsafeScheme('\x01javascript:alert(1)')).toBe(true)
		expect(hasUnsafeScheme('//evil.com')).toBe(true)
		expect(hasUnsafeScheme('/\\evil.com')).toBe(true)
		expect(hasUnsafeScheme('\\/evil.com')).toBe(true)
		expect(hasUnsafeScheme('\\\\evil.com')).toBe(true)
		expect(hasUnsafeScheme('\x00\\\\evil.com')).toBe(true)
		expect(hasUnsafeScheme('\x01\\/evil.com')).toBe(true)
		expect(hasUnsafeScheme('https://example.com')).toBe(false)
		expect(hasUnsafeScheme('/safe/path')).toBe(false)

		expect(isSafeMetaUrl('//evil.com')).toBe(false)
		expect(isSafeMetaUrl('/\\evil.com')).toBe(false)
		expect(isSafeMetaUrl('\\/evil.com')).toBe(false)
		expect(isSafeMetaUrl('\\\\evil.com')).toBe(false)
		expect(isSafeMetaUrl('\x00\\\\evil.com')).toBe(false)
		expect(isSafeMetaUrl('\x01\\/evil.com')).toBe(false)
		expect(isSafeMetaUrl('https://example.com/og.png')).toBe(true)
	})
})

describe('RouterErrorBoundary', () => {
	it('resets error state when resetKey changes', () => {
		const nextState = RouterErrorBoundary.getDerivedStateFromProps(
			{ children: null, resetKey: '/new' },
			{ hasError: true, error: new Error('boom'), prevResetKey: '/old' }
		)
		expect(nextState).toEqual({ hasError: false, error: null, prevResetKey: '/new' })

		const unchangedState = RouterErrorBoundary.getDerivedStateFromProps(
			{ children: null, resetKey: '/old' },
			{ hasError: true, error: new Error('boom'), prevResetKey: '/old' }
		)
		expect(unchangedState).toBeNull()
	})
})

function mountClientTree<P extends Record<string, any>>(
	RootComponent: React.ComponentType<P>,
	initialProps: P
) {
	const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE
	const FRAGMENT_TYPE = Symbol.for('react.fragment')
	const CONTEXT_TYPE = Symbol.for('react.context')
	const LAZY_TYPE = Symbol.for('react.lazy')
	const SUSPENSE_TYPE = React.Suspense

	type NodeRecord = {
		hooks: any[]
		cleanups: Map<number, () => void>
		classInstance?: any
	}

	const nodes = new Map<string, NodeRecord>()
	const pendingThenables = new WeakSet<PromiseLike<any>>()
	const usableStates = new WeakMap<
		PromiseLike<any>,
		{ status: 'pending' | 'fulfilled' | 'rejected'; value?: any; reason?: any }
	>()
	const capturedContexts = new Map<React.Context<any>, any>()
	let hostTree: React.ReactNode = null
	let unmounted = false
	let renderQueued = false

	const depsEqual = (a?: any[], b?: any[]) => {
		if (!a || !b || a.length !== b.length) return false
		for (let i = 0; i < a.length; i++) {
			if (!Object.is(a[i], b[i])) return false
		}
		return true
	}

	function scheduleRender() {
		if (unmounted || renderQueued) return
		renderQueued = true
		queueMicrotask(() => {
			renderQueued = false
			if (!unmounted) render()
		})
	}

	function render(): React.ReactNode {
		if (unmounted) return hostTree
		const activePaths = new Set<string>()
		const pendingEffects: Array<{ path: string; index: number; fn: () => void | (() => void) }> = []
		const contextValues = new Map<React.Context<any>, any[]>()

		function renderElement(node: React.ReactNode, nodePath: string): React.ReactNode {
			if (node === null || node === undefined || typeof node === 'boolean') return null
			if (typeof node === 'string' || typeof node === 'number') return node
			if (Array.isArray(node)) {
				const rendered = node.map((child, idx) => renderElement(child, `${nodePath}.arr[${idx}]`))
				return React.createElement(React.Fragment, null, ...rendered)
			}
			if (!React.isValidElement(node)) return node

			const el = node as React.ReactElement<any>
			const type: any = el.type
			const elProps: any = el.props ?? {}
			const keySuffix = el.key != null ? `#${String(el.key)}` : ''
			const fullPath = `${nodePath}${keySuffix}`

			if (type === FRAGMENT_TYPE) {
				return renderElement(elProps.children, `${fullPath}.frag`)
			}

			if (type && typeof type === 'object' && type.$$typeof === CONTEXT_TYPE) {
				const ctx = type as React.Context<any>
				capturedContexts.set(ctx, elProps.value)
				let stack = contextValues.get(ctx)
				if (!stack) {
					stack = []
					contextValues.set(ctx, stack)
				}
				stack.push(elProps.value)
				try {
					return renderElement(elProps.children, `${fullPath}.ctx`)
				} finally {
					stack.pop()
				}
			}

			if (type === SUSPENSE_TYPE) {
				try {
					return renderElement(elProps.children, `${fullPath}.suspense-content`)
				} catch (thrown: any) {
					if (thrown && typeof thrown.then === 'function') {
						if (!pendingThenables.has(thrown)) {
							pendingThenables.add(thrown)
							thrown.then(
								() => scheduleRender(),
								() => scheduleRender()
							)
						}
						return renderElement(elProps.fallback, `${fullPath}.suspense-fallback`)
					}
					throw thrown
				}
			}

			if (type && typeof type === 'object' && type.$$typeof === LAZY_TYPE) {
				const Resolved = type._init(type._payload)
				return renderElement(React.createElement(Resolved, elProps), `${fullPath}.lazy`)
			}

			if (typeof type === 'string') {
				if (elProps.children === undefined) return el
				const renderedChildren = renderElement(elProps.children, `${fullPath}.${type}`)
				return React.cloneElement(el, undefined, renderedChildren)
			}

			if (typeof type === 'function' && type.prototype && type.prototype.isReactComponent) {
				activePaths.add(fullPath)
				let rec = nodes.get(fullPath)
				if (!rec) {
					rec = { hooks: [], cleanups: new Map() }
					nodes.set(fullPath, rec)
				}
				if (!rec.classInstance) {
					rec.classInstance = new type(elProps)
					rec.classInstance.setState = (partial: any) => {
						const next =
							typeof partial === 'function'
								? partial(rec!.classInstance.state, rec!.classInstance.props)
								: partial
						rec!.classInstance.state = { ...rec!.classInstance.state, ...next }
						scheduleRender()
					}
				}
				rec.classInstance.props = elProps
				if (typeof type.getDerivedStateFromProps === 'function') {
					const derived = type.getDerivedStateFromProps(elProps, rec.classInstance.state)
					if (derived) rec.classInstance.state = { ...rec.classInstance.state, ...derived }
				}
				try {
					const out = rec.classInstance.render()
					return renderElement(out, `${fullPath}.cls`)
				} catch (err: any) {
					if (err && typeof err.then === 'function') throw err
					if (typeof type.getDerivedStateFromError === 'function') {
						const derived = type.getDerivedStateFromError(err)
						rec.classInstance.state = { ...rec.classInstance.state, ...derived }
						if (typeof rec.classInstance.componentDidCatch === 'function') {
							rec.classInstance.componentDidCatch(err, { componentStack: '' })
						}
						const fallbackOut = rec.classInstance.render()
						return renderElement(fallbackOut, `${fullPath}.cls-err`)
					}
					throw err
				}
			}

			if (typeof type === 'function') {
				activePaths.add(fullPath)
				let rec = nodes.get(fullPath)
				if (!rec) {
					rec = { hooks: [], cleanups: new Map() }
					nodes.set(fullPath, rec)
				}
				let hookIndex = 0
				const dispatcher = {
					useContext<T>(ctx: React.Context<T>): T {
						const stack = contextValues.get(ctx)
						if (stack && stack.length > 0) return stack[stack.length - 1]
						return (ctx as any)._currentValue
					},
					useState<S>(initial: S | (() => S)): [S, (next: S | ((prev: S) => S)) => void] {
						const idx = hookIndex++
						if (!(idx in rec!.hooks)) {
							rec!.hooks[idx] = typeof initial === 'function' ? (initial as () => S)() : initial
						}
						const setState = (next: S | ((prev: S) => S)) => {
							if (unmounted) return
							const prev = rec!.hooks[idx]
							const value = typeof next === 'function' ? (next as (prev: S) => S)(prev) : next
							if (!Object.is(prev, value)) {
								rec!.hooks[idx] = value
								render()
							}
						}
						return [rec!.hooks[idx], setState]
					},
					useRef<T>(initial: T): { current: T } {
						const idx = hookIndex++
						if (!(idx in rec!.hooks)) {
							rec!.hooks[idx] = { current: initial }
						}
						return rec!.hooks[idx]
					},
					useMemo<T>(factory: () => T, deps?: any[]): T {
						const idx = hookIndex++
						const prev = rec!.hooks[idx]
						if (!prev || !depsEqual(prev.deps, deps)) {
							const value = factory()
							rec!.hooks[idx] = { value, deps }
							return value
						}
						return prev.value
					},
					useCallback<T extends Function>(cb: T, deps?: any[]): T {
						return dispatcher.useMemo(() => cb, deps)
					},
					useTransition(): [boolean, (fn: () => void) => void] {
						return [false, (fn: () => void) => fn()]
					},
					useEffect(fn: () => void | (() => void), deps?: any[]) {
						const idx = hookIndex++
						const prev = rec!.hooks[idx]
						if (!prev || !depsEqual(prev.deps, deps)) {
							rec!.hooks[idx] = { deps }
							pendingEffects.push({ path: fullPath, index: idx, fn })
						}
					},
					use<T>(usable: any): T {
						if (usable && typeof usable === 'object' && usable.$$typeof === CONTEXT_TYPE) {
							return dispatcher.useContext(usable)
						}
						if (
							usable != null &&
							(typeof usable === 'object' || typeof usable === 'function') &&
							typeof usable.then === 'function'
						) {
							if (usable.status === 'fulfilled') return usable.value
							if (usable.status === 'rejected') throw usable.reason
							let state = usableStates.get(usable)
							if (!state) {
								state = { status: 'pending' }
								usableStates.set(usable, state)
								usable.then(
									(value: any) => {
										state!.status = 'fulfilled'
										state!.value = value
									},
									(reason: any) => {
										state!.status = 'rejected'
										state!.reason = reason
									}
								)
							}
							if (state.status === 'fulfilled') return state.value
							if (state.status === 'rejected') throw state.reason
							throw usable
						}
						throw new TypeError('Unsupported value passed to React.use()')
					},
				}

				const prevDispatcher = internals.H
				internals.H = dispatcher
				let rendered: React.ReactNode
				try {
					rendered = type(elProps)
				} finally {
					internals.H = prevDispatcher
				}
				return renderElement(rendered, `${fullPath}.fn`)
			}

			return el
		}

		hostTree = renderElement(React.createElement(RootComponent, initialProps), 'root')

		for (const [nodePath, rec] of nodes.entries()) {
			if (!activePaths.has(nodePath)) {
				for (const cleanup of rec.cleanups.values()) {
					cleanup()
				}
				rec.cleanups.clear()
				nodes.delete(nodePath)
			}
		}

		for (const eff of pendingEffects) {
			if (!activePaths.has(eff.path)) continue
			const rec = nodes.get(eff.path)
			if (!rec) continue
			const prevCleanup = rec.cleanups.get(eff.index)
			if (prevCleanup) {
				rec.cleanups.delete(eff.index)
				prevCleanup()
			}
			const cleanup = eff.fn()
			if (typeof cleanup === 'function') {
				rec.cleanups.set(eff.index, cleanup)
			}
		}

		return hostTree
	}

	render()

	return {
		getHostTree: () => hostTree,
		getMarkup: () => renderToStaticMarkup(<>{hostTree}</>),
		getContextValue: <T,>(ctx: React.Context<T>): T | undefined => capturedContexts.get(ctx),
		unmount: () => {
			unmounted = true
			for (const rec of nodes.values()) {
				for (const cleanup of rec.cleanups.values()) {
					cleanup()
				}
				rec.cleanups.clear()
			}
			nodes.clear()
		},
	}
}

function setupBrowserEnv(initialPath: string, initialLoaderJson?: string) {
	const listeners = new Map<string, Set<(e?: any) => void>>()
	const parseUrl = (raw: string) => {
		const u = new URL(raw, 'https://example.com')
		return { pathname: u.pathname, search: u.search, hash: u.hash }
	}

	const win: any = {
		scrollY: 0,
		location: {
			protocol: 'https:',
			hostname: 'example.com',
			port: '',
			origin: 'https://example.com',
			...parseUrl(initialPath),
			assign(url: string) {
				win.location.href = url
			},
			replace(url: string) {
				win.location.href = url
			},
		},
		history: {
			state: null as any,
			pushState(state: any, _title: string, url: string) {
				win.history.state = state
				Object.assign(win.location, parseUrl(url))
			},
			replaceState(state: any, _title: string, url: string) {
				win.history.state = state
				Object.assign(win.location, parseUrl(url))
			},
		},
		scrollTo() {},
		addEventListener(type: string, fn: (e?: any) => void) {
			let set = listeners.get(type)
			if (!set) {
				set = new Set()
				listeners.set(type, set)
			}
			set.add(fn)
		},
		removeEventListener(type: string, fn: (e?: any) => void) {
			listeners.get(type)?.delete(fn)
		},
	}
	;(globalThis as any).window = win

	let scriptRemoved = false
	const scriptEl =
		initialLoaderJson !== undefined
			? {
					id: '__dex-loader-data',
					textContent: initialLoaderJson,
					remove() {
						scriptRemoved = true
					},
				}
			: null

	;(globalThis as any).document = {
		title: '',
		getElementById(id: string) {
			if (id === '__dex-loader-data' && scriptEl && !scriptRemoved) {
				return scriptEl
			}
			return null
		},
	}

	return {
		win,
		scriptEl,
		wasScriptRemoved: () => scriptRemoved,
	}
}

describe('resolveLayoutName error propagation', () => {
	it('resolves valid layout selectors and propagates thrown errors instead of stripping the layout', () => {
		expect(resolveLayoutName('admin')).toBe('admin')
		expect(resolveLayoutName(() => 'dashboard')).toBe('dashboard')
		expect(resolveLayoutName(undefined)).toBeUndefined()

		expect(() =>
			resolveLayoutName(() => {
				throw new Error('Layout selector crashed')
			})
		).toThrow('Layout selector crashed')
	})

	it('propagates LayoutSelector errors inside FileRouter to RouterErrorBoundary', async () => {
		process.env.NODE_ENV = 'development'
		console.error = () => {}
		setupBrowserEnv('/broken-layout')

		const routes: Route[] = [
			{
				file: 'broken-layout.tsx',
				path: '/broken-layout',
				segments: [{ kind: 'static', value: 'broken-layout' }],
				importPage: async () => ({
					layout: () => {
						throw new Error('Dynamic layout failure')
					},
					default: () => <div>Should not render without layout</div>,
				}),
			},
		]

		const mounted = mountClientTree(FileRouter, {
			routes,
			loadingDelayMs: 0,
			layouts: {
				global: async () => ({ default: ({ children }) => <div data-layout="global">{children}</div> }),
			},
		})

		await new Promise((r) => setTimeout(r, 20))
		const html = mounted.getMarkup()
		expect(html).toContain('Dynamic layout failure')
		expect(html).toContain('data-dex-error-overlay="true"')
		expect(html).not.toContain('Should not render without layout')

		mounted.unmount()
	})
})

describe('Client-side navigation loader refresh', () => {
	it('clears stale #__dex-loader-data and fetches /__dex/data on client navigation', async () => {
		const env = setupBrowserEnv('/posts/1', JSON.stringify({ title: 'Initial SSR Post 1' }))
		const fetchCalls: string[] = []

		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = String(input)
			fetchCalls.push(url)
			if (url === '/__dex/data?path=%2Fposts%2F2%3Ftab%3Dcomments') {
				return new Response(
					JSON.stringify({ hasLoader: true, data: { title: 'Fetched Post 2' } }),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				)
			}
			if (url === '/__dex/data?path=%2Fno-loader') {
				return new Response(JSON.stringify({ hasLoader: false }), {
					status: 200,
					headers: { 'content-type': 'application/json' },
				})
			}
			if (url === '/__dex/data?path=%2Ffalsy') {
				return new Response(JSON.stringify({ hasLoader: true, data: 0 }), {
					status: 200,
					headers: { 'content-type': 'application/json' },
				})
			}
			return new Response('Not Found', { status: 404 })
		}) as any

		function PostPage() {
			const data = useLoaderData<{ title: string } | undefined>()
			return (
				<main>
					<span>{data ? data.title : 'NO_LOADER_DATA'}</span>
					<Link to="/posts/2?tab=comments">Next Post</Link>
				</main>
			)
		}

		function findAnchorByHref(node: React.ReactNode, href: string): React.ReactElement<any> | null {
			if (!node || typeof node !== 'object') return null
			if (Array.isArray(node)) {
				for (const item of node) {
					const found = findAnchorByHref(item, href)
					if (found) return found
				}
				return null
			}
			if (React.isValidElement(node)) {
				const el = node as React.ReactElement<any>
				if (el.type === 'a' && el.props?.href === href) return el
				return findAnchorByHref(el.props?.children, href)
			}
			return null
		}

		function NoLoaderPage() {
			const data = useLoaderData<{ title: string } | undefined>()
			return <section>{data ? data.title : 'CLEAN_NO_LOADER'}</section>
		}

		function FalsyPage() {
			const count = useLoaderData<number>()
			return <p>{`COUNT:${String(count)}`}</p>
		}

		const routes: Route[] = [
			{
				file: 'posts/[id].tsx',
				path: '/posts/:id',
				segments: [
					{ kind: 'static', value: 'posts' },
					{ kind: 'param', name: 'id' },
				],
				importPage: async () => ({ default: PostPage }),
			},
			{
				file: 'no-loader.tsx',
				path: '/no-loader',
				segments: [{ kind: 'static', value: 'no-loader' }],
				importPage: async () => ({ default: NoLoaderPage }),
			},
			{
				file: 'missing-loader.tsx',
				path: '/missing-loader',
				segments: [{ kind: 'static', value: 'missing-loader' }],
				importPage: async () => ({ default: NoLoaderPage }),
			},
			{
				file: 'falsy.tsx',
				path: '/falsy',
				segments: [{ kind: 'static', value: 'falsy' }],
				importPage: async () => ({ default: FalsyPage }),
			},
		]

		const mounted = mountClientTree(FileRouter, { routes, loadingDelayMs: 0 })
		await new Promise((r) => setTimeout(r, 15))

		// Initial SSR hydration reads #__dex-loader-data without fetching /__dex/data
		expect(mounted.getMarkup()).toContain('Initial SSR Post 1')
		expect(fetchCalls).toEqual([])
		expect(env.wasScriptRemoved()).toBe(false)

		const routerState = mounted.getContextValue(RouterContext)!

		// Clicking <Link to="/posts/2?tab=comments"> clears #__dex-loader-data and fetches /__dex/data
		const nextLink = findAnchorByHref(mounted.getHostTree(), '/posts/2?tab=comments')
		expect(nextLink).not.toBeNull()
		let prevented = false
		nextLink!.props.onClick({
			defaultPrevented: false,
			preventDefault() {
				prevented = true
			},
			metaKey: false,
			ctrlKey: false,
			shiftKey: false,
			altKey: false,
		})
		expect(prevented).toBe(true)
		await new Promise((r) => setTimeout(r, 20))
		expect(env.wasScriptRemoved()).toBe(true)
		expect(env.scriptEl?.textContent).toBe('')
		expect(fetchCalls).toEqual(['/__dex/data?path=%2Fposts%2F2%3Ftab%3Dcomments'])
		expect(mounted.getMarkup()).toContain('Fetched Post 2')
		expect(mounted.getMarkup()).not.toContain('Initial SSR Post 1')

		// Even if a stubborn DOM mock kept returning stale #__dex-loader-data, hasLoader: false returns undefined
		;(globalThis as any).document.getElementById = (id: string) =>
			id === '__dex-loader-data' ? { textContent: JSON.stringify({ title: 'STALE_GHOST' }) } : null

		routerState.navigate('/no-loader')
		await new Promise((r) => setTimeout(r, 20))
		expect(fetchCalls).toContain('/__dex/data?path=%2Fno-loader')
		expect(mounted.getMarkup()).toContain('CLEAN_NO_LOADER')
		expect(mounted.getMarkup()).not.toContain('STALE_GHOST')

		// 404 from /__dex/data also provides undefined
		routerState.navigate('/missing-loader')
		await new Promise((r) => setTimeout(r, 20))
		expect(fetchCalls).toContain('/__dex/data?path=%2Fmissing-loader')
		expect(mounted.getMarkup()).toContain('CLEAN_NO_LOADER')
		expect(mounted.getMarkup()).not.toContain('STALE_GHOST')

		// Falsy loader data (e.g. 0) is preserved via LoaderDataContext.Provider
		routerState.navigate('/falsy')
		await new Promise((r) => setTimeout(r, 20))
		expect(mounted.getMarkup()).toContain('COUNT:0')

		mounted.unmount()
	})

	it('unwraps a Promise in LoaderDataContext via React.use() for PPR and SSR', async () => {
		function AsyncLoaderPage() {
			const data = useLoaderData<{ message: string }>()
			return <div data-ppr="true">{data.message}</div>
		}

		let resolveLoader!: (val: { message: string }) => void
		const loaderPromise = new Promise<{ message: string }>((resolve) => {
			resolveLoader = resolve
		})

		const mounted = mountClientTree(
			() => (
				<LoaderDataContext.Provider value={loaderPromise}>
					<React.Suspense fallback={<span>Loading PPR...</span>}>
						<AsyncLoaderPage />
					</React.Suspense>
				</LoaderDataContext.Provider>
			),
			{}
		)

		expect(mounted.getMarkup()).toContain('Loading PPR...')

		resolveLoader({ message: 'Streamed PPR Data' })
		await new Promise((r) => setTimeout(r, 15))
		expect(mounted.getMarkup()).toContain('Streamed PPR Data')
		mounted.unmount()

		const stream = await renderToReadableStream(
			<LoaderDataContext.Provider value={Promise.resolve({ message: 'SSR Stream Data' })}>
				<React.Suspense fallback={<span>Loading...</span>}>
					<AsyncLoaderPage />
				</React.Suspense>
			</LoaderDataContext.Provider>
		)
		await stream.allReady
		const html = await new Response(stream).text()
		expect(html).toContain('SSR Stream Data')
	})

	it('propagates HTTP 500 from /__dex/data to RouterErrorBoundary and passes loader data to GlobalLayout', async () => {
		process.env.NODE_ENV = 'development'
		console.error = () => {}
		setupBrowserEnv('/items?tab=1', JSON.stringify({ heading: 'Initial Heading' }))

		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = String(input)
			if (url === '/__dex/data?path=%2Fitems%3Ftab%3D2') {
				return new Response(
					JSON.stringify({ hasLoader: true, data: { heading: 'Tab 2 Heading' } }),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				)
			}
			if (url === '/__dex/data?path=%2Fbroken') {
				return new Response('Internal Server Error', { status: 500 })
			}
			return new Response(JSON.stringify({ hasLoader: false }), { status: 404 })
		}) as any

		function GlobalShell({ children }: { children: React.ReactNode }) {
			const data = useLoaderData<{ heading: string } | undefined>()
			return (
				<div data-global-heading={data?.heading ?? 'NONE'}>
					<header>{data?.heading ?? 'NONE'}</header>
					{children}
				</div>
			)
		}

		function ItemsPage() {
			const data = useLoaderData<{ heading: string } | undefined>()
			const query = useQuery()
			return (
				<main>
					<span>{`${query.get('tab')}:${data?.heading ?? 'NONE'}`}</span>
				</main>
			)
		}

		function BrokenPage() {
			const data = useLoaderData<{ heading: string } | undefined>()
			return <div>{data?.heading ?? 'NO_DATA'}</div>
		}

		const routes: Route[] = [
			{
				file: 'items.tsx',
				path: '/items',
				segments: [{ kind: 'static', value: 'items' }],
				importPage: async () => ({ default: ItemsPage }),
			},
			{
				file: 'broken.tsx',
				path: '/broken',
				segments: [{ kind: 'static', value: 'broken' }],
				importPage: async () => ({ default: BrokenPage }),
			},
		]

		const mounted = mountClientTree(FileRouter, {
			routes,
			GlobalLayout: GlobalShell,
			loadingDelayMs: 0,
		})
		await new Promise((r) => setTimeout(r, 20))

		expect(mounted.getMarkup()).toContain('data-global-heading="Initial Heading"')
		expect(mounted.getMarkup()).toContain('1:Initial Heading')

		const routerState = mounted.getContextValue(RouterContext)!

		// Query param change updates GlobalLayout and Page loader data
		routerState.navigate('/items?tab=2')
		await new Promise((r) => setTimeout(r, 20))
		expect(mounted.getMarkup()).toContain('data-global-heading="Tab 2 Heading"')
		expect(mounted.getMarkup()).toContain('2:Tab 2 Heading')

		// HTTP 500 from /__dex/data propagates error to RouterErrorBoundary instead of returning undefined
		routerState.navigate('/broken')
		await new Promise((r) => setTimeout(r, 20))
		const errMarkup = mounted.getMarkup()
		expect(errMarkup).toContain('data-dex-error-overlay="true"')
		expect(errMarkup).toContain('500')
		expect(errMarkup).not.toContain('NO_DATA')

		mounted.unmount()
	})

	it('caches React.lazy wrapper per route so query param changes do not unmount/remount Layout or Page', async () => {
		setupBrowserEnv('/tabs?tab=1')
		globalThis.fetch = (async () => new Response(JSON.stringify({ hasLoader: false }), { status: 404 })) as any

		let layoutMounts = 0
		let pageMounts = 0

		function TabLayout({ children }: { children: React.ReactNode }) {
			React.useEffect(() => {
				layoutMounts++
			}, [])
			return <section data-tab-layout="true">{children}</section>
		}

		function TabsPage() {
			React.useEffect(() => {
				pageMounts++
			}, [])
			const query = useQuery()
			return <main>{`tab:${query.get('tab')}`}</main>
		}

		const routes: Route[] = [
			{
				file: 'tabs.tsx',
				path: '/tabs',
				segments: [{ kind: 'static', value: 'tabs' }],
				importPage: async () => ({ layout: 'tab', default: TabsPage }),
			},
		]

		const mounted = mountClientTree(FileRouter, {
			routes,
			layouts: { tab: async () => ({ default: TabLayout }) },
			loadingDelayMs: 0,
		})
		await new Promise((r) => setTimeout(r, 20))

		expect(mounted.getMarkup()).toContain('tab:1')
		expect(layoutMounts).toBe(1)
		expect(pageMounts).toBe(1)

		const routerState = mounted.getContextValue(RouterContext)!
		routerState.navigate('/tabs?tab=2')
		await new Promise((r) => setTimeout(r, 20))

		expect(mounted.getMarkup()).toContain('tab:2')
		expect(layoutMounts).toBe(1)
		expect(pageMounts).toBe(1)

		mounted.unmount()
	})

	it('skips fetching /__dex/data when navigating to a route with hasLoader: false', async () => {
		const env = setupBrowserEnv('/home', JSON.stringify({ msg: 'Initial Home SSR' }))
		const fetchCalls: string[] = []

		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = String(input)
			fetchCalls.push(url)
			if (url === '/__dex/data?path=%2Fwith-loader') {
				return new Response(
					JSON.stringify({ hasLoader: true, data: { msg: 'From Server Loader' } }),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				)
			}
			return new Response(JSON.stringify({ hasLoader: false }), { status: 404 })
		}) as any

		function HomePage() {
			const data = useLoaderData<{ msg: string } | undefined>()
			return <main>{data ? data.msg : 'NO_DATA'}</main>
		}

		function StaticPage() {
			const data = useLoaderData<{ msg: string } | undefined>()
			return <section>{data ? data.msg : 'STATIC_NO_LOADER'}</section>
		}

		function LoaderPage() {
			const data = useLoaderData<{ msg: string } | undefined>()
			return <article>{data ? data.msg : 'NO_DATA'}</article>
		}

		const routes: Route[] = [
			{
				file: 'home.tsx',
				path: '/home',
				segments: [{ kind: 'static', value: 'home' }],
				hasLoader: true,
				importPage: async () => ({ default: HomePage }),
			},
			{
				file: 'static.tsx',
				path: '/static',
				segments: [{ kind: 'static', value: 'static' }],
				hasLoader: false,
				importPage: async () => ({ default: StaticPage }),
			},
			{
				file: 'with-loader.tsx',
				path: '/with-loader',
				segments: [{ kind: 'static', value: 'with-loader' }],
				hasLoader: true,
				importPage: async () => ({ default: LoaderPage }),
			},
		]

		const mounted = mountClientTree(FileRouter, { routes, loadingDelayMs: 0 })
		await new Promise((r) => setTimeout(r, 15))
		expect(mounted.getMarkup()).toContain('Initial Home SSR')
		expect(fetchCalls).toEqual([])

		const routerState = mounted.getContextValue(RouterContext)!

		// Navigate to a route with hasLoader: false — must NOT call fetch('/__dex/data...')
		routerState.navigate('/static')
		await new Promise((r) => setTimeout(r, 20))
		expect(env.wasScriptRemoved()).toBe(true)
		expect(fetchCalls).toEqual([])
		expect(mounted.getMarkup()).toContain('STATIC_NO_LOADER')
		expect(mounted.getMarkup()).not.toContain('Initial Home SSR')

		// Navigate to a route with hasLoader: true — must call fetch('/__dex/data...')
		routerState.navigate('/with-loader')
		await new Promise((r) => setTimeout(r, 20))
		expect(fetchCalls).toEqual(['/__dex/data?path=%2Fwith-loader'])
		expect(mounted.getMarkup()).toContain('From Server Loader')

		mounted.unmount()
	})
})
