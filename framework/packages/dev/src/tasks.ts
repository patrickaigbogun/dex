import { spawnGroup } from './index'
import {
	applyCacheBustingToHtml,
	CLOUDFLARE_ASSETSIGNORE_CONTENT,
	CONFIG_CANDIDATES,
	computeShortHash,
	ensureTailwindAvailable,
	formatBuildLogs,
	loadDevProjectConfig,
	resolveApiEntryRel,
	resolveSafeBuildDir,
	resolveSafeSubdir,
	updateBuildHtmlCacheBusting,
} from './internal'
import type { BunPlugin } from 'bun'
import { existsSync, readdirSync, realpathSync, statSync, watch as fsWatch, type FSWatcher } from 'node:fs'
import { copyFile, mkdir, readdir, rm, readFile, writeFile, cp as fsCp } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import React from 'react'
import { prerender } from 'react-dom/static'
import { generateIndexHtml, injectDevReloadScript, type GenerateIndexHtmlOptions } from '@dex/shared'
import {
	escapeJsonForScript,
	getPublicEnvDefines,
	injectGoogleFonts,
	injectHeadMeta,
	type DexFontsConfig,
} from '@dex/server'
import type { RenderStrategy } from '@dex/router'
import { LoaderDataContext, RouterContext, createStaticRouterState } from '@dex/router/client'
import { generateFsRoutes, generateLayouts, watchFsRoutes } from '@dex/router/generate'
import ts from 'typescript'

export type DexTaskOptions = {
	rootDir: string
	defineArgs?: string[]
	define?: Record<string, string>
	plugins?: BunPlugin[]
	noWatch?: boolean
	outdir?: string
	minify?: boolean
	splitting?: boolean
	sourcemap?: boolean | 'inline' | 'external' | 'linked' | 'none'
}

export type ResolvedProjectPaths = {
	pagesDir: string
	layoutsDir: string
	clientEntry: string
	outRoutesTs: string
	outRoutesJson: string
	outLayoutsTs: string
	serverDevEntry: string
	serverProdEntry: string
}

function resolveBuildSourcemap(
	raw: unknown
): 'none' | 'inline' | 'external' | 'linked' | undefined {
	if (raw === undefined) return undefined
	if (raw === true) return 'linked'
	if (raw === false) return 'none'
	if (raw === 'none' || raw === 'inline' || raw === 'external' || raw === 'linked') {
		return raw
	}
	throw new Error(
		`Invalid build.sourcemap "${String(raw)}": expected boolean or one of 'none', 'inline', 'external', 'linked'.`
	)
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
	const specifier = `@dex/core/${filename.replace(/\.ts$/, '')}`
	try {
		return Bun.resolveSync(specifier, rootDir)
	} catch {
		// fall back to direct filesystem probes or package-relative resolution
	}
	const nodeModulesCandidate = path.join(rootDir, 'node_modules', '@dex', 'core', 'src', filename)
	if (existsSync(nodeModulesCandidate)) {
		return nodeModulesCandidate
	}
	const workspaceCandidate = path.join(rootDir, 'packages', 'core', 'src', filename)
	if (existsSync(workspaceCandidate)) {
		return workspaceCandidate
	}
	const monorepoCandidate = path.resolve(import.meta.dir, '../../core/src', filename)
	if (existsSync(monorepoCandidate)) {
		return monorepoCandidate
	}
	try {
		return Bun.resolveSync(specifier, import.meta.dir)
	} catch (err) {
		throw new Error(
			`Failed to resolve ${specifier} from "${rootDir}". Ensure @dex/core is installed.`,
			{ cause: err }
		)
	}
}

/**
 * Resolve project entrypoints and generated artifact paths, honoring `config.router.*` overrides.
 */
