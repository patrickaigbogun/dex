import { Elysia } from 'elysia'

export interface DexAuthProvider {
	handler: (req: Request) => Promise<Response> | Response
	getSession: (req: Request) => Promise<unknown | null>
}

export interface DexAuthConfig {
	basePath?: string
	secret?: string | (() => string | undefined)
	baseURL?: string | (() => string | undefined)
	database?: unknown
	emailAndPassword?: { enabled?: boolean }
	plugins?: unknown[]
	provider?: DexAuthProvider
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

function withRestoredBasePath(req: Request, basePath: string): Request {
	if (basePath === '/') return req
	const url = new URL(req.url)
	if (url.pathname === basePath || url.pathname.startsWith(`${basePath}/`)) {
		return req
	}
	url.pathname = url.pathname === '/' ? basePath : `${basePath}${url.pathname}`
	return new Request(url.toString(), req)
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
	handler: (req: Request) => Promise<Response>,
	getSession: (req: Request) => Promise<unknown | null>
) {
	return new Elysia({ name: '@dex/adapter-auth' })
		.mount(basePath, (req: Request) => handler(req))
		.derive({ as: 'global' }, async ({ request }) => {
			const session = await getSession(request)
			return { session }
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
	let authInstance: unknown | undefined

	const getAuth = async (): Promise<any> => {
		if (cfg?.provider) {
			return cfg.provider
		}
		if (authInstance) {
			return authInstance
		}

		const mod = await importOptionalBetterAuth()
		const betterAuth = mod?.betterAuth ?? mod?.default
		if (typeof betterAuth !== 'function') {
			throw new Error(
				`Invalid 'better-auth' export. Run 'dex construct' to reinstall better-auth.`
			)
		}

		const secret = resolveAuthSecret(cfg)
		const baseURL = resolveAuthBaseURL(cfg)

		const options: Record<string, unknown> = { basePath }
		if (secret !== undefined) options.secret = secret
		if (baseURL !== undefined) options.baseURL = baseURL
		if (cfg?.database !== undefined) options.database = cfg.database
		if (cfg?.emailAndPassword !== undefined) options.emailAndPassword = cfg.emailAndPassword
		if (cfg?.plugins !== undefined) options.plugins = cfg.plugins

		authInstance = betterAuth(options)
		return authInstance
	}

	const handler = async (req: Request): Promise<Response> => {
		if (cfg?.provider) {
			return await cfg.provider.handler(req)
		}
		const auth = await getAuth()
		return await auth.handler(withRestoredBasePath(req, basePath))
	}

	const getSession = async (req: Request): Promise<unknown | null> => {
		if (cfg?.provider) {
			return await cfg.provider.getSession(req)
		}
		const auth = await getAuth()
		return (await auth.api.getSession({ headers: req.headers })) ?? null
	}

	return {
		getAuth,
		handler,
		getSession,
		elysiaPlugin: () => buildElysiaAuthPlugin(basePath, handler, getSession),
	}
}
