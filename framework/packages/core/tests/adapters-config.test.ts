import { afterEach, describe, expect, it } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
	defineAdaptersConfig,
	getEnabledAdapters,
	loadAdaptersConfig,
	type DexAdaptersConfig,
} from '../src/index'

const tempDirs: string[] = []

async function makeTempDir(prefix = 'dex-adapters-config-test-'): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
	tempDirs.push(dir)
	return dir
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!
		await rm(dir, { recursive: true, force: true })
	}
})

describe('@dex/core adapters config', () => {
	it('returns empty object when config/adapters/index.* does not exist', async () => {
		const dir = await makeTempDir()
		const cfg = await loadAdaptersConfig(dir)
		expect(cfg).toEqual({})
		expect(getEnabledAdapters(cfg)).toEqual([])
	})

	it('defineAdaptersConfig preserves object and supports lazy env functions', () => {
		const urlFn = () => 'sqlite://./local.db'
		const cfg = defineAdaptersConfig({
			db: { driver: 'sqlite', url: urlFn, schema: './db/schema.ts' },
			auth: { provider: 'better-auth', basePath: '/api/auth', secret: () => 'secret' },
			storage: { driver: 'fs', rootDir: './uploads' },
			mail: false,
			cache: { driver: 'redis', url: () => 'redis://localhost:6379' },
			queue: true,
		})

		expect(cfg.db).toEqual({ driver: 'sqlite', url: urlFn, schema: './db/schema.ts' })
		expect(cfg.mail).toBe(false)
		expect(getEnabledAdapters(cfg)).toEqual(['db', 'auth', 'storage', 'cache', 'queue'])
	})

	it('loads config/adapters/index.ts and prefers .ts over .js/.mjs/.json', async () => {
		const dir = await makeTempDir()
		const adaptersDir = path.join(dir, 'config', 'adapters')
		await mkdir(adaptersDir, { recursive: true })

		await writeFile(
			path.join(adaptersDir, 'index.json'),
			JSON.stringify({ db: false, mail: true }),
			'utf8'
		)
		await writeFile(
			path.join(adaptersDir, 'index.ts'),
			`export default {
				db: { driver: 'postgres', url: () => 'postgres://localhost/app' },
				auth: true,
				storage: false,
			}\n`,
			'utf8'
		)

		const cfg = await loadAdaptersConfig(dir)
		expect(typeof cfg.db).toBe('object')
		expect((cfg.db as { driver?: string }).driver).toBe('postgres')
		expect(cfg.auth).toBe(true)
		expect(cfg.storage).toBe(false)
		expect(getEnabledAdapters(cfg)).toEqual(['db', 'auth'])
	})

	it('loads config/adapters/index.js, .mjs, and .json', async () => {
		const dirJs = await makeTempDir()
		await mkdir(path.join(dirJs, 'config', 'adapters'), { recursive: true })
		await writeFile(
			path.join(dirJs, 'config', 'adapters', 'index.js'),
			`export default { storage: { driver: 's3', bucket: 'assets' } }\n`,
			'utf8'
		)
		const jsCfg = await loadAdaptersConfig(dirJs)
		expect(getEnabledAdapters(jsCfg)).toEqual(['storage'])

		const dirMjs = await makeTempDir()
		await mkdir(path.join(dirMjs, 'config', 'adapters'), { recursive: true })
		await writeFile(
			path.join(dirMjs, 'config', 'adapters', 'index.mjs'),
			`export default { cache: { driver: 'redis' }, queue: false }\n`,
			'utf8'
		)
		const mjsCfg = await loadAdaptersConfig(dirMjs)
		expect(getEnabledAdapters(mjsCfg)).toEqual(['cache'])

		const dirJson = await makeTempDir()
		await mkdir(path.join(dirJson, 'config', 'adapters'), { recursive: true })
		await writeFile(
			path.join(dirJson, 'config', 'adapters', 'index.json'),
			JSON.stringify({ db: true, mail: { transport: 'smtp', host: 'smtp.example.com' }, auth: false }),
			'utf8'
		)
		const jsonCfg = await loadAdaptersConfig(dirJson)
		expect(getEnabledAdapters(jsonCfg)).toEqual(['db', 'mail'])
	})

	it('throws a descriptive error when an existing adapters config file is broken', async () => {
		const dirBrokenJson = await makeTempDir()
		await mkdir(path.join(dirBrokenJson, 'config', 'adapters'), { recursive: true })
		await writeFile(
			path.join(dirBrokenJson, 'config', 'adapters', 'index.json'),
			'{ invalid json',
			'utf8'
		)
		await expect(loadAdaptersConfig(dirBrokenJson)).rejects.toThrow(
			/Failed to load Dex adapters configuration/
		)

		const dirBrokenTs = await makeTempDir()
		await mkdir(path.join(dirBrokenTs, 'config', 'adapters'), { recursive: true })
		await writeFile(
			path.join(dirBrokenTs, 'config', 'adapters', 'index.ts'),
			'export default { db: ',
			'utf8'
		)
		await expect(loadAdaptersConfig(dirBrokenTs)).rejects.toThrow(
			/Failed to load Dex adapters configuration/
		)

		const dirNullExport = await makeTempDir()
		await mkdir(path.join(dirNullExport, 'config', 'adapters'), { recursive: true })
		await writeFile(
			path.join(dirNullExport, 'config', 'adapters', 'index.ts'),
			'export default null\n',
			'utf8'
		)
		await expect(loadAdaptersConfig(dirNullExport)).rejects.toThrow(
			/Failed to load Dex adapters configuration/
		)
	})

	it('getEnabledAdapters filters out false, undefined, and null', () => {
		const cfg = {
			db: true,
			auth: false,
			storage: undefined,
			mail: null,
			cache: {},
			queue: { driver: 'bullmq' },
		} as unknown as DexAdaptersConfig

		expect(getEnabledAdapters(cfg)).toEqual(['db', 'cache', 'queue'])
	})
})