export function resolveProjectPaths(rootDir: string, cfg?: Record<string, any>): ResolvedProjectPaths {
	const resolvedRoot = path.resolve(rootDir)
	const pagesDir = cfg?.router?.pagesDir ?? cfg?.pagesDir ?? 'web/pages'
	const layoutsDir = cfg?.router?.layoutsDir ?? cfg?.layoutsDir ?? 'web/layouts'

	return {
		pagesDir,
		layoutsDir,
		clientEntry: '.dex/generated/client-entry.tsx',
		outRoutesTs: cfg?.router?.outRoutesTs ?? cfg?.outRoutesTs ?? '.dex/generated/routes.ts',
		outRoutesJson: cfg?.router?.outRoutesJson ?? cfg?.outRoutesJson ?? '.dex/generated/manifest.json',
		outLayoutsTs: cfg?.router?.outLayoutsTs ?? cfg?.outLayoutsTs ?? '.dex/generated/layouts.ts',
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

function toRelativeImportSpecifier(fromDir: string, targetAbs: string, stripTsExt = false): string {
	let rel = path.relative(fromDir, targetAbs).split(path.sep).join('/')
	if (stripTsExt) {
		rel = rel.replace(/\.(tsx|ts|mts|cts)$/i, '')
	}
	return rel.startsWith('.') ? rel : `./${rel}`
}

export function resolveGlobalLayoutPath(rootDir: string, layoutsDirRel: string): string | null {
	const searchDirs = [layoutsDirRel]
	if (layoutsDirRel !== 'web/layouts') {
		searchDirs.push('web/layouts')
	}
	for (const dirRel of searchDirs) {
		for (const file of ['global.tsx', 'global.ts']) {
			const rel = path.posix.join(dirRel.split(path.sep).join('/'), file)
			if (existsSync(path.join(rootDir, rel))) {
				return rel
			}
		}
	}
	return null
}

async function ensureGeneratedProdServerEntry(
	rootDir: string,
	cfg?: Record<string, any>,
	paths?: ResolvedProjectPaths
): Promise<string> {
	const entryRel = '.dex/generated/prod-server-entry.ts'
	const entryAbs = path.join(rootDir, entryRel)
	const entryDir = path.dirname(entryAbs)
	await mkdir(entryDir, { recursive: true })

	const resolvedCfg = cfg ?? (await loadDevProjectConfig(rootDir))
	const resolvedPaths = paths ?? resolveProjectPaths(rootDir, resolvedCfg)
	const serverProdSpecifier = resolveCoreServerProdSpecifier(rootDir, entryDir)

	const toRelImport = (relFromRoot: string): string =>
		toRelativeImportSpecifier(entryDir, path.join(rootDir, relFromRoot))

	let configRel: string | null = null
	for (const rel of CONFIG_CANDIDATES) {
		if (existsSync(path.join(rootDir, rel))) {
			configRel = toRelImport(rel)
			break
		}
	}

	const apiEntryRel = resolveApiEntryRel(rootDir)
	const apiRel = apiEntryRel ? toRelImport(apiEntryRel) : null

	const routesRel = existsSync(path.join(rootDir, resolvedPaths.outRoutesTs))
		? toRelImport(resolvedPaths.outRoutesTs)
		: null
	const layoutsRel = existsSync(path.join(rootDir, resolvedPaths.outLayoutsTs))
		? toRelImport(resolvedPaths.outLayoutsTs)
		: null

	const globalLayoutPathRel = resolveGlobalLayoutPath(rootDir, resolvedPaths.layoutsDir)
	const globalLayoutRel = globalLayoutPathRel ? toRelImport(globalLayoutPathRel) : null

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
	paths: ResolvedProjectPaths = resolveProjectPaths(rootDir),
	cfg?: Record<string, any>
): Promise<void> {
	const entryAbs = path.join(rootDir, paths.clientEntry)
	const entryDir = path.dirname(entryAbs)
	await mkdir(entryDir, { recursive: true })

	const resolvedCfg = cfg ?? (await loadDevProjectConfig(rootDir))
	const webImport = resolveCoreWebSpecifier(rootDir)

	const resolveOptionalWebImport = (relSegments: string[], identifier: string): string => {
		const tsxPath = path.join(rootDir, 'web', ...relSegments) + '.tsx'
		const tsPath = path.join(rootDir, 'web', ...relSegments) + '.ts'
		if (existsSync(tsxPath) || existsSync(tsPath)) {
			const spec = toRelativeImportSpecifier(entryDir, path.join(rootDir, 'web', ...relSegments))
			return `import ${identifier} from ${JSON.stringify(spec)}`
		}
		return `const ${identifier} = undefined`
	}

	const globalLayoutPathRel = resolveGlobalLayoutPath(rootDir, paths.layoutsDir)
	const globalImportLine = globalLayoutPathRel
		? `import GlobalLayout from ${JSON.stringify(toRelativeImportSpecifier(entryDir, path.join(rootDir, globalLayoutPathRel), true))}`
		: `const GlobalLayout = undefined`
	const loadingImportLine = resolveOptionalWebImport(['loading'], 'Loading')
	const errorImportLine = resolveOptionalWebImport(['error'], 'ErrorComponent')
	const notFoundImportLine = resolveOptionalWebImport(['not-found'], 'NotFound')

	const outRoutesAbs = path.join(rootDir, paths.outRoutesTs)
	const routesImportLine = existsSync(outRoutesAbs)
		? `import { routes } from ${JSON.stringify(toRelativeImportSpecifier(entryDir, outRoutesAbs, true))}`
		: `const routes: any[] = []`

	const outLayoutsAbs = path.join(rootDir, paths.outLayoutsTs)
	const layoutsImportLine = existsSync(outLayoutsAbs)
		? `import { layouts } from ${JSON.stringify(toRelativeImportSpecifier(entryDir, outLayoutsAbs, true))}`
		: `const layouts: Record<string, any> = {}`

	const rawSubdomains = resolvedCfg?.server?.subdomains ?? resolvedCfg?.subdomains
	const subdomains = rawSubdomains && typeof rawSubdomains === 'object' ? rawSubdomains : undefined

	const mountOpts = subdomains
		? `{ routes, layouts, GlobalLayout, Loading, ErrorComponent, NotFound, subdomains: ${JSON.stringify(subdomains)} }`
		: `{ routes, layouts, GlobalLayout, Loading, ErrorComponent, NotFound }`

	const source = [
		`/* eslint-disable */`,
		`// AUTO-GENERATED BY @dex/dev. DO NOT EDIT.`,
		`import { mountApp } from ${JSON.stringify(webImport)}`,
		routesImportLine,
		layoutsImportLine,
		globalImportLine,
		loadingImportLine,
		errorImportLine,
		notFoundImportLine,
		``,
		`mountApp(${mountOpts})`,
		``,
	].join('\n')

	if (existsSync(entryAbs)) {
		try {
			const existing = await readFile(entryAbs, 'utf8')
			if (existing === source) return
		} catch {
			// fall through and rewrite
		}
	}

	await writeFile(entryAbs, source, 'utf8')
}

export { generateIndexHtml, type GenerateIndexHtmlOptions }

function stripDevReloadScript(html: string): string {
	return html.replace(
		/[ \t]*<script\b[^>]*>(?:(?!<\/script>)[\s\S])*?\/__dev\/reload(?:(?!<\/script>)[\s\S])*?<\/script>[ \t]*\r?\n?/gi,
		''
	)
}

function parseDefineArgs(defineArgs: string[]): Record<string, string> {
	const define: Record<string, string> = {}
	for (let i = 0; i < defineArgs.length; i++) {
		const arg = defineArgs[i]
		let expr: string | undefined
		if (arg === '--define' || arg === '-d') {
			expr = defineArgs[++i]
		} else if (arg?.startsWith('--define=')) {
			expr = arg.slice('--define='.length)
		}
		if (!expr) continue
		const eqIdx = expr.indexOf('=')
		if (eqIdx === -1) continue
		const key = expr.slice(0, eqIdx).trim()
		const val = expr.slice(eqIdx + 1)
		if (key) {
			define[key] = val
		}
	}
	return define
}

type TextEdit = {
	start: number
	end: number
	replacement: string
}

function getScriptKind(filePath: string): ts.ScriptKind {
	const ext = path.extname(filePath).toLowerCase()
	if (ext === '.tsx') return ts.ScriptKind.TSX
	if (ext === '.jsx') return ts.ScriptKind.JSX
	if (ext === '.ts' || ext === '.mts' || ext === '.cts') return ts.ScriptKind.TS
	if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return ts.ScriptKind.JS
	return ts.ScriptKind.TSX
}

function getBunLoaderForExt(filePath: string): 'tsx' | 'ts' | 'jsx' | 'js' {
	const ext = path.extname(filePath).slice(1).toLowerCase()
	if (ext === 'tsx') return 'tsx'
	if (ext === 'jsx') return 'jsx'
	if (ext === 'ts' || ext === 'mts' || ext === 'cts') return 'ts'
	if (ext === 'js' || ext === 'mjs' || ext === 'cjs') return 'js'
	return 'tsx'
}

function hasNamedExportModifier(node: ts.Node): boolean {
	if (!ts.canHaveModifiers(node)) return false
	const modifiers = ts.getModifiers(node)
	if (!modifiers) return false
	let hasExport = false
	let hasDefault = false
	for (const mod of modifiers) {
		if (mod.kind === ts.SyntaxKind.ExportKeyword) hasExport = true
		else if (mod.kind === ts.SyntaxKind.DefaultKeyword) hasDefault = true
	}
	return hasExport && !hasDefault
}

function blankPreservingNewlines(source: string, start: number, end: number): string {
	return source.slice(start, end).replace(/[^\r\n]/g, '')
}

function collectBindingNames(name: ts.BindingName, out: string[] = []): string[] {
	if (ts.isIdentifier(name)) {
		out.push(name.text)
		return out
	}
	for (const elem of name.elements) {
		if (ts.isBindingElement(elem)) {
			collectBindingNames(elem.name, out)
		}
	}
	return out
}

function bindingContainsLoader(name: ts.BindingName): boolean {
	return collectBindingNames(name).includes('loader')
}

function bindingContainsOnlyLoader(name: ts.BindingName): boolean {
	const names = collectBindingNames(name)
	return names.length > 0 && names.every((n) => n === 'loader')
}

function renderStrippedBindingPattern(
	pattern: ts.ObjectBindingPattern | ts.ArrayBindingPattern,
	source: string,
	sf: ts.SourceFile
): string {
	const origNewlines = source.slice(pattern.getStart(sf), pattern.getEnd()).replace(/[^\n]/g, '')
	if (ts.isObjectBindingPattern(pattern)) {
		const kept: string[] = []
		for (const elem of pattern.elements) {
			if (!bindingContainsLoader(elem.name)) {
				kept.push(source.slice(elem.getStart(sf), elem.getEnd()))
				continue
			}
			if (bindingContainsOnlyLoader(elem.name)) {
				continue
			}
			// Mixed nested binding pattern (e.g. `{ nested: { a, loader } }`)
			const nestedPattern = elem.name as ts.ObjectBindingPattern | ts.ArrayBindingPattern
			const nestedStart = nestedPattern.getStart(sf)
			const nestedEnd = nestedPattern.getEnd()
			const elemStart = elem.getStart(sf)
			const elemEnd = elem.getEnd()
			const replacedNested = renderStrippedBindingPattern(nestedPattern, source, sf)
			kept.push(
				source.slice(elemStart, nestedStart) + replacedNested + source.slice(nestedEnd, elemEnd)
			)
		}
		return `{ ${kept.join(', ')}${origNewlines} }`
	}

	const parts: string[] = []
	for (const elem of pattern.elements) {
		if (ts.isOmittedExpression(elem)) {
			parts.push('')
			continue
		}
		if (!bindingContainsLoader(elem.name)) {
			parts.push(source.slice(elem.getStart(sf), elem.getEnd()))
			continue
		}
		if (bindingContainsOnlyLoader(elem.name)) {
			parts.push('')
			continue
		}
		const nestedPattern = elem.name as ts.ObjectBindingPattern | ts.ArrayBindingPattern
		const nestedStart = nestedPattern.getStart(sf)
		const nestedEnd = nestedPattern.getEnd()
		const elemStart = elem.getStart(sf)
		const elemEnd = elem.getEnd()
		const replacedNested = renderStrippedBindingPattern(nestedPattern, source, sf)
		parts.push(
			source.slice(elemStart, nestedStart) + replacedNested + source.slice(nestedEnd, elemEnd)
		)
	}
	return `[${parts.join(', ')}${origNewlines}]`
}

function isPropertyNameLoader(name: ts.PropertyName): boolean {
	if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) {
		return name.text === 'loader'
	}
	if (ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression)) {
		return name.expression.text === 'loader'
	}
	return false
}

