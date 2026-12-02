import { spawnGroup } from './index'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, rm, copyFile, readFile, writeFile, cp as fsCp, readdir } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import React from 'react'
import { prerender } from 'react-dom/static'
import { getPublicEnvDefines, injectHeadMeta, injectGoogleFonts, type DexFontsConfig } from '@dex/server'
import type { RenderStrategy } from '@dex/router'

const ENTRY_NAMING = 'client.[ext]'

async function computeShortHash(filePath: string): Promise<string | null> {
	if (!existsSync(filePath)) return null
	const content = await readFile(filePath)
	return createHash('sha256').update(content).digest('hex').slice(0, 8)
}

function applyCacheBustingToHtml(html: string, clientHash: string | null, cssHash: string | null): string {
	let out = html
	if (clientHash) {
		out = out.replace(
			/<script\b([^>]*?)\bsrc=["']\/assets\/client\.js(?:\?v=[^"']*)?["']([^>]*)>/gi,
			(_match, before: string, after: string) => {
				const attrs = `${before}${after}`
				const hasType = /\btype\s*=/i.test(attrs)
				const normalizedBefore = hasType ? before : `${before} type="module"`
				return `<script${normalizedBefore} src="/assets/client.js?v=${clientHash}"${after}>`
			}
		)
	}
	if (cssHash) {
		out = out.replace(
			/\bhref=["']\/assets\/styles\.css(?:\?v=[^"']*)?["']/gi,
			`href="/assets/styles.css?v=${cssHash}"`
		)
	}
	return out
}

async function collectHtmlFiles(dir: string, skipAssetsDir = true): Promise<string[]> {
	const files: string[] = []
	const entries = await readdir(dir, { withFileTypes: true })
	for (const entry of entries) {
		const fullPath = path.join(dir, entry.name)
		if (entry.isDirectory()) {
			if (skipAssetsDir && entry.name === 'assets') continue
			files.push(...(await collectHtmlFiles(fullPath, false)))
		} else if (entry.isFile() && entry.name.endsWith('.html')) {
			files.push(fullPath)
		}
	}
	return files
}

async function updateBuildHtmlCacheBusting(buildDir: string, clientHash: string | null, cssHash: string | null) {
	if (!clientHash && !cssHash) return
	const htmlFiles = await collectHtmlFiles(buildDir)
	for (const htmlFile of htmlFiles) {
		const raw = await readFile(htmlFile, 'utf8')
		const updated = applyCacheBustingToHtml(raw, clientHash, cssHash)
		if (updated !== raw) {
			await writeFile(htmlFile, updated, 'utf8')
		}
	}
}

export type DexTaskOptions = {
	rootDir: string
	defineArgs?: string[]
	noWatch?: boolean
}

export type ResolvedProjectPaths = {
	isLegacy: boolean
	clientEntry: string
	outRoutesTs: string
	outRoutesJson: string
	outLayoutsTs: string
	serverDevEntry: string
	serverProdEntry: string
}

const CONFIG_CANDIDATES = [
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
] as const

async function loadDevProjectConfig(rootDir: string): Promise<Record<string, any>> {
	for (const rel of CONFIG_CANDIDATES) {
		const candidate = path.join(rootDir, rel)
		if (!existsSync(candidate)) continue
		try {
			if (candidate.endsWith('.json')) {
				return JSON.parse(readFileSync(candidate, 'utf8')) ?? {}
			}
			const mod: any = await import(`${pathToFileURL(candidate).href}?t=${Date.now()}`)
			return mod?.default ?? mod?.dexConfig ?? mod?.config ?? mod ?? {}
		} catch (err) {
			const cause = err instanceof Error ? err.message : String(err)
			throw new Error(
				`Failed to load Dex configuration at ${candidate}: ${cause}\n` +
					`Fix: Check the syntax and exports of ${rel} (it should export a valid config object or valid JSON).\n` +
					`Docs: https://dex.dev/docs/configuration`,
				{ cause: err }
			)
		}
	}
	return {}
}

function resolveBuildOutDirRel(cfg: Record<string, any>): string {
	const raw = typeof cfg?.build?.outDir === 'string' ? cfg.build.outDir.trim() : ''
	const cleaned = raw.replace(/^\/+|\/+$/g, '')
	return cleaned || 'build'
}

async function runOnGeneratePlugins(rootDir: string, cfg: Record<string, any>): Promise<void> {
	const plugins = Array.isArray(cfg?.plugins) ? cfg.plugins : []
	for (const plugin of plugins) {
		if (typeof plugin?.onGenerate === 'function') {
			await plugin.onGenerate({ rootDir })
		}
	}
}

