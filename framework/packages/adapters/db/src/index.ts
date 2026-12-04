import { SQL } from 'bun'
import { Database } from 'bun:sqlite'

export type DexDbDriver = 'sqlite' | 'postgres' | 'mysql'

export interface DexDbClient {
	ping?: () => Promise<boolean> | boolean
	close?: () => Promise<void> | void
	getDrizzle?: () => Promise<unknown> | unknown
	query?: (...args: any[]) => any
	[key: string]: any
}

export interface DexDbConfig {
	driver?: DexDbDriver
	url?: string | (() => string | undefined)
	schema?: Record<string, unknown> | string | string[]
	casing?: 'snake_case' | 'camelCase'
	provider?: DexDbClient
}

export interface DexDbAdapter {
	readonly driver: DexDbDriver
	resolveUrl: () => string
	getClient: () => DexDbClient | SQL | Database
	getDrizzle: () => Promise<any>
	ping: () => Promise<boolean>
	close: () => Promise<void>
}

export interface DexDrizzleConfigInput {
	driver?: DexDbDriver
	url?: string | (() => string | undefined)
	schema?: string | string[] | Record<string, unknown>
	out?: string
}

export interface DexDrizzleConfig {
	schema: string | string[]
	out: string
	dialect: 'sqlite' | 'postgresql' | 'mysql'
	dbCredentials: {
		url: string
	}
}

function readOptionalUrl(cfg?: Pick<DexDbConfig, 'url'>): string | undefined {
	const explicit = typeof cfg?.url === 'function' ? cfg.url() : cfg?.url
	if (typeof explicit === 'string' && explicit.trim().length > 0) {
		return explicit
	}
	const envUrl = Bun.env.DATABASE_URL
	if (typeof envUrl === 'string' && envUrl.trim().length > 0) {
		return envUrl
	}
	return undefined
}

/**
 * Lazily resolves the database connection URL from `cfg.url` (string or getter)
 * or `Bun.env.DATABASE_URL`. Throws a clear error when missing.
 */
export function resolveDbUrl(cfg?: Pick<DexDbConfig, 'url'>): string {
	const url = readOptionalUrl(cfg)
	if (!url) {
		throw new Error(
			'Database URL is not configured. Set DATABASE_URL in your environment or pass { url } to createDbAdapter().'
		)
	}
	return url
}

function inferDriverFromUrl(url: string): DexDbDriver {
	const lower = url.trim().toLowerCase()
	if (lower.startsWith('postgres://') || lower.startsWith('postgresql://')) {
		return 'postgres'
	}
	if (lower.startsWith('mysql://') || lower.startsWith('mysql2://')) {
		return 'mysql'
	}
	return 'sqlite'
}

function normalizeSqlitePath(url: string): string {
	if (url.startsWith('sqlite://')) {
		return url.slice('sqlite://'.length) || ':memory:'
	}
	if (url.startsWith('sqlite:')) {
		return url.slice('sqlite:'.length) || ':memory:'
	}
	return url
}

function isBunSqliteDatabase(client: unknown): boolean {
	if (!client || typeof client !== 'object') return false
	const record = client as Record<string, unknown>
	return (
		typeof record.query === 'function' &&
		typeof record.prepare === 'function' &&
		client.constructor?.name === 'Database'
	)
}

async function importOptionalDrizzle(subpath: string): Promise<any> {
	try {
		return await import(subpath)
	} catch (err) {
		throw new Error(
			`Missing optional dependency 'drizzle-orm'. Run 'dex construct' to install drizzle-orm and configure your database.`,
			{ cause: err }
		)
	}
}

/**
 * Creates a lazy database adapter backed by `bun:sqlite` (for SQLite) or Bun's native
 * `SQL` client (for Postgres/MySQL), or a custom `provider`.
 * Never reads environment variables or opens connections at import/creation time.
 */
