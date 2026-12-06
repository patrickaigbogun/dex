import { existsSync, realpathSync, statSync } from 'node:fs'
import { lstat, readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import ts from 'typescript'
import { resolveApiEntryRel } from '../internal'
import { stripLoaderExports } from '../tasks'

const UNSUPPORTED_STATIC_STRATEGIES = new Set(['ssr', 'isr', 'ppr'])
const SOURCE_EXT_RE = /\.(tsx|ts|jsx|js)$/i
const GLOBAL_SCOPE_IDENTIFIERS = new Set(['globalThis', 'window', 'self'])
const LOCAL_MODULE_EXTS = ['', '.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx', '/index.js', '/index.jsx']

function isIgnorableFsError(err: unknown): boolean {
	const code = (err as { code?: unknown } | null | undefined)?.code
	return code === 'ENOENT' || code === 'ENOTDIR' || code === 'EACCES'
}

function resolveClientDirRels(projectCfg: any): { pagesDirRel: string; layoutsDirRel: string } {
	const pagesDirRel =
		typeof projectCfg?.pagesDir === 'string' && projectCfg.pagesDir.trim()
			? projectCfg.pagesDir.trim()
			: typeof projectCfg?.router?.pagesDir === 'string' && projectCfg.router.pagesDir.trim()
				? projectCfg.router.pagesDir.trim()
				: 'web/pages'
	const layoutsDirRel =
		typeof projectCfg?.layoutsDir === 'string' && projectCfg.layoutsDir.trim()
			? projectCfg.layoutsDir.trim()
			: typeof projectCfg?.router?.layoutsDir === 'string' && projectCfg.router.layoutsDir.trim()
				? projectCfg.router.layoutsDir.trim()
				: 'web/layouts'
	return { pagesDirRel, layoutsDirRel }
}

function isInsideDir(baseDir: string, candidatePath: string): boolean {
	const resolvedBase = path.resolve(baseDir)
	const resolvedCandidate = path.resolve(candidatePath)
	const rel = path.relative(resolvedBase, resolvedCandidate)
	if (rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)) {
		return true
	}
	try {
		const realBase = realpathSync(resolvedBase)
		const realCandidate = realpathSync(resolvedCandidate)
		const realRel = path.relative(realBase, realCandidate)
		return realRel !== '' && !realRel.startsWith('..') && !path.isAbsolute(realRel)
	} catch {
		return false
	}
}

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

function resolveStringValue(
	expr: ts.Expression,
	localInitializers: Map<string, ts.Expression>,
	visitedVars: Set<string>
): string | undefined {
	const val = unwrapExpr(expr)
	if (ts.isStringLiteralLike(val)) {
		return val.text
	}
	if (ts.isIdentifier(val) && !visitedVars.has(val.text)) {
		const target = localInitializers.get(val.text)
		if (target) {
			visitedVars.add(val.text)
			return resolveStringValue(target, localInitializers, visitedVars)
		}
	}
	return undefined
}

function extractRawStrategyFromExpr(
	expectedRole: 'metadata' | 'render',
	expr: ts.Expression,
	localInitializers: Map<string, ts.Expression>,
	visitedVars = new Set<string>()
): string | undefined {
	const init = unwrapExpr(expr)
	if (ts.isIdentifier(init) && !visitedVars.has(init.text)) {
		const target = localInitializers.get(init.text)
		if (target) {
			visitedVars.add(init.text)
			return extractRawStrategyFromExpr(expectedRole, target, localInitializers, visitedVars)
		}
		return undefined
	}
	if (expectedRole === 'render') {
		return ts.isStringLiteralLike(init) ? init.text : undefined
	}
	if (expectedRole === 'metadata' && ts.isObjectLiteralExpression(init)) {
		let currentStrategy: string | undefined
		for (const prop of init.properties) {
			if (ts.isPropertyAssignment(prop)) {
				const propName =
					ts.isIdentifier(prop.name) || ts.isStringLiteralLike(prop.name) ? prop.name.text : undefined
				if (propName !== 'renderStrategy') continue
				currentStrategy = resolveStringValue(prop.initializer, localInitializers, new Set(visitedVars))
			} else if (ts.isShorthandPropertyAssignment(prop)) {
				if (prop.name.text !== 'renderStrategy') continue
				currentStrategy = resolveStringValue(prop.name, localInitializers, new Set(visitedVars))
			} else if (ts.isSpreadAssignment(prop)) {
				const spreadVal = extractRawStrategyFromExpr('metadata', prop.expression, localInitializers, new Set(visitedVars))
				if (spreadVal !== undefined) {
					currentStrategy = spreadVal
				}
			}
		}
		return currentStrategy
	}
	return undefined
}