function resolveCoreServerEntry(rootDir: string, filename: 'server-dev.ts' | 'server-prod.ts'): string {
	const nodeModulesCandidate = path.join(rootDir, 'node_modules', '@dex', 'core', 'src', filename)
	if (existsSync(nodeModulesCandidate)) {
		return path.posix.join('node_modules', '@dex', 'core', 'src', filename)
	}
	const workspaceCandidate = path.join(rootDir, 'packages', 'core', 'src', filename)
	if (existsSync(workspaceCandidate)) {
		return path.posix.join('packages', 'core', 'src', filename)
	}
	const monorepoCandidate = path.resolve(import.meta.dir, '../../core/src', filename)
	if (existsSync(monorepoCandidate)) {
		return monorepoCandidate
	}
	return `@dex/core/${filename.replace(/\.ts$/, '')}`
}

/**
 * Resolve project entrypoints and generated artifact paths, preserving legacy `core/` compatibility.
 */
export function resolveProjectPaths(rootDir: string): ResolvedProjectPaths {
	const resolvedRoot = path.resolve(rootDir)
	const isLegacy = existsSync(path.join(resolvedRoot, 'core', 'bootstrap', 'web.tsx'))

	if (isLegacy) {
		return {
			isLegacy: true,
			clientEntry: 'core/bootstrap/web.tsx',
			outRoutesTs: 'core/router/.generated/routes.ts',
			outRoutesJson: 'core/router/.generated/manifest.json',
			outLayoutsTs: 'core/router/.generated/layouts.ts',
			serverDevEntry: 'core/runtime/app/index.ts',
			serverProdEntry: 'core/runtime/server/prod.ts',
		}
	}

	return {
		isLegacy: false,
		clientEntry: '.dex/generated/client-entry.tsx',
		outRoutesTs: '.dex/generated/routes.ts',
		outRoutesJson: '.dex/generated/manifest.json',
		outLayoutsTs: '.dex/generated/layouts.ts',
		serverDevEntry: resolveCoreServerEntry(resolvedRoot, 'server-dev.ts'),
		serverProdEntry: resolveCoreServerEntry(resolvedRoot, 'server-prod.ts'),
	}
}

function resolveCoreWebSpecifier(rootDir: string): string {
	try {
		Bun.resolveSync('@dex/core/web', rootDir)
		return '@dex/core/web'
	} catch {
		const monorepoWeb = path.resolve(import.meta.dir, '../../core/src/web.tsx')
		if (existsSync(monorepoWeb)) {
			return monorepoWeb.split(path.sep).join('/')
		}
		return '@dex/core/web'
	}
}

const API_ENTRY_CANDIDATES = [
	'routes/api/index.ts',
	'routes/api/index.js',
	'routes/api.ts',
	'routes/api.js',
] as const

function resolveCoreServerProdSpecifier(rootDir: string, fromDir: string): string {
	try {
		Bun.resolveSync('@dex/core/server-prod', rootDir)
		return '@dex/core/server-prod'
	} catch {
		const abs = path.resolve(rootDir, resolveCoreServerEntry(rootDir, 'server-prod.ts'))
		if (existsSync(abs)) {
			const rel = path.relative(fromDir, abs).split(path.sep).join('/')
			return rel.startsWith('.') ? rel : `./${rel}`
		}
		return '@dex/core/server-prod'
	}
}