function isCommonJsExportsRoot(node: ts.Expression): boolean {
	const unwrapped = ts.isParenthesizedExpression(node) ? node.expression : node
	if (ts.isIdentifier(unwrapped) && unwrapped.text === 'exports') {
		return true
	}
	if (
		ts.isPropertyAccessExpression(unwrapped) &&
		ts.isIdentifier(unwrapped.expression) &&
		unwrapped.expression.text === 'module' &&
		unwrapped.name.text === 'exports'
	) {
		return true
	}
	if (
		ts.isElementAccessExpression(unwrapped) &&
		ts.isIdentifier(unwrapped.expression) &&
		unwrapped.expression.text === 'module' &&
		ts.isStringLiteralLike(unwrapped.argumentExpression) &&
		unwrapped.argumentExpression.text === 'exports'
	) {
		return true
	}
	return false
}

function isCommonJsLoaderTarget(node: ts.Expression): boolean {
	const unwrapped = ts.isParenthesizedExpression(node) ? node.expression : node
	if (
		ts.isPropertyAccessExpression(unwrapped) &&
		unwrapped.name.text === 'loader' &&
		isCommonJsExportsRoot(unwrapped.expression)
	) {
		return true
	}
	if (
		ts.isElementAccessExpression(unwrapped) &&
		ts.isStringLiteralLike(unwrapped.argumentExpression) &&
		unwrapped.argumentExpression.text === 'loader' &&
		isCommonJsExportsRoot(unwrapped.expression)
	) {
		return true
	}
	return false
}

function isDefinePropertyLoaderCall(node: ts.CallExpression): boolean {
	if (!ts.isPropertyAccessExpression(node.expression)) return false
	if (
		!ts.isIdentifier(node.expression.expression) ||
		node.expression.expression.text !== 'Object' ||
		node.expression.name.text !== 'defineProperty'
	) {
		return false
	}
	const [targetArg, propArg] = node.arguments
	if (!targetArg || !propArg) return false
	return (
		isCommonJsExportsRoot(targetArg) &&
		ts.isStringLiteralLike(propArg) &&
		propArg.text === 'loader'
	)
}