function extractStrategyFromExpr(
	expectedRole: 'metadata' | 'render',
	expr: ts.Expression,
	localInitializers: Map<string, ts.Expression>,
	visitedVars = new Set<string>()
): string | undefined {
	const raw = extractRawStrategyFromExpr(expectedRole, expr, localInitializers, visitedVars)
	return raw && UNSUPPORTED_STATIC_STRATEGIES.has(raw) ? raw : undefined
}

function resolveLocalModuleFile(fromFileAbs: string, specifier: string): string | null {
	if (!specifier.startsWith('.')) return null
	const baseDir = path.dirname(fromFileAbs)
	const rawTarget = path.resolve(baseDir, specifier)
	for (const ext of LOCAL_MODULE_EXTS) {
		const candidate = `${rawTarget}${ext}`
		if (!existsSync(candidate)) continue
		try {
			if (statSync(candidate).isFile()) {
				return candidate
			}
		} catch {
			// skip unreadable or vanishing entries
		}
	}
	return null
}

async function resolveModuleSymbolStrategy(
	source: string,
	filePath: string,
	targets: Array<{ symbol: string; role: 'metadata' | 'render' }>,
	visitedFiles: Set<string>,
	depth = 0
): Promise<string | undefined> {
	const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, getScriptKind(filePath))
	const localInitializers = new Map<string, ts.Expression>()
	const exportedInitializers = new Map<string, ts.Expression>()
	const localReexports = new Map<string, string>()
	const moduleReexports = new Map<string, { moduleSpecifier: string; importedName: string }>()
	const wildcardReexports: string[] = []

	for (const stmt of sf.statements) {
		if (ts.isVariableStatement(stmt)) {
			const isExported = hasNamedExportModifier(stmt)
			for (const decl of stmt.declarationList.declarations) {
				if (!ts.isIdentifier(decl.name) || !decl.initializer) continue
				const varName = decl.name.text
				localInitializers.set(varName, decl.initializer)
				if (isExported) {
					exportedInitializers.set(varName, decl.initializer)
				}
			}
		} else if (ts.isExportDeclaration(stmt) && !stmt.isTypeOnly) {
			if (!stmt.moduleSpecifier) {
				if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
					for (const spec of stmt.exportClause.elements) {
						if (spec.isTypeOnly) continue
						localReexports.set(spec.name.text, (spec.propertyName ?? spec.name).text)
					}
				}
			} else if (ts.isStringLiteral(stmt.moduleSpecifier)) {
				const moduleSpecifier = stmt.moduleSpecifier.text
				if (!stmt.exportClause) {
					wildcardReexports.push(moduleSpecifier)
				} else if (ts.isNamedExports(stmt.exportClause)) {
					for (const spec of stmt.exportClause.elements) {
						if (spec.isTypeOnly) continue
						moduleReexports.set(spec.name.text, {
							moduleSpecifier,
							importedName: (spec.propertyName ?? spec.name).text,
						})
					}
				}
			}
		}
	}

	for (const { symbol, role } of targets) {
		const directInit = exportedInitializers.get(symbol)
		if (directInit) {
			const found = extractStrategyFromExpr(role, directInit, localInitializers)
			if (found) return found
			continue
		}

		const localTarget = localReexports.get(symbol)
		if (localTarget) {
			const localInit = localInitializers.get(localTarget)
			if (localInit) {
				const found = extractStrategyFromExpr(role, localInit, localInitializers)
				if (found) return found
			}
			continue
		}

		const modReexport = moduleReexports.get(symbol)
		if (modReexport) {
			const resolvedTarget = resolveLocalModuleFile(filePath, modReexport.moduleSpecifier)
			if (!resolvedTarget || visitedFiles.has(resolvedTarget) || depth >= 5) {
				return 're-exported'
			}
			try {
				const targetSource = await readFile(resolvedTarget, 'utf8')
				const nextVisited = new Set(visitedFiles)
				nextVisited.add(resolvedTarget)
				const resolvedStrategy = await resolveModuleSymbolStrategy(
					targetSource,
					resolvedTarget,
					[{ symbol: modReexport.importedName, role }],
					nextVisited,
					depth + 1
				)
				if (resolvedStrategy) return resolvedStrategy
			} catch (err) {
				if (isIgnorableFsError(err)) return 're-exported'
				throw err
			}
			continue
		}

		for (const modSpec of wildcardReexports) {
			const resolvedTarget = resolveLocalModuleFile(filePath, modSpec)
			if (!resolvedTarget || visitedFiles.has(resolvedTarget) || depth >= 5) continue
			try {
				const targetSource = await readFile(resolvedTarget, 'utf8')
				const nextVisited = new Set(visitedFiles)
				nextVisited.add(resolvedTarget)
				const resolvedStrategy = await resolveModuleSymbolStrategy(
					targetSource,
					resolvedTarget,
					[{ symbol, role }],
					nextVisited,
					depth + 1
				)
				if (resolvedStrategy) return resolvedStrategy
			} catch (err) {
				if (isIgnorableFsError(err)) continue
				throw err
			}
		}
	}

	return undefined
}

