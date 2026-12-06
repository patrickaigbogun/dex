import { existsSync } from 'node:fs'
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { generateFsRoutes, generateLayouts } from '@dex/router/generate'
import { assertSafeRelativePath } from '@dex/shared'
import ts from 'typescript'
import {
	computeShortHash,
	ensureTailwindAvailable,
	formatBuildLogs,
	loadDevProjectConfig,
	resolveApiEntryRel,
	resolveSafeBuildDir,
	resolveSafeSubdir,
	updateBuildHtmlCacheBusting,
} from '../internal'
import { dexBuildClient, dexPrepareBuild, dexPrerender, resolveProjectPaths } from '../tasks'

export type VercelBuildOptions = {
	rootDir: string
	defineArgs?: string[]
	outDir?: string
}

export type VercelConfigRoute = {
	src?: string
	dest?: string
	headers?: Record<string, string>
	status?: number
	handle?: string
	continue?: boolean
	has?: Array<{ type: string; value: string }>
}

export type VercelBuildOutputConfig = {
	version: 3
	routes: VercelConfigRoute[]
}

async function runChecked(cmd: string[], cwd: string, label: string): Promise<void> {
	const proc = Bun.spawn(cmd, {
		cwd,
		stdout: 'inherit',
		stderr: 'inherit',
		stdin: 'inherit',
	})
	const code = await proc.exited
	if (code !== 0) {
		throw new Error(`${label} failed with exit code ${code}`)
	}
}

function normalizeApiPrefix(raw: unknown): string {
	if (raw === undefined || raw === null || typeof raw !== 'string') return '/api'
	const trimmed = raw.trim()
	let normalized = trimmed.startsWith('/') ? trimmed : `/${trimmed}`
	if (normalized.length > 1) {
		normalized = normalized.replace(/\/+$/, '') || '/'
	}
	return normalized
}

function escapeRegex(val: string): string {
	return val.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

async function copyStaticArtifacts(buildDir: string, staticDir: string): Promise<void> {
	await mkdir(staticDir, { recursive: true })
	const entries = await readdir(buildDir, { withFileTypes: true })
	for (const entry of entries) {
		if (
			entry.name === '__ssg' ||
			entry.name === '__ppr' ||
			entry.name === 'server' ||
			entry.name === 'server.exe'
		) {
			continue
		}
		const src = path.join(buildDir, entry.name)
		const dest = path.join(staticDir, entry.name)
		await cp(src, dest, { recursive: true, force: true })
	}
}

function findBunBuiltinImportsInBundle(code: string, filename = 'index.mjs'): string[] {
	const found = new Set<string>()
	const sf = ts.createSourceFile(filename, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
	const isBunSpecifier = (spec: string): boolean => spec === 'bun' || spec.startsWith('bun:')

	const visit = (node: ts.Node) => {
		if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
			if (isBunSpecifier(node.moduleSpecifier.text)) {
				found.add(node.moduleSpecifier.text)
			}
		} else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
			if (isBunSpecifier(node.moduleSpecifier.text)) {
				found.add(node.moduleSpecifier.text)
			}
		} else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
			const arg = node.arguments[0]!
			if (ts.isStringLiteralLike(arg) && isBunSpecifier(arg.text)) {
				const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require'
				const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword
				if (isRequire || isDynamicImport) {
					found.add(arg.text)
				}
			}
		}
		ts.forEachChild(node, visit)
	}

	visit(sf)
	return [...found]
}

