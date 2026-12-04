import path from 'node:path'
import { types } from 'node:util'
import { loadConfigFile } from '@dex/shared'

export type DexDeployTarget = 'vercel' | 'docker' | 'cloudflare' | 'netlify' | 'railway' | 'render'

export type DexDeployEntry<T = Record<string, unknown>> = boolean | T

export type DexDeployConfig = {
	vercel?: DexDeployEntry
	docker?: DexDeployEntry
	cloudflare?: DexDeployEntry
	netlify?: DexDeployEntry
	railway?: DexDeployEntry
	render?: DexDeployEntry
}

const VALID_DEPLOY_TARGETS = new Set<string>([
	'vercel',
	'docker',
	'cloudflare',
	'netlify',
	'railway',
	'render',
])

const DEPLOY_CONFIG_CANDIDATES = [
	'config/deploy/index.ts',
	'config/deploy/index.js',
	'config/deploy/index.mjs',
	'config/deploy/index.json',
] as const

/** Define a Dex deploy configuration object with type safety. */
export function defineDeployConfig(cfg: DexDeployConfig): DexDeployConfig {
	return cfg
}

/**
 * Return the list of enabled deploy targets whose configured value is truthy
 * (`!== false && !== undefined && !== null`).
 */
export function getEnabledDeployTargets(cfg: DexDeployConfig): DexDeployTarget[] {
	if (!cfg || typeof cfg !== 'object') {
		return []
	}

	const enabled: DexDeployTarget[] = []
	for (const [key, value] of Object.entries(cfg)) {
		if (VALID_DEPLOY_TARGETS.has(key) && value !== false && value !== undefined && value !== null) {
			enabled.push(key as DexDeployTarget)
		}
	}
	return enabled
}

/**
 * Load the project's deploy configuration from `config/deploy/index.{ts,js,mjs,json}`
 * inside `rootDir`. Returns `{}` if no deploy config file exists, and throws a descriptive
 * error if an existing config file cannot be loaded or does not export an object.
 */
export async function loadDeployConfig(rootDir = process.cwd()): Promise<DexDeployConfig> {
	const resolvedRoot = path.resolve(rootDir)

	let loaded: Awaited<ReturnType<typeof loadConfigFile<unknown>>>
	try {
		loaded = await loadConfigFile<unknown>(resolvedRoot, DEPLOY_CONFIG_CANDIDATES)
	} catch (err) {
		const cause = err instanceof Error ? err.message : String(err)
		throw new Error(`Failed to load Dex deploy configuration: ${cause}`, { cause: err })
	}

	if (!loaded) {
		return {}
	}

	let raw: unknown = loaded.config
	if (types.isModuleNamespaceObject(raw)) {
		const mod = raw as Record<string, unknown>
		if ('default' in mod) {
			raw = mod.default
		} else if ('deployConfig' in mod) {
			raw = mod.deployConfig
		} else {
			throw new Error(
				`Failed to load Dex deploy configuration at ${loaded.path}: Expected a default or named 'deployConfig' export`
			)
		}
	}

	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		throw new Error(
			`Failed to load Dex deploy configuration at ${loaded.path}: Expected an object export or JSON object\n` +
				`Fix: Check the syntax and exports of ${path.relative(resolvedRoot, loaded.path)} (it should export a valid deploy config object or valid JSON).`
		)
	}

	return raw as DexDeployConfig
}
