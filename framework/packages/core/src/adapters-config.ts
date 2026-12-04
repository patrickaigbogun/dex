import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export type DexAdapterEntry<T = Record<string, unknown>> = boolean | T

export type DexAdaptersConfig = {
	db?: DexAdapterEntry<{
		driver?: 'sqlite' | 'postgres' | 'mysql'
		url?: string | (() => string | undefined)
		schema?: string
	}>
	auth?: DexAdapterEntry<{
		provider?: 'better-auth' | string
		basePath?: string
		secret?: string | (() => string | undefined)
	}>
	storage?: DexAdapterEntry<{
		driver?: 's3' | 'fs'
		bucket?: string
		endpoint?: string
		rootDir?: string
	}>
	mail?: DexAdapterEntry<{
		transport?: 'smtp' | 'http'
		host?: string
		url?: string
	}>
	cache?: DexAdapterEntry<{
		driver?: 'redis' | string
		url?: string | (() => string | undefined)
	}>
	queue?: DexAdapterEntry<{
		driver?: 'bullmq' | string
		url?: string | (() => string | undefined)
	}>
}

const ADAPTERS_CONFIG_CANDIDATES = [
	'config/adapters/index.ts',
	'config/adapters/index.js',
	'config/adapters/index.mjs',
	'config/adapters/index.json',
] as const

/** Define a Dex adapters configuration object with type safety. */
export function defineAdaptersConfig(cfg: DexAdaptersConfig): DexAdaptersConfig {
	return cfg
}

/**
 * Return the list of enabled adapter names whose configured value is truthy
 * (`!== false && !== undefined && !== null`).
 */
export function getEnabledAdapters(cfg: DexAdaptersConfig): string[] {
	if (!cfg || typeof cfg !== 'object') {
		return []
	}

	const enabled: string[] = []
	for (const [key, value] of Object.entries(cfg)) {
		if (value !== false && value !== undefined && value !== null) {
			enabled.push(key)
		}
	}
	return enabled
}

/**
 * Load the project's adapter configuration from `config/adapters/index.{ts,js,mjs,json}`
 * inside `rootDir`. Returns `{}` if no adapter config file exists, and throws a descriptive
 * error if an existing config file cannot be loaded or does not export an object.
 */
export async function loadAdaptersConfig(rootDir = process.cwd()): Promise<DexAdaptersConfig> {
	const resolvedRoot = path.resolve(rootDir)

	for (const rel of ADAPTERS_CONFIG_CANDIDATES) {
		const candidate = path.join(resolvedRoot, rel)
		if (!existsSync(candidate)) continue

		try {
			let raw: unknown
			if (candidate.endsWith('.json')) {
				raw = JSON.parse(readFileSync(candidate, 'utf8'))
			} else {
				const mod: any = await import(`${pathToFileURL(candidate).href}?t=${Date.now()}`)
				const hasDefault = mod != null && typeof mod === 'object' && 'default' in mod
				raw = hasDefault ? mod.default : (mod?.adaptersConfig ?? mod?.config ?? mod)
			}

			if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
				throw new Error(`Expected an object export or JSON object in ${rel}`)
			}

			return raw as DexAdaptersConfig
		} catch (err) {
			const cause = err instanceof Error ? err.message : String(err)
			throw new Error(
				`Failed to load Dex adapters configuration at ${candidate}: ${cause}\n` +
					`Fix: Check the syntax and exports of ${rel} (it should export a valid adapters config object or valid JSON).`,
				{ cause: err }
			)
		}
	}

	return {}
}