async function ensureGeneratedProdServerEntry(rootDir: string): Promise<string> {
	const entryRel = '.dex/generated/prod-server-entry.ts'
	const entryAbs = path.join(rootDir, entryRel)
	const entryDir = path.dirname(entryAbs)
	await mkdir(entryDir, { recursive: true })

	const cfg = await loadDevProjectConfig(rootDir)
	const paths = resolveProjectPaths(rootDir)
	const serverProdSpecifier = resolveCoreServerProdSpecifier(rootDir, entryDir)

	const toRelImport = (relFromRoot: string): string => {
		const rel = path.relative(entryDir, path.join(rootDir, relFromRoot)).split(path.sep).join('/')
		return rel.startsWith('.') ? rel : `./${rel}`
	}

	let configRel: string | null = null
	for (const rel of CONFIG_CANDIDATES) {
		if (existsSync(path.join(rootDir, rel))) {
			configRel = toRelImport(rel)
			break
		}
	}

	let apiRel: string | null = null
	for (const rel of API_ENTRY_CANDIDATES) {
		if (existsSync(path.join(rootDir, rel))) {
			apiRel = toRelImport(rel)
			break
		}
	}

	const outRoutesTs = cfg?.outRoutesTs ?? cfg?.router?.outRoutesTs ?? paths.outRoutesTs
	const outLayoutsTs = cfg?.outLayoutsTs ?? cfg?.router?.outLayoutsTs ?? paths.outLayoutsTs
	const routesRel = existsSync(path.join(rootDir, outRoutesTs)) ? toRelImport(outRoutesTs) : null
	const layoutsRel = existsSync(path.join(rootDir, outLayoutsTs)) ? toRelImport(outLayoutsTs) : null

	let globalLayoutRel: string | null = null
	for (const rel of ['web/layouts/global.tsx', 'web/layouts/global.ts']) {
		if (existsSync(path.join(rootDir, rel))) {
			globalLayoutRel = toRelImport(rel)
			break
		}
	}

	const lines: string[] = [
		`/* eslint-disable */`,
		`// AUTO-GENERATED BY @dex/dev. DO NOT EDIT.`,
		`import { startProdServer } from ${JSON.stringify(serverProdSpecifier)}`,
	]

	if (configRel) {
		if (configRel.endsWith('.json')) {
			lines.push(`import config from ${JSON.stringify(configRel)}`)
		} else {
			lines.push(`import * as configMod from ${JSON.stringify(configRel)}`)
			lines.push(
				`const config = (configMod as any)?.default ?? (configMod as any)?.dexConfig ?? (configMod as any)?.config ?? configMod`
			)
		}
	} else {
		lines.push(`const config = undefined`)
	}

	if (apiRel) {
		lines.push(`import * as apiModule from ${JSON.stringify(apiRel)}`)
	} else {
		lines.push(`const apiModule = undefined`)
	}

	if (routesRel) {
		lines.push(`import { routes } from ${JSON.stringify(routesRel)}`)
	} else {
		lines.push(`const routes = undefined`)
	}

	if (layoutsRel) {
		lines.push(`import { layouts } from ${JSON.stringify(layoutsRel)}`)
	} else {
		lines.push(`const layouts = undefined`)
	}

	if (globalLayoutRel) {
		lines.push(`import * as globalLayoutMod from ${JSON.stringify(globalLayoutRel)}`)
		lines.push(`const GlobalLayout = (globalLayoutMod as any)?.default ?? globalLayoutMod`)
	} else {
		lines.push(`const GlobalLayout = undefined`)
	}

	lines.push(``)
	lines.push(`await startProdServer({ config, apiModule, routes, layouts, GlobalLayout })`)
	lines.push(``)

	await writeFile(entryAbs, lines.join('\n'), 'utf8')
	return entryRel
}

export async function ensureGeneratedClientEntry(
	rootDir: string,
	paths: { isLegacy: boolean; clientEntry: string } = resolveProjectPaths(rootDir)
): Promise<void> {
	if (paths.isLegacy) return

	const entryAbs = path.join(rootDir, paths.clientEntry)
	await mkdir(path.dirname(entryAbs), { recursive: true })

	const webImport = resolveCoreWebSpecifier(rootDir)
	const resolveOptionalWebImport = (relSegments: string[], identifier: string): string => {
		const tsxPath = path.join(rootDir, 'web', ...relSegments) + '.tsx'
		const tsPath = path.join(rootDir, 'web', ...relSegments) + '.ts'
		if (existsSync(tsxPath) || existsSync(tsPath)) {
			return `import ${identifier} from '../../web/${relSegments.join('/')}'`
		}
		return `const ${identifier} = undefined`
	}

	const globalImportLine = resolveOptionalWebImport(['layouts', 'global'], 'GlobalLayout')
	const loadingImportLine = resolveOptionalWebImport(['loading'], 'Loading')
	const errorImportLine = resolveOptionalWebImport(['error'], 'ErrorComponent')
	const notFoundImportLine = resolveOptionalWebImport(['not-found'], 'NotFound')

	const cfg = await loadDevProjectConfig(rootDir)
	const rawSubdomains = cfg?.subdomains ?? cfg?.server?.subdomains
	const subdomains = rawSubdomains && typeof rawSubdomains === 'object' ? rawSubdomains : undefined

	const mountOpts = subdomains
		? `{ routes, layouts, GlobalLayout, Loading, ErrorComponent, NotFound, subdomains: ${JSON.stringify(subdomains)} }`
		: `{ routes, layouts, GlobalLayout, Loading, ErrorComponent, NotFound }`

	const source = [
		`/* eslint-disable */`,
		`// AUTO-GENERATED BY @dex/dev. DO NOT EDIT.`,
		`import { mountApp } from ${JSON.stringify(webImport)}`,
		`import { routes } from './routes'`,
		`import { layouts } from './layouts'`,
		globalImportLine,
		loadingImportLine,
		errorImportLine,
		notFoundImportLine,
		``,
		`mountApp(${mountOpts})`,
		``,
	].join('\n')

	await writeFile(entryAbs, source, 'utf8')
}

