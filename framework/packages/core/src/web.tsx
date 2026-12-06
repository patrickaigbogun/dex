import { createElement, isValidElement } from 'react'
import type React from 'react'
import { createRoot, hydrateRoot } from 'react-dom/client'
import { FileRouter } from '@dex/router/client'

export type MountAppOptions = {
	routes: any[]
	layouts?: any
	GlobalLayout?: React.ComponentType<{ children: React.ReactNode }> | any
	Loading?: React.ComponentType<any> | any
	ErrorComponent?: React.ComponentType<{ error: unknown; reset?: () => void }> | any
	NotFound?: React.ComponentType<any> | any
	subdomains?: Record<string, string>
	rootId?: string
	/** Override automatic SSG hydration detection (defaults to `el.children.length > 0`). */
	hydrate?: boolean
}

function toReactNode(value: any): React.ReactNode {
	if (value === undefined || value === null || typeof value === 'boolean') return undefined
	if (isValidElement(value) || typeof value === 'string' || typeof value === 'number') return value
	if (typeof value === 'function' || (typeof value === 'object' && '$$typeof' in value)) {
		return createElement(value)
	}
	return value
}

function hasHydrationMarker(el: Element): boolean {
	if (typeof document !== 'undefined') {
		if (typeof document.getElementById === 'function' && document.getElementById('__dex-loader-data')) {
			return true
		}
		if (typeof (document as any).querySelector === 'function' && (document as any).querySelector('[data-dex-ssr]')) {
			return true
		}
	}
	if (typeof (el as any).hasAttribute === 'function' && (el as any).hasAttribute('data-dex-ssr')) {
		return true
	}
	if ((el as any).childNodes !== undefined) {
		for (const node of Array.from((el as any).childNodes as ArrayLike<Node>)) {
			if (node.nodeType === 1) return true
			if (node.nodeType === 3 && (node.textContent ?? '').trim().length > 0) return true
		}
		return false
	}
	if ((el as any).children !== undefined) {
		return (el as any).children.length > 0
	}
	return typeof (el as any).hasChildNodes === 'function' ? Boolean((el as any).hasChildNodes()) : false
}

/**
 * Mount a Dex client application into the DOM using `<FileRouter />`.
 * Automatically hydrates prerendered SSG/SSR markup when hydration markers or non-comment content are present.
 */
export function mountApp(opts: MountAppOptions): void {
	const rootId = opts.rootId ?? 'root'
	const el = document.getElementById(rootId)
	if (!el) throw new Error(`Missing <div id="${rootId}"></div>`)

	const app = (
		<FileRouter
			routes={opts.routes}
			layouts={opts.layouts}
			GlobalLayout={opts.GlobalLayout}
			loading={toReactNode(opts.Loading)}
			error={opts.ErrorComponent}
			notFound={toReactNode(opts.NotFound)}
			subdomains={opts.subdomains}
		/>
	)

	const shouldHydrate = opts.hydrate ?? hasHydrationMarker(el)
	if (shouldHydrate) {
		hydrateRoot(el, app)
	} else {
		createRoot(el).render(app)
	}
}
