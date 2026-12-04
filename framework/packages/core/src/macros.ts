import { Elysia, StatusMap } from 'elysia'

export type DexCacheMacroOption =
	| number
	| {
			maxAge: number
			swr?: number
	  }

export type DexWebHandler = (request: Request) => Response | Promise<Response>

function resolveResponseStatus(responseValue: unknown, rawStatus: unknown): number {
	if (responseValue instanceof Response) {
		return responseValue.status
	}
	if (typeof rawStatus === 'number' && Number.isFinite(rawStatus)) {
		return rawStatus
	}
	if (typeof rawStatus === 'string') {
		const mapped = (StatusMap as Record<string, number>)[rawStatus]
		if (typeof mapped === 'number') {
			return mapped
		}
		const parsed = Number(rawStatus)
		if (Number.isFinite(parsed) && parsed > 0) {
			return parsed
		}
	}
	return 200
}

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
			if (typeof maxAge !== 'number' || !Number.isFinite(maxAge) || maxAge < 0) {
				return {}
			}
			if (swr !== undefined && (typeof swr !== 'number' || !Number.isFinite(swr) || swr < 0)) {
				return {}
			}

			const cacheControl =
				swr !== undefined
					? `public, max-age=${maxAge}, stale-while-revalidate=${swr}`
					: `public, max-age=${maxAge}`

			return {
				afterHandle({ set, responseValue }) {
					const status = resolveResponseStatus(responseValue, set.status)
					if (status >= 200 && status < 300) {
						set.headers['cache-control'] = cacheControl
					}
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