export function stripLoaderExports(source: string, filePath = 'page.tsx'): string {
	const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, getScriptKind(filePath))
	const edits: TextEdit[] = []

	const addBlank = (start: number, end: number) => {
		if (end > start) {
			edits.push({ start, end, replacement: blankPreservingNewlines(source, start, end) })
		}
	}

	for (const stmt of sf.statements) {
		if (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) {
			if (hasNamedExportModifier(stmt) && stmt.name?.text === 'loader') {
				addBlank(stmt.getStart(sf), stmt.getEnd())
			}
			continue
		}

		if (ts.isVariableStatement(stmt)) {
			if (!hasNamedExportModifier(stmt)) continue
			const decls = stmt.declarationList.declarations
			if (decls.length === 0) continue

			const removeWholeDecl = decls.map((d) => bindingContainsOnlyLoader(d.name))
			if (removeWholeDecl.every(Boolean)) {
				addBlank(stmt.getStart(sf), stmt.getEnd())
				continue
			}

			// Handle mixed declarators where some declarators export only `loader`,
			// and/or mixed binding patterns like `export const { a, loader } = ...`.
			if (removeWholeDecl.some(Boolean)) {
				const firstKeptIdx = removeWholeDecl.indexOf(false)
				if (firstKeptIdx > 0) {
					addBlank(decls[0]!.getStart(sf), decls[firstKeptIdx]!.getStart(sf))
				}

				let i = firstKeptIdx + 1
				let lastKeptIdx = firstKeptIdx
				while (i < decls.length) {
					if (!removeWholeDecl[i]) {
						lastKeptIdx = i
						i++
						continue
					}
					let runEnd = i
					while (runEnd + 1 < decls.length && removeWholeDecl[runEnd + 1]) {
						runEnd++
					}
					addBlank(decls[lastKeptIdx]!.getEnd(), decls[runEnd]!.getEnd())
					i = runEnd + 1
				}
			}

			for (let idx = 0; idx < decls.length; idx++) {
				if (removeWholeDecl[idx]) continue
				const decl = decls[idx]!
				if (
					(ts.isObjectBindingPattern(decl.name) || ts.isArrayBindingPattern(decl.name)) &&
					bindingContainsLoader(decl.name)
				) {
					edits.push({
						start: decl.name.getStart(sf),
						end: decl.name.getEnd(),
						replacement: renderStrippedBindingPattern(decl.name, source, sf),
					})
				}
			}
			continue
		}

		if (ts.isExportDeclaration(stmt) && stmt.exportClause) {
			if (stmt.isTypeOnly) continue

			if (ts.isNamespaceExport(stmt.exportClause)) {
				if (stmt.exportClause.name.text === 'loader') {
					addBlank(stmt.getStart(sf), stmt.getEnd())
				}
				continue
			}

			if (!ts.isNamedExports(stmt.exportClause)) continue
			const elements = stmt.exportClause.elements
			if (elements.length === 0) continue

			const isRemoved = elements.map(
				(spec) =>
					!spec.isTypeOnly &&
					(ts.isIdentifier(spec.name) || ts.isStringLiteral(spec.name)) &&
					spec.name.text === 'loader'
			)
			if (!isRemoved.some(Boolean)) continue

			if (isRemoved.every(Boolean)) {
				addBlank(stmt.getStart(sf), stmt.getEnd())
				continue
			}

			const kept = elements
				.filter((_, idx) => !isRemoved[idx])
				.map((spec) => source.slice(spec.getStart(sf), spec.getEnd()))
			const clauseStart = stmt.exportClause.getStart(sf)
			const clauseEnd = stmt.exportClause.getEnd()
			const origNewlines = source.slice(clauseStart, clauseEnd).replace(/[^\n]/g, '')
			edits.push({
				start: clauseStart,
				end: clauseEnd,
				replacement: `{ ${kept.join(', ')}${origNewlines} }`,
			})
		}
	}

	// Strip CommonJS `exports.loader = ...`, `module.exports.loader = ...`,
	// `module.exports = { ..., loader: ... }`, and `Object.defineProperty(exports, 'loader', ...)`.
	const stripCjsNode = (node: ts.Expression): void => {
		if (ts.isExpressionStatement(node.parent)) {
			const stmt = node.parent
			const stmtParent = stmt.parent
			const start = stmt.getStart(sf)
			const end = stmt.getEnd()
			if (
				stmtParent &&
				(ts.isSourceFile(stmtParent) || ts.isBlock(stmtParent) || ts.isModuleBlock(stmtParent))
			) {
				addBlank(start, end)
			} else {
				edits.push({
					start,
					end,
					replacement: `;${blankPreservingNewlines(source, start, end)}`,
				})
			}
		} else {
			edits.push({
				start: node.getStart(sf),
				end: node.getEnd(),
				replacement: 'undefined',
			})
		}
	}

	const isLoaderObjectProp = (p: ts.ObjectLiteralElementLike): boolean => {
		if (
			ts.isPropertyAssignment(p) ||
			ts.isShorthandPropertyAssignment(p) ||
			ts.isMethodDeclaration(p) ||
			ts.isGetAccessorDeclaration(p)
		) {
			return isPropertyNameLoader(p.name)
		}
		return false
	}

	const visitCjs = (node: ts.Node): void => {
		if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
			if (isCommonJsLoaderTarget(node.left)) {
				stripCjsNode(node)
				return
			}

			if (isCommonJsExportsRoot(node.left) && ts.isObjectLiteralExpression(node.right)) {
				const props = node.right.properties
				const hasLoaderProp = props.some(isLoaderObjectProp)
				if (hasLoaderProp) {
					const kept = props
						.filter((p) => !isLoaderObjectProp(p))
						.map((p) => source.slice(p.getStart(sf), p.getEnd()))
					const objStart = node.right.getStart(sf)
					const objEnd = node.right.getEnd()
					const origNewlines = source.slice(objStart, objEnd).replace(/[^\n]/g, '')
					edits.push({
						start: objStart,
						end: objEnd,
						replacement: `{ ${kept.join(', ')}${origNewlines} }`,
					})
					return
				}
			}
		}

		if (ts.isCallExpression(node) && isDefinePropertyLoaderCall(node)) {
			stripCjsNode(node)
			return
		}

		ts.forEachChild(node, visitCjs)
	}

	visitCjs(sf)

	if (edits.length === 0) return source

	edits.sort((a, b) => a.start - b.start)
	let out = ''
	let cursor = 0
	for (const edit of edits) {
		if (edit.start < cursor) continue
		out += source.slice(cursor, edit.start)
		out += edit.replacement
		cursor = edit.end
	}
	out += source.slice(cursor)
	return out
}

/**
 * Bun bundler plugin that strips server-only `loader` exports from page modules
 * so `Bun.build()` drops unused server-only imports and secrets from client bundles.
 */
export function createStripLoaderPlugin(pagesDirAbs: string): BunPlugin {
	const resolvedPagesDir = path.resolve(pagesDirAbs)
	let cachedRealPagesDir: string | null = null
	const getRealPagesDir = (): string => {
		if (cachedRealPagesDir) return cachedRealPagesDir
		try {
			cachedRealPagesDir = realpathSync(resolvedPagesDir)
			return cachedRealPagesDir
		} catch {
			return resolvedPagesDir
		}
	}

	const isInside = (baseDir: string, candidate: string): boolean => {
		const rel = path.relative(baseDir, candidate)
		return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
	}

	const isInsidePagesDir = (targetPath: string): boolean => {
		const resolvedTarget = path.resolve(targetPath)
		let realTarget = resolvedTarget
		try {
			realTarget = realpathSync(resolvedTarget)
		} catch {
			// keep resolvedTarget if realpathSync fails
		}
		return isInside(resolvedPagesDir, resolvedTarget) || isInside(getRealPagesDir(), realTarget)
	}

	return {
		name: 'dex-strip-loader',
		setup(build) {
			build.onLoad({ filter: /\.(tsx|ts|mts|cts|jsx|js|mjs|cjs)$/ }, async (args) => {
				if (!isInsidePagesDir(args.path)) return undefined
				const source = await Bun.file(args.path).text()
				const stripped = stripLoaderExports(source, args.path)
				if (stripped === source) return undefined

				return { contents: stripped, loader: getBunLoaderForExt(args.path) }
			})
		},
	}
}

async function generateProjectRoutes(rootDir: string, paths: ResolvedProjectPaths): Promise<void> {
	await generateFsRoutes({
		pagesDir: path.join(rootDir, paths.pagesDir),
		outTs: path.join(rootDir, paths.outRoutesTs),
		outJson: path.join(rootDir, paths.outRoutesJson),
	})
	await generateLayouts({
		layoutsDir: path.join(rootDir, paths.layoutsDir),
		outTs: path.join(rootDir, paths.outLayoutsTs),
	})
}

const PUBLIC_RESERVED_ROOT_ENTRIES = new Set([
	'index.html',
	'__dex-shell.html',
	'assets',
	'__ssg',
	'__ppr',
	'server',
	'server.exe',
])

