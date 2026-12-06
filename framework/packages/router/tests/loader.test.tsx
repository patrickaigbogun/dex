import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { loadDexConfig } from '../src/config'
import type { LoaderContext, Metadata, PageModule, RenderStrategy } from '../src/types'
import {
	LoaderDataContext,
	readHydratedLoaderData,
	useLoaderData,
} from '../src/client/router'

const originalDocument = (globalThis as any).document
const originalNodeEnv = process.env.NODE_ENV
const originalConsoleError = console.error
const tempDirs: string[] = []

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

afterEach(async () => {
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
	console.error = originalConsoleError
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!
		await rm(dir, { recursive: true, force: true })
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

	it('throws a descriptive Error on malformed JSON in non-production', () => {
		process.env.NODE_ENV = 'development'
		withMockDocument(
			(id) => (id === '__dex-loader-data' ? { textContent: '{invalid-json' } : null),
			() => {
				expect(() => readHydratedLoaderData()).toThrow(
					/Failed to parse hydrated loader data from <script id="__dex-loader-data">/
				)
			}
		)
	})

	it('logs console.error and returns undefined on malformed JSON in production', () => {
		process.env.NODE_ENV = 'production'
		const logged: any[][] = []
		console.error = (...args: any[]) => {
			logged.push(args)
		}
		withMockDocument(
			(id) => (id === '__dex-loader-data' ? { textContent: '{invalid-json' } : null),
			() => {
				expect(readHydratedLoaderData()).toBeUndefined()
				expect(logged.length).toBe(1)
				expect(String(logged[0]![0])).toContain('__dex-loader-data')
			}
		)
	})
})

describe('loadDexConfig error handling', () => {
	it('throws a descriptive Error with file path, root cause, fix hint, and docs link on invalid JSON config', async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), 'dex-config-bad-json-'))
		tempDirs.push(dir)
		const cfgPath = path.join(dir, 'dex.config.json')
		await writeFile(cfgPath, '{ invalid json ')

		let caught: unknown
		try {
			await loadDexConfig(dir)
		} catch (err) {
			caught = err
		}

		expect(caught).toBeInstanceOf(Error)
		const message = (caught as Error).message
		expect(message).toContain(cfgPath)
		expect(message).toContain('Verify the JSON syntax')
		expect(message).toContain('https://framework.dexx.systems/docs/configuration')
	})

	it('throws a descriptive Error with file path, root cause, fix hint, and docs link when TS config throws on import', async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), 'dex-config-bad-ts-'))
		tempDirs.push(dir)
		const cfgPath = path.join(dir, 'dex.config.ts')
		await writeFile(cfgPath, 'throw new Error("broken config boom")\n')

		let caught: unknown
		try {
			await loadDexConfig(dir)
		} catch (err) {
			caught = err
		}

		expect(caught).toBeInstanceOf(Error)
		const message = (caught as Error).message
		expect(message).toContain(cfgPath)
		expect(message).toContain('broken config boom')
		expect(message).toContain('Verify the file has valid syntax')
		expect(message).toContain('https://framework.dexx.systems/docs/configuration')
	})

	it('loads valid config and returns empty config when none exists', async () => {
		const emptyDir = await mkdtemp(path.join(os.tmpdir(), 'dex-config-empty-'))
		tempDirs.push(emptyDir)
		const emptyRes = await loadDexConfig(emptyDir)
		expect(emptyRes).toEqual({ config: {}, root: path.resolve(emptyDir) })

		const validDir = await mkdtemp(path.join(os.tmpdir(), 'dex-config-valid-'))
		tempDirs.push(validDir)
		await writeFile(path.join(validDir, 'dex.config.json'), JSON.stringify({ server: { port: 4123 } }))
		const validRes = await loadDexConfig(validDir)
		expect(validRes.config.port).toBe(4123)
		expect(validRes.root).toBe(path.resolve(validDir))
	})

	it('reloads updated config monotonically when bypassCache: true is passed', async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), 'dex-config-bypass-'))
		tempDirs.push(dir)
		const jsonPath = path.join(dir, 'dex.config.json')

		await writeFile(jsonPath, JSON.stringify({ port: 5001 }))
		const first = await loadDexConfig(dir)
		expect(first.config.port).toBe(5001)

		await writeFile(jsonPath, JSON.stringify({ port: 5002 }))
		// Default cached read still returns 5001
		const cached = await loadDexConfig(dir)
		expect(cached.config.port).toBe(5001)

		// bypassCache: true bypasses cachedConfigs and reloads monotonically even within the same ms
		const second = await loadDexConfig(dir, { bypassCache: true })
		expect(second.config.port).toBe(5002)

		await writeFile(jsonPath, JSON.stringify({ port: 5003 }))
		const third = await loadDexConfig(dir, { bypassCache: true })
		expect(third.config.port).toBe(5003)

		// Newly added higher-priority TS config is also discovered when bypassCache: true
		await writeFile(path.join(dir, 'dex.config.ts'), 'export default { port: 5004 }\n')
		const fourth = await loadDexConfig(dir, { bypassCache: true })
		expect(fourth.config.port).toBe(5004)
		expect((await loadDexConfig(dir)).config.port).toBe(5004)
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
