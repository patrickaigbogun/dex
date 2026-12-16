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
]

function normalizeRouterConfig(raw: any): DexConfig {
	const router = raw?.router ?? {}
	const api = raw?.api ?? {}
	const server = raw?.server ?? {}
	const build = raw?.build ?? {}
	return {
		...raw,
		mode: build.mode ?? raw?.mode,
		renderStrategy: build.renderStrategy ?? raw?.renderStrategy,
		port: server.port ?? raw?.port,
		subdomains: server.subdomains ?? raw?.subdomains,
		fonts: server.fonts ?? raw?.fonts,
		pagesDir: router.pagesDir ?? raw?.pagesDir,
		layoutsDir: router.layoutsDir ?? raw?.layoutsDir,
		outRoutesTs: router.outRoutesTs ?? raw?.outRoutesTs,
		outRoutesJson: router.outRoutesJson ?? raw?.outRoutesJson,
		outLayoutsTs: router.outLayoutsTs ?? raw?.outLayoutsTs,
		apiSpec: api.spec ?? api.apiSpec ?? raw?.apiSpec,
		apiUrl: api.url ?? api.apiUrl ?? raw?.apiUrl,
		outApiTs: api.outTs ?? api.outApiTs ?? raw?.outApiTs,
		apiPrefix: api.prefix ?? api.apiPrefix ?? raw?.apiPrefix,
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
					const docsBase =
						process.env.DEX_DOCS_URL?.trim().replace(/\/+$/, '') ||
						`${(process.env.DEX_SITE_URL?.trim() || 'https://framework.dexx.systems').replace(/\/+$/, '')}/docs`
					throw new Error(
						`[dex-router] Failed to load config at "${candidate}": ${causeMessage}. ${suggestedFix} Docs: ${docsBase}/configuration`,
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