async function detectPageUnsupportedStrategy(source: string, filePath: string): Promise<string | undefined> {
	return resolveModuleSymbolStrategy(
		source,
		filePath,
		[
			{ symbol: 'metadata', role: 'metadata' },
			{ symbol: 'render', role: 'render' },
		],
		new Set([path.resolve(filePath)])
	)
}

async function collectSourceFilesWalk(
	rootDirAbs: string,
	curDirAbs: string,
	files: string[],
	shouldSkipRel?: (relPosix: string) => boolean
): Promise<void> {
	let entries
	try {
		entries = await readdir(curDirAbs, { withFileTypes: true })
	} catch (err) {
		if (isIgnorableFsError(err)) return
		throw err
	}

	for (const entry of entries) {
		if (entry.isSymbolicLink()) continue
		if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
		const fullPath = path.join(curDirAbs, entry.name)
		const relPosix = path.relative(rootDirAbs, fullPath).split(path.sep).join('/')
		if (shouldSkipRel?.(relPosix)) continue

		if (entry.isDirectory()) {
			await collectSourceFilesWalk(rootDirAbs, fullPath, files, shouldSkipRel)
		} else if (entry.isFile()) {
			if (!SOURCE_EXT_RE.test(relPosix) || relPosix.endsWith('.d.ts')) continue
			files.push(fullPath)
		}
	}
}

