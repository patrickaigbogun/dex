import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import React from 'react'
import { renderToReadableStream, renderToStaticMarkup } from 'react-dom/server'
import { ensureGeneratedClientEntry } from '../../dev/src/tasks'
import {
	DelayedFallback,
	FileRouter,
	Head,
	Link,
	Outlet,
	Redirect,
	RouterContext,
	RouterErrorBoundary,
	applyMetadata,
	createStaticRouterState,
	useHead,
	useOutletContext,
	type RedirectProps,
	type RouterState,
} from '../src/client/router'
import type { Metadata, Route } from '../src/types'

const originalWindow = (globalThis as any).window
const originalDocument = (globalThis as any).document
const originalNodeEnv = process.env.NODE_ENV
const originalConsoleWarn = console.warn
const tempDirs: string[] = []

afterEach(async () => {
	console.warn = originalConsoleWarn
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
	if (originalNodeEnv === undefined) {
		delete process.env.NODE_ENV
	} else {
		process.env.NODE_ENV = originalNodeEnv
	}
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!
		await rm(dir, { recursive: true, force: true })
	}
})

/**
 * Minimal React 19 hook harness for testing client-only effects (`Redirect`, `Head`, `FileRouter`)
 * without relying on `react-dom/client` (which is mocked globally in `@dex/core` tests).
 */
