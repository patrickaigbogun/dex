import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import ts from 'typescript'
import { resolveApiEntryRel } from '../internal'
import { stripLoaderExports } from '../tasks'

const UNSUPPORTED_STATIC_STRATEGIES = new Set(['ssr', 'isr', 'ppr'])
const SOURCE_EXT_RE = /\.(tsx|ts|jsx|js)$/i

export type UnsupportedStaticPage = {
	file: string
	strategy: string
}

export type UnsupportedStaticRoutesResult = {
	defaultStrategy: string | undefined
	pages: UnsupportedStaticPage[]
	hasApiRoutes: boolean
}

export type FrontendBunUsage = {
	file: string
	reason: string
}

function getScriptKind(filePath: string): ts.ScriptKind {
	const ext = path.extname(filePath).toLowerCase()
	if (ext === '.tsx') return ts.ScriptKind.TSX
	if (ext === '.jsx') return ts.ScriptKind.JSX
	if (ext === '.ts') return ts.ScriptKind.TS
	if (ext === '.js') return ts.ScriptKind.JS
	return ts.ScriptKind.TSX
}

function unwrapExpr(expr: ts.Expression): ts.Expression {
	let cur = expr
	while (
		ts.isParenthesizedExpression(cur) ||
		ts.isAsExpression(cur) ||
		ts.isTypeAssertionExpression(cur) ||
		(typeof ts.isSatisfiesExpression === 'function' && ts.isSatisfiesExpression(cur))
	) {
		cur = cur.expression
	}
	return cur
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

function extractStrategyFromDeclInitializer(
	name: string,
	initializer: ts.Expression
): string | undefined {
	const init = unwrapExpr(initializer)
	if (name === 'render') {
		if (ts.isStringLiteralLike(init) && UNSUPPORTED_STATIC_STRATEGIES.has(init.text)) {
			return init.text
		}
		return undefined
	}
	if (name === 'metadata' && ts.isObjectLiteralExpression(init)) {
		for (const prop of init.properties) {
			if (!ts.isPropertyAssignment(prop)) continue
			const propName =
				ts.isIdentifier(prop.name) || ts.isStringLiteralLike(prop.name) ? prop.name.text : undefined
			if (propName !== 'renderStrategy') continue
			const val = unwrapExpr(prop.initializer)
			if (ts.isStringLiteralLike(val) && UNSUPPORTED_STATIC_STRATEGIES.has(val.text)) {
				return val.text
			}
		}
	}
	return undefined
}

function detectPageUnsupportedStrategy(source: string, filePath: string): string | undefined {
	const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, getScriptKind(filePath))
	const localStrategies = new Map<string, string>()

	for (const stmt of sf.statements) {
		if (ts.isVariableStatement(stmt)) {
			const isExported = hasNamedExportModifier(stmt)
			for (const decl of stmt.declarationList.declarations) {
				if (!ts.isIdentifier(decl.name) || !decl.initializer) continue
				const varName = decl.name.text
				if (varName !== 'metadata' && varName !== 'render') continue
				const strategy = extractStrategyFromDeclInitializer(varName, decl.initializer)
				if (!strategy) continue
				if (isExported) return strategy
				localStrategies.set(varName, strategy)
			}
		} else if (
			ts.isExportDeclaration(stmt) &&
			!stmt.isTypeOnly &&
			!stmt.moduleSpecifier &&
			stmt.exportClause &&
			ts.isNamedExports(stmt.exportClause)
		) {
			for (const spec of stmt.exportClause.elements) {
				if (spec.isTypeOnly) continue
				const exportedName = spec.name.text
				if (exportedName !== 'metadata' && exportedName !== 'render') continue
				const localName = (spec.propertyName ?? spec.name).text
				const found = localStrategies.get(localName)
				if (found) return found
			}
		}
	}

	return undefined
}