async function copyPublicStaticFiles(publicDir: string, buildDir: string): Promise<void> {
	if (!existsSync(publicDir)) return

	let realPublicDir: string
	try {
		realPublicDir = realpathSync(publicDir)
	} catch {
		return
	}

	const visitedRealDirs = new Set<string>([realPublicDir])

	const walkAndCopy = async (srcDir: string, destDir: string, isRoot: boolean): Promise<void> => {
		const entries = await readdir(srcDir, { withFileTypes: true })
		for (const entry of entries) {
			if (entry.name.startsWith('.')) continue
			if (isRoot && PUBLIC_RESERVED_ROOT_ENTRIES.has(entry.name.toLowerCase())) continue

			const srcPath = path.join(srcDir, entry.name)
			const destPath = path.join(destDir, entry.name)

			if (entry.isSymbolicLink()) {
				let realTarget: string
				try {
					realTarget = realpathSync(srcPath)
				} catch {
					continue
				}
				if (realTarget !== realPublicDir && !realTarget.startsWith(realPublicDir + path.sep)) {
					continue
				}
				let targetStat
				try {
					targetStat = statSync(realTarget)
				} catch {
					continue
				}
				if (targetStat.isDirectory()) {
					if (visitedRealDirs.has(realTarget)) continue
					visitedRealDirs.add(realTarget)
					await walkAndCopy(realTarget, destPath, false)
				} else if (targetStat.isFile()) {
					await mkdir(path.dirname(destPath), { recursive: true })
					await copyFile(realTarget, destPath)
				}
				continue
			}

			if (entry.isDirectory()) {
				let realSub: string
				try {
					realSub = realpathSync(srcPath)
				} catch {
					continue
				}
				if (realSub !== realPublicDir && !realSub.startsWith(realPublicDir + path.sep)) {
					continue
				}
				if (visitedRealDirs.has(realSub)) continue
				visitedRealDirs.add(realSub)
				await walkAndCopy(srcPath, destPath, false)
			} else if (entry.isFile()) {
				await mkdir(path.dirname(destPath), { recursive: true })
				await copyFile(srcPath, destPath)
			}
		}
	}

	await walkAndCopy(publicDir, buildDir, true)
}

export async function dexPrepareBuild({ rootDir }: DexTaskOptions) {
	const cfg = await loadDevProjectConfig(rootDir)
	const { buildDir } = resolveSafeBuildDir(rootDir, cfg)
	await rm(buildDir, { recursive: true, force: true })
	await mkdir(path.join(buildDir, 'assets'), { recursive: true })

	await copyPublicStaticFiles(path.join(rootDir, 'web', 'public'), buildDir)

	const customHtmlPath = path.join(rootDir, 'web', 'public', 'index.html')
	if (existsSync(customHtmlPath)) {
		const rawHtml = await readFile(customHtmlPath, 'utf8')
		await writeFile(path.join(buildDir, 'index.html'), stripDevReloadScript(rawHtml), 'utf8')
	} else {
		const hasStyles = existsSync(path.join(rootDir, 'web', 'styles', 'index.css'))
		await writeFile(path.join(buildDir, 'index.html'), generateIndexHtml({ dev: false, hasStyles }), 'utf8')
	}
}

export async function dexBuildClient({
	rootDir,
	defineArgs = [],
	define,
	plugins,
	outdir,
	minify,
	splitting,
	sourcemap,
}: DexTaskOptions) {
	const cfg = await loadDevProjectConfig(rootDir)
	const paths = resolveProjectPaths(rootDir, cfg)
	const { buildDir } = resolveSafeBuildDir(rootDir, cfg)
	const resolvedDefineArgs = defineArgs && defineArgs.length > 0 ? defineArgs : getPublicEnvDefines(rootDir)
	const mergedDefine: Record<string, string> = {
		...parseDefineArgs(resolvedDefineArgs),
		...(define ?? {}),
	}
	const pagesDirAbs = path.resolve(rootDir, paths.pagesDir)
	const cfgPlugins = Array.isArray(cfg?.build?.plugins) ? (cfg.build.plugins as BunPlugin[]) : []
	const extraPlugins = Array.isArray(plugins) ? plugins : []
	const allPlugins: BunPlugin[] = [createStripLoaderPlugin(pagesDirAbs), ...cfgPlugins, ...extraPlugins]
	const resolvedOutdir =
		outdir !== undefined
			? resolveSafeSubdir(rootDir, outdir, 'outdir')
			: path.join(buildDir, 'assets')

	const resolvedMinify =
		minify !== undefined ? minify : typeof cfg?.build?.minify === 'boolean' ? cfg.build.minify : true
	const resolvedSplitting =
		splitting !== undefined
			? splitting
			: typeof cfg?.build?.splitting === 'boolean'
				? cfg.build.splitting
				: true
	const resolvedSourcemap = resolveBuildSourcemap(
		sourcemap !== undefined ? sourcemap : cfg?.build?.sourcemap
	)

	await ensureGeneratedClientEntry(rootDir, paths, cfg)

	let buildResult: Bun.BuildOutput
	try {
		buildResult = await Bun.build({
			entrypoints: [path.resolve(rootDir, paths.clientEntry)],
			outdir: resolvedOutdir,
			target: 'browser',
			format: 'esm',
			splitting: resolvedSplitting,
			minify: resolvedMinify,
			...(resolvedSourcemap !== undefined ? { sourcemap: resolvedSourcemap } : {}),
			naming: {
				entry: 'client.js',
				chunk: 'chunks/[name]-[hash].[ext]',
				asset: 'media/[name]-[hash].[ext]',
			},
			define: mergedDefine,
			plugins: allPlugins,
		})
	} catch (err: any) {
		const logs = Array.isArray(err?.errors) ? err.errors : []
		const details = formatBuildLogs(logs)
		const fallback = err instanceof Error ? err.message : String(err)
		throw new Error(`Client build failed:\n${details || fallback}`, { cause: err })
	}

	if (!buildResult.success) {
		const details = formatBuildLogs(buildResult.logs)
		throw new Error(`Client build failed:\n${details || 'Unknown Bun.build() error'}`)
	}
}

/**
 * Compile the standalone production server binary in-process using `Bun.build({ compile })`.
 */
export async function dexBuildServer({ rootDir, minify, sourcemap }: DexTaskOptions): Promise<void> {
	const cfg = await loadDevProjectConfig(rootDir)
	const paths = resolveProjectPaths(rootDir, cfg)
	const { buildDir } = resolveSafeBuildDir(rootDir, cfg)
	const outBin = path.join(buildDir, 'server')
	await mkdir(path.dirname(outBin), { recursive: true })

	const serverEntryRel = await ensureGeneratedProdServerEntry(rootDir, cfg, paths)
	const serverEntry = path.resolve(rootDir, serverEntryRel)

	const resolvedMinify =
		minify !== undefined ? minify : typeof cfg?.build?.minify === 'boolean' ? cfg.build.minify : true
	const resolvedSourcemap = resolveBuildSourcemap(
		sourcemap !== undefined ? sourcemap : cfg?.build?.sourcemap
	)

	let buildResult: Bun.BuildOutput
	try {
		buildResult = await Bun.build({
			entrypoints: [serverEntry],
			compile: { outfile: outBin },
			minify: resolvedMinify,
			...(resolvedSourcemap !== undefined ? { sourcemap: resolvedSourcemap } : {}),
		})
	} catch (err: any) {
		const logs = Array.isArray(err?.errors) ? err.errors : []
		const details = formatBuildLogs(logs)
		const fallback = err instanceof Error ? err.message : String(err)
		throw new Error(`Server build failed:\n${details || fallback}`, { cause: err })
	}

	if (!buildResult.success) {
		const details = formatBuildLogs(buildResult.logs)
		throw new Error(`Server build failed:\n${details || 'Unknown Bun.build() error'}`)
	}
}

