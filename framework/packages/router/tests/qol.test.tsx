import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ensureGeneratedClientEntry } from '../../dev/src/tasks'
import {
	FileRouter,
	Head,
	Link,
	Redirect,
	RouterContext,
	RouterErrorBoundary,
	applyMetadata,
	createStaticRouterState,
	useHead,
	type RedirectProps,
	type RouterState,
} from '../src/client/router'
import type { Route } from '../src/types'

const originalWindow = (globalThis as any).window
const originalDocument = (globalThis as any).document
const originalNodeEnv = process.env.NODE_ENV
const tempDirs: string[] = []

afterEach(async () => {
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
				metaTags.push(el)
				return el
			},
		},
		createElement(tagName: string) {
			const attrs: Record<string, string> = {}
			const el: any = {
				tagName: tagName.toUpperCase(),
				attrs,
				content: '',
				setAttribute(k: string, v: string) {
					attrs[k] = v
					if (k === 'content') el.content = v
					if (k === 'name') el.name = v
				},
				getAttribute(k: string) {
					return attrs[k]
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

	it('<Head /> and useHead() update metadata reactively on mount and prop changes', () => {
		const doc = createMockDocument()

		const mounted = mountHookComponent(Head, {
			title: 'Initial Dynamic Title',
			ogImage: 'https://example.com/a.png',
			twitterCard: 'summary',
		})

		expect(mounted.getOutput()).toBeNull()
		expect(doc.title).toBe('Initial Dynamic Title')
		expect(doc.querySelector('meta[property="og:title"]')?.content).toBe('Initial Dynamic Title')
		expect(doc.querySelector('meta[property="og:image"]')?.content).toBe('https://example.com/a.png')
		expect(doc.querySelector('meta[name="twitter:card"]')?.content).toBe('summary')

		mounted.rerender({
			title: 'Updated Dynamic Title',
			ogImage: 'javascript:alert(2)',
			url: '/posts/dynamic',
		})
		expect(doc.title).toBe('Updated Dynamic Title')
		expect(doc.querySelector('meta[property="og:image"]')?.content).toBe('https://example.com/a.png')
		expect(doc.querySelector('meta[property="og:url"]')?.content).toBe('/posts/dynamic')

		// Also verify useHead directly
		function DynamicPage() {
			useHead({ title: 'Hook Title', description: 'Via hook' })
			return null
		}
		const hookMounted = mountHookComponent(DynamicPage, {})
		expect(doc.title).toBe('Hook Title')
		expect(doc.querySelector('meta[name="description"]')?.content).toBe('Via hook')

		mounted.unmount()
		hookMounted.unmount()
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

describe('FileRouter scroll restoration, #hash scrolling, and 150ms loading delay', () => {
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

		const mounted = mountHookComponent(FileRouter, { routes, loadingDelayMs: 0 })
		// Wait for initial route module promise to resolve
		await new Promise((r) => setTimeout(r, 10))

		const getRouterState = (): RouterState => (mounted.getOutput()!.props as { value: RouterState }).value

		// Scroll down on /home and navigate to /about
		win.scrollY = 420
		getRouterState().navigate('/about')
		await new Promise((r) => setTimeout(r, 10))

		// Forward navigation scrolls to (0, 0) after commit
		expect(win._scrollCalls.at(-1)).toEqual([0, 0])

		// Navigate with scroll: false should NOT call scrollTo
		const callsBeforeNoScroll = win._scrollCalls.length
		win.scrollY = 180
		getRouterState().navigate('/home', { scroll: false })
		await new Promise((r) => setTimeout(r, 10))
		expect(win._scrollCalls.length).toBe(callsBeforeNoScroll)

		// Navigate with #hash should scroll target element into view
		getRouterState().navigate('/about#details')
		await new Promise((r) => setTimeout(r, 10))
		expect(sectionEl.scrolled).toBe(1)

		// Browser Back (popstate) to index 0 (/home where scrollY was 420)
		win.dispatchPop(0)
		await new Promise((r) => setTimeout(r, 10))
		expect(win._scrollCalls.at(-1)).toEqual([0, 420])

		mounted.unmount()
	})

	it('delays showing initial loading fallback for 150ms to prevent flash on fast loads', async () => {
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
		const mounted = mountHookComponent(FileRouter, {
			routes,
			loading: LoadingUI,
		})

		const getBodyMarkup = () => renderToStaticMarkup(mounted.getOutput()!)

		// Immediately (<150ms): loading fallback should not flash yet
		expect(getBodyMarkup()).toBe('')

		// After 170ms (>150ms): loading fallback should now be shown
		await new Promise((r) => setTimeout(r, 170))
		expect(getBodyMarkup()).toContain('Loading slow page')

		// Once page resolves, page renders instead of loading fallback
		resolvePage({ default: () => <main>Slow Page Loaded</main> })
		await new Promise((r) => setTimeout(r, 10))
		expect(getBodyMarkup()).toContain('Slow Page Loaded')

		mounted.unmount()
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

		expect(generated).toContain(`import GlobalLayout from '../../web/layouts/global'`)
		expect(generated).toContain(`import Loading from '../../web/loading'`)
		expect(generated).toContain(`import ErrorComponent from '../../web/error'`)
		expect(generated).toContain(`import NotFound from '../../web/not-found'`)
		expect(generated).toContain(`mountApp({ routes, layouts, GlobalLayout, Loading, ErrorComponent, NotFound })`)
	})

	it('falls back to undefined when convention files are absent and supports .ts files', async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), 'dex-qol-entry-absent-'))
		tempDirs.push(dir)

		await mkdir(path.join(dir, 'web'), { recursive: true })
		await writeFile(path.join(dir, 'web', 'loading.ts'), 'export default function Loading() { return null }\n')

		await ensureGeneratedClientEntry(dir)
		const generated = await readFile(path.join(dir, '.dex', 'generated', 'client-entry.tsx'), 'utf8')

		expect(generated).toContain(`const GlobalLayout = undefined`)
		expect(generated).toContain(`import Loading from '../../web/loading'`)
		expect(generated).toContain(`const ErrorComponent = undefined`)
		expect(generated).toContain(`const NotFound = undefined`)
		expect(generated).toContain(`mountApp({ routes, layouts, GlobalLayout, Loading, ErrorComponent, NotFound })`)
	})
})
