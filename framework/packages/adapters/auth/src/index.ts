import { Elysia } from 'elysia'

export interface DexAuthProvider {
	handler: (req: Request) => Promise<Response> | Response
	getSession: (req: Request) => Promise<unknown | null>
}

export interface DexAuthSessionConfig {
	expiresIn?: number
	updateAge?: number
	freshAge?: number
	disableSessionRefresh?: boolean
	cookieCache?: {
		enabled?: boolean
		maxAge?: number
		strategy?: 'compact' | 'jwt' | 'jwe'
		[key: string]: unknown
	}
	[key: string]: unknown
}

export interface DexAuthCookieAttributes {
	httpOnly?: boolean
	secure?: boolean
	sameSite?: 'strict' | 'lax' | 'none' | boolean
	path?: string
	domain?: string
	maxAge?: number
	[key: string]: unknown
}

export interface DexAuthAdvancedConfig {
	cookiePrefix?: string
	useSecureCookies?: boolean
	disableCSRFCheck?: boolean
	crossSubDomainCookies?: {
		enabled: boolean
		domain?: string
		additionalCookies?: string[]
	}
	defaultCookieAttributes?: DexAuthCookieAttributes
	cookies?: Record<
		string,
		{
			name?: string
			attributes?: DexAuthCookieAttributes
		}
	>
	[key: string]: unknown
}

export interface DexAuthConfig {
	basePath?: string
	secret?: string | (() => string | undefined)
	baseURL?: string | (() => string | undefined)
	database?: unknown
	emailAndPassword?: { enabled?: boolean; [key: string]: unknown }
	trustedOrigins?: string[] | ((request: Request) => string[] | Promise<string[]>)
	session?: DexAuthSessionConfig
	advanced?: DexAuthAdvancedConfig
	socialProviders?: Record<string, Record<string, unknown>>
	plugins?: unknown[]
	provider?: DexAuthProvider | string
}

export interface DexAuthAdapter {
	getAuth: () => Promise<any>
	handler: (req: Request) => Promise<Response>
	getSession: (req: Request) => Promise<unknown | null>
	elysiaPlugin: () => ReturnType<typeof buildElysiaAuthPlugin>
}

function normalizeBasePath(basePath?: string): string {
	let normalized = (basePath ?? '/api/auth').trim()
	if (!normalized.startsWith('/')) {
		normalized = `/${normalized}`
	}
	if (normalized.length > 1 && normalized.endsWith('/')) {
		normalized = normalized.slice(0, -1)
	}
	if (normalized === '/') {
		throw new Error(
			"Invalid auth basePath '/': root basePath is not supported; use a subpath such as '/api/auth'."
		)
	}
	return normalized
}

/**
 * Lazily resolves the auth secret from `cfg.secret` (string or getter)
 * or `Bun.env.BETTER_AUTH_SECRET`.
 */
export function resolveAuthSecret(cfg?: Pick<DexAuthConfig, 'secret'>): string | undefined {
	const explicit = typeof cfg?.secret === 'function' ? cfg.secret() : cfg?.secret
	if (typeof explicit === 'string' && explicit.length > 0) {
		return explicit
	}
	const envSecret = Bun.env.BETTER_AUTH_SECRET
	return typeof envSecret === 'string' && envSecret.length > 0 ? envSecret : undefined
}

/**
 * Lazily resolves the auth base URL from `cfg.baseURL` (string or getter)
 * or `Bun.env.BETTER_AUTH_URL`.
 */
export function resolveAuthBaseURL(cfg?: Pick<DexAuthConfig, 'baseURL'>): string | undefined {
	const explicit = typeof cfg?.baseURL === 'function' ? cfg.baseURL() : cfg?.baseURL
	if (typeof explicit === 'string' && explicit.length > 0) {
		return explicit
	}
	const envUrl = Bun.env.BETTER_AUTH_URL
	return typeof envUrl === 'string' && envUrl.length > 0 ? envUrl : undefined
}

function withRestoredBasePath(req: Request, basePath: string, forceRestore = false): Request {
	if (basePath === '/') return req
	const url = new URL(req.url)
	if (!forceRestore && (url.pathname === basePath || url.pathname.startsWith(`${basePath}/`))) {
		return req
	}
	const suffix = url.pathname === '/' ? '' : url.pathname.startsWith('/') ? url.pathname : `/${url.pathname}`
	url.pathname = `${basePath}${suffix}`
	return new Request(url.toString(), req)
}

function formatSanitizedAuthError(err: unknown): string {
	if (err instanceof Error) {
		const redacted = err.message
			.replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^@\s]+@/g, '$1[REDACTED]@')
			.replace(
				/(password|secret|token|authorization|cookie|api[_-]?key)\s*[:=]\s*(?:(?:bearer|basic)\s+)?\S+/gi,
				'$1=[REDACTED]'
			)
			.replace(/\b(bearer|basic)\s+\S+/gi, '$1 [REDACTED]')
		return `${err.name}: ${redacted}`
	}
	return 'Unknown error'
}

function shouldSkipSessionResolution(pathname: string, basePath: string): boolean {
	return (
		pathname === '/assets' ||
		pathname.startsWith('/assets/') ||
		pathname === basePath ||
		pathname.startsWith(`${basePath}/`) ||
		pathname === '/api/auth' ||
		pathname.startsWith('/api/auth/')
	)
}

function resolveNodeEnv(): string | undefined {
	if (typeof Bun !== 'undefined' && Bun.env?.NODE_ENV !== undefined) {
		return Bun.env.NODE_ENV
	}
	if (typeof process !== 'undefined' && process.env?.NODE_ENV !== undefined) {
		return process.env.NODE_ENV
	}
	return undefined
}

