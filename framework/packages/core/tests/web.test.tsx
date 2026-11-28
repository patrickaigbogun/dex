import { afterEach, describe, expect, it, mock } from 'bun:test'

let createRootCalls = 0
let hydrateRootCalls = 0

mock.module('react-dom/client', () => ({
	createRoot: () => {
		createRootCalls++
		return { render: () => {} }
	},
	hydrateRoot: () => {
		hydrateRootCalls++
		return { unmount: () => {} }
	},
}))

const { mountApp } = await import('../src/web')

afterEach(() => {
	createRootCalls = 0
	hydrateRootCalls = 0
	delete (globalThis as any).document
})

describe('@dex/core/web mountApp', () => {
	it('uses createRoot when #root is empty (SPA)', () => {
		;(globalThis as any).document = {
			getElementById: (id: string) => (id === 'root' ? { hasChildNodes: () => false } : null),
		}
		mountApp({ routes: [] })
		expect(createRootCalls).toBe(1)
		expect(hydrateRootCalls).toBe(0)
	})

	it('uses hydrateRoot when #root has prerendered children (SSG)', () => {
		;(globalThis as any).document = {
			getElementById: (id: string) => (id === 'root' ? { hasChildNodes: () => true } : null),
		}
		mountApp({ routes: [] })
		expect(hydrateRootCalls).toBe(1)
		expect(createRootCalls).toBe(0)
	})
})