async function collectSourceFiles(
	dirAbs: string,
	shouldSkipRel?: (relPosix: string) => boolean
): Promise<string[]> {
	if (!existsSync(dirAbs)) return []
	const files: string[] = []
	const glob = new Bun.Glob('**/*')
	for await (const rel of glob.scan({ cwd: dirAbs, onlyFiles: true, followSymlinks: true })) {
		const relPosix = rel.split(path.sep).join('/')
		if (!SOURCE_EXT_RE.test(relPosix) || relPosix.endsWith('.d.ts')) continue
		const segments = relPosix.split('/')
		if (segments.some((seg) => seg === 'node_modules' || seg.startsWith('.'))) continue
		if (shouldSkipRel?.(relPosix)) continue
		files.push(path.join(dirAbs, rel))
	}
	files.sort()
	return files
}

function toPosixRelative(rootDir: string, absPath: string): string {
	return path.relative(rootDir, absPath).split(path.sep).join('/')
}

/**
 * Scan project configuration and pages for SSR/ISR/PPR render strategies and API routes
 * that static-only providers (Cloudflare Workers/Assets, Netlify) cannot execute.
 */
export async function scanUnsupportedStaticRoutes(
	rootDir: string,
	projectCfg: any
): Promise<UnsupportedStaticRoutesResult> {
	const resolvedRoot = path.resolve(rootDir)
	const rawDefault = projectCfg?.renderStrategy ?? projectCfg?.build?.renderStrategy
	const defaultStrategy =
		typeof rawDefault === 'string' && UNSUPPORTED_STATIC_STRATEGIES.has(rawDefault)
			? rawDefault
			: undefined

	const pagesDirRel =
		typeof projectCfg?.pagesDir === 'string' && projectCfg.pagesDir.trim()
			? projectCfg.pagesDir.trim()
			: typeof projectCfg?.router?.pagesDir === 'string' && projectCfg.router.pagesDir.trim()
				? projectCfg.router.pagesDir.trim()
				: 'web/pages'

	const pagesDirAbs = path.resolve(resolvedRoot, pagesDirRel)
	const pageFiles = await collectSourceFiles(pagesDirAbs)

	const pages: UnsupportedStaticPage[] = []
	for (const absPath of pageFiles) {
		const source = await readFile(absPath, 'utf8')
		const strategy = detectPageUnsupportedStrategy(source, absPath)
		if (strategy) {
			pages.push({
				file: toPosixRelative(resolvedRoot, absPath),
				strategy,
			})
		}
	}

	const hasApiRoutes = Boolean(resolveApiEntryRel(resolvedRoot))
	return { defaultStrategy, pages, hasApiRoutes }
}

function isBunModuleSpecifier(spec: string): boolean {
	return spec.startsWith('bun:') || spec === 'bun'
}

function collectImportBindings(clause: ts.ImportClause): string[] {
	const names: string[] = []
	if (clause.name) {
		names.push(clause.name.text)
	}
	if (clause.namedBindings) {
		if (ts.isNamespaceImport(clause.namedBindings)) {
			names.push(clause.namedBindings.name.text)
		} else if (ts.isNamedImports(clause.namedBindings)) {
			for (const spec of clause.namedBindings.elements) {
				if (!spec.isTypeOnly) {
					names.push(spec.name.text)
				}
			}
		}
	}
	return names
}

function isTypeOnlyAstSubtree(node: ts.Node): boolean {
	return (
		ts.isTypeNode(node) ||
		ts.isTypeAliasDeclaration(node) ||
		ts.isInterfaceDeclaration(node) ||
		ts.isImportTypeNode(node)
	)
}