function mountHookComponent<P>(
	Component: (props: P) => React.ReactElement | null,
	initialProps: P,
	contextOverrides?: Map<React.Context<any>, any>
) {
	const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE
	const hooks: any[] = []
	const pendingEffects: Array<{ index: number; fn: () => void | (() => void); deps?: any[] }> = []
	const cleanups = new Map<number, () => void>()
	let props = initialProps
	let lastOutput: React.ReactElement | null = null
	let hookIndex = 0
	let unmounted = false

	const depsEqual = (a?: any[], b?: any[]) => {
		if (!a || !b || a.length !== b.length) return false
		for (let i = 0; i < a.length; i++) {
			if (!Object.is(a[i], b[i])) return false
		}
		return true
	}

	const dispatcher = {
		useContext<T>(ctx: React.Context<T>): T {
			if (contextOverrides?.has(ctx)) return contextOverrides.get(ctx)
			return (ctx as any)._currentValue
		},
		useState<S>(initial: S | (() => S)): [S, (next: S | ((prev: S) => S)) => void] {
			const idx = hookIndex++
			if (!(idx in hooks)) {
				hooks[idx] = typeof initial === 'function' ? (initial as () => S)() : initial
			}
			const setState = (next: S | ((prev: S) => S)) => {
				if (unmounted) return
				const prev = hooks[idx]
				const value = typeof next === 'function' ? (next as (prev: S) => S)(prev) : next
				if (!Object.is(prev, value)) {
					hooks[idx] = value
					render()
				}
			}
			return [hooks[idx], setState]
		},
		useRef<T>(initial: T): { current: T } {
			const idx = hookIndex++
			if (!(idx in hooks)) {
				hooks[idx] = { current: initial }
			}
			return hooks[idx]
		},
		useMemo<T>(factory: () => T, deps?: any[]): T {
			const idx = hookIndex++
			const prev = hooks[idx]
			if (!prev || !depsEqual(prev.deps, deps)) {
				const value = factory()
				hooks[idx] = { value, deps }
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
			const prev = hooks[idx]
			if (!prev || !depsEqual(prev.deps, deps)) {
				hooks[idx] = { deps }
				pendingEffects.push({ index: idx, fn, deps })
			}
		},
	}

	function render() {
		if (unmounted) return lastOutput
		hookIndex = 0
		pendingEffects.length = 0
		const prevDispatcher = internals.H
		internals.H = dispatcher
		try {
			lastOutput = Component(props)
		} finally {
			internals.H = prevDispatcher
		}

		const toRun = pendingEffects.splice(0, pendingEffects.length)
		for (const eff of toRun) {
			const prevCleanup = cleanups.get(eff.index)
			if (prevCleanup) {
				cleanups.delete(eff.index)
				prevCleanup()
			}
			const cleanup = eff.fn()
			if (typeof cleanup === 'function') {
				cleanups.set(eff.index, cleanup)
			}
		}
		return lastOutput
	}

	render()

	return {
		getOutput: () => lastOutput,
		rerender: (nextProps: P) => {
			props = nextProps
			return render()
		},
		unmount: () => {
			unmounted = true
			for (const cleanup of cleanups.values()) {
				cleanup()
			}
			cleanups.clear()
		},
	}
}

/**
 * Recursive React 19 test tree runner supporting FunctionComponent hooks/effects,
 * ClassComponent error boundaries, Context.Provider, React.Suspense, and React.lazy
 * without depending on `react-dom/client` (which is mocked globally in `@dex/core` tests).
 */
function mountReactTree<P extends Record<string, any>>(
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
	const capturedContexts = new Map<React.Context<any>, any>()
	let props = initialProps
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
						const next = typeof partial === 'function' ? partial(rec!.classInstance.state, rec!.classInstance.props) : partial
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

		hostTree = renderElement(React.createElement(RootComponent, props), 'root')

		// Clean up unmounted node effects
		for (const [nodePath, rec] of nodes.entries()) {
			if (!activePaths.has(nodePath)) {
				for (const cleanup of rec.cleanups.values()) {
					cleanup()
				}
				rec.cleanups.clear()
				nodes.delete(nodePath)
			}
		}

		// Run pending effects on active nodes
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
		getMarkup: () => renderToStaticMarkup(<>{hostTree}</>),
		getContextValue: <T,>(ctx: React.Context<T>): T | undefined => capturedContexts.get(ctx),
		rerender: (nextProps: P) => {
			props = nextProps
			return render()
		},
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

function createMockDocument() {
	const metaTags: Array<{
		tagName: string
		attrs: Record<string, string>
		content: string
		setAttribute: (k: string, v: string) => void
		getAttribute: (k: string) => string | undefined
	}> = []
	const elementsById = new Map<string, { id: string; scrollIntoView: () => void; scrolled: number }>()

	const doc = {
		title: '',
		head: {
			appendChild(el: any) {
				el.parentNode = doc.head
				metaTags.push(el)
				return el
			},
			removeChild(el: any) {
				const idx = metaTags.indexOf(el)
				if (idx !== -1) metaTags.splice(idx, 1)
				el.parentNode = null
				return el
			},
		},
		createElement(tagName: string) {
			const attrs: Record<string, string> = {}
			const el: any = {
				tagName: tagName.toUpperCase(),
				attrs,
				content: '',
				parentNode: null,
				setAttribute(k: string, v: string) {
					attrs[k] = v
					if (k === 'content') el.content = v
					if (k === 'name') el.name = v
				},
				getAttribute(k: string) {
					return attrs[k]
				},
				removeAttribute(k: string) {
					delete attrs[k]
					if (k === 'content') el.content = ''
					if (k === 'name') delete el.name
				},
				remove() {
					doc.head.removeChild(el)
				},
			}
			return el
		},
		querySelector(selector: string) {
			const match = /^meta\[(name|property)="([^"]+)"\]$/.exec(selector)
			if (!match) return null
			const [, attr, key] = match
			return metaTags.find((t) => t.attrs[attr!] === key || (attr === 'name' && (t as any).name === key)) ?? null
		},
		getElementById(id: string) {
			return elementsById.get(id) ?? null
		},
		_metaTags: metaTags,
		_registerElement(id: string) {
			const entry = {
				id,
				scrolled: 0,
				scrollIntoView() {
					entry.scrolled++
				},
			}
			elementsById.set(id, entry)
			return entry
		},
	}
	;(globalThis as any).document = doc
	return doc
}

function createMockWindow(initialPath = '/') {
	const listeners = new Map<string, Set<(e?: any) => void>>()
	const historyEntries: Array<{ state: any; url: string }> = [{ state: null, url: initialPath }]
	let historyIdx = 0
	const scrollCalls: Array<[number, number]> = []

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
			get state() {
				return historyEntries[historyIdx]?.state ?? null
			},
			pushState(state: any, _title: string, url: string) {
				historyEntries.splice(historyIdx + 1)
				historyEntries.push({ state, url })
				historyIdx = historyEntries.length - 1
				Object.assign(win.location, parseUrl(url))
			},
			replaceState(state: any, _title: string, url: string) {
				historyEntries[historyIdx] = { state, url }
				Object.assign(win.location, parseUrl(url))
			},
		},
		scrollTo(x: number, y: number) {
			win.scrollY = y
			scrollCalls.push([x, y])
		},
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
		dispatchPop(targetIdx: number) {
			historyIdx = targetIdx
			const entry = historyEntries[historyIdx]!
			Object.assign(win.location, parseUrl(entry.url))
			for (const fn of listeners.get('popstate') ?? []) {
				fn({ state: entry.state })
			}
		},
		_scrollCalls: scrollCalls,
		_historyEntries: historyEntries,
	}

	;(globalThis as any).window = win
	return win
}

