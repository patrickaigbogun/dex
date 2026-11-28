import type React from 'react'
import { createRoot, hydrateRoot } from 'react-dom/client'
import { FileRouter } from '@dex/router/client'

export type MountAppOptions = {
	routes: any[]
	layouts?: any
	GlobalLayout?: React.ComponentType<{ children: React.ReactNode }> | any
	subdomains?: Record<string, string>
	rootId?: string
	/** Override automatic SSG hydration detection (defaults to `el.hasChildNodes()`). */
	hydrate?: boolean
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
			subdomains={opts.subdomains}
		/>
	)

	const shouldHydrate = opts.hydrate ?? el.hasChildNodes()
	if (shouldHydrate) {
		hydrateRoot(el, app)
	} else {
		createRoot(el).render(app)
	}
}