async function importOptionalBetterAuth(): Promise<any> {
	const pkg = 'better-auth'
	try {
		return await import(pkg)
	} catch (err) {
		throw new Error(
			`Missing optional dependency 'better-auth'. Run 'dex construct' to install better-auth and configure authentication.`,
			{ cause: err }
		)
	}
}

function buildElysiaAuthPlugin(
	basePath: string,
	mountHandler: (req: Request) => Promise<Response>,
	getSession: (req: Request) => Promise<unknown | null>
) {
	return new Elysia({ name: '@dex/adapter-auth' })
		.mount(basePath, (req: Request) => mountHandler(req))
		.derive({ as: 'global' }, async ({ request }) => {
			let pathname = ''
			try {
				pathname = new URL(request.url).pathname
			} catch {
				pathname = ''
			}
			if (pathname && shouldSkipSessionResolution(pathname, basePath)) {
				return { session: null }
			}
			try {
				const session = await getSession(request)
				return { session }
			} catch (err) {
				console.error(`[@dex/adapter-auth] Failed to resolve session: ${formatSanitizedAuthError(err)}`)
				return { session: null }
			}
		})
		.macro({
			requireAuth(enabled: boolean) {
				if (!enabled) return {}
				return {
					beforeHandle({
						session,
						set,
					}: {
						session: unknown | null
						set: { status?: number | string }
					}) {
						if (!session) {
							set.status = 401
							return { error: 'Unauthorized' }
						}
					},
				}
			},
		})
}

/**
 * Creates a lazy authentication adapter backed by `better-auth` (or a custom `provider`).
 * Never reads `BETTER_AUTH_SECRET` or instantiates `better-auth` at import/creation time.
 */
export function createAuthAdapter(cfg?: DexAuthConfig): DexAuthAdapter {
	const basePath = normalizeBasePath(cfg?.basePath)
	if (typeof cfg?.provider === 'string' && cfg.provider !== 'better-auth') {
		throw new Error(
			`Unsupported auth provider '${cfg.provider}'. Expected 'better-auth' or a custom DexAuthProvider object.`
		)
	}
	const customProvider =
		cfg?.provider && typeof cfg.provider === 'object' ? cfg.provider : undefined
	let authInstance: unknown | undefined
	let authPromise: Promise<any> | undefined

	const getAuth = async (): Promise<any> => {
		if (customProvider) {
			return customProvider
		}
		if (authInstance) {
			return authInstance
		}
		if (!authPromise) {
			authPromise = (async () => {
				try {
					const secret = resolveAuthSecret(cfg)
					const isProd = resolveNodeEnv() === 'production'
					if (!secret || secret.trim().length === 0) {
						if (isProd) {
							throw new Error(
								'[@dex/adapter-auth] Missing auth secret in production. Set BETTER_AUTH_SECRET or pass { secret } with at least 32 characters.'
							)
						}
						console.warn(
							'[@dex/adapter-auth] WARNING: Auth secret is missing. Set BETTER_AUTH_SECRET (at least 32 characters) before deploying to production.'
						)
					} else if (secret.length < 32) {
						if (isProd) {
							throw new Error(
								'[@dex/adapter-auth] Auth secret must be at least 32 characters in production. Generate a stronger BETTER_AUTH_SECRET.'
							)
						}
						console.warn(
							'[@dex/adapter-auth] WARNING: Auth secret is shorter than 32 characters. Use a stronger secret before deploying to production.'
						)
					}

					const mod = await importOptionalBetterAuth()
					const betterAuth = mod?.betterAuth ?? mod?.default
					if (typeof betterAuth !== 'function') {
						throw new Error(
							`Invalid 'better-auth' export. Run 'dex construct' to reinstall better-auth.`
						)
					}

					const baseURL = resolveAuthBaseURL(cfg)

					const options: Record<string, unknown> = { basePath }
					if (secret !== undefined) options.secret = secret
					if (baseURL !== undefined) options.baseURL = baseURL
					if (cfg?.database !== undefined) options.database = cfg.database
					if (cfg?.emailAndPassword !== undefined) options.emailAndPassword = cfg.emailAndPassword
					if (cfg?.trustedOrigins !== undefined) options.trustedOrigins = cfg.trustedOrigins
					if (cfg?.session !== undefined) options.session = cfg.session
					if (cfg?.advanced !== undefined) options.advanced = cfg.advanced
					if (cfg?.socialProviders !== undefined) options.socialProviders = cfg.socialProviders
					if (cfg?.plugins !== undefined) options.plugins = cfg.plugins

					authInstance = betterAuth(options)
					return authInstance
				} catch (err) {
					authPromise = undefined
					throw err
				}
			})()
		}
		return await authPromise
	}

	const handler = async (req: Request): Promise<Response> => {
		if (customProvider) {
			return await customProvider.handler(req)
		}
		const auth = await getAuth()
		return await auth.handler(withRestoredBasePath(req, basePath, false))
	}

	const mountedHandler = async (req: Request): Promise<Response> => {
		if (customProvider) {
			return await customProvider.handler(req)
		}
		const auth = await getAuth()
		return await auth.handler(withRestoredBasePath(req, basePath, true))
	}

	const getSession = async (req: Request): Promise<unknown | null> => {
		if (customProvider) {
			return await customProvider.getSession(req)
		}
		const auth = await getAuth()
		return (await auth.api.getSession({ headers: req.headers })) ?? null
	}

	return {
		getAuth,
		handler,
		getSession,
		elysiaPlugin: () => buildElysiaAuthPlugin(basePath, mountedHandler, getSession),
	}
}