function stripDevReloadScript(html: string): string {
	return html.replace(
		/[ \t]*<script\b[^>]*>[\s\S]*?\/__dev\/reload[\s\S]*?<\/script>[ \t]*\r?\n?/gi,
		''
	)
}

export async function dexPrepareBuild({ rootDir }: DexTaskOptions) {
	const cfg = await loadDevProjectConfig(rootDir)
	const buildDir = path.resolve(rootDir, resolveBuildOutDirRel(cfg))
	await rm(buildDir, { recursive: true, force: true })
	await mkdir(path.join(buildDir, 'assets'), { recursive: true })
	const rawHtml = await readFile(path.join(rootDir, 'web/public/index.html'), 'utf8')
	await writeFile(path.join(buildDir, 'index.html'), stripDevReloadScript(rawHtml), 'utf8')
}

export async function dexBuildClient({ rootDir, defineArgs = [] }: DexTaskOptions) {
	const paths = resolveProjectPaths(rootDir)
	const cfg = await loadDevProjectConfig(rootDir)
	const outDirRel = resolveBuildOutDirRel(cfg)
	const resolvedDefineArgs = defineArgs && defineArgs.length > 0 ? defineArgs : getPublicEnvDefines(rootDir)
	await ensureGeneratedClientEntry(rootDir, paths)

	const proc = Bun.spawn(
		[
			'bun',
			'build',
			paths.clientEntry,
			'--target', // TODO: Make these configurable?
			'browser',
			'--splitting',
			'--format',
			'esm',
			'--minify',
			'--outdir',
			path.posix.join(outDirRel, 'assets'),
			'--entry-naming',
			ENTRY_NAMING,
			'--chunk-naming',
			'chunks/[name]-[hash].[ext]',
			...resolvedDefineArgs,
		],
		{ 
			cwd: rootDir,
			stdout: 'inherit',
			stderr: 'inherit',
			stdin: 'inherit'
		}
	)

	const code = await proc.exited
	if (code !== 0) process.exit(code)
}

export async function dexBuild({ rootDir, defineArgs = [] }: DexTaskOptions) {
	const paths = resolveProjectPaths(rootDir)
	const cfg = await loadDevProjectConfig(rootDir)
	const outDirRel = resolveBuildOutDirRel(cfg)
	const buildDir = path.resolve(rootDir, outDirRel)
	const resolvedDefineArgs = defineArgs && defineArgs.length > 0 ? defineArgs : getPublicEnvDefines(rootDir)
	const hasPages = existsSync(path.join(rootDir, 'web', 'pages'))
	const hasWebHtml = existsSync(path.join(rootDir, 'web', 'public', 'index.html'))
	const hasStyles = existsSync(path.join(rootDir, 'web', 'styles', 'index.css'))

	// 1. Generate routes
	if (paths.isLegacy || hasPages) {
		const genProc = Bun.spawn(
			[
				'bunx',
				'--bun',
				'dex-router',
				'generate',
				'--pagesDir',
				'web/pages',
				'--layoutsDir',
				'web/layouts',
				'--outRoutesTs',
				paths.outRoutesTs,
				'--outRoutesJson',
				paths.outRoutesJson,
				'--outLayoutsTs',
				paths.outLayoutsTs,
			],
			{ 
				cwd: rootDir, 
				stdout: 'inherit', 
				stderr: 'inherit', 
				stdin: 'inherit' 
			}
		)
		if ((await genProc.exited) !== 0) process.exit(1)
	}
	await runOnGeneratePlugins(rootDir, cfg)

	if (paths.isLegacy || hasWebHtml) {
		// 2. Prepare build directory
		await dexPrepareBuild({ rootDir })

		// 3. Prerender static pages
		if (paths.isLegacy || hasPages) {
			await dexPrerender({ rootDir })
		}

		// 4. Build CSS
		if (paths.isLegacy || hasStyles) {
			const cssProc = Bun.spawn(
				['bun', 'tailwindcss', '-i', 'web/styles/index.css', '-o', path.posix.join(outDirRel, 'assets/styles.css'), '--minify'],
				{ 
					cwd: rootDir, 
					stdout: 'inherit', 
					stderr: 'inherit', 
					stdin: 'inherit' 
				}
			)
			if ((await cssProc.exited) !== 0) process.exit(1)
		}

		// 5. Build client bundle
		await dexBuildClient({ rootDir, defineArgs: resolvedDefineArgs })

		// 5b. Cache-bust asset references in <outDir>/index.html and prerendered HTML files
		const clientHash = await computeShortHash(path.join(buildDir, 'assets', 'client.js'))
		const cssHash = await computeShortHash(path.join(buildDir, 'assets', 'styles.css'))
		await updateBuildHtmlCacheBusting(buildDir, clientHash, cssHash)
	} else {
		await rm(buildDir, { recursive: true, force: true })
		await mkdir(buildDir, { recursive: true })
	}

	// 6. Build standalone server binary
	const serverEntry = paths.isLegacy ? paths.serverProdEntry : await ensureGeneratedProdServerEntry(rootDir)
	const srvProc = Bun.spawn(
		['bun', 'build', '--compile', serverEntry, '--outfile', path.posix.join(outDirRel, 'server')],
		{ 
			cwd: rootDir, 
			stdout: 'inherit', 
			stderr: 'inherit', 
			stdin: 'inherit' 
		}
	)
	if ((await srvProc.exited) !== 0) process.exit(1)
}

