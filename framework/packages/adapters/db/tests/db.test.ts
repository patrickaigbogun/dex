import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { Database } from 'bun:sqlite'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createDbAdapter, createDrizzleConfig, resolveDbUrl } from '../src/index.ts'

describe('@dex/adapter-db', () => {
	let prevDatabaseUrl: string | undefined

	beforeEach(() => {
		prevDatabaseUrl = Bun.env.DATABASE_URL
		delete Bun.env.DATABASE_URL
	})

	afterEach(() => {
		if (prevDatabaseUrl === undefined) {
			delete Bun.env.DATABASE_URL
		} else {
			Bun.env.DATABASE_URL = prevDatabaseUrl
		}
	})

	it('resolves DATABASE_URL lazily and does not throw at creation time', async () => {
		const adapter = createDbAdapter()
		expect(() => adapter.resolveUrl()).toThrow(/DATABASE_URL/)
		expect(() => adapter.getClient()).toThrow(/DATABASE_URL/)

		Bun.env.DATABASE_URL = 'sqlite://:memory:'
		expect(adapter.resolveUrl()).toBe('sqlite://:memory:')
		expect(adapter.driver).toBe('sqlite')
		expect(await adapter.ping()).toBe(true)
		await adapter.close()
	})

	it('supports sqlite://:memory: ping, bun:sqlite Database queries, and close', async () => {
		const adapter = createDbAdapter({ url: 'sqlite://:memory:' })
		expect(adapter.driver).toBe('sqlite')
		expect(await adapter.ping()).toBe(true)

		const db = adapter.getClient() as Database
		expect(db).toBeInstanceOf(Database)
		db.run('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL)')
		db.run('INSERT INTO items (name) VALUES (?)', ['alpha'])
		const rows = db.query('SELECT id, name FROM items').all()
		expect(rows).toHaveLength(1)
		expect(rows[0]).toEqual({ id: 1, name: 'alpha' })

		await adapter.close()
		await adapter.close()
	})

	it('supports static and function URL overrides over DATABASE_URL', async () => {
		Bun.env.DATABASE_URL = 'postgres://user:pass@localhost:5432/wrong'

		const staticAdapter = createDbAdapter({ url: 'sqlite://:memory:' })
		expect(staticAdapter.resolveUrl()).toBe('sqlite://:memory:')
		expect(staticAdapter.driver).toBe('sqlite')
		expect(await staticAdapter.ping()).toBe(true)
		await staticAdapter.close()

		let currentUrl: string | undefined
		const fnAdapter = createDbAdapter({ url: () => currentUrl })
		expect(fnAdapter.resolveUrl()).toBe('postgres://user:pass@localhost:5432/wrong')

		currentUrl = 'sqlite://:memory:'
		expect(fnAdapter.resolveUrl()).toBe('sqlite://:memory:')
		expect(await fnAdapter.ping()).toBe(true)
		await fnAdapter.close()
	})

	it('delegates cleanly to a custom provider override without requiring DATABASE_URL', async () => {
		let pingCalls = 0
		let closeCalls = 0
		const customDrizzle = { kind: 'custom-drizzle' }
		const provider = {
			ping: async () => {
				pingCalls += 1
				return true
			},
			close: async () => {
				closeCalls += 1
			},
			getDrizzle: async () => customDrizzle,
		}

		const adapter = createDbAdapter({ driver: 'postgres', provider })
		expect(adapter.driver).toBe('postgres')
		expect(adapter.getClient()).toBe(provider)
		expect(await adapter.ping()).toBe(true)
		expect(pingCalls).toBe(1)
		expect(await adapter.getDrizzle()).toBe(customDrizzle)
		await adapter.close()
		expect(closeCalls).toBe(1)
	})

	it("throws an actionable Run 'dex construct' error when drizzle-orm is missing", async () => {
		const adapter = createDbAdapter({ url: 'sqlite://:memory:' })
		await expect(adapter.getDrizzle()).rejects.toThrow("Run 'dex construct'")
		await adapter.close()
	})

	it('builds standard drizzle-kit config objects via createDrizzleConfig', () => {
		expect(() => resolveDbUrl()).toThrow(/DATABASE_URL/)

		const pgConfig = createDrizzleConfig({
			url: 'postgres://localhost:5432/app',
			schema: './src/schema.ts',
			out: './migrations',
		})
		expect(pgConfig).toEqual({
			schema: './src/schema.ts',
			out: './migrations',
			dialect: 'postgresql',
			dbCredentials: { url: 'postgres://localhost:5432/app' },
		})

		Bun.env.DATABASE_URL = 'mysql://localhost:3306/app'
		const mysqlConfig = createDrizzleConfig()
		expect(mysqlConfig).toEqual({
			schema: './db/schema.ts',
			out: './drizzle',
			dialect: 'mysql',
			dbCredentials: { url: 'mysql://localhost:3306/app' },
		})

		const sqliteConfig = createDrizzleConfig({
			url: 'sqlite://./data/app.db',
			schema: './src/db/custom-schema.ts',
		})
		expect(sqliteConfig).toEqual({
			schema: './src/db/custom-schema.ts',
			out: './drizzle',
			dialect: 'sqlite',
			dbCredentials: { url: './data/app.db' },
		})
	})

	it('returns false from ping() for opaque custom providers lacking ping/query', async () => {
		const adapter = createDbAdapter({ driver: 'postgres', provider: {} })
		expect(await adapter.ping()).toBe(false)
	})

	it('accepts string schema path in createDbAdapter without crashing', async () => {
		const adapter = createDbAdapter({
			url: 'sqlite://:memory:',
			schema: './src/db/schema.ts',
		})
		expect(await adapter.ping()).toBe(true)
		await expect(adapter.getDrizzle()).rejects.toThrow("Run 'dex construct'")
		await adapter.close()
	})

	it('returns false from ping() when underlying SQLite Database is closed or errored', async () => {
		const adapter = createDbAdapter({ url: 'sqlite://:memory:' })
		expect(await adapter.ping()).toBe(true)

		const db = adapter.getClient() as Database
		db.close()

		expect(await adapter.ping()).toBe(false)
		await adapter.close()
	})

	it('resolves postgres driver and URL lazily without connecting eagerly', async () => {
		let tcpConnections = 0
		const probeServer = Bun.listen({
			hostname: '127.0.0.1',
			port: 0,
			socket: {
				open(socket) {
					tcpConnections += 1
					socket.end()
				},
				data() {},
			},
		})

		try {
			const staticPg = createDbAdapter({
				driver: 'postgres',
				url: 'postgres://user:pass@127.0.0.1:5432/app',
			})
			expect(staticPg.driver).toBe('postgres')
			expect(staticPg.resolveUrl()).toBe('postgres://user:pass@127.0.0.1:5432/app')
			await staticPg.close()

			const probePg = createDbAdapter({
				driver: 'postgres',
				url: `postgres://user:pass@127.0.0.1:${probeServer.port}/app`,
			})
			expect(probePg.driver).toBe('postgres')
			expect(probePg.resolveUrl()).toBe(
				`postgres://user:pass@127.0.0.1:${probeServer.port}/app`
			)
			await Bun.sleep(20)
			expect(tcpConnections).toBe(0)
			await probePg.close()
		} finally {
			probeServer.stop(true)
		}
	})

	it('normalizes file:./dex.db SQLite paths in createDrizzleConfig and createDbAdapter', async () => {
		const drizzleCfg = createDrizzleConfig({ url: 'file:./dex.db' })
		expect(drizzleCfg).toEqual({
			schema: './db/schema.ts',
			out: './drizzle',
			dialect: 'sqlite',
			dbCredentials: { url: './dex.db' },
		})

		expect(createDrizzleConfig({ url: 'file:' }).dbCredentials.url).toBe(':memory:')

		const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'dex-db-norm-'))
		try {
			const dbPath = path.join(tmpDir, 'dex.db')
			const adapter = createDbAdapter({ url: `file:${dbPath}` })
			expect(adapter.driver).toBe('sqlite')
			const db = adapter.getClient() as Database
			db.run('CREATE TABLE t (id INTEGER PRIMARY KEY, val TEXT)')
			db.run('INSERT INTO t (val) VALUES (?)', ['ok'])
			expect(db.query('SELECT val FROM t').get()).toEqual({ val: 'ok' })
			expect(existsSync(dbPath)).toBe(true)
			await adapter.close()
		} finally {
			await rm(tmpDir, { recursive: true, force: true })
		}
	})

	it('applies default SQLite WAL, busy_timeout, and foreign_keys PRAGMAs', async () => {
		const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'dex-db-pragma-'))
		try {
			const dbPath = path.join(tmpDir, 'pragmas.db')
			const adapter = createDbAdapter({ url: `file:${dbPath}` })
			const db = adapter.getClient() as Database

			expect(db.query('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' })
			expect(db.query('PRAGMA busy_timeout').get()).toEqual({ timeout: 5000 })
			expect(db.query('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 })
			await adapter.close()

			const customAdapter = createDbAdapter({
				url: `file:${dbPath}`,
				sqlitePragmas: { busy_timeout: 2500, foreign_keys: false },
			})
			const customDb = customAdapter.getClient() as Database
			expect(customDb.query('PRAGMA busy_timeout').get()).toEqual({ timeout: 2500 })
			expect(customDb.query('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 0 })
			await customAdapter.close()
		} finally {
			await rm(tmpDir, { recursive: true, force: true })
		}
	})

	it('supports SQLite transaction() commit, rollback, and nested savepoints', async () => {
		const adapter = createDbAdapter({ url: 'sqlite://:memory:' })
		const db = adapter.getClient() as Database
		db.run('CREATE TABLE ledger (id INTEGER PRIMARY KEY, label TEXT NOT NULL)')

		// 1. Commit persists changes
		const committed = await adapter.transaction(async (tx) => {
			tx.run('INSERT INTO ledger (label) VALUES (?)', ['committed'])
			return 'done'
		})
		expect(committed).toBe('done')

		// 2. Rollback discards changes on error
		await expect(
			adapter.transaction(async (tx) => {
				tx.run('INSERT INTO ledger (label) VALUES (?)', ['rolled-back'])
				throw new Error('tx abort')
			})
		).rejects.toThrow('tx abort')

		// 3. Nested savepoints: rolled-back inner savepoint does not abort outer transaction,
		//    committed inner savepoint is released into outer transaction
		await adapter.transaction(async (tx) => {
			tx.run('INSERT INTO ledger (label) VALUES (?)', ['outer-kept'])

			await expect(
				adapter.transaction(async (innerTx) => {
					innerTx.run('INSERT INTO ledger (label) VALUES (?)', ['inner-rolled-back'])
					throw new Error('inner savepoint fail')
				})
			).rejects.toThrow('inner savepoint fail')

			await adapter.transaction(async (innerTx) => {
				innerTx.run('INSERT INTO ledger (label) VALUES (?)', ['inner-kept'])
			})
		})

		// 4. Outer rollback also discards a released inner savepoint
		await expect(
			adapter.transaction(async (tx) => {
				tx.run('INSERT INTO ledger (label) VALUES (?)', ['outer-aborted'])
				await adapter.transaction(async (innerTx) => {
					innerTx.run('INSERT INTO ledger (label) VALUES (?)', ['inner-under-aborted-outer'])
				})
				throw new Error('outer fail after inner release')
			})
		).rejects.toThrow('outer fail after inner release')

		const rows = db.query('SELECT label FROM ledger ORDER BY id').all() as Array<{ label: string }>
		expect(rows.map((r) => r.label)).toEqual(['committed', 'outer-kept', 'inner-kept'])
		await adapter.close()
	})
})
