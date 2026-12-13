import path from 'node:path'
import type { BunPlugin } from 'bun'
import type { RenderStrategy } from '@dex/router'
import { loadConfigFile } from '@dex/shared'
import type { DexPlugin } from './plugins'

export type DexRenderStrategy = RenderStrategy

export type DexRouterConfig = {
	pagesDir?: string
	layoutsDir?: string
	outRoutesTs?: string
	outRoutesJson?: string
	outLayoutsTs?: string
}

export type DexServerConfig = {
	port?: number
	trustProxy?: boolean
	allowedHosts?: string[]
	watchFiles?: string[]
	watchDirs?: string[]
	subdomains?: Record<string, string>
	fonts?: Record<string, any>
	compression?: boolean | { threshold?: number }
	csrf?: boolean | { secret?: string; cookieName?: string; headerName?: string; ignorePaths?: string[]; trustProxy?: boolean }
	logging?:
		| boolean
		| {
				level?: 'debug' | 'info' | 'warn' | 'error'
				format?: 'pretty' | 'json'
				file?: boolean
				dir?: string
				maxSizeBytes?: number
				maxFiles?: number
				captureConsole?: boolean
				logFetch?: boolean
		  }
}

export type DexApiConfig = {
	spec?: string
	url?: string
	outTs?: string
	prefix?: string
	apiSpec?: string
	apiUrl?: string
	outApiTs?: string
	apiPrefix?: string
}

export type DexBuildConfig = {
	mode?: string
	renderStrategy?: DexRenderStrategy
	outDir?: string
	target?: string
	minify?: boolean
	splitting?: boolean
	sourcemap?: boolean | 'inline' | 'external' | 'linked' | 'none'
	plugins?: BunPlugin[]
	pprAbortDelayMs?: number
}

export type DexCoreConfig = {
	mode?: string
	port?: number
	renderStrategy?: DexRenderStrategy
	router?: DexRouterConfig
	server?: DexServerConfig
	api?: DexApiConfig
	build?: DexBuildConfig
	subdomains?: Record<string, string>
	fonts?: Record<string, any>
	plugins?: DexPlugin[]
}

const CORE_CONFIG_CANDIDATES = [
	'config/core/index.ts',
	'config/core/index.js',
	'config/core/index.mjs',
	'config/core/index.json',
] as const

/** Define a full Dex project configuration. */
export function defineConfig(config: DexCoreConfig): DexCoreConfig {
	return config
}

/** Define router-specific configuration. */
export function defineRouterConfig(config: DexRouterConfig): DexRouterConfig {
	return config
}

/** Define server-specific configuration. */
export function defineServerConfig(config: DexServerConfig): DexServerConfig {
	return config
}

/** Define API / Pie codegen configuration. */
export function defineApiConfig(config: DexApiConfig): DexApiConfig {
	return config
}

/** Define build-specific configuration. */
export function defineBuildConfig(config: DexBuildConfig): DexBuildConfig {
	return config
}

/**
 * Normalize nested Dex configuration fields into a consistent shape.
 */
export function normalizeConfig(raw: DexCoreConfig): DexCoreConfig {
	const mode = raw.mode ?? raw.build?.mode
	const renderStrategy = raw.renderStrategy ?? raw.build?.renderStrategy
	const port = raw.port ?? raw.server?.port
	const subdomains = raw.subdomains ?? raw.server?.subdomains
	const fonts = raw.fonts ?? raw.server?.fonts

	const apiSpec = raw.api?.spec ?? raw.api?.apiSpec
	const apiUrl = raw.api?.url ?? raw.api?.apiUrl
	const outApiTs = raw.api?.outTs ?? raw.api?.outApiTs
	const apiPrefix = raw.api?.prefix ?? raw.api?.apiPrefix

	const router: DexRouterConfig = {
		...raw.router,
	}

	const server: DexServerConfig = {
		...raw.server,
		...(port !== undefined ? { port } : {}),
		...(subdomains !== undefined ? { subdomains } : {}),
		...(fonts !== undefined ? { fonts } : {}),
	}

	const api: DexApiConfig = {
		...raw.api,
		...(apiSpec !== undefined ? { spec: apiSpec } : {}),
		...(apiUrl !== undefined ? { url: apiUrl } : {}),
		...(outApiTs !== undefined ? { outTs: outApiTs } : {}),
		...(apiPrefix !== undefined ? { prefix: apiPrefix } : {}),
	}

	const build: DexBuildConfig = {
		...raw.build,
		...(mode !== undefined ? { mode } : {}),
		...(renderStrategy !== undefined ? { renderStrategy } : {}),
	}

	return {
		...raw,
		...(mode !== undefined ? { mode } : {}),
		...(renderStrategy !== undefined ? { renderStrategy } : {}),
		...(port !== undefined ? { port } : {}),
		...(subdomains !== undefined ? { subdomains } : {}),
		...(fonts !== undefined ? { fonts } : {}),
		router,
		server,
		api,
		build,
	}
}

/**
 * Load and normalize the project's Dex configuration from `config/core/index.{ts,js,mjs,json}` under `rootDir`.
 */
export async function loadProjectConfig(rootDir = process.cwd()): Promise<DexCoreConfig> {
	const resolvedRoot = path.resolve(rootDir)
	const loaded = await loadConfigFile<DexCoreConfig>(resolvedRoot, CORE_CONFIG_CANDIDATES, {
		docsPath: '/configuration',
		exportKeys: ['default', 'dexConfig', 'config'],
	})
	return normalizeConfig(loaded?.config ?? {})
}
