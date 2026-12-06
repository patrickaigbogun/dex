import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { SQL } from 'bun'
import { Database } from 'bun:sqlite'

export type DexDbDriver = 'sqlite' | 'postgres' | 'mysql'

export interface DexDbClient {
	ping?: () => Promise<boolean> | boolean
	close?: () => Promise<void> | void
	getDrizzle?: () => Promise<unknown> | unknown
	transaction?: <T>(fn: (tx: any) => Promise<T> | T) => Promise<T>
	begin?: <T>(fn: (tx: any) => Promise<T> | T) => Promise<T>
	query?: (...args: any[]) => any
	[key: string]: any
}

export interface DexSqlitePragmasConfig {
	journal_mode?: string | false
	journalMode?: string | false
	busy_timeout?: number | false
	busyTimeout?: number | false
	foreign_keys?: boolean | 'ON' | 'OFF' | 0 | 1
	foreignKeys?: boolean | 'ON' | 'OFF' | 0 | 1
	[pragma: string]: string | number | boolean | undefined
}

export interface DexDbPoolConfig {
	max?: number
	idleTimeout?: number
	connectionTimeout?: number
	maxLifetime?: number
}

export interface DexDbConfig {
	driver?: DexDbDriver
	url?: string | (() => string | undefined)
	schema?: Record<string, unknown> | string | string[]
	casing?: 'snake_case' | 'camelCase'
	sqlitePragmas?: false | DexSqlitePragmasConfig
	pool?: DexDbPoolConfig
	tls?: boolean | Bun.BunFile | Bun.TLSOptions
	provider?: DexDbClient
}

export interface DexDbAdapter {
	readonly driver: DexDbDriver
	resolveUrl: () => string
	getClient: () => DexDbClient | SQL | Database
	getDrizzle: () => Promise<any>
	transaction: <T>(fn: (tx: any) => Promise<T> | T) => Promise<T>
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
	const prefixes = ['sqlite://', 'sqlite:', 'file://', 'file:'] as const
	for (const prefix of prefixes) {
		if (url.startsWith(prefix)) {
			return url.slice(prefix.length) || ':memory:'
		}
	}
	return url
}

function formatPragmaValue(name: string, value: string | number | boolean): string {
	if (typeof value === 'boolean') {
		return value ? 'ON' : 'OFF'
	}
	if (typeof value === 'number') {
		if (!Number.isFinite(value)) {
			throw new Error(`Invalid SQLite PRAGMA value for '${name}': ${String(value)}`)
		}
		return String(value)
	}
	if (!/^[a-zA-Z0-9_-]+$/.test(value)) {
		throw new Error(`Invalid SQLite PRAGMA value for '${name}': '${value}'`)
	}
	return value
}

function applySqlitePragmas(db: Database, config?: false | DexSqlitePragmasConfig): void {
	if (config === false) {
		return
	}

	const journalMode = config?.journal_mode ?? config?.journalMode ?? 'WAL'
	if (journalMode !== false) {
		db.run(`PRAGMA journal_mode = ${formatPragmaValue('journal_mode', journalMode)}`)
	}

	const busyTimeout = config?.busy_timeout ?? config?.busyTimeout ?? 5000
	if (busyTimeout !== false) {
		db.run(`PRAGMA busy_timeout = ${formatPragmaValue('busy_timeout', busyTimeout)}`)
	}

	const foreignKeys = config?.foreign_keys ?? config?.foreignKeys ?? 'ON'
	db.run(`PRAGMA foreign_keys = ${formatPragmaValue('foreign_keys', foreignKeys)}`)

	if (!config) {
		return
	}

	const handledKeys = new Set([
		'journal_mode',
		'journalMode',
		'busy_timeout',
		'busyTimeout',
		'foreign_keys',
		'foreignKeys',
	])

	for (const [key, value] of Object.entries(config)) {
		if (handledKeys.has(key) || value === undefined) {
			continue
		}
		if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) {
			throw new Error(`Invalid SQLite PRAGMA name: '${key}'`)
		}
		db.run(`PRAGMA ${key} = ${formatPragmaValue(key, value)}`)
	}
}

function buildSqlClientOptions(cfg?: DexDbConfig): Record<string, unknown> | undefined {
	const opts: Record<string, unknown> = {}
	if (cfg?.pool?.max !== undefined) opts.max = cfg.pool.max
	if (cfg?.pool?.idleTimeout !== undefined) opts.idleTimeout = cfg.pool.idleTimeout
	if (cfg?.pool?.connectionTimeout !== undefined) {
		opts.connectionTimeout = cfg.pool.connectionTimeout
	}
	if (cfg?.pool?.maxLifetime !== undefined) opts.maxLifetime = cfg.pool.maxLifetime
	if (cfg?.tls !== undefined) opts.tls = cfg.tls
	return Object.keys(opts).length > 0 ? opts : undefined
}

