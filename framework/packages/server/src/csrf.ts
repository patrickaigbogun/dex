import path from 'node:path'
import { timingSafeEqual } from 'node:crypto'
import { Elysia } from 'elysia'

export interface DexCsrfOptions {
	secret?: string
	cookieName?: string
	headerName?: string
	ignorePaths?: string[]
	trustProxy?: boolean
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

function normalizeCsrfPathname(rawPathname: string): string | null {
	if (rawPathname.includes('\0') || rawPathname.includes('\\')) {
		return null
	}
	let decoded = rawPathname
	try {
		decoded = decodeURIComponent(rawPathname)
	} catch {
		return null
	}
	if (decoded.includes('\0') || decoded.includes('\\')) {
		return null
	}
	const collapsed = decoded.replace(/\/+/g, '/')
	const normalized = path.posix.normalize(collapsed.startsWith('/') ? collapsed : `/${collapsed}`)
	return normalized.replace(/\/+/g, '/')
}

function matchesIgnorePath(rawPathname: string, ignorePaths: string[]): boolean {
	const pathname = normalizeCsrfPathname(rawPathname)
	if (pathname === null) {
		return false
	}
	if (
		process.env.NODE_ENV === 'development' &&
		(pathname === '/__dev' || pathname.startsWith('/__dev/'))
	) {
		return true
	}
	for (const rawPattern of ignorePaths) {
		if (!rawPattern) continue
		const pattern = rawPattern.replace(/\/+/g, '/')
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

function isHttpsRequest(request: Request, trustProxy?: boolean): boolean {
	if (request.url.startsWith('https://')) return true
	if (trustProxy !== true) return false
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
	if (process.env.NODE_ENV === 'production' && (!secret || !secret.trim())) {
		throw new Error('dexCsrf requires a non-empty secret in production')
	}
	const cookieName = opts?.cookieName ?? 'dex_csrf'
	const headerName = (opts?.headerName ?? 'x-csrf-token').toLowerCase()
	const ignorePaths = opts?.ignorePaths ?? []
	const trustProxy = opts?.trustProxy === true

	return new Elysia({ name: 'dex-csrf' }).onRequest(({ request, set }) => {
		if (process.env.NODE_ENV === 'production' && (!secret || !secret.trim())) {
			throw new Error('dexCsrf requires a non-empty secret in production')
		}

		const method = request.method.toUpperCase()
		const cookies = new Bun.CookieMap(request.headers.get('cookie') ?? '')
		const cookieToken = cookies.get(cookieName)

		if (SAFE_METHODS.has(method)) {
			if (!cookieToken || !verifyCsrfToken(cookieToken, secret)) {
				const token = secret !== undefined ? Bun.CSRF.generate(secret) : Bun.CSRF.generate()
				const secureAttr = isHttpsRequest(request, trustProxy) ? '; Secure' : ''
				appendSetCookie(
					set.headers as Record<string, string | number | undefined> & {
						'set-cookie'?: string | string[]
					},
					`${cookieName}=${token}; Path=/; SameSite=Lax${secureAttr}`
				)
			}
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