describe('Active <Link> support', () => {
	it('sets aria-current="page", data-active="true", and merges activeClassName on exact match', () => {
		const state = createStaticRouterState('/about')
		const html = renderToStaticMarkup(
			<RouterContext.Provider value={state}>
				<nav>
					<Link to="/" className="nav-link" activeClassName="is-active">
						Home
					</Link>
					<Link to="/about" className="nav-link" activeClassName="is-active">
						About
					</Link>
				</nav>
			</RouterContext.Provider>
		)

		expect(html).toContain('<a class="nav-link" href="/">Home</a>')
		expect(html).toContain('href="/about"')
		expect(html).toContain('class="nav-link is-active"')
		expect(html).toContain('aria-current="page"')
		expect(html).toContain('data-active="true"')
	})

	it('defaults exact=true so /about does not falsely match /about/team unless exact={false}', () => {
		const state = createStaticRouterState('/about/team')
		const defaultHtml = renderToStaticMarkup(
			<RouterContext.Provider value={state}>
				<Link to="/about" activeClassName="active">
					About
				</Link>
			</RouterContext.Provider>
		)
		expect(defaultHtml).not.toContain('aria-current="page"')
		expect(defaultHtml).not.toContain('data-active="true"')
		expect(defaultHtml).not.toContain('active')

		const prefixHtml = renderToStaticMarkup(
			<RouterContext.Provider value={state}>
				<Link to="/about" exact={false} activeClassName="active">
					About
				</Link>
			</RouterContext.Provider>
		)
		expect(prefixHtml).toContain('aria-current="page"')
		expect(prefixHtml).toContain('data-active="true"')
		expect(prefixHtml).toContain('class="active"')

		// /about should never match /about-us even with exact={false}
		const siblingState = createStaticRouterState('/about-us')
		const siblingHtml = renderToStaticMarkup(
			<RouterContext.Provider value={siblingState}>
				<Link to="/about" exact={false} activeClassName="active">
					About
				</Link>
			</RouterContext.Provider>
		)
		expect(siblingHtml).not.toContain('aria-current="page"')
		expect(siblingHtml).not.toContain('data-active="true"')
	})
})

describe('<Redirect /> component', () => {
	it('navigates on mount with replace=true by default and renders null', () => {
		const calls: Array<{ to: string; options?: { replace?: boolean } }> = []
		const state: RouterState = {
			...createStaticRouterState('/old'),
			navigate: (to, options) => {
				calls.push({ to, options })
			},
		}

		const ctxMap = new Map<React.Context<any>, any>([[RouterContext, state]])
		const mounted = mountHookComponent<RedirectProps>(Redirect, { to: '/new' }, ctxMap)

		expect(mounted.getOutput()).toBeNull()
		expect(calls).toEqual([{ to: '/new', options: { replace: true } }])

		mounted.rerender({ to: '/final', replace: false })
		expect(calls).toEqual([
			{ to: '/new', options: { replace: true } },
			{ to: '/final', options: { replace: false } },
		])
		mounted.unmount()
	})

	it('navigate() and <Redirect /> reject cross-origin URLs unless external: true', async () => {
		const win = createMockWindow('/start')
		const assignCalls: string[] = []
		win.location.assign = (url: string) => {
			assignCalls.push(url)
		}
		const warnings: string[] = []
		console.warn = (...args: any[]) => {
			warnings.push(args.map(String).join(' '))
		}

		function StartPage() {
			return <div>Start Page</div>
		}

		const routes: Route[] = [
			{
				file: 'start.tsx',
				path: '/start',
				segments: [{ kind: 'static', value: 'start' }],
				importPage: async () => ({ default: StartPage }),
			},
			{
				file: 'redirect-blocked.tsx',
				path: '/redirect-blocked',
				segments: [{ kind: 'static', value: 'redirect-blocked' }],
				importPage: async () => ({
					default: () => <Redirect to="https://evil.example.com/phish" />,
				}),
			},
			{
				file: 'redirect-allowed.tsx',
				path: '/redirect-allowed',
				segments: [{ kind: 'static', value: 'redirect-allowed' }],
				importPage: async () => ({
					default: () => <Redirect to="https://trusted.example.com/sso" external />,
				}),
			},
		]

		const mounted = mountReactTree(FileRouter, { routes, loadingDelayMs: 0 })
		await new Promise((r) => setTimeout(r, 20))
		const routerState = mounted.getContextValue(RouterContext)!

		// Imperative navigate() blocks cross-origin without external: true
		routerState.navigate('https://evil.example.com/steal')
		await new Promise((r) => setTimeout(r, 15))
		expect(assignCalls).toEqual([])
		expect(win.location.pathname).toBe('/start')
		expect(warnings.some((w) => w.includes('Blocked cross-origin navigation'))).toBe(true)

		// Declarative <Redirect /> without external also blocks cross-origin
		routerState.navigate('/redirect-blocked')
		await new Promise((r) => setTimeout(r, 20))
		expect(assignCalls).toEqual([])
		expect(win.location.pathname).toBe('/redirect-blocked')

		// Imperative navigate() with external: true allows cross-origin redirect
		routerState.navigate('https://trusted.example.com/out', { external: true })
		expect(assignCalls).toEqual(['https://trusted.example.com/out'])

		// Declarative <Redirect external /> allows cross-origin redirect
		routerState.navigate('/redirect-allowed')
		await new Promise((r) => setTimeout(r, 20))
		expect(assignCalls).toEqual([
			'https://trusted.example.com/out',
			'https://trusted.example.com/sso',
		])

		mounted.unmount()
	})
})