async function collectSourceFiles(
	dirAbs: string,
	shouldSkipRel?: (relPosix: string) => boolean
): Promise<string[]> {
	try {
		const dirStat = await stat(dirAbs)
		if (!dirStat.isDirectory()) return []
	} catch (err) {
		if (isIgnorableFsError(err)) return []
		throw err
	}

	const files: string[] = []
	const glob = new Bun.Glob('**/*')
	try {
		for await (const rel of glob.scan({ cwd: dirAbs, onlyFiles: true, followSymlinks: false })) {
			const relPosix = rel.split(path.sep).join('/')
			if (!SOURCE_EXT_RE.test(relPosix) || relPosix.endsWith('.d.ts')) continue
			const segments = relPosix.split('/')
			if (segments.some((seg) => seg === 'node_modules' || seg.startsWith('.'))) continue
			if (shouldSkipRel?.(relPosix)) continue
			const fullPath = path.join(dirAbs, rel)
			try {
				const st = await lstat(fullPath)
				if (st.isSymbolicLink() || !st.isFile()) continue
			} catch (err) {
				if (isIgnorableFsError(err)) continue
				throw err
			}
			files.push(fullPath)
		}
	} catch (err) {
		if (!isIgnorableFsError(err)) throw err
		files.length = 0
		await collectSourceFilesWalk(dirAbs, dirAbs, files, shouldSkipRel)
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

	const { pagesDirRel } = resolveClientDirRels(projectCfg)

	const pagesDirAbs = path.resolve(resolvedRoot, pagesDirRel)
	const pageFiles = await collectSourceFiles(pagesDirAbs)

	const pages: UnsupportedStaticPage[] = []
	for (const absPath of pageFiles) {
		let source: string
		try {
			source = await readFile(absPath, 'utf8')
		} catch (err) {
			if (isIgnorableFsError(err)) continue
			throw err
		}
		const strategy = await detectPageUnsupportedStrategy(source, absPath)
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
		ts.isImportTypeNode(node) ||
		ts.isTypeParameterDeclaration(node) ||
		(ts.isExportDeclaration(node) && node.isTypeOnly) ||
		(ts.isExportSpecifier(node) && node.isTypeOnly)
	)
}

function isPropertyOrAttributeName(node: ts.Identifier): boolean {
	const parent = node.parent
	if (!parent) return false
	return (
		(ts.isPropertyAccessExpression(parent) && parent.name === node) ||
		(ts.isPropertyAssignment(parent) && parent.name === node) ||
		(ts.isPropertySignature(parent) && parent.name === node) ||
		(ts.isPropertyDeclaration(parent) && parent.name === node) ||
		(ts.isMethodDeclaration(parent) && parent.name === node) ||
		(ts.isMethodSignature(parent) && parent.name === node) ||
		(ts.isGetAccessorDeclaration(parent) && parent.name === node) ||
		(ts.isSetAccessorDeclaration(parent) && parent.name === node) ||
		(ts.isJsxAttribute(parent) && parent.name === node)
	)
}

function isValueReferenceIdentifier(node: ts.Identifier): boolean {
	if (isPropertyOrAttributeName(node)) return false
	const parent = node.parent
	if (!parent) return true
	if (
		(ts.isVariableDeclaration(parent) && parent.name === node) ||
		(ts.isParameter(parent) && parent.name === node) ||
		(ts.isFunctionDeclaration(parent) && parent.name === node) ||
		(ts.isFunctionExpression(parent) && parent.name === node) ||
		(ts.isClassDeclaration(parent) && parent.name === node) ||
		(ts.isClassExpression(parent) && parent.name === node) ||
		(ts.isEnumDeclaration(parent) && parent.name === node) ||
		(ts.isEnumMember(parent) && parent.name === node) ||
		(ts.isBindingElement(parent) && (parent.name === node || parent.propertyName === node)) ||
		(ts.isLabeledStatement(parent) && parent.label === node) ||
		(ts.isBreakStatement(parent) && parent.label === node) ||
		(ts.isContinueStatement(parent) && parent.label === node) ||
		ts.isImportSpecifier(parent) ||
		ts.isImportClause(parent) ||
		ts.isNamespaceImport(parent) ||
		(ts.isExportSpecifier(parent) &&
			(Boolean(parent.propertyName && parent.name === node) ||
				Boolean(
					parent.parent &&
						ts.isNamedExports(parent.parent) &&
						parent.parent.parent &&
						ts.isExportDeclaration(parent.parent.parent) &&
						parent.parent.parent.moduleSpecifier
				)))
	) {
		return false
	}
	return true
}

function isBunNamespaceExpr(expr: ts.Expression): boolean {
	const unwrapped = unwrapExpr(expr)
	if (ts.isIdentifier(unwrapped)) {
		return unwrapped.text === 'Bun'
	}
	if (ts.isPropertyAccessExpression(unwrapped)) {
		const base = unwrapExpr(unwrapped.expression)
		return (
			ts.isIdentifier(base) &&
			GLOBAL_SCOPE_IDENTIFIERS.has(base.text) &&
			unwrapped.name.text === 'Bun'
		)
	}
	if (ts.isElementAccessExpression(unwrapped)) {
		const base = unwrapExpr(unwrapped.expression)
		return (
			ts.isIdentifier(base) &&
			GLOBAL_SCOPE_IDENTIFIERS.has(base.text) &&
			ts.isStringLiteralLike(unwrapped.argumentExpression) &&
			unwrapped.argumentExpression.text === 'Bun'
		)
	}
	return false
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
			if (!isBunModuleSpecifier(spec)) continue
			if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
				if (stmt.exportClause.elements.some((el) => !el.isTypeOnly)) {
					bunImports.add(spec)
				}
			} else {
				bunImports.add(spec)
			}
		}
	}

	const importSet = new Set(pendingImportChecks.map((c) => c.importNode))

	const visit = (node: ts.Node): void => {
		if (importSet.has(node as ts.ImportDeclaration)) return
		if (isTypeOnlyAstSubtree(node)) return

		if (ts.isIdentifier(node)) {
			if (!isPropertyOrAttributeName(node)) {
				usedIdentifiers.add(node.text)
			}
			if (node.text === 'Bun' && isValueReferenceIdentifier(node)) {
				const parent = node.parent
				const isMemberExprBase =
					parent &&
					((ts.isPropertyAccessExpression(parent) && parent.expression === node) ||
						(ts.isElementAccessExpression(parent) && parent.expression === node))
				const isTypeofOperand = parent && ts.isTypeOfExpression(parent) && parent.expression === node
				if (!isMemberExprBase && !isTypeofOperand) {
					bunGlobals.add('Bun')
				}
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
			if (isBunNamespaceExpr(node.expression)) {
				bunGlobals.add(`Bun.${node.name.text}`)
			} else if (isBunNamespaceExpr(node)) {
				const parent = node.parent
				const isChainedMember =
					parent &&
					((ts.isPropertyAccessExpression(parent) && parent.expression === node) ||
						(ts.isElementAccessExpression(parent) && parent.expression === node))
				if (!isChainedMember) {
					bunGlobals.add('Bun')
				}
			}
		} else if (ts.isElementAccessExpression(node)) {
			if (isBunNamespaceExpr(node.expression)) {
				if (ts.isStringLiteralLike(node.argumentExpression)) {
					bunGlobals.add(`Bun.${node.argumentExpression.text}`)
				} else {
					bunGlobals.add('Bun')
				}
			} else if (isBunNamespaceExpr(node)) {
				const parent = node.parent
				const isChainedMember =
					parent &&
					((ts.isPropertyAccessExpression(parent) && parent.expression === node) ||
						(ts.isElementAccessExpression(parent) && parent.expression === node))
				if (!isChainedMember) {
					bunGlobals.add('Bun')
				}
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
 * Scan client code under `web/` (plus configured `pagesDir`/`layoutsDir` outside `web/`,
 * excluding `web/public/` and stripped `loader()` exports inside `pagesDir`)
 * for `bun:` imports or `Bun.*` runtime API usage that cannot execute in browser bundles.
 */
export async function scanFrontendBunUsage(
	rootDir: string,
	projectCfg: any
): Promise<FrontendBunUsage[]> {
	const resolvedRoot = path.resolve(rootDir)
	const webDirAbs = path.join(resolvedRoot, 'web')
	const { pagesDirRel, layoutsDirRel } = resolveClientDirRels(projectCfg)
	const pagesDirAbs = path.resolve(resolvedRoot, pagesDirRel)
	const layoutsDirAbs = path.resolve(resolvedRoot, layoutsDirRel)

	const fileSet = new Set<string>(
		await collectSourceFiles(
			webDirAbs,
			(relPosix) => relPosix === 'public' || relPosix.startsWith('public/')
		)
	)

	for (const extraDirAbs of [pagesDirAbs, layoutsDirAbs]) {
		if (extraDirAbs === webDirAbs || isInsideDir(webDirAbs, extraDirAbs)) {
			continue
		}
		for (const file of await collectSourceFiles(extraDirAbs)) {
			fileSet.add(file)
		}
	}

	const files = [...fileSet].sort((a, b) =>
		toPosixRelative(resolvedRoot, a).localeCompare(toPosixRelative(resolvedRoot, b))
	)

	const matches: FrontendBunUsage[] = []
	for (const absPath of files) {
		let rawSource: string
		try {
			rawSource = await readFile(absPath, 'utf8')
		} catch (err) {
			if (isIgnorableFsError(err)) continue
			throw err
		}
		const clientCode = isInsideDir(pagesDirAbs, absPath)
			? stripLoaderExports(rawSource, absPath)
			: rawSource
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