export function createDbAdapter(cfg?: DexDbConfig): DexDbAdapter {
	let client: DexDbClient | SQL | Database | undefined
	let drizzleInstance: unknown | undefined

	const resolveDriver = (): DexDbDriver => {
		if (cfg?.driver) return cfg.driver
		const maybeUrl = readOptionalUrl(cfg)
		return maybeUrl ? inferDriverFromUrl(maybeUrl) : 'sqlite'
	}

	const getClient = (): DexDbClient | SQL | Database => {
		if (cfg?.provider) {
			client = cfg.provider
			return client
		}
		if (!client) {
			const rawUrl = resolveDbUrl(cfg)
			const driver = cfg?.driver ?? inferDriverFromUrl(rawUrl)
			client =
				driver === 'sqlite'
					? new Database(normalizeSqlitePath(rawUrl))
					: new SQL(rawUrl)
		}
		return client
	}

	const getDrizzle = async (): Promise<any> => {
		if (drizzleInstance) {
			return drizzleInstance
		}
		const activeClient = getClient()
		if (cfg?.provider && typeof (activeClient as DexDbClient).getDrizzle === 'function') {
			drizzleInstance = await (activeClient as DexDbClient).getDrizzle!()
			return drizzleInstance
		}

		const driver = resolveDriver()
		const subpath =
			isBunSqliteDatabase(activeClient) || driver === 'sqlite'
				? 'drizzle-orm/bun-sqlite'
				: 'drizzle-orm/bun-sql'
		const mod = await importOptionalDrizzle(subpath)
		const drizzleFn = mod?.drizzle
		if (typeof drizzleFn !== 'function') {
			throw new Error(
				`Invalid '${subpath}' export. Run 'dex construct' to reinstall drizzle-orm.`
			)
		}

		const options: Record<string, unknown> = {}
		if (
			cfg?.schema !== undefined &&
			typeof cfg.schema === 'object' &&
			cfg.schema !== null &&
			!Array.isArray(cfg.schema)
		) {
			options.schema = cfg.schema
		}
		if (cfg?.casing !== undefined) options.casing = cfg.casing

		drizzleInstance = drizzleFn(activeClient, options)
		return drizzleInstance
	}

	const ping = async (): Promise<boolean> => {
		const activeClient = getClient()
		if (cfg?.provider && typeof (activeClient as DexDbClient).ping === 'function') {
			return Boolean(await (activeClient as DexDbClient).ping!())
		}
		try {
			if (typeof activeClient === 'function') {
				await (activeClient as SQL)`SELECT 1`
				return true
			}
			if (typeof (activeClient as DexDbClient).query === 'function') {
				const q = (activeClient as DexDbClient).query!('SELECT 1')
				if (q && typeof q.get === 'function') {
					q.get()
				} else if (q && typeof (q as Promise<unknown>).then === 'function') {
					await q
				}
				return true
			}
			return false
		} catch {
			return false
		}
	}

	const close = async (): Promise<void> => {
		const target = client ?? cfg?.provider
		client = undefined
		drizzleInstance = undefined
		if (target && typeof (target as DexDbClient).close === 'function') {
			await (target as DexDbClient).close!()
		}
	}

	return {
		get driver() {
			return resolveDriver()
		},
		resolveUrl: () => resolveDbUrl(cfg),
		getClient,
		getDrizzle,
		ping,
		close,
	}
}

/**
 * Returns a standard `drizzle-kit` configuration object with lazy URL resolution.
 */
export function createDrizzleConfig(cfg?: DexDrizzleConfigInput): DexDrizzleConfig {
	const rawUrl = resolveDbUrl(cfg)
	const driver = cfg?.driver ?? inferDriverFromUrl(rawUrl)
	const dialect = driver === 'postgres' ? 'postgresql' : driver
	const url = driver === 'sqlite' ? normalizeSqlitePath(rawUrl) : rawUrl
	const schema =
		typeof cfg?.schema === 'string' || Array.isArray(cfg?.schema)
			? cfg.schema
			: './src/db/schema.ts'
	return {
		schema,
		out: cfg?.out ?? './drizzle',
		dialect,
		dbCredentials: { url },
	}
}