describe('<Outlet /> and useOutletContext()', () => {
	it('renders child route inside layout and passes outlet context through <Outlet context={...} />', async () => {
		createMockWindow('/dashboard')

		function DashboardLayout() {
			return (
				<section data-layout="dashboard">
					<header>Dashboard Shell</header>
					<Outlet context={{ user: 'ada', role: 'admin' }} />
				</section>
			)
		}

		function DashboardPage() {
			const ctx = useOutletContext<{ user: string; role: string }>()
			return (
				<main data-page="dashboard">
					{`${ctx.user}:${ctx.role}`}
				</main>
			)
		}

		const routes: Route[] = [
			{
				file: 'dashboard.tsx',
				path: '/dashboard',
				segments: [{ kind: 'static', value: 'dashboard' }],
				importPage: async () => ({
					layout: 'dashboard',
					default: DashboardPage,
				}),
			},
		]

		const layouts = {
			dashboard: async () => ({ default: DashboardLayout }),
		}

		const mounted = mountReactTree(FileRouter, {
			routes,
			layouts,
			loadingDelayMs: 0,
		})
		await new Promise((r) => setTimeout(r, 25))

		const markup = mounted.getMarkup()
		expect(markup).toContain('<section data-layout="dashboard">')
		expect(markup).toContain('<header>Dashboard Shell</header>')
		expect(markup).toContain('<main data-page="dashboard">ada:admin</main>')

		// <Outlet /> with no child returns empty markup
		expect(renderToStaticMarkup(<Outlet context={{ ignored: true }} />)).toBe('')

		mounted.unmount()
	})
})

