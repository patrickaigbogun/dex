import { Elysia } from 'elysia'

export interface DexCsrfOptions {
	secret?: string
	cookieName?: string
	headerName?: string
	ignorePaths?: string[]
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

function matchesIgnorePath(pathname: string, ignorePaths: string[]): boolean {
	if (pathname === '/__dev' || pathname.startsWith('/__dev/')) {
		return true
	}
	for (const pattern of ignorePaths) {
		if (!pattern) continue
		if (pattern.endsWith('/')) {
			if (pathname.startsWith(pattern)) return true
		} else if (pathname === pattern || pathname.startsWith(`${pattern}/`)) {
			return true
		}
	}
	return false
}

function appendSetCookie(
	headers: Record<string, string | number | undefined> & { 'set-cookie'?: string | string[] },
	cookieValue: string
) {
	const existing = headers['set-cookie']
	if (Array.isArray(existing)) {
		headers['set-cookie'] = [...existing, cookieValue]
	} else if (typeof existing === 'string' && existing.length > 0) {
		headers['set-cookie'] = [existing, cookieValue]
	} else {
		headers['set-cookie'] = cookieValue
	}
}

function verifyCsrfToken(token: string | null | undefined, secret: string | undefined): boolean {
	if (!token) return false
	try {
		return secret !== undefined
			? Bun.CSRF.verify(token, { secret })
			: Bun.CSRF.verify(token)
	} catch {
		return false
	}
}

/**
 * Elysia CSRF protection plugin backed by `Bun.CSRF`.
 */
export function dexCsrf(opts?: DexCsrfOptions) {
	const secret = opts?.secret
	const cookieName = opts?.cookieName ?? 'dex_csrf'
	const headerName = (opts?.headerName ?? 'x-csrf-token').toLowerCase()
	const ignorePaths = opts?.ignorePaths ?? []

	return new Elysia({ name: 'dex-csrf' }).onRequest(({ request, set }) => {
		const method = request.method.toUpperCase()
		const cookies = new Bun.CookieMap(request.headers.get('cookie') ?? '')
		const cookieToken = cookies.get(cookieName)

		if (SAFE_METHODS.has(method)) {
			if (!cookieToken) {
				const token = secret !== undefined ? Bun.CSRF.generate(secret) : Bun.CSRF.generate()
				appendSetCookie(
					set.headers as Record<string, string | number | undefined> & {
						'set-cookie'?: string | string[]
					},
					`${cookieName}=${token}; Path=/; SameSite=Lax`
				)
			}
			return
		}

		if (!MUTATING_METHODS.has(method)) {
			return
		}

		const pathname = new URL(request.url).pathname
		if (matchesIgnorePath(pathname, ignorePaths)) {
			return
		}

		const headerToken = request.headers.get(headerName)
		const candidate = headerToken !== null ? headerToken : cookieToken
		if (!verifyCsrfToken(candidate, secret)) {
			set.status = 403
			return 'Invalid CSRF token'
		}
	})
}
