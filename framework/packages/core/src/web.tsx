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

/**
 * Mount a Dex client application into the DOM using `<FileRouter />`.
 * Automatically hydrates prerendered SSG markup when `#root` already has children.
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
			errorBoundary={opts.ErrorComponent}
			notFound={toReactNode(opts.NotFound)}
			subdomains={opts.subdomains}
		/>
	)

	const hasElementChildren = el.children !== undefined ? el.children.length > 0 : el.hasChildNodes()
	const shouldHydrate = opts.hydrate ?? hasElementChildren
	if (shouldHydrate) {
		hydrateRoot(el, app)
	} else {
		createRoot(el).render(app)
	}
}