function buildVercelConfig(
	subdomains: Record<string, string>,
	apiPrefix = '/api'
): VercelBuildOutputConfig {
	const routes: VercelConfigRoute[] = [
		{
			src: '/assets/(.*)',
			headers: { 'cache-control': 'public, max-age=31536000, immutable' },
			continue: true,
		},
	]

	const normApiPrefix = normalizeApiPrefix(apiPrefix)
	const apiSeg = normApiPrefix === '/' ? '' : escapeRegex(normApiPrefix.replace(/^\/+/, ''))
	const subExclude = apiSeg
		? `assets/|${apiSeg}(?:/|$)|__dex/|__dev/`
		: `assets/|__dex/|__dev/`

	for (const [sub, prefix] of Object.entries(subdomains)) {
		const cleanSub = sub.trim()
		if (!cleanSub || typeof prefix !== 'string' || !prefix.trim()) continue
		const normPrefix = prefix.startsWith('/') ? prefix : `/${prefix}`
		const trimmedPrefix = normPrefix.length > 1 && normPrefix.endsWith('/') ? normPrefix.slice(0, -1) : normPrefix
		const destPrefix = trimmedPrefix === '/' ? '' : trimmedPrefix
		const escapedSub = escapeRegex(cleanSub)
		routes.push({
			src: `^/(?!${subExclude})(.*)`,
			dest: `${destPrefix}/$1`,
			has: [{ type: 'host', value: `^${escapedSub}\\..*` }],
			continue: true,
		})
	}

	routes.push(
		{ src: '/__dev/(.*)', status: 404 },
		{ src: '/__dex/data', dest: '/api' }
	)

	if (normApiPrefix !== '/') {
		routes.push(
			{ src: normApiPrefix, dest: '/api' },
			{ src: `${normApiPrefix}/(.*)`, dest: '/api' }
		)
	} else {
		routes.push(
			{ src: '/api', dest: '/api' },
			{ src: '/api/(.*)', dest: '/api' }
		)
	}

	routes.push(
		{ handle: 'filesystem' },
		{ src: '/(.*)', dest: '/index.html' }
	)

	return {
		version: 3,
		routes,
	}
}

/**
 * Build a Dex application into Vercel Build Output API v3 format (.vercel/output).
 */