async function importSchemaModule(schemaPath: string): Promise<Record<string, unknown>> {
	const specifier =
		schemaPath.startsWith('file://') ||
		(!schemaPath.startsWith('./') &&
			!schemaPath.startsWith('../') &&
			!path.isAbsolute(schemaPath) &&
			!/\.(?:[cm]?[jt]sx?)$/.test(schemaPath))
			? schemaPath
			: pathToFileURL(path.resolve(process.cwd(), schemaPath)).href

	let mod: unknown
	try {
		mod = await import(specifier)
	} catch (err) {
		throw new Error(`Failed to import database schema module '${schemaPath}'.`, {
			cause: err,
		})
	}

	if (!mod || typeof mod !== 'object') {
		throw new Error(`Database schema module '${schemaPath}' did not export an object.`)
	}

	const record = mod as Record<string, unknown>
	const keys = Object.keys(record)
	if (
		keys.length === 1 &&
		keys[0] === 'default' &&
		record.default &&
		typeof record.default === 'object' &&
		!Array.isArray(record.default)
	) {
		return { ...(record.default as Record<string, unknown>) }
	}
	return { ...record }
}

async function resolveSchemaOption(
	schema: DexDbConfig['schema']
): Promise<Record<string, unknown> | undefined> {
	if (schema === undefined) {
		return undefined
	}
	if (typeof schema === 'string') {
		return await importSchemaModule(schema)
	}
	if (Array.isArray(schema)) {
		const merged: Record<string, unknown> = {}
		for (const item of schema) {
			if (typeof item === 'string' && item.trim().length > 0) {
				Object.assign(merged, await importSchemaModule(item))
			}
		}
		return merged
	}
	if (typeof schema === 'object' && schema !== null) {
		return schema
	}
	return undefined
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
	let drizzlePromise: Promise<any> | undefined
	let generation = 0
	let savepointSeq = 0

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
			if (driver === 'sqlite') {
				const db = new Database(normalizeSqlitePath(rawUrl))
				applySqlitePragmas(db, cfg?.sqlitePragmas)
				client = db
			} else {
				const sqlOpts = buildSqlClientOptions(cfg)
				client = sqlOpts ? new SQL(rawUrl, sqlOpts as any) : new SQL(rawUrl)
			}
		}
		return client
	}

	const getDrizzle = async (): Promise<any> => {
		if (drizzleInstance) {
			return drizzleInstance
		}
		if (!drizzlePromise) {
			const initGeneration = generation
			drizzlePromise = (async () => {
				try {
					const activeClient = getClient()
					let instance: unknown
					if (cfg?.provider && typeof (activeClient as DexDbClient).getDrizzle === 'function') {
						instance = await (activeClient as DexDbClient).getDrizzle!()
					} else {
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
						const resolvedSchema = await resolveSchemaOption(cfg?.schema)
						if (resolvedSchema !== undefined) {
							options.schema = resolvedSchema
						}
						if (cfg?.casing !== undefined) options.casing = cfg.casing

						instance = drizzleFn(activeClient, options)
					}

					if (initGeneration === generation) {
						drizzleInstance = instance
					}
					return instance
				} catch (err) {
					if (initGeneration === generation) {
						drizzlePromise = undefined
					}
					throw err
				}
			})()
		}
		return await drizzlePromise
	}

	const transaction = async <T>(fn: (tx: any) => Promise<T> | T): Promise<T> => {
		const activeClient = getClient()
		if (cfg?.provider) {
			const provider = activeClient as DexDbClient
			if (typeof provider.transaction === 'function') {
				return await provider.transaction(fn)
			}
			if (typeof provider.begin === 'function') {
				return await provider.begin(fn)
			}
			throw new Error('Configured database provider does not support transactions.')
		}

		if (typeof activeClient === 'function' && typeof (activeClient as SQL).begin === 'function') {
			return (await (activeClient as SQL).begin(fn as any)) as T
		}

		if (isBunSqliteDatabase(activeClient)) {
			const db = activeClient as Database
			if (db.inTransaction) {
				savepointSeq += 1
				const sp = `dex_sp_${savepointSeq}`
				db.run(`SAVEPOINT ${sp}`)
				try {
					const result = await fn(db)
					db.run(`RELEASE SAVEPOINT ${sp}`)
					return result
				} catch (err) {
					try {
						db.run(`ROLLBACK TO SAVEPOINT ${sp}`)
						db.run(`RELEASE SAVEPOINT ${sp}`)
					} catch {
						// Ignore cleanup failure if transaction was already aborted.
					}
					throw err
				}
			}

			db.run('BEGIN')
			try {
				const result = await fn(db)
				db.run('COMMIT')
				return result
			} catch (err) {
				try {
					db.run('ROLLBACK')
				} catch {
					// Ignore rollback failure if transaction was already aborted.
				}
				throw err
			}
		}

		throw new Error('Active database client does not support transactions.')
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
		generation += 1
		const target = client ?? cfg?.provider
		client = undefined
		drizzleInstance = undefined
		drizzlePromise = undefined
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
		transaction,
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
			: './db/schema.ts'
	return {
		schema,
		out: cfg?.out ?? './drizzle',
		dialect,
		dbCredentials: { url },
	}
}
