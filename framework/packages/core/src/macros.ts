import { Elysia } from 'elysia'

export type DexCacheMacroOption =
	| number
	| {
			maxAge: number
			swr?: number
	  }

export type DexWebHandler = (request: Request) => Response | Promise<Response>

/**
 * Elysia plugin providing declarative Dex route macros (e.g. `cache`).
 */
export function dexMacros() {
	return new Elysia({ name: '@dex/macros' }).macro({
		cache(option: DexCacheMacroOption) {
			if (typeof option !== 'number' && (!option || typeof option !== 'object')) {
				return {}
			}

			const maxAge = typeof option === 'number' ? option : option.maxAge
			const swr = typeof option === 'number' ? undefined : option.swr
			const cacheControl =
				swr !== undefined
					? `public, max-age=${maxAge}, stale-while-revalidate=${swr}`
					: `public, max-age=${maxAge}`

			return {
				beforeHandle({ set }) {
					set.headers['cache-control'] = cacheControl
				},
			}
		},
	})
}

/**
 * Mount a Web Standard `(request: Request) => Response | Promise<Response>` handler
 * (such as Better Auth, Hono, or custom Fetch handlers) onto an Elysia app at `prefix`.
 */
export function mountWebHandler(
	app: any,
	prefix: string,
	handler: DexWebHandler
): any {
	let normalized = prefix.trim()
	if (!normalized.startsWith('/')) {
		normalized = `/${normalized}`
	}
	if (normalized.length > 1 && normalized.endsWith('/')) {
		normalized = normalized.slice(0, -1)
	}
	return app.mount(normalized, handler)
}
