import { afterEach, describe, expect, it } from 'bun:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { LoaderContext, Metadata, PageModule, RenderStrategy } from '../src/types'
import {
	LoaderDataContext,
	readHydratedLoaderData,
	useLoaderData,
} from '../src/client/router'

const originalDocument = (globalThis as any).document

function withMockDocument(getElementByIdImpl: (id: string) => { textContent: string | null } | null, fn: () => void) {
	;(globalThis as any).document = {
		getElementById: getElementByIdImpl,
	}
	try {
		fn()
	} finally {
		if (originalDocument === undefined) {
			delete (globalThis as any).document
		} else {
			;(globalThis as any).document = originalDocument
		}
	}
}

afterEach(() => {
	if (originalDocument === undefined) {
		delete (globalThis as any).document
	} else {
		;(globalThis as any).document = originalDocument
	}
})

describe('useLoaderData & LoaderDataContext', () => {
	it('returns server-provided data inside LoaderDataContext.Provider during SSR', () => {
		type PostData = { id: string; title: string; views: number }

		function PostPage() {
			const data = useLoaderData<PostData>()
			return (
				<article>
					<h1>{data.title}</h1>
					<span>{`${data.id}:${data.views}`}</span>
				</article>
			)
		}

		const html = renderToStaticMarkup(
			<LoaderDataContext.Provider value={{ id: '42', title: 'Hello Dex', views: 7 }}>
				<PostPage />
			</LoaderDataContext.Provider>
		)

		expect(html).toContain('<h1>Hello Dex</h1>')
		expect(html).toContain('<span>42:7</span>')
	})

	it('respects falsy defined values from LoaderDataContext without falling back to DOM', () => {
		function FlagPage() {
			const count = useLoaderData<number>()
			return <span>{String(count)}</span>
		}

		withMockDocument(
			() => ({ textContent: JSON.stringify(999) }),
			() => {
				const html = renderToStaticMarkup(
					<LoaderDataContext.Provider value={0}>
						<FlagPage />
					</LoaderDataContext.Provider>
				)
				expect(html).toBe('<span>0</span>')
			}
		)
	})

	it('falls back to readHydratedLoaderData when LoaderDataContext is undefined', () => {
		function HydratedPage() {
			const data = useLoaderData<{ user: string }>()
			return <p>{data.user}</p>
		}

		withMockDocument(
			(id) => (id === '__dex-loader-data' ? { textContent: JSON.stringify({ user: 'ada' }) } : null),
			() => {
				const html = renderToStaticMarkup(<HydratedPage />)
				expect(html).toBe('<p>ada</p>')
			}
		)
	})
})

describe('readHydratedLoaderData', () => {
	it('returns undefined when document is not defined', () => {
		delete (globalThis as any).document
		expect(readHydratedLoaderData()).toBeUndefined()
	})

	it('parses JSON from #__dex-loader-data script element', () => {
		const payload = { items: ['a', 'b'], meta: { ok: true } }
		withMockDocument(
			(id) => (id === '__dex-loader-data' ? { textContent: JSON.stringify(payload) } : null),
			() => {
				expect(readHydratedLoaderData<typeof payload>()).toEqual(payload)
			}
		)
	})

	it('returns undefined when script tag is missing or empty', () => {
		withMockDocument(
			() => null,
			() => {
				expect(readHydratedLoaderData()).toBeUndefined()
			}
		)

		withMockDocument(
			() => ({ textContent: '   ' }),
			() => {
				expect(readHydratedLoaderData()).toBeUndefined()
			}
		)

		withMockDocument(
			() => ({ textContent: null }),
			() => {
				expect(readHydratedLoaderData()).toBeUndefined()
			}
		)
	})

	it('returns undefined on malformed JSON', () => {
		withMockDocument(
			(id) => (id === '__dex-loader-data' ? { textContent: '{invalid-json' } : null),
			() => {
				expect(readHydratedLoaderData()).toBeUndefined()
			}
		)
	})
})

describe('RenderStrategy & loader types', () => {
	it('accepts spa, ssg, ssr, isr, and ppr strategies', () => {
		const strategies: RenderStrategy[] = ['spa', 'ssg', 'ssr', 'isr', 'ppr']
		expect(strategies).toEqual(['spa', 'ssg', 'ssr', 'isr', 'ppr'])

		const meta: Metadata = {
			title: 'ISR Page',
			renderStrategy: 'isr',
			revalidate: 60,
		}
		expect(meta.renderStrategy).toBe('isr')
		expect(meta.revalidate).toBe(60)
	})

	it('supports PageModule.loader with LoaderContext', async () => {
		const mod: PageModule = {
			default: () => null,
			metadata: { renderStrategy: 'ppr' },
			loader: async (ctx: LoaderContext) => ({
				id: ctx.params.id,
				tab: ctx.query.get('tab'),
				path: ctx.url.pathname,
				method: ctx.request.method,
			}),
		}

		const result = await mod.loader?.({
			params: { id: '9' },
			query: new URLSearchParams('tab=overview'),
			request: new Request('https://example.com/items/9?tab=overview'),
			url: new URL('https://example.com/items/9?tab=overview'),
		})

		expect(result).toEqual({
			id: '9',
			tab: 'overview',
			path: '/items/9',
			method: 'GET',
		})
	})
})