export async function dexDev({ rootDir, defineArgs, noWatch }: DexTaskOptions) {
	const paths = resolveProjectPaths(rootDir)
	const resolvedDefineArgs = defineArgs && defineArgs.length > 0 ? defineArgs : getPublicEnvDefines(rootDir)
	const disableWatch = Boolean(noWatch || process.argv.includes('--no-watch') || process.env.DEX_NO_WATCH === '1')
	const hasPages = existsSync(path.join(rootDir, 'web', 'pages'))
	const hasWebHtml = existsSync(path.join(rootDir, 'web', 'public', 'index.html'))
	const hasStyles = existsSync(path.join(rootDir, 'web', 'styles', 'index.css'))

	// Generate routes once before starting watchers (or single-shot build)
	if (paths.isLegacy || hasPages) {
		const proc = Bun.spawn(
			[
				'bunx',
				'--bun',
				'dex-router',
				'generate',
				'--pagesDir',
				'web/pages',
				'--layoutsDir',
				'web/layouts',
				'--outRoutesTs',
				paths.outRoutesTs,
				'--outRoutesJson',
				paths.outRoutesJson,
				'--outLayoutsTs',
				paths.outLayoutsTs,
			],
			{
				cwd: rootDir,
				stdout: 'inherit',
				stderr: 'inherit',
				stdin: 'inherit'
			}
		)
		const code = await proc.exited
		if (code !== 0) process.exit(code)
	}
	const devCfg = await loadDevProjectConfig(rootDir)
	await runOnGeneratePlugins(rootDir, devCfg)

	if (paths.isLegacy || hasWebHtml) {
		await ensureGeneratedClientEntry(rootDir, paths)
	}

	if (disableWatch) {
		if (paths.isLegacy || hasStyles) {
			const cssProc = Bun.spawn(
				['bun', 'tailwindcss', '-i', 'web/styles/index.css', '-o', 'web/public/assets/styles.css'],
				{
					cwd: rootDir,
					stdout: 'inherit',
					stderr: 'inherit',
					stdin: 'inherit',
				}
			)
			const cssCode = await cssProc.exited
			if (cssCode !== 0) process.exit(cssCode)
		}

		if (paths.isLegacy || hasWebHtml) {
			const clientProc = Bun.spawn(
				[
					'bun',
					'build',
					paths.clientEntry,
					'--target',
					'browser',
					'--splitting',
					'--format',
					'esm',
					'--outdir',
					'web/public/assets',
					'--entry-naming',
					'client.[ext]',
					...resolvedDefineArgs,
				],
				{
					cwd: rootDir,
					stdout: 'inherit',
					stderr: 'inherit',
					stdin: 'inherit',
				}
			)
			const clientCode = await clientProc.exited
			if (clientCode !== 0) process.exit(clientCode)
		}

		const srvProc = Bun.spawn(['bun', paths.serverDevEntry], {
			cwd: rootDir,
			stdout: 'inherit',
			stderr: 'inherit',
			stdin: 'inherit',
		})
		const forwardSignal = () => {
			try {
				srvProc.kill('SIGTERM')
			} catch {
				// ignore
			}
		}
		process.on('SIGINT', forwardSignal)
		process.on('SIGTERM', forwardSignal)
		const srvCode = await srvProc.exited
		process.off('SIGINT', forwardSignal)
		process.off('SIGTERM', forwardSignal)
		if (srvCode !== 0) process.exit(srvCode)
		return
	}

	const tasks: Array<{ name: string; cmd: string[] }> = []

	if (paths.isLegacy || hasPages) {
		tasks.push({
			name: 'routes:watch',
			cmd: [
				'bunx',
				'--bun',
				'dex-router',
				'watch',
				'--pagesDir',
				'web/pages',
				'--layoutsDir',
				'web/layouts',
				'--outRoutesTs',
				paths.outRoutesTs,
				'--outRoutesJson',
				paths.outRoutesJson,
				'--outLayoutsTs',
				paths.outLayoutsTs,
			],
		})
	}

	if (paths.isLegacy || hasStyles) {
		tasks.push({
			name: 'styles:watch',
			cmd: [
				'bun',
				'tailwindcss',
				'-i',
				'web/styles/index.css',
				'-o',
				'web/public/assets/styles.css',
				'--watch',
			],
		})
	}

	if (paths.isLegacy || hasWebHtml) {
		tasks.push({
			name: 'client:watch',
			cmd: [
				'bun',
				'build',
				paths.clientEntry,
				'--target',
				'browser',
				'--splitting',
				'--format',
				'esm',
				'--outdir',
				'web/public/assets',
				'--entry-naming',
				'client.[ext]',
				...resolvedDefineArgs,
				'--watch',
			],
		})
	}

	tasks.push({
		name: 'server:dev',
		cmd: ['bun', '--watch', paths.serverDevEntry],
	})

	spawnGroup(tasks)
}

