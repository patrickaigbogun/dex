import path from 'node:path'
import { types } from 'node:util'
import { loadConfigFile } from '@dex/shared'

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

	let loaded: Awaited<ReturnType<typeof loadConfigFile<unknown>>>
	try {
		loaded = await loadConfigFile<unknown>(resolvedRoot, ADAPTERS_CONFIG_CANDIDATES)
	} catch (err) {
		const cause = err instanceof Error ? err.message : String(err)
		throw new Error(`Failed to load Dex adapters configuration: ${cause}`, { cause: err })
	}

	if (!loaded) {
		return {}
	}

	let raw: unknown = loaded.config
	if (types.isModuleNamespaceObject(raw)) {
		const mod = raw as Record<string, unknown>
		if ('default' in mod) {
			raw = mod.default
		} else if ('adaptersConfig' in mod) {
			raw = mod.adaptersConfig
		}
	}

	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		throw new Error(
			`Failed to load Dex adapters configuration at ${loaded.path}: Expected an object export or JSON object\n` +
				`Fix: Check the syntax and exports of ${path.relative(resolvedRoot, loaded.path)} (it should export a valid adapters config object or valid JSON).`
		)
	}

	return raw as DexAdaptersConfig
}