describe('applyMetadata & <Head />', () => {
	it('updates title, description, OG tags, Twitter card, and blocks unsafe URLs', () => {
		const doc = createMockDocument()

		applyMetadata({
			title: 'Post Title',
			description: 'Post summary',
			ogTitle: 'OG Post Title',
			ogDescription: 'OG Summary',
			ogImage: 'https://example.com/cover.png',
			ogType: 'article',
			url: 'https://example.com/posts/1',
			twitterCard: 'summary_large_image',
		})

		expect(doc.title).toBe('Post Title')
		expect(doc.querySelector('meta[name="description"]')?.content).toBe('Post summary')
		expect(doc.querySelector('meta[property="og:title"]')?.content).toBe('OG Post Title')
		expect(doc.querySelector('meta[property="og:description"]')?.content).toBe('OG Summary')
		expect(doc.querySelector('meta[property="og:image"]')?.content).toBe('https://example.com/cover.png')
		expect(doc.querySelector('meta[property="og:type"]')?.content).toBe('article')
		expect(doc.querySelector('meta[property="og:url"]')?.content).toBe('https://example.com/posts/1')
		expect(doc.querySelector('meta[name="twitter:card"]')?.content).toBe('summary_large_image')

		// Unsafe javascript: and data: URLs must be rejected and must not overwrite safe tags
		applyMetadata({
			ogImage: 'javascript:alert(1)',
			url: 'data:text/html,<script>alert(1)</script>',
		})
		expect(doc.querySelector('meta[property="og:image"]')?.content).toBe('https://example.com/cover.png')
		expect(doc.querySelector('meta[property="og:url"]')?.content).toBe('https://example.com/posts/1')
	})

	it('<Head /> renders native React 19 <title>, <meta>, and <link> tags hoisted into <head> during renderToReadableStream SSR', async () => {
		function ArticlePage() {
			return (
				<article>
					<Head
						title="SSR Hoisted Title"
						description="Native React 19 hoisting"
						ogTitle="OG Hoisted Title"
						ogDescription="OG Description"
						ogImage="https://example.com/cover.png"
						ogType="article"
						url="https://example.com/articles/1"
						twitterCard="summary_large_image"
					>
						<link rel="icon" href="/favicon.ico" />
					</Head>
					<h1>Article Body</h1>
				</article>
			)
		}

		const stream = await renderToReadableStream(
			<html>
				<head />
				<body>
					<ArticlePage />
				</body>
			</html>
		)
		await stream.allReady
		const html = await new Response(stream).text()

		const headMatch = /<head>([\s\S]*?)<\/head>/.exec(html)
		expect(headMatch).not.toBeNull()
		const headHtml = headMatch![1]!

		expect(headHtml).toContain('<title>SSR Hoisted Title</title>')
		expect(headHtml).toContain('<meta name="description" content="Native React 19 hoisting"/>')
		expect(headHtml).toContain('<meta property="og:title" content="OG Hoisted Title"/>')
		expect(headHtml).toContain('<meta property="og:description" content="OG Description"/>')
		expect(headHtml).toContain('<meta property="og:image" content="https://example.com/cover.png"/>')
		expect(headHtml).toContain('<meta property="og:type" content="article"/>')
		expect(headHtml).toContain('<meta property="og:url" content="https://example.com/articles/1"/>')
		expect(headHtml).toContain('<link rel="canonical" href="https://example.com/articles/1"/>')
		expect(headHtml).toContain('<meta name="twitter:card" content="summary_large_image"/>')
		expect(headHtml).toContain('<link rel="icon" href="/favicon.ico"/>')
		expect(html).toContain('<body><article><h1>Article Body</h1></article></body>')

		// Unsafe URLs must be omitted in native <Head /> output
		const unsafeMarkup = renderToStaticMarkup(
			<Head
				title="Safe Title"
				ogImage="javascript:alert(1)"
				ogVideo="data:text/html,<script>alert(1)</script>"
				url="javascript:alert(2)"
				canonical="data:text/plain,bad"
			/>
		)
		expect(unsafeMarkup).toContain('<title>Safe Title</title>')
		expect(unsafeMarkup).not.toContain('og:image')
		expect(unsafeMarkup).not.toContain('og:video')
		expect(unsafeMarkup).not.toContain('og:url')
		expect(unsafeMarkup).not.toContain('canonical')
	})

	it('useHead() updates document metadata on mount/rerender and cleans up created tags on unmount', () => {
		const doc = createMockDocument()
		doc.title = 'Original Site Title'

		// Pre-existing tag should be updated but NOT deleted on unmount
		const existingTag = doc.createElement('meta')
		existingTag.setAttribute('name', 'twitter:card')
		existingTag.setAttribute('content', 'summary')
		doc.head.appendChild(existingTag)

		function DynamicPage(props: Metadata) {
			useHead(props)
			return null
		}

		const mounted = mountHookComponent<Metadata>(DynamicPage, {
			title: 'Initial Dynamic Title',
			description: 'Dynamic description',
			ogImage: 'https://example.com/a.png',
		})

		expect(doc.title).toBe('Initial Dynamic Title')
		expect(doc.querySelector('meta[name="description"]')?.content).toBe('Dynamic description')
		expect(doc.querySelector('meta[property="og:title"]')?.content).toBe('Initial Dynamic Title')
		expect(doc.querySelector('meta[property="og:image"]')?.content).toBe('https://example.com/a.png')

		// Rerender removes description and replaces with url; old created tags are cleaned up first
		mounted.rerender({
			title: 'Updated Dynamic Title',
			ogImage: 'javascript:alert(2)',
			url: '/posts/dynamic',
		})
		expect(doc.title).toBe('Updated Dynamic Title')
		expect(doc.querySelector('meta[name="description"]')).toBeNull()
		expect(doc.querySelector('meta[property="og:image"]')).toBeNull()
		expect(doc.querySelector('meta[property="og:url"]')?.content).toBe('/posts/dynamic')

		// Unmount removes all tags created by useHead and restores title, keeping pre-existing tags
		mounted.unmount()
		expect(doc.title).toBe('Original Site Title')
		expect(doc.querySelector('meta[property="og:title"]')).toBeNull()
		expect(doc.querySelector('meta[property="og:url"]')).toBeNull()
		expect(doc.querySelector('meta[name="twitter:card"]')?.content).toBe('summary')
	})

	it('useHead() restores pre-existing <meta> tag content values (and removes added content attrs) on unmount', () => {
		const doc = createMockDocument()
		doc.title = 'Base Site'

		const preExistingDesc = doc.createElement('meta')
		preExistingDesc.setAttribute('name', 'description')
		preExistingDesc.setAttribute('content', 'Original site description')
		doc.head.appendChild(preExistingDesc)

		const preExistingOgTitle = doc.createElement('meta')
		preExistingOgTitle.setAttribute('property', 'og:title')
		preExistingOgTitle.setAttribute('content', 'Original OG Title')
		doc.head.appendChild(preExistingOgTitle)

		const preExistingTwitterNoContent = doc.createElement('meta')
		preExistingTwitterNoContent.setAttribute('name', 'twitter:card')
		doc.head.appendChild(preExistingTwitterNoContent)

		function PageWithHead(props: Metadata) {
			useHead(props)
			return null
		}

		const mounted = mountHookComponent<Metadata>(PageWithHead, {
			title: 'Page Title',
			description: 'Page specific description',
			ogTitle: 'Page OG Title',
			twitterCard: 'summary_large_image',
		})

		expect(doc.title).toBe('Page Title')
		expect(preExistingDesc.getAttribute('content')).toBe('Page specific description')
		expect(preExistingOgTitle.getAttribute('content')).toBe('Page OG Title')
		expect(preExistingTwitterNoContent.getAttribute('content')).toBe('summary_large_image')

		mounted.unmount()

		expect(doc.title).toBe('Base Site')
		expect(preExistingDesc.getAttribute('content')).toBe('Original site description')
		expect(preExistingDesc.content).toBe('Original site description')
		expect(preExistingOgTitle.getAttribute('content')).toBe('Original OG Title')
		expect(preExistingOgTitle.content).toBe('Original OG Title')
		expect(preExistingTwitterNoContent.getAttribute('content')).toBeUndefined()
		expect(preExistingTwitterNoContent.content).toBe('')
	})
})