async function runTailwindBuild(
	rootDir: string,
	outFilePosix: string,
	opts: { minify?: boolean; watch?: boolean } = {}
): Promise<void> {
	ensureTailwindAvailable(rootDir)
	const args = ['bun', 'tailwindcss', '-i', 'web/styles/index.css', '-o', outFilePosix]
	if (opts.minify) args.push('--minify')
	if (opts.watch) args.push('--watch')

	const cssProc = Bun.spawn(args, {
		cwd: rootDir,
		stdout: 'inherit',
		stderr: 'inherit',
		stdin: 'inherit',
	})
	const cssCode = await cssProc.exited
	if (cssCode !== 0) {
		throw new Error(
			`Tailwind CSS compilation failed with exit code ${cssCode} while compiling "web/styles/index.css" to "${outFilePosix}".`
		)
	}
}

export async function dexBuild({
	rootDir,
	defineArgs = [],
	minify,
	splitting,
	sourcemap,
}: DexTaskOptions) {
	const cfg = await loadDevProjectConfig(rootDir)
	const paths = resolveProjectPaths(rootDir, cfg)
	const { outDirRel, buildDir } = resolveSafeBuildDir(rootDir, cfg)
	const resolvedDefineArgs = defineArgs && defineArgs.length > 0 ? defineArgs : getPublicEnvDefines(rootDir)
	const hasPages = existsSync(path.join(rootDir, paths.pagesDir))
	const hasWebHtml = existsSync(path.join(rootDir, 'web', 'public', 'index.html'))
	const hasStyles = existsSync(path.join(rootDir, 'web', 'styles', 'index.css'))

	// 1. Generate routes
	if (hasPages) {
		await generateProjectRoutes(rootDir, paths)
	}
	await runOnGeneratePlugins(rootDir, cfg)

	if (hasPages || hasWebHtml) {
		// 2. Prepare build directory
		await dexPrepareBuild({ rootDir })

		// Capture clean shell HTML before dexPrerender overwrites <outDir>/index.html with SSG output
		const preparedIndexHtmlPath = path.join(buildDir, 'index.html')
		const cleanShellHtml = existsSync(preparedIndexHtmlPath)
			? await readFile(preparedIndexHtmlPath, 'utf8')
			: null

		// 3. Prerender static pages
		if (hasPages) {
			await dexPrerender({ rootDir })
		}

		// 4. Build CSS
		if (hasStyles) {
			await runTailwindBuild(rootDir, path.posix.join(outDirRel, 'assets/styles.css'), {
				minify: minify !== undefined ? minify : typeof cfg?.build?.minify === 'boolean' ? cfg.build.minify : true,
			})
		}

		// 5. Build client bundle
		await dexBuildClient({
			rootDir,
			defineArgs: resolvedDefineArgs,
			minify,
			splitting,
			sourcemap,
		})

		// 5b. Cache-bust asset references in <outDir>/index.html and prerendered HTML files (including __ssg/ and __ppr/)
		const clientHash = await computeShortHash(path.join(buildDir, 'assets', 'client.js'))
		const cssHash = await computeShortHash(path.join(buildDir, 'assets', 'styles.css'))
		await updateBuildHtmlCacheBusting(buildDir, clientHash, cssHash, {
			excludePrefixes: ['assets/'],
		})
		if (cleanShellHtml !== null) {
			await writeFile(
				path.join(buildDir, '__dex-shell.html'),
				applyCacheBustingToHtml(cleanShellHtml, clientHash, cssHash),
				'utf8'
			)
		}
	} else {
		await rm(buildDir, { recursive: true, force: true })
		await mkdir(buildDir, { recursive: true })
	}

	// 6. Build standalone server binary
	await dexBuildServer({ rootDir, minify, sourcemap })

	// 7. Preserve Cloudflare Workers/Assets exclusion rules so compiled server/PPR/sourcemaps are never exposed
	if (existsSync(path.join(rootDir, 'wrangler.toml'))) {
		await writeFile(path.join(buildDir, '.assetsignore'), CLOUDFLARE_ASSETSIGNORE_CONTENT, 'utf8')
	}
}

function startDevClientWatcher(opts: {
	rootDir: string
	pagesDir: string
	layoutsDir: string
	generatedDirs: string[]
	signal: AbortSignal
	onRebuild: () => Promise<void>
}): { stop: () => void } {
	let stopped = opts.signal.aborted
	let timer: ReturnType<typeof setTimeout> | undefined
	let running = false
	let needsRerun = false
	const watchers: FSWatcher[] = []

	const stop = () => {
		if (stopped) return
		stopped = true
		if (timer) {
			clearTimeout(timer)
			timer = undefined
		}
		for (const w of watchers) {
			try {
				w.close()
			} catch {
				// ignore
			}
		}
		watchers.length = 0
	}

	if (stopped) {
		return { stop }
	}

	opts.signal.addEventListener('abort', stop, { once: true })

	const scheduleRebuild = () => {
		if (stopped) return
		if (timer) clearTimeout(timer)
		timer = setTimeout(async () => {
			timer = undefined
			if (stopped) return
			if (running) {
				needsRerun = true
				return
			}
			running = true
			try {
				await opts.onRebuild()
			} finally {
				running = false
				if (!stopped && needsRerun) {
					needsRerun = false
					scheduleRebuild()
				}
			}
		}, 100)
	}

	const watchTree = (
		rootWatchDir: string,
		shouldIgnore: (relPosix: string) => boolean
	) => {
		if (!existsSync(rootWatchDir) || stopped) return

		const attach = (dirAbs: string, recursive: boolean) => {
			const w = fsWatch(dirAbs, recursive ? { recursive: true } : {}, (_event, filename) => {
				if (stopped) return
				if (filename != null && typeof filename === 'string') {
					const absChanged = path.resolve(dirAbs, filename)
					const relPosix = path.relative(rootWatchDir, absChanged).split(path.sep).join('/')
					if (shouldIgnore(relPosix)) return
				}
				scheduleRebuild()
			})
			w.on('error', (err) => {
				console.warn(`[dex-dev] client watcher warning on ${dirAbs}:`, err)
			})
			watchers.push(w)
		}

		try {
			attach(rootWatchDir, true)
		} catch (err: any) {
			const code = err?.code
			if (code !== 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM' && code !== 'EINVAL') {
				console.warn(`[dex-dev] failed to watch ${rootWatchDir}:`, err)
				return
			}
			const walkAndWatch = (dirAbs: string) => {
				if (stopped) return
				const relFromRoot = path.relative(rootWatchDir, dirAbs).split(path.sep).join('/')
				if (relFromRoot && shouldIgnore(relFromRoot)) return
				try {
					attach(dirAbs, false)
				} catch (watchErr) {
					console.warn(`[dex-dev] failed to watch ${dirAbs}:`, watchErr)
				}
				try {
					for (const entry of readdirSync(dirAbs, { withFileTypes: true })) {
						if (!entry.isDirectory()) continue
						if (entry.name.startsWith('.')) continue
						walkAndWatch(path.join(dirAbs, entry.name))
					}
				} catch {
					// ignore unreadable directory
				}
			}
			walkAndWatch(rootWatchDir)
		}
	}

	const webDirAbs = path.resolve(opts.rootDir, 'web')
	const isHiddenSegment = (relPosix: string) =>
		relPosix.split('/').some((part) => part.startsWith('.'))

	watchTree(webDirAbs, (relPosix) => {
		if (relPosix === 'public/assets' || relPosix.startsWith('public/assets/')) return true
		return isHiddenSegment(relPosix)
	})

	for (const customRel of [opts.pagesDir, opts.layoutsDir]) {
		const abs = path.resolve(opts.rootDir, customRel)
		const relToWeb = path.relative(webDirAbs, abs)
		if (relToWeb === '' || (!relToWeb.startsWith('..') && !path.isAbsolute(relToWeb))) {
			continue
		}
		watchTree(abs, isHiddenSegment)
	}

	for (const genDir of opts.generatedDirs) {
		watchTree(genDir, (relPosix) => {
			if (
				relPosix === 'client-entry.tsx' ||
				relPosix === 'prod-server-entry.ts' ||
				relPosix === 'index.html' ||
				relPosix === 'assets' ||
				relPosix.startsWith('assets/')
			) {
				return true
			}
			return isHiddenSegment(relPosix)
		})
	}

	return { stop }
}