function analyzeClientBunUsage(strippedSource: string, filePath: string): string | null {
	const sf = ts.createSourceFile(filePath, strippedSource, ts.ScriptTarget.Latest, true, getScriptKind(filePath))

	const pendingImportChecks: Array<{ spec: string; bindings: string[]; importNode: ts.ImportDeclaration }> = []
	const bunImports = new Set<string>()
	const bunGlobals = new Set<string>()
	const usedIdentifiers = new Set<string>()

	for (const stmt of sf.statements) {
		if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
			const spec = stmt.moduleSpecifier.text
			if (!isBunModuleSpecifier(spec)) continue
			if (stmt.importClause?.isTypeOnly) continue
			if (!stmt.importClause) {
				bunImports.add(spec)
				continue
			}
			const bindings = collectImportBindings(stmt.importClause)
			if (bindings.length > 0) {
				pendingImportChecks.push({ spec, bindings, importNode: stmt })
			}
		} else if (
			ts.isExportDeclaration(stmt) &&
			!stmt.isTypeOnly &&
			stmt.moduleSpecifier &&
			ts.isStringLiteral(stmt.moduleSpecifier)
		) {
			const spec = stmt.moduleSpecifier.text
			if (isBunModuleSpecifier(spec)) {
				bunImports.add(spec)
			}
		}
	}

	const importSet = new Set(pendingImportChecks.map((c) => c.importNode))

	const visit = (node: ts.Node): void => {
		if (importSet.has(node as ts.ImportDeclaration)) return
		if (isTypeOnlyAstSubtree(node)) return

		if (ts.isIdentifier(node)) {
			const parent = node.parent
			const isPropertyName =
				parent &&
				((ts.isPropertyAccessExpression(parent) && parent.name === node) ||
					(ts.isPropertyAssignment(parent) && parent.name === node) ||
					(ts.isPropertySignature(parent) && parent.name === node) ||
					(ts.isMethodDeclaration(parent) && parent.name === node))
			if (!isPropertyName) {
				usedIdentifiers.add(node.text)
			}
		}

		if (ts.isCallExpression(node) && node.arguments.length >= 1) {
			const arg = node.arguments[0]!
			if (ts.isStringLiteralLike(arg) && isBunModuleSpecifier(arg.text)) {
				const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require'
				const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword
				if (isRequire || isDynamicImport) {
					bunImports.add(arg.text)
				}
			}
		}

		if (ts.isPropertyAccessExpression(node)) {
			if (ts.isIdentifier(node.expression) && node.expression.text === 'Bun') {
				bunGlobals.add(`Bun.${node.name.text}`)
			} else if (
				ts.isPropertyAccessExpression(node.expression) &&
				node.expression.name.text === 'Bun'
			) {
				bunGlobals.add(`Bun.${node.name.text}`)
			}
		}

		ts.forEachChild(node, visit)
	}

	visit(sf)

	for (const check of pendingImportChecks) {
		if (check.bindings.some((b) => usedIdentifiers.has(b))) {
			bunImports.add(check.spec)
		}
	}

	const reasons: string[] = []
	if (bunImports.size > 0) {
		reasons.push(`imports Bun builtin (${[...bunImports].sort().map((s) => JSON.stringify(s)).join(', ')})`)
	}
	if (bunGlobals.size > 0) {
		reasons.push(`uses Bun.* runtime API (${[...bunGlobals].sort().join(', ')})`)
	}

	return reasons.length > 0 ? reasons.join(' and ') : null
}

/**
 * Scan client code under `web/` (excluding `web/public/` and stripped `loader()` exports)
 * for `bun:` imports or `Bun.*` runtime API usage that cannot execute in browser bundles.
 */
export async function scanFrontendBunUsage(
	rootDir: string,
	_projectCfg: any
): Promise<FrontendBunUsage[]> {
	const resolvedRoot = path.resolve(rootDir)
	const webDirAbs = path.join(resolvedRoot, 'web')
	const files = await collectSourceFiles(
		webDirAbs,
		(relPosix) => relPosix === 'public' || relPosix.startsWith('public/')
	)

	const matches: FrontendBunUsage[] = []
	for (const absPath of files) {
		const rawSource = await readFile(absPath, 'utf8')
		const clientCode = stripLoaderExports(rawSource, absPath)
		const reason = analyzeClientBunUsage(clientCode, absPath)
		if (reason) {
			matches.push({
				file: toPosixRelative(resolvedRoot, absPath),
				reason,
			})
		}
	}

	return matches
}