describe('RouterErrorBoundary dev overlay & fallbacks', () => {
	it('renders dev error overlay with name, message, <pre><code> stack trace, and Try again button in dev mode', () => {
		process.env.NODE_ENV = 'development'
		const err = new TypeError('Cannot read properties of undefined')
		err.stack = 'TypeError: Cannot read properties of undefined\n    at BrokenPage (page.tsx:10:5)'

		const boundary = new RouterErrorBoundary({ children: <div>OK</div> })
		boundary.state = {
			hasError: true,
			error: err,
			prevResetKey: undefined,
		}

		const html = renderToStaticMarkup(boundary.render() as React.ReactElement)
		expect(html).toContain('TypeError')
		expect(html).toContain('Cannot read properties of undefined')
		expect(html).toContain('<pre')
		expect(html).toContain('<code>')
		expect(html).toContain('BrokenPage (page.tsx:10:5)')
		expect(html).toContain('Try again')
	})

	it('hides stack traces and internal error details in production mode', () => {
		process.env.NODE_ENV = 'production'
		const err = new Error('SECRET_DB_PASSWORD_LEAK')
		err.stack = 'Error: SECRET_DB_PASSWORD_LEAK\n    at secretFile.ts:99:1'

		const boundary = new RouterErrorBoundary({ children: <div>OK</div> })
		boundary.state = {
			hasError: true,
			error: err,
			prevResetKey: undefined,
		}

		const html = renderToStaticMarkup(boundary.render() as React.ReactElement)
		expect(html).toContain('Something went wrong')
		expect(html).toContain('Try again')
		expect(html).not.toContain('SECRET_DB_PASSWORD_LEAK')
		expect(html).not.toContain('secretFile.ts')
		expect(html).not.toContain('<pre')
	})

	it('renders custom fallback when provided', () => {
		process.env.NODE_ENV = 'development'
		const err = new Error('Custom boom')
		function CustomFallback({ error }: { error: unknown; reset: () => void }) {
			return <div data-custom="true">{error instanceof Error ? error.message : String(error)}</div>
		}

		const boundary = new RouterErrorBoundary({
			children: <div>OK</div>,
			fallback: CustomFallback,
		})
		boundary.state = {
			hasError: true,
			error: err,
			prevResetKey: undefined,
		}

		const html = renderToStaticMarkup(boundary.render() as React.ReactElement)
		expect(html).toBe('<div data-custom="true">Custom boom</div>')
	})
})

