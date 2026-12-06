import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { RenderStrategy } from './types'

export type DexConfig = {
	mode?: string
	port?: number
	renderStrategy?: RenderStrategy
	subdomains?: Record<string, string>
	fonts?: Record<string, any>

	// Router generation paths (current naming)
	pagesDir?: string
	layoutsDir?: string
	outRoutesTs?: string
	outRoutesJson?: string
	outLayoutsTs?: string

	// API / Pie generation config
	apiSpec?: string
	apiUrl?: string
	outApiTs?: string
	apiPrefix?: string
}

const CONFIG_FILENAMES = [
	'config/core/index.ts',
	'config/core/index.js',
	'config/core/index.mjs',
	'config/core/index.json',
	'dex.config.ts',
	'dex.config.js',
	'dex.config.mjs',
	'dex.config.json',
	'dex.config.cjs',
	'config/dex.config.ts',
	'config/dex.config.js',
	'config/dex.config.mjs',
	'config/dex.config.json',
	'config/dex.config.cjs',
]

function normalizeRouterConfig(raw: any): DexConfig {
	const router = raw?.router ?? {}
	const api = raw?.api ?? {}
	const server = raw?.server ?? {}
	return {
		...raw,
		port: raw?.port ?? server.port,
		pagesDir: raw?.pagesDir ?? router.pagesDir,
		layoutsDir: raw?.layoutsDir ?? router.layoutsDir,
		outRoutesTs: raw?.outRoutesTs ?? router.outRoutesTs,
		outRoutesJson: raw?.outRoutesJson ?? router.outRoutesJson,
		outLayoutsTs: raw?.outLayoutsTs ?? router.outLayoutsTs,
		apiSpec: raw?.apiSpec ?? api.spec ?? api.apiSpec,
		apiUrl: raw?.apiUrl ?? api.url ?? api.apiUrl,
		outApiTs: raw?.outApiTs ?? api.outTs ?? api.outApiTs,
		apiPrefix: raw?.apiPrefix ?? api.prefix ?? api.apiPrefix,
	}
}

const cachedConfigs = new Map<string, { config: DexConfig; root: string }>()
let bypassCacheSeq = 0

export type LoadDexConfigOptions = {
	bypassCache?: boolean
}

export async function loadDexConfig(
	startDir = process.cwd(),
	options?: LoadDexConfigOptions
): Promise<{ config: DexConfig; root: string }> {
	const resolvedStartDir = path.resolve(startDir)
	if (!options?.bypassCache) {
		const cached = cachedConfigs.get(resolvedStartDir)
		if (cached) return cached
	}

	let dir = resolvedStartDir
	const seen = new Set<string>()

	while (!seen.has(dir)) {
		seen.add(dir)

		for (const filename of CONFIG_FILENAMES) {
			const candidate = path.join(dir, filename)
			if (existsSync(candidate)) {
				try {
					let raw: any
					if (candidate.endsWith('.json')) {
						raw = JSON.parse(readFileSync(candidate, 'utf8'))
					} else {
						const importUrl = pathToFileURL(candidate)
						if (options?.bypassCache) {
							importUrl.searchParams.set('t', `${Date.now()}-${++bypassCacheSeq}`)
						}
						const mod: any = await import(importUrl.href)
						raw = mod?.default ?? mod?.dexConfig ?? mod?.config ?? mod ?? {}
					}
					const config: DexConfig = normalizeRouterConfig(raw)
					const result = { config, root: dir }
					cachedConfigs.set(resolvedStartDir, result)
					return result
				} catch (err) {
					const causeMessage = err instanceof Error ? err.message : String(err)
					const isJson = candidate.endsWith('.json')
					const suggestedFix = isJson
						? 'Verify the JSON syntax in this configuration file.'
						: 'Verify the file has valid syntax, all imports resolve, and it exports a valid config object.'
					throw new Error(
						`[dex-router] Failed to load config at "${candidate}": ${causeMessage}. ${suggestedFix} Docs: https://framework.dexx.systems/docs/configuration`,
						{ cause: err }
					)
				}
			}
		}

		const parent = path.dirname(dir)
		if (parent === dir) break
		dir = parent
	}

	// No config found: use startDir as root, empty config
	const result = { config: {}, root: resolvedStartDir }
	cachedConfigs.set(resolvedStartDir, result)
	return result
}

export const DEFAULT_PATHS = {
	pagesDir: 'web/pages',
	layoutsDir: 'web/layouts',
	outRoutesTs: '.dex/generated/routes.ts',
	outRoutesJson: '.dex/generated/manifest.json',
	outLayoutsTs: '.dex/generated/layouts.ts',
	outApiTs: '.dex/generated/api.ts',
	apiPrefix: '/api',
} as const

export function resolveFromRoot(root: string, input: string): string {
	return path.resolve(root, input)
}