export async function dexBuildVercel(
	opts: VercelBuildOptions
): Promise<{ outputDir: string; config: VercelBuildOutputConfig }> {
	const rootDir = path.resolve(opts.rootDir)
	const defineArgs = opts.defineArgs ?? []
	const outputDir =
		opts.outDir !== undefined
			? resolveSafeSubdir(rootDir, opts.outDir, 'outDir')
			: assertSafeRelativePath(rootDir, '.vercel/output')

	const projectCfg = await loadDevProjectConfig(rootDir)
	const { outDirRel, buildDir } = resolveSafeBuildDir(rootDir, projectCfg)
	const paths = resolveProjectPaths(rootDir, projectCfg)
	const apiPrefix = normalizeApiPrefix(
		projectCfg?.apiPrefix ?? projectCfg?.api?.prefix ?? projectCfg?.api?.apiPrefix
	)
	if (apiPrefix === '/') {
		throw new Error(
			`Vercel deployment requires a non-root apiPrefix (e.g. '/api'), because '/' conflicts with static pages and SPA fallback routing.`
		)
	}
	const buildMinify =
		typeof projectCfg?.build?.minify === 'boolean' ? projectCfg.build.minify : true
	const rawSubdomains = projectCfg?.subdomains ?? projectCfg?.server?.subdomains
	const subdomains: Record<string, string> =
		rawSubdomains && typeof rawSubdomains === 'object'
			? (rawSubdomains as Record<string, string>)
			: {}

	// 1. Generate routes
	const hasPages = existsSync(path.join(rootDir, paths.pagesDir))
	const hasWebHtml = existsSync(path.join(rootDir, 'web', 'public', 'index.html'))

	if (paths.isLegacy || hasPages) {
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

	if (paths.isLegacy || hasWebHtml) {
		// 2. Prepare build directory
		await dexPrepareBuild({ rootDir })

		// 3. Prerender static pages
		if (paths.isLegacy || hasPages) {
			await dexPrerender({ rootDir })
		}

		// 4. Build CSS
		const stylesInput = path.join(rootDir, 'web', 'styles', 'index.css')
		if (existsSync(stylesInput)) {
			ensureTailwindAvailable(rootDir)
			const tailwindCmd = [
				'bun',
				'tailwindcss',
				'-i',
				'web/styles/index.css',
				'-o',
				path.posix.join(outDirRel, 'assets/styles.css'),
			]
			if (buildMinify) tailwindCmd.push('--minify')
			await runChecked(tailwindCmd, rootDir, 'tailwindcss')
		}

		// 5. Build client ESM bundle
		await dexBuildClient({ rootDir, defineArgs, minify: buildMinify })

		// 6. Content-hash busting on <outDir>/index.html and prerendered HTML files (excluding __ssg/ and __ppr/)
		const clientHash = await computeShortHash(path.join(buildDir, 'assets', 'client.js'))
		const cssHash = await computeShortHash(path.join(buildDir, 'assets', 'styles.css'))
		await updateBuildHtmlCacheBusting(buildDir, clientHash, cssHash, {
			excludePrefixes: ['assets/', '__ssg/', '__ppr/'],
		})
	} else {
		await rm(buildDir, { recursive: true, force: true })
		await mkdir(buildDir, { recursive: true })
	}

	// 7. Assemble .vercel/output structure
	await rm(outputDir, { recursive: true, force: true })
	const staticDir = path.join(outputDir, 'static')
	const funcDir = path.join(outputDir, 'functions', 'api.func')
	await mkdir(staticDir, { recursive: true })
	await mkdir(funcDir, { recursive: true })

	await copyStaticArtifacts(buildDir, staticDir)

	// Check if generated routes declare any loaders so /__dex/data can serve loader data when present
	let hasAnyLoader = false
	const routesAbs = path.join(rootDir, paths.outRoutesTs)
	if (existsSync(routesAbs)) {
		try {
			const routesMod: any = await import(pathToFileURL(routesAbs).href + `?t=${Date.now()}`)
			const routesList: any[] = Array.isArray(routesMod?.routes) ? routesMod.routes : []
			hasAnyLoader = routesList.some((r) => Boolean(r?.hasLoader))
		} catch {
			hasAnyLoader = false
		}
	}

	// 8. Bundle Elysia API routes into serverless function
	const tempEntryPath = path.join(rootDir, `.dex-vercel-api-${process.pid}-${Date.now()}.ts`)
	const apiEntryRelRaw = resolveApiEntryRel(rootDir)
	const apiEntryRel = apiEntryRelRaw ? `./${apiEntryRelRaw.split(path.sep).join('/')}` : null
	const routesImportRel = hasAnyLoader
		? `./${path.relative(rootDir, routesAbs).split(path.sep).join('/')}`
		: null

	const entryLines: string[] = [`import { Elysia } from 'elysia'`]
	if (apiEntryRel) {
		entryLines.push(`import * as apiMod from ${JSON.stringify(apiEntryRel)}`)
	}
	if (routesImportRel) {
		entryLines.push(`import { findMatchingRoute } from '@dex/router/client'`)
		entryLines.push(`import { routes as dexRoutes } from ${JSON.stringify(routesImportRel)}`)
	}
	entryLines.push(``)

	if (apiEntryRel) {
		entryLines.push(
			`const candidate: any = (apiMod as any)?.apiRoutes ?? (apiMod as any)?.api ?? (apiMod as any)?.default ?? (typeof apiMod === 'function' ? apiMod : undefined)`
		)
		entryLines.push(`const resolved = typeof candidate === 'function' ? candidate() : candidate`)
		if (apiPrefix === '/') {
			entryLines.push(`const app = resolved ? new Elysia().use(resolved) : new Elysia()`)
		} else {
			entryLines.push(
				`const app = resolved ? new Elysia().group(${JSON.stringify(apiPrefix)}, (api) => api.use(resolved)) : new Elysia()`
			)
		}
	} else {
		const healthBase = apiPrefix === '/' ? '/api' : apiPrefix
		entryLines.push(
			`const app = new Elysia()`,
			`\t.get(${JSON.stringify(`${healthBase}/v1/health`)}, () => ({ ok: true }))`,
			`\t.get(${JSON.stringify(`${healthBase}/health`)}, () => ({ ok: true }))`
		)
	}

	if (routesImportRel) {
		entryLines.push(
			``,
			`app.get('/__dex/data', async ({ request }) => {`,
			`\tconst reqUrl = new URL(request.url)`,
			`\tconst rawTarget = reqUrl.searchParams.get('path') ?? reqUrl.pathname`,
			`\tif (!rawTarget.startsWith('/') || rawTarget.startsWith('//') || rawTarget.startsWith('/\\\\')) {`,
			`\t\treturn Response.json({ error: 'Bad Path' }, { status: 400, headers: { 'cache-control': 'no-store' } })`,
			`\t}`,
			`\tlet targetUrl: URL`,
			`\ttry {`,
			`\t\ttargetUrl = new URL(rawTarget, reqUrl.origin)`,
			`\t} catch {`,
			`\t\treturn Response.json({ error: 'Bad Path' }, { status: 400, headers: { 'cache-control': 'no-store' } })`,
			`\t}`,
			`\tif (targetUrl.origin !== reqUrl.origin) {`,
			`\t\treturn Response.json({ error: 'Bad Path' }, { status: 400, headers: { 'cache-control': 'no-store' } })`,
			`\t}`,
			`\tconst match = findMatchingRoute(dexRoutes, targetUrl.pathname)`,
			`\tif (!match) {`,
			`\t\treturn Response.json({ hasLoader: false }, { status: 404, headers: { 'cache-control': 'no-store' } })`,
			`\t}`,
			`\tconst importer = match.route.importPage ?? (match.route as any).component`,
			`\tif (typeof importer !== 'function') {`,
			`\t\treturn Response.json({ hasLoader: false }, { status: 404, headers: { 'cache-control': 'no-store' } })`,
			`\t}`,
			`\tconst pageMod: any = await importer()`,
			`\tif (typeof pageMod?.loader !== 'function') {`,
			`\t\treturn Response.json({ hasLoader: false }, { headers: { 'cache-control': 'no-store' } })`,
			`\t}`,
			`\tconst data = await pageMod.loader({ params: match.params, query: targetUrl.searchParams, request, url: targetUrl })`,
			`\treturn Response.json({ hasLoader: true, data }, { headers: { 'cache-control': 'no-store' } })`,
			`})`
		)
	} else {
		entryLines.push(
			``,
			`app.get('/__dex/data', () => Response.json({ hasLoader: false }, { headers: { 'cache-control': 'no-store' } }))`
		)
	}

	entryLines.push(
		``,
		`export const fetch = (req: Request) => app.fetch(req)`,
		`export default { fetch }`,
		``
	)

	await writeFile(tempEntryPath, entryLines.join('\n'), 'utf8')
	try {
		const detectedBunBuiltins = new Set<string>()
		let apiBuildResult: Bun.BuildOutput
		try {
			apiBuildResult = await Bun.build({
				entrypoints: [tempEntryPath],
				outdir: funcDir,
				target: 'node',
				format: 'esm',
				minify: buildMinify,
				naming: {
					entry: 'index.mjs',
				},
				plugins: [
					{
						name: 'dex-detect-bun-builtins',
						setup(build) {
							build.onResolve({ filter: /^bun(:.*)?$/ }, (args) => {
								detectedBunBuiltins.add(args.path)
								return undefined
							})
						},
					},
				],
			})
		} catch (err: any) {
			const logs = Array.isArray(err?.errors) ? err.errors : []
			const details = formatBuildLogs(logs)
			const fallback = err instanceof Error ? err.message : String(err)
			throw new Error(`bun build api.func failed:\n${details || fallback}`, { cause: err })
		}
		if (!apiBuildResult.success) {
			const details = formatBuildLogs(apiBuildResult.logs)
			throw new Error(`bun build api.func failed:\n${details || 'Unknown Bun.build() error'}`)
		}

		const builtFuncPath = path.join(funcDir, 'index.mjs')
		if (existsSync(builtFuncPath)) {
			const builtCode = await readFile(builtFuncPath, 'utf8')
			for (const spec of findBunBuiltinImportsInBundle(builtCode, 'index.mjs')) {
				detectedBunBuiltins.add(spec)
			}
		}

		if (detectedBunBuiltins.size > 0) {
			const list = [...detectedBunBuiltins].sort().join(', ')
			throw new Error(
				`Vercel serverless build (${funcDir}) targets nodejs20.x, which cannot execute Bun-only builtins (${list}).\n` +
					`Fix: Replace Bun-only imports (such as "bun" or "bun:sqlite") with Node-compatible alternatives, or deploy to a Bun container host (Docker, Railway, Render).`
			)
		}
	} finally {
		await rm(tempEntryPath, { force: true })
	}

	await writeFile(
		path.join(funcDir, '.vc-config.json'),
		JSON.stringify(
			{
				runtime: 'nodejs20.x',
				handler: 'index.mjs',
				launcherType: 'Nodejs',
				shouldAddHelpers: true,
			},
			null,
			2
		) + '\n',
		'utf8'
	)

	await writeFile(
		path.join(funcDir, 'package.json'),
		JSON.stringify({ type: 'module' }, null, 2) + '\n',
		'utf8'
	)

	// 9. Write .vercel/output/config.json
	const config = buildVercelConfig(subdomains, apiPrefix)
	await writeFile(path.join(outputDir, 'config.json'), JSON.stringify(config, null, 2) + '\n', 'utf8')

	return { outputDir, config }
}