async function ensureDevGeneratedHtml(rootDir: string): Promise<void> {
	const generatedDir = path.join(rootDir, '.dex', 'generated')
	const generatedAssetsDir = path.join(generatedDir, 'assets')
	await mkdir(generatedAssetsDir, { recursive: true })

	const customHtmlPath = path.join(rootDir, 'web', 'public', 'index.html')
	const hasStyles = existsSync(path.join(rootDir, 'web', 'styles', 'index.css'))
	const html = existsSync(customHtmlPath)
		? injectDevReloadScript(await readFile(customHtmlPath, 'utf8'))
		: generateIndexHtml({ dev: true, hasStyles })

	const outHtmlPath = path.join(generatedDir, 'index.html')
	if (existsSync(outHtmlPath)) {
		try {
			if ((await readFile(outHtmlPath, 'utf8')) === html) return
		} catch {
			// fall through and rewrite
		}
	}
	await writeFile(outHtmlPath, html, 'utf8')
}

export async function dexDev({ rootDir, defineArgs, noWatch }: DexTaskOptions) {
	const devCfg = await loadDevProjectConfig(rootDir)
	const paths = resolveProjectPaths(rootDir, devCfg)
	const resolvedDefineArgs = defineArgs && defineArgs.length > 0 ? defineArgs : getPublicEnvDefines(rootDir)
	const disableWatch = Boolean(noWatch || process.argv.includes('--no-watch') || process.env.DEX_NO_WATCH === '1')
	const hasPages = existsSync(path.join(rootDir, paths.pagesDir))
	const hasWebHtml = existsSync(path.join(rootDir, 'web', 'public', 'index.html'))
	const hasWebApp = hasPages || hasWebHtml
	const hasStyles = existsSync(path.join(rootDir, 'web', 'styles', 'index.css'))
	const devAssetsOutdir = path.resolve(rootDir, '.dex', 'generated', 'assets')

	// Generate routes once before starting watchers (or single-shot build)
	if (hasPages) {
		await generateProjectRoutes(rootDir, paths)
	}
	await runOnGeneratePlugins(rootDir, devCfg)

	if (hasWebApp) {
		await ensureDevGeneratedHtml(rootDir)
		await ensureGeneratedClientEntry(rootDir, paths, devCfg)
	}

	if (disableWatch) {
		if (hasStyles) {
			await mkdir(devAssetsOutdir, { recursive: true })
			await runTailwindBuild(rootDir, '.dex/generated/assets/styles.css')
		}

		if (hasWebApp) {
			await dexBuildClient({
				rootDir,
				defineArgs: resolvedDefineArgs,
				outdir: devAssetsOutdir,
				minify: false,
			})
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
		if (srvCode !== 0) {
			throw new Error(`Dev server exited with code ${srvCode}`)
		}
		return
	}

	const abortController = new AbortController()
	let cleanedUp = false
	const cleanup = () => {
		if (cleanedUp) return
		cleanedUp = true
		abortController.abort()
		process.off('SIGINT', onSignal)
		process.off('SIGTERM', onSignal)
		process.off('exit', cleanup)
	}
	const onSignal = () => {
		cleanup()
	}
	process.on('SIGINT', onSignal)
	process.on('SIGTERM', onSignal)
	process.once('exit', cleanup)

	try {
		if (hasPages) {
			await watchFsRoutes({
				pagesDir: path.join(rootDir, paths.pagesDir),
				layoutsDir: path.join(rootDir, paths.layoutsDir),
				outRoutesTs: path.join(rootDir, paths.outRoutesTs),
				outRoutesJson: path.join(rootDir, paths.outRoutesJson),
				outLayoutsTs: path.join(rootDir, paths.outLayoutsTs),
				signal: abortController.signal,
			})
		}

		if (hasWebApp) {
			const buildDevClientSafe = async (isInitial = false) => {
				try {
					if (!isInitial) {
						await ensureDevGeneratedHtml(rootDir)
					}
					await dexBuildClient({
						rootDir,
						defineArgs: resolvedDefineArgs,
						outdir: devAssetsOutdir,
						minify: false,
					})
					if (!isInitial) {
						console.log('[dex-dev] rebuilt client bundle')
					}
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err)
					console.error(`[dex-dev] ${message}`)
				}
			}

			await buildDevClientSafe(true)

			const generatedDirs = [path.join(rootDir, '.dex', 'generated')]
			const routesGenDir = path.resolve(rootDir, path.dirname(paths.outRoutesTs))
			if (!generatedDirs.includes(routesGenDir)) {
				generatedDirs.push(routesGenDir)
			}

			startDevClientWatcher({
				rootDir,
				pagesDir: paths.pagesDir,
				layoutsDir: paths.layoutsDir,
				generatedDirs,
				signal: abortController.signal,
				onRebuild: () => buildDevClientSafe(false),
			})
		}
	} catch (err) {
		cleanup()
		throw err
	}

	const tasks: Array<{ name: string; cmd: string[] }> = []

	if (hasStyles) {
		await mkdir(devAssetsOutdir, { recursive: true })
		ensureTailwindAvailable(rootDir)
		tasks.push({
			name: 'styles:watch',
			cmd: [
				'bun',
				'tailwindcss',
				'-i',
				'web/styles/index.css',
				'-o',
				'.dex/generated/assets/styles.css',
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
	pprAbortDelayMs?: number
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

async function injectIntoIndexHtml(indexHtml: string, rendered: string): Promise<string> {
	let found = false
	const rewritten = await new HTMLRewriter()
		.on('div#root', {
			element(el) {
				found = true
				el.setInnerContent(rendered, { html: true })
			},
		})
		.transform(new Response(indexHtml))
		.text()
	if (!found) {
		throw new Error('Could not find <div id="root"> in index.html')
	}
	return rewritten
}

function injectLoaderDataScript(html: string, loaderData: unknown): string {
	if (loaderData === undefined) return html
	const loaderScript = `<script id="__dex-loader-data" type="application/json">${escapeJsonForScript(loaderData)}</script>`
	if (/<\/body>/i.test(html)) {
		return html.replace(/<\/body>/i, () => `\t${loaderScript}\n\t</body>`)
	}
	return `${html}${loaderScript}`
}

export type DexPrerenderOptions = DexTaskOptions & {
	/** Optional delay in milliseconds after React's initial shell flush before aborting PPR boundaries. */
	pprAbortDelayMs?: number
}

export async function dexPrerender({ rootDir, pprAbortDelayMs }: DexPrerenderOptions) {
	const rawCfg: Record<string, any> = await loadDevProjectConfig(rootDir)
	const paths = resolveProjectPaths(rootDir, rawCfg)
	const cfg: DexConfig = {
		renderStrategy: (rawCfg?.build?.renderStrategy ?? rawCfg?.renderStrategy) as RenderStrategy | undefined,
		fonts: (rawCfg?.server?.fonts ?? rawCfg?.fonts) as DexFontsConfig | undefined,
		pprAbortDelayMs:
			pprAbortDelayMs ??
			(typeof rawCfg?.build?.pprAbortDelayMs === 'number'
				? rawCfg.build.pprAbortDelayMs
				: typeof rawCfg?.pprAbortDelayMs === 'number'
					? rawCfg.pprAbortDelayMs
					: undefined),
	}
	const { buildDir } = resolveSafeBuildDir(rootDir, rawCfg)
	const ssgDir = path.join(buildDir, '__ssg')
	const pprDir = path.join(buildDir, '__ppr')
	const VALID_STRATEGIES = new Set<string>(['spa', 'ssg', 'ssr', 'isr', 'ppr'])
	const appDefaultRaw: string = cfg.renderStrategy ?? 'spa'
	if (!VALID_STRATEGIES.has(appDefaultRaw)) {
		throw new Error(
			`Prerender error: unknown renderStrategy='${String(appDefaultRaw)}'; expected one of 'spa', 'ssg', 'ssr', 'isr', 'ppr'.\n` +
				`Fix: Set renderStrategy in your Dex config to one of the supported strategies.\n` +
				`Docs: https://framework.dexx.systems/docs/rendering`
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
				`Fix: Run dexPrepareBuild before prerendering.\n` +
				`Docs: https://framework.dexx.systems/docs/building`
		)
	}
	const indexHtml = await readFile(indexHtmlPath, 'utf8')

	const routesPath = path.join(rootDir, paths.outRoutesTs)
	if (!existsSync(routesPath)) {
		throw new Error(
			`Prerender error: missing generated routes at ${routesPath}.\n` +
				`Fix: Run route generation before prerendering.\n` +
				`Docs: https://framework.dexx.systems/docs/routing`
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
	const globalLayoutRel = resolveGlobalLayoutPath(rootDir, paths.layoutsDir)
	if (globalLayoutRel) {
		const glPath = path.join(rootDir, globalLayoutRel)
		try {
			const glMod: any = await import(pathToFileURL(glPath).href + `?t=${Date.now()}`)
			GlobalLayout = getDefaultExport(glMod)
		} catch (err) {
			const cause = err instanceof Error ? err.message : String(err)
			throw new Error(
				`Prerender error: failed to import global layout at ${glPath}: ${cause}\n` +
					`Fix: Check ${globalLayoutRel} for syntax or import errors.\n` +
					`Docs: https://framework.dexx.systems/docs/routing`,
				{ cause: err }
			)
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
						`Docs: https://framework.dexx.systems/docs/rendering`,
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
					`Docs: https://framework.dexx.systems/docs/rendering`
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

		let ssgLoaderData: unknown = undefined
		if (strategy === 'ssg' && typeof pageMod?.loader === 'function') {
			const ssgUrl = new URL(routePath, 'http://localhost')
			const ssgRequest = new Request(ssgUrl.toString())
			const ssgCookies = new Bun.CookieMap('')
			try {
				ssgLoaderData = await pageMod.loader({
					params: {},
					query: ssgUrl.searchParams,
					request: ssgRequest,
					url: ssgUrl,
					cookies: ssgCookies,
				})
			} catch (err) {
				const cause = err instanceof Error ? err.message : String(err)
				throw new Error(
					`Prerender error: loader() failed for SSG route '${routePath}' (${r?.file ?? 'unknown'}): ${cause}`,
					{ cause: err }
				)
			}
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
		} else if (strategy === 'ssg' && ssgLoaderData !== undefined && LoaderDataContext) {
			content = React.createElement(LoaderDataContext.Provider, { value: ssgLoaderData }, content)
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
							resolveHref: (to: string) => to,
						}
			content = React.createElement(RouterContext.Provider, { value: staticState }, content)
		}

		const finalizeHtml = async (renderedBody: string, loaderData?: unknown): Promise<string> => {
			let cleanHtml = await injectIntoIndexHtml(indexHtml, renderedBody)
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
			if (loaderData !== undefined) {
				cleanHtml = injectLoaderDataScript(cleanHtml, loaderData)
			}
			return cleanHtml
		}

		if (strategy === 'ppr') {
			const controller = new AbortController()
			let abortImmediate: ReturnType<typeof setImmediate> | undefined
			let abortTimer: ReturnType<typeof setTimeout> | undefined
			const delayMs =
				typeof cfg.pprAbortDelayMs === 'number' &&
				Number.isFinite(cfg.pprAbortDelayMs) &&
				cfg.pprAbortDelayMs > 0
					? cfg.pprAbortDelayMs
					: 0

			let prelude: ReadableStream<Uint8Array>
			let postponed: unknown
			try {
				const prerenderPromise = prerender(content, {
					signal: controller.signal,
					onError(err) {
						if (controller.signal.aborted) return
						console.error(`[dex-prerender] PPR error for route '${routePath}':`, err)
					},
				})
				// Wait for React's initial shell microtask + setImmediate flush before aborting suspended holes.
				abortImmediate = setImmediate(() => {
					abortTimer = setTimeout(() => controller.abort(), delayMs)
				})
				const result = await prerenderPromise
				prelude = result.prelude
				postponed = result.postponed
			} finally {
				if (abortImmediate !== undefined) clearImmediate(abortImmediate)
				if (abortTimer !== undefined) clearTimeout(abortTimer)
			}

			const preludeBody = await new Response(prelude).text()
			const preludeHtml = await finalizeHtml(preludeBody)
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
		const cleanHtml = await finalizeHtml(html, ssgLoaderData)

		const outPath =
			routePath === '/'
				? 'index.html'
				: routePath.endsWith('/')
					? routePath + 'index.html'
					: routePath + '/index.html'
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