describe('FileRouter React 19 Suspense, scroll restoration, #hash scrolling, and 150ms loading delay', () => {
	it('restores scroll position on popstate, scrolls #hash into view, and respects scroll: false', async () => {
		const win = createMockWindow('/home')
		const doc = createMockDocument()
		const sectionEl = doc._registerElement('details')

		const routes: Route[] = [
			{
				file: 'home.tsx',
				path: '/home',
				segments: [{ kind: 'static', value: 'home' }],
				importPage: async () => ({ default: () => <div>Home</div> }),
			},
			{
				file: 'about.tsx',
				path: '/about',
				segments: [{ kind: 'static', value: 'about' }],
				importPage: async () => ({ default: () => <div>About</div> }),
			},
		]

		const mounted = mountReactTree(FileRouter, { routes, loadingDelayMs: 0 })
		// Wait for initial React.lazy route module promise to resolve
		await new Promise((r) => setTimeout(r, 15))
		expect(mounted.getMarkup()).toContain('Home')

		const getRouterState = (): RouterState => mounted.getContextValue(RouterContext)!

		// Scroll down on /home and navigate to /about
		win.scrollY = 420
		getRouterState().navigate('/about')
		await new Promise((r) => setTimeout(r, 15))
		expect(mounted.getMarkup()).toContain('About')

		// Forward navigation scrolls to (0, 0) after commit
		expect(win._scrollCalls.at(-1)).toEqual([0, 0])

		// Navigate with scroll: false should NOT call scrollTo
		const callsBeforeNoScroll = win._scrollCalls.length
		win.scrollY = 180
		getRouterState().navigate('/home', { scroll: false })
		await new Promise((r) => setTimeout(r, 15))
		expect(mounted.getMarkup()).toContain('Home')
		expect(win._scrollCalls.length).toBe(callsBeforeNoScroll)

		// Navigate with #hash should scroll target element into view
		getRouterState().navigate('/about#details')
		await new Promise((r) => setTimeout(r, 15))
		expect(sectionEl.scrolled).toBe(1)

		// Browser Back (popstate) to index 0 (/home where scrollY was 420)
		win.dispatchPop(0)
		await new Promise((r) => setTimeout(r, 15))
		expect(win._scrollCalls.at(-1)).toEqual([0, 420])

		mounted.unmount()
	})

	it('delays showing initial Suspense loading fallback for 150ms via DelayedFallback to prevent flash on fast loads', async () => {
		createMockWindow('/slow')
		createMockDocument()

		let resolvePage!: (mod: any) => void
		const routes: Route[] = [
			{
				file: 'slow-150ms.tsx',
				path: '/slow',
				segments: [{ kind: 'static', value: 'slow' }],
				importPage: () =>
					new Promise((resolve) => {
						resolvePage = resolve
					}),
			},
		]

		const LoadingUI = <div id="custom-loading">Loading slow page</div>
		const mounted = mountReactTree(FileRouter, {
			routes,
			loading: LoadingUI,
		})

		// Immediately (<150ms): Suspense fallback DelayedFallback renders null so it does not flash
		expect(mounted.getMarkup()).toBe('')

		// After 170ms (>150ms): Suspense fallback should now display custom loading UI
		await new Promise((r) => setTimeout(r, 170))
		expect(mounted.getMarkup()).toContain('Loading slow page')

		// Once React.lazy page resolves, page renders instead of loading fallback
		resolvePage({ default: () => <main>Slow Page Loaded</main> })
		await new Promise((r) => setTimeout(r, 15))
		expect(mounted.getMarkup()).toContain('Slow Page Loaded')
		expect(mounted.getMarkup()).not.toContain('Loading slow page')

		mounted.unmount()
	})

	it('DelayedFallback hides before delayMs, shows after delayMs, and cleans up timer on unmount', async () => {
		const mounted = mountHookComponent(DelayedFallback, {
			delayMs: 60,
			children: <span>Spinner</span>,
		})
		expect(mounted.getOutput()).toBeNull()

		await new Promise((r) => setTimeout(r, 80))
		expect(renderToStaticMarkup(mounted.getOutput()!)).toBe('<span>Spinner</span>')
		mounted.unmount()

		const immediate = mountHookComponent(DelayedFallback, {
			delayMs: 0,
			children: <span>Immediate</span>,
		})
		expect(renderToStaticMarkup(immediate.getOutput()!)).toBe('<span>Immediate</span>')
		immediate.unmount()

		// Unmount BEFORE delayMs elapses: verify clearTimeout is called and no post-unmount state update occurs
		const origSetTimeout = globalThis.setTimeout
		let delayedTimer: ReturnType<typeof setTimeout> | undefined
		let timerFired = false
		const setTimeoutSpy = spyOn(globalThis, 'setTimeout').mockImplementation(((
			fn: (...args: any[]) => void,
			ms?: number,
			...args: any[]
		) => {
			if (ms === 60) {
				const handle = origSetTimeout(() => {
					timerFired = true
					fn(...args)
				}, ms)
				delayedTimer = handle
				return handle
			}
			return origSetTimeout(fn, ms, ...args)
		}) as any)
		const clearTimeoutSpy = spyOn(globalThis, 'clearTimeout')

		let earlyUnmount: { unmount: () => void } | undefined
		try {
			const mountedEarly = mountHookComponent(DelayedFallback, {
				delayMs: 60,
				children: <span>Early</span>,
			})
			earlyUnmount = mountedEarly
			expect(mountedEarly.getOutput()).toBeNull()
			expect(delayedTimer).toBeDefined()

			await new Promise((r) => origSetTimeout(r, 10))
			clearTimeoutSpy.mockClear()
			mountedEarly.unmount()

			expect(clearTimeoutSpy).toHaveBeenCalledTimes(1)
			expect(clearTimeoutSpy).toHaveBeenCalledWith(delayedTimer)

			await new Promise((r) => origSetTimeout(r, 80))
			expect(timerFired).toBe(false)
			expect(mountedEarly.getOutput()).toBeNull()
		} finally {
			earlyUnmount?.unmount()
			setTimeoutSpy.mockRestore()
			clearTimeoutSpy.mockRestore()
		}
	})

	it('streams FileRouter with React 19 renderToReadableStream using React.lazy + Suspense', async () => {
		const routes: Route[] = [
			{
				file: 'stream-home.tsx',
				path: '/',
				segments: [],
				importPage: async () => ({
					default: () => <section data-stream="true">Streamed Home</section>,
				}),
			},
		]

		const stream = await renderToReadableStream(
			<FileRouter routes={routes} loading={<div>Loading shell...</div>} loadingDelayMs={0} />
		)
		await stream.allReady
		const html = await new Response(stream).text()
		expect(html).toContain('Streamed Home')
	})
})