// Prerender logic
type DexConfig = {
	renderStrategy?: RenderStrategy
	fonts?: DexFontsConfig
}

function resolveLayoutName(sel: unknown): string | undefined {
	if (!sel) return
	if (typeof sel === 'string') return sel
	if (typeof sel === 'function') {
		try {
			const v = sel() // @ts-ignore
			if (typeof v === 'string') return v
		} catch {
			return
		}
	}
}

function getDefaultExport(mod: any) {
	return mod?.default ?? mod
}

function isStaticRoute(segments: any[] | undefined) {
	if (!Array.isArray(segments)) return false
	return segments.every((s) => s && s.kind === 'static')
}

function injectIntoIndexHtml(indexHtml: string, rendered: string) {
	const emptyRoot = '<div id="root"></div>'
	const emptyIdx = indexHtml.indexOf(emptyRoot)
	if (emptyIdx !== -1) {
		return indexHtml.slice(0, emptyIdx) + `<div id="root">${rendered}</div>` + indexHtml.slice(emptyIdx + emptyRoot.length)
	}
	const open = '<div id="root">'
	const close = '</div>'
	const i = indexHtml.indexOf(open)
	if (i === -1) throw new Error('Could not find <div id="root"> in index.html')
	const j = indexHtml.indexOf(close, i + open.length)
	if (j === -1) throw new Error('Could not find closing </div> for #root in index.html')
	return indexHtml.slice(0, i + open.length) + rendered + indexHtml.slice(j)
}

export type DexPrerenderOptions = DexTaskOptions & {
    // allowing passing modules explicitly or falling back to path resolution
}

