import { Elysia, StatusMap } from 'elysia'
import { normalizeApiPrefix } from './server-shared'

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

function hasHeader(headers: Record<string, unknown>, name: string): boolean {
	const target = name.toLowerCase()
	for (const [key, value] of Object.entries(headers)) {
		if (key.toLowerCase() === target && value !== undefined && value !== '') {
			return true
		}
	}
	return false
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
					if (status < 200 || status >= 300) {
						return
					}
					if (hasHeader(set.headers as Record<string, unknown>, 'cache-control')) {
						return
					}
					if (responseValue instanceof Response) {
						if (responseValue.headers.has('cache-control')) {
							return
						}
						const headers = new Headers(responseValue.headers)
						headers.set('cache-control', cacheControl)
						return new Response(responseValue.body, {
							status: responseValue.status,
							statusText: responseValue.statusText,
							headers,
						})
					}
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
	return app.mount(normalizeApiPrefix(prefix), handler)
}