describe('ensureGeneratedClientEntry UI conventions', () => {
	it('wires web/loading.tsx, web/error.tsx, and web/not-found.tsx into mountApp when present', async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), 'dex-qol-entry-'))
		tempDirs.push(dir)

		await mkdir(path.join(dir, 'web', 'layouts'), { recursive: true })
		await writeFile(path.join(dir, 'web', 'layouts', 'global.tsx'), 'export default function Global({ children }: any) { return children }\n')
		await writeFile(path.join(dir, 'web', 'loading.tsx'), 'export default function Loading() { return <div>Loading...</div> }\n')
		await writeFile(path.join(dir, 'web', 'error.tsx'), 'export default function ErrorPage() { return <div>Error</div> }\n')
		await writeFile(path.join(dir, 'web', 'not-found.tsx'), 'export default function NotFound() { return <div>404</div> }\n')

		await ensureGeneratedClientEntry(dir)
		const generated = await readFile(path.join(dir, '.dex', 'generated', 'client-entry.tsx'), 'utf8')

		expect(generated).toContain(`import GlobalLayout from "../../web/layouts/global"`)
		expect(generated).toContain(`import Loading from "../../web/loading"`)
		expect(generated).toContain(`import ErrorComponent from "../../web/error"`)
		expect(generated).toContain(`import NotFound from "../../web/not-found"`)
		expect(generated).toContain(`mountApp({ routes, layouts, GlobalLayout, Loading, ErrorComponent, NotFound })`)
	})

	it('falls back to undefined when convention files are absent and supports .ts files', async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), 'dex-qol-entry-absent-'))
		tempDirs.push(dir)

		await mkdir(path.join(dir, 'web'), { recursive: true })
		await writeFile(path.join(dir, 'web', 'loading.ts'), 'export default function Loading() { return null }\n')

		await ensureGeneratedClientEntry(dir)
		const generated = await readFile(path.join(dir, '.dex', 'generated', 'client-entry.tsx'), 'utf8')

		expect(generated).toContain(`const routes: any[] = []`)
		expect(generated).toContain(`const layouts: Record<string, any> = {}`)
		expect(generated).not.toContain(`from "./routes"`)
		expect(generated).not.toContain(`from "./layouts"`)
		expect(generated).toContain(`const GlobalLayout = undefined`)
		expect(generated).toContain(`import Loading from "../../web/loading"`)
		expect(generated).toContain(`const ErrorComponent = undefined`)
		expect(generated).toContain(`const NotFound = undefined`)
		expect(generated).toContain(`mountApp({ routes, layouts, GlobalLayout, Loading, ErrorComponent, NotFound })`)
	})
})