export async function dexPrerender({ rootDir }: DexPrerenderOptions) {
	const paths = resolveProjectPaths(rootDir)
	const rawCfg: Record<string, any> = await loadDevProjectConfig(rootDir)
	const cfg: DexConfig = {
		renderStrategy: (rawCfg?.renderStrategy ?? rawCfg?.build?.renderStrategy) as RenderStrategy | undefined,
		fonts: (rawCfg?.fonts ?? rawCfg?.server?.fonts) as DexFontsConfig | undefined,
	}
	const buildDir = path.resolve(rootDir, resolveBuildOutDirRel(rawCfg))
	const ssgDir = path.join(buildDir, '__ssg')
	const pprDir = path.join(buildDir, '__ppr')
	const VALID_STRATEGIES = new Set<string>(['spa', 'ssg', 'ssr', 'isr', 'ppr'])
	const appDefaultRaw: string = cfg.renderStrategy ?? 'spa'
	if (!VALID_STRATEGIES.has(appDefaultRaw)) {
		throw new Error(
			`Prerender error: unknown renderStrategy='${String(appDefaultRaw)}'; expected one of 'spa', 'ssg', 'ssr', 'isr', 'ppr'.\n` +
				`Fix: Set renderStrategy in your Dex config to one of the supported strategies.\n` +
				`Docs: https://dex.dev/docs/rendering`
		)
	}
	const appDefault = appDefaultRaw as RenderStrategy

	if (appDefault !== 'ssg' && appDefault !== 'ppr') {
		process.stdout.write(
			`ℹ prerender: renderStrategy=${appDefaultRaw}; prerendering routes whose final strategy resolves to ssg or ppr\n`
		)
	}

	const indexHtmlPath = path.join(buildDir, 'index.html')
	if (!existsSync(indexHtmlPath)) {
		throw new Error(
			`Prerender error: missing build HTML shell at ${indexHtmlPath}.\n` +
				`Fix: Run dexPrepareBuild (or ensure web/public/index.html exists) before prerendering.\n` +
				`Docs: https://dex.dev/docs/building`
		)
	}
	const indexHtml = await readFile(indexHtmlPath, 'utf8')

	const routesPath = path.join(rootDir, paths.outRoutesTs)
	if (!existsSync(routesPath)) {
		throw new Error(
			`Prerender error: missing generated routes at ${routesPath}.\n` +
				`Fix: Run route generation before prerendering.\n` +
				`Docs: https://dex.dev/docs/routing`
		)
	}
	const routesMod: any = await import(pathToFileURL(routesPath).href + `?t=${Date.now()}`)
	const routes: any[] = routesMod?.routes ?? []

	const layoutsPath = path.join(rootDir, paths.outLayoutsTs)
	let layouts: Record<string, () => Promise<any>> = {}
	if (existsSync(layoutsPath)) {
		const layoutsMod: any = await import(pathToFileURL(layoutsPath).href + `?t=${Date.now()}`)
		layouts = layoutsMod?.layouts ?? {}
	}

	let GlobalLayout: any
	for (const rel of ['web/layouts/global.tsx', 'web/layouts/global.ts']) {
		const glPath = path.join(rootDir, rel)
		if (existsSync(glPath)) {
			try {
				const glMod: any = await import(pathToFileURL(glPath).href + `?t=${Date.now()}`)
				GlobalLayout = getDefaultExport(glMod)
			} catch (err) {
				const cause = err instanceof Error ? err.message : String(err)
				throw new Error(
					`Prerender error: failed to import global layout at ${glPath}: ${cause}\n` +
						`Fix: Check ${rel} for syntax or import errors.\n` +
						`Docs: https://dex.dev/docs/routing`,
					{ cause: err }
				)
			}
			break
		}
	}

	let RouterContext: any
	let LoaderDataContext: any
	let createStaticRouterState: any
	const routerCandidates = [
		path.join(rootDir, 'packages/router/src/client/router.tsx'),
		path.join(rootDir, 'node_modules/@dex/router/src/client/router.tsx'),
		'@dex/router/client',
	]
	for (const candidate of routerCandidates) {
		try {
			const isFsPath = path.isAbsolute(candidate)
			if (isFsPath && !existsSync(candidate)) continue
			const modPath: string = isFsPath ? pathToFileURL(candidate).href + `?t=${Date.now()}` : candidate
			const routerMod: any = await import(modPath)
			if (routerMod?.RouterContext) {
				RouterContext = routerMod.RouterContext
				LoaderDataContext = routerMod.LoaderDataContext
				createStaticRouterState = routerMod.createStaticRouterState
				break
			}
		} catch {
			// try next candidate
		}
	}

	await mkdir(ssgDir, { recursive: true })

	let wrote = 0
	let skipped = 0

	for (const r of routes) {
		const routePath = typeof r?.path === 'string' ? r.path : null
		if (!routePath) {
			skipped++
			continue
		}

		if (!isStaticRoute(r?.segments)) {
			skipped++
			continue
		}

		let strategy: string = appDefault
		let pageMod: any
		const importer = r.importPage ?? r.component
		if (importer) {
			try {
				pageMod = await importer()
			} catch (err) {
				const cause = err instanceof Error ? err.message : String(err)
				throw new Error(
					`Prerender error: failed to import page for route '${routePath}' (${r?.file ?? 'unknown'}): ${cause}\n` +
						`Fix: Check the page module for syntax, missing dependencies, or top-level runtime errors.\n` +
						`Docs: https://dex.dev/docs/rendering`,
					{ cause: err }
				)
			}
		}

		const pageMeta = pageMod?.metadata || {}
		if (pageMeta.renderStrategy !== undefined) {
			strategy = pageMeta.renderStrategy
		}

		if (!VALID_STRATEGIES.has(strategy)) {
			throw new Error(
				`Prerender error: route '${routePath}' specifies unknown renderStrategy='${String(strategy)}'; expected one of 'spa', 'ssg', 'ssr', 'isr', 'ppr'.\n` +
					`Fix: Update metadata.renderStrategy in ${r?.file ?? routePath} to a supported strategy.\n` +
					`Docs: https://dex.dev/docs/rendering`
			)
		}

		if (strategy !== 'ssg' && strategy !== 'ppr') {
			skipped++
			continue
		}

		const PageComponent = getDefaultExport(pageMod)
		if (!PageComponent) {
			throw new Error(
				`Prerender error: route '${routePath}' (${r?.file ?? 'unknown'}) does not export a default React component.`
			)
		}

		let PageLayout: any = undefined
		const layoutName = resolveLayoutName(pageMod?.layout)
		if (layoutName && layouts[layoutName]) {
			const mod = await layouts[layoutName]()
			PageLayout = getDefaultExport(mod)
		}

		let content: any = React.createElement(PageComponent)
		if (PageLayout) {
			content = React.createElement(PageLayout, { children: content })
		}
		content = React.createElement(React.Suspense, { fallback: null }, content)
		if (GlobalLayout) {
			content = React.createElement(GlobalLayout, { children: content })
		}

		if (strategy === 'ppr' && typeof pageMod?.loader === 'function' && LoaderDataContext) {
			content = React.createElement(LoaderDataContext.Provider, { value: new Promise(() => {}) }, content)
		}

		if (RouterContext) {
			const staticState =
				typeof createStaticRouterState === 'function'
					? createStaticRouterState(routePath, {})
					: {
							pathname: routePath,
							search: '',
							hash: '',
							params: {},
							query: new URLSearchParams(),
							isNavigating: false,
							navigate: () => {},
							prefetch: async () => {},
						}
			content = React.createElement(RouterContext.Provider, { value: staticState }, content)
		}

		const finalizeHtml = (renderedBody: string): string => {
			let cleanHtml = injectIntoIndexHtml(indexHtml, renderedBody)
			const hasHeadMeta = Boolean(
				pageMeta.title ||
					pageMeta.description ||
					pageMeta.ogTitle ||
					pageMeta.ogDescription ||
					pageMeta.ogImage ||
					pageMeta.ogVideo ||
					pageMeta.ogType ||
					pageMeta.url ||
					pageMeta.twitterCard
			)
			if (hasHeadMeta) {
				cleanHtml = injectHeadMeta(cleanHtml, pageMeta)
			}
			if (cfg.fonts) {
				cleanHtml = injectGoogleFonts(cleanHtml, cfg.fonts)
			}
			return cleanHtml
		}

		if (strategy === 'ppr') {
			const controller = new AbortController()
			const abortTimer = setTimeout(() => controller.abort(), 25)
			let prelude: ReadableStream<Uint8Array>
			let postponed: unknown
			try {
				const result = await prerender(content, {
					signal: controller.signal,
					onError(err) {
						if (controller.signal.aborted) return
						console.error(`[dex-prerender] PPR error for route '${routePath}':`, err)
					},
				})
				prelude = result.prelude
				postponed = result.postponed
			} finally {
				clearTimeout(abortTimer)
			}

			const preludeBody = await new Response(prelude).text()
			const preludeHtml = finalizeHtml(preludeBody)
			const routeSegRel = routePath.replace(/^\/+|\/+$/g, '')
			const pprRouteDir = routeSegRel ? path.join(pprDir, routeSegRel) : pprDir
			await mkdir(pprRouteDir, { recursive: true })
			await writeFile(path.join(pprRouteDir, 'prelude.html'), preludeHtml, 'utf8')
			if (postponed !== null && postponed !== undefined) {
				await writeFile(path.join(pprRouteDir, 'postponed.json'), JSON.stringify(postponed), 'utf8')
			}
			wrote++
			continue
		}

		const { prelude } = await prerender(content, {
			onError(err) {
				console.error(`[dex-prerender] SSG error for route '${routePath}':`, err)
			},
		})
		const html = await new Response(prelude).text()
		const cleanHtml = finalizeHtml(html)

		const outPath = routePath === '/' ? 'index.html' : routePath.endsWith('/') ? routePath + 'index.html' : routePath + '/index.html'
		const fullOutPath = path.join(ssgDir, outPath)
		await mkdir(path.dirname(fullOutPath), { recursive: true })
		await writeFile(fullOutPath, cleanHtml, 'utf8')
		wrote++
	}

	console.log(`Pre-rendered ${wrote} pages (skipped ${skipped}).`)

	// Copy ssgDir contents to buildDir while keeping ssgDir intact for prod server lookup.
	if (existsSync(ssgDir)) {
		await fsCp(ssgDir + '/.', buildDir, { recursive: true, force: true })
	}
}
