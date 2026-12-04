import { timingSafeEqual } from 'node:crypto'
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
	if (
		process.env.NODE_ENV !== 'production' &&
		(pathname === '/__dev' || pathname.startsWith('/__dev/'))
	) {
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

function tokensEqual(a: string, b: string): boolean {
	const bufA = Buffer.from(a, 'utf8')
	const bufB = Buffer.from(b, 'utf8')
	if (bufA.length !== bufB.length) return false
	return timingSafeEqual(bufA, bufB)
}

function isHttpsRequest(request: Request): boolean {
	if (request.url.startsWith('https://')) return true
	const forwardedProto = (request.headers.get('x-forwarded-proto') ?? '')
		.split(',')[0]!
		.trim()
		.toLowerCase()
	return forwardedProto === 'https'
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
			if (!cookieToken || !verifyCsrfToken(cookieToken, secret)) {
				const token = secret !== undefined ? Bun.CSRF.generate(secret) : Bun.CSRF.generate()
				const secureAttr = isHttpsRequest(request) ? '; Secure' : ''
				appendSetCookie(
					set.headers as Record<string, string | number | undefined> & {
						'set-cookie'?: string | string[]
					},
					`${cookieName}=${token}; Path=/; SameSite=Lax${secureAttr}`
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
		if (
			!headerToken ||
			!cookieToken ||
			!tokensEqual(headerToken, cookieToken) ||
			!verifyCsrfToken(headerToken, secret)
		) {
			set.status = 403
			return 'Invalid CSRF token'
		}
	})
}
