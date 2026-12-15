import { existsSync } from 'node:fs'
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { generateFsRoutes, generateLayouts } from '@dex/router/generate'
import { assertSafeRelativePath } from '@dex/shared'
import {
	applyCacheBustingToHtml,
	computeShortHash,
	ensureTailwindAvailable,
	formatBuildLogs,
	loadDevProjectConfig,
	resolveApiEntryRel,
	resolveConfigEntryRel,
	resolveSafeBuildDir,
	resolveSafeSubdir,
	updateBuildHtmlCacheBusting,
} from '../internal'
import {
	dexBuildClient,
	dexPrepareBuild,
	dexPrerender,
	resolveGlobalLayoutPath,
	resolveProjectPaths,
} from '../tasks'
import { scanUnsupportedStaticRoutes } from './checks'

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

async function copyStaticArtifacts(
	buildDir: string,
	staticDir: string,
	opts?: {
		excludeRootIndexHtml?: boolean
		excludeHtmlPaths?: ReadonlySet<string>
		relPrefix?: string
	}
): Promise<void> {
	const relPrefix = opts?.relPrefix ?? ''
	const isRoot = relPrefix === ''
	if (isRoot) {
		await mkdir(staticDir, { recursive: true })
	}
	const entries = await readdir(buildDir, { withFileTypes: true })
	const excludeHtmlPaths = opts?.excludeHtmlPaths
	for (const entry of entries) {
		const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
		if (
			(isRoot &&
				(entry.name === '__ssg' ||
					entry.name === '__ppr' ||
					entry.name === '__dex-shell.html' ||
					entry.name === 'server' ||
					entry.name === 'server.exe' ||
					(opts?.excludeRootIndexHtml && entry.name === 'index.html'))) ||
			(!entry.isDirectory() && excludeHtmlPaths?.has(relPosix))
		) {
			continue
		}
		const src = path.join(buildDir, entry.name)
		const dest = path.join(staticDir, entry.name)
		if (entry.isDirectory() && excludeHtmlPaths && excludeHtmlPaths.size > 0) {
			const dirPrefix = `${relPosix}/`
			let hasExcludedChild = false
			for (const p of excludeHtmlPaths) {
				if (p.startsWith(dirPrefix)) {
					hasExcludedChild = true
					break
				}
			}
			if (hasExcludedChild) {
				await copyStaticArtifacts(src, dest, {
					excludeHtmlPaths,
					relPrefix: relPosix,
				})
			} else {
				await mkdir(staticDir, { recursive: true })
				await cp(src, dest, { recursive: true, force: true })
			}
		} else {
			await mkdir(staticDir, { recursive: true })
			await cp(src, dest, { recursive: true, force: true })
		}
	}
}

function buildVercelConfig(
	subdomains: Record<string, string>,
	apiPrefix = '/api',
	hasServerRoutes = false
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

	if (!hasServerRoutes) {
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
		{ src: '/(.*)', dest: hasServerRoutes ? '/api' : '/index.html' }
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
		projectCfg?.api?.prefix ?? projectCfg?.api?.apiPrefix ?? projectCfg?.apiPrefix
	)
	if (apiPrefix === '/') {
		throw new Error(
			`Vercel deployment requires a non-root apiPrefix (e.g. '/api'), because '/' conflicts with static pages and SPA fallback routing.`
		)
	}
	const buildMinify =
		typeof projectCfg?.build?.minify === 'boolean' ? projectCfg.build.minify : true
	const rawSubdomains = projectCfg?.server?.subdomains ?? projectCfg?.subdomains
	const subdomains: Record<string, string> =
		rawSubdomains && typeof rawSubdomains === 'object'
			? (rawSubdomains as Record<string, string>)
			: {}

	// 1. Generate routes
	const hasPages = existsSync(path.join(rootDir, paths.pagesDir))
	const hasWebHtml = existsSync(path.join(rootDir, 'web', 'public', 'index.html'))

	if (hasPages) {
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

	let cleanShellHtml: string | null = null
	let clientHash: string | null = null
	let cssHash: string | null = null

	if (hasPages || hasWebHtml) {
		// 2. Prepare build directory
		await dexPrepareBuild({ rootDir })

		// Capture clean shell HTML before dexPrerender overwrites <outDir>/index.html with SSG output
		const preparedIndexHtml = path.join(buildDir, 'index.html')
		if (existsSync(preparedIndexHtml)) {
			cleanShellHtml = await readFile(preparedIndexHtml, 'utf8')
		}

		// 3. Prerender static pages
		if (hasPages) {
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

		// 6. Content-hash busting on <outDir>/index.html and prerendered HTML files (including __ssg/ and __ppr/)
		clientHash = await computeShortHash(path.join(buildDir, 'assets', 'client.js'))
		cssHash = await computeShortHash(path.join(buildDir, 'assets', 'styles.css'))
		await updateBuildHtmlCacheBusting(buildDir, clientHash, cssHash, {
			excludePrefixes: ['assets/'],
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

	// Check if SSR/ISR/PPR routes exist so we can mount createDexRenderer + dexSpaFallback on bun1.x
	const staticScan = await scanUnsupportedStaticRoutes(rootDir, projectCfg)
	const hasServerRoutes =
		Boolean(staticScan.defaultStrategy) || staticScan.pages.length > 0
	const hasSubdomains = Object.entries(subdomains).some(
		([sub, prefix]) => sub.trim().length > 0 && typeof prefix === 'string' && prefix.trim().length > 0
	)
	let excludeHtmlPaths: Set<string> | undefined
	if (hasServerRoutes && hasSubdomains) {
		excludeHtmlPaths = new Set<string>(['index.html'])
		const buildSsgDir = path.join(buildDir, '__ssg')
		if (existsSync(buildSsgDir)) {
			const glob = new Bun.Glob('**/*.html')
			for await (const rel of glob.scan({ cwd: buildSsgDir, onlyFiles: true })) {
				excludeHtmlPaths.add(rel.split(path.sep).join('/'))
			}
		}
	}
	const excludeRootIndexHtml =
		Boolean(excludeHtmlPaths) ||
		(hasServerRoutes && !existsSync(path.join(buildDir, '__ssg', 'index.html')))

	await copyStaticArtifacts(buildDir, staticDir, { excludeRootIndexHtml, excludeHtmlPaths })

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

	const buildIndexHtml = path.join(buildDir, 'index.html')
	const mountSsrRenderer = hasServerRoutes && existsSync(routesAbs) && (cleanShellHtml !== null || existsSync(buildIndexHtml))
	if (mountSsrRenderer) {
		const runtimeDir = path.join(funcDir, '__dex')
		await mkdir(runtimeDir, { recursive: true })
		if (cleanShellHtml !== null) {
			await writeFile(
				path.join(runtimeDir, 'index.html'),
				applyCacheBustingToHtml(cleanShellHtml, clientHash, cssHash),
				'utf8'
			)
		} else {
			await cp(buildIndexHtml, path.join(runtimeDir, 'index.html'), { force: true })
		}
		const buildPprDir = path.join(buildDir, '__ppr')
		if (existsSync(buildPprDir)) {
			await cp(buildPprDir, path.join(runtimeDir, '__ppr'), { recursive: true, force: true })
		}
		const buildSsgDir = path.join(buildDir, '__ssg')
		if (existsSync(buildSsgDir)) {
			await cp(buildSsgDir, path.join(runtimeDir, '__ssg'), { recursive: true, force: true })
		}
	}

	// 8. Bundle Elysia API routes into serverless function (targeting native bun1.x)
	const tempEntryPath = path.join(rootDir, `.dex-vercel-api-${process.pid}-${Date.now()}.ts`)
	const apiEntryRelRaw = resolveApiEntryRel(rootDir)
	const apiEntryRel = apiEntryRelRaw ? `./${apiEntryRelRaw.split(path.sep).join('/')}` : null
	const shouldImportRoutes = mountSsrRenderer || hasAnyLoader
	const routesImportRel = shouldImportRoutes
		? `./${path.relative(rootDir, routesAbs).split(path.sep).join('/')}`
		: null
	const layoutsAbs = path.join(rootDir, paths.outLayoutsTs)
	const layoutsImportRel =
		mountSsrRenderer && existsSync(layoutsAbs)
			? `./${path.relative(rootDir, layoutsAbs).split(path.sep).join('/')}`
			: null
	const globalLayoutRelRaw = mountSsrRenderer
		? resolveGlobalLayoutPath(rootDir, paths.layoutsDir)
		: null
	const globalLayoutImportRel = globalLayoutRelRaw
		? `./${globalLayoutRelRaw.split(path.sep).join('/')}`
		: null

	const serverTrustProxy = projectCfg?.server?.trustProxy
	const configEntryRelRaw = resolveConfigEntryRel(rootDir)
	const configImportRel = configEntryRelRaw
		? `./${configEntryRelRaw.split(path.sep).join('/')}`
		: null
	const hasCsrfSupport = Boolean(configImportRel) || Boolean(projectCfg?.server?.csrf)

	const serverImports = mountSsrRenderer
		? ['createDexRenderer', 'createLogger', 'dexLoggerPlugin', 'dexSpaFallback', 'setDefaultLogger']
		: ['createLogger', 'dexLoggerPlugin', 'setDefaultLogger']
	if (hasCsrfSupport) {
		serverImports.push('dexCsrf')
	}
	serverImports.sort()

	const entryLines: string[] = [
		`import { Elysia } from 'elysia'`,
		`import { ${serverImports.join(', ')} } from '@dex/server'`,
	]
	if (mountSsrRenderer) {
		entryLines.push(`import path from 'node:path'`)
		entryLines.push(`import { fileURLToPath } from 'node:url'`)
	}
	if (configImportRel) {
		entryLines.push(`import * as dexCfgMod from ${JSON.stringify(configImportRel)}`)
	}
	if (apiEntryRel) {
		entryLines.push(`import * as apiMod from ${JSON.stringify(apiEntryRel)}`)
	}
	if (routesImportRel) {
		if (!mountSsrRenderer) {
			entryLines.push(`import { findMatchingRoute } from '@dex/router/client'`)
		}
		entryLines.push(`import { routes as dexRoutes } from ${JSON.stringify(routesImportRel)}`)
	}
	if (layoutsImportRel) {
		entryLines.push(`import { layouts as dexLayouts } from ${JSON.stringify(layoutsImportRel)}`)
	}
	if (globalLayoutImportRel) {
		entryLines.push(`import * as globalLayoutMod from ${JSON.stringify(globalLayoutImportRel)}`)
	}
	entryLines.push(``)

	const rawLogLevel =
		typeof projectCfg?.server?.logging === 'object' && projectCfg.server.logging
			? projectCfg.server.logging.level
			: undefined
	const logLevelPart =
		rawLogLevel === 'debug' || rawLogLevel === 'info' || rawLogLevel === 'warn' || rawLogLevel === 'error'
			? `level: ${JSON.stringify(rawLogLevel)}, `
			: ''

	entryLines.push(
		`const dexLogger = createLogger({ ${logLevelPart}format: 'json', file: false })`,
		`setDefaultLogger(dexLogger)`,
		``
	)

	if (hasCsrfSupport) {
		if (configImportRel) {
			entryLines.push(
				`const dexRuntimeCfg: any = (dexCfgMod as any)?.default ?? (dexCfgMod as any)?.dexConfig ?? (dexCfgMod as any)?.config ?? {}`,
				`const rawRuntimeCsrf = dexRuntimeCfg?.server?.csrf`,
				`const runtimeTrustProxy = dexRuntimeCfg?.server?.trustProxy`,
				`const runtimeCsrfOpts = rawRuntimeCsrf ? { ...(runtimeTrustProxy !== undefined ? { trustProxy: runtimeTrustProxy } : {}), ...(typeof rawRuntimeCsrf === 'object' && rawRuntimeCsrf !== null ? rawRuntimeCsrf : {}) } : null`
			)
		} else {
			const fallbackTrust = serverTrustProxy !== undefined ? { trustProxy: serverTrustProxy } : {}
			entryLines.push(`const runtimeCsrfOpts = ${JSON.stringify(fallbackTrust)}`)
		}
	}

	const loggerOptsExpr =
		serverTrustProxy !== undefined
			? `{ logger: dexLogger, trustProxy: ${JSON.stringify(serverTrustProxy)} }`
			: `{ logger: dexLogger }`

	if (apiEntryRel) {
		entryLines.push(
			`const candidate: any = (apiMod as any)?.apiRoutes ?? (apiMod as any)?.api ?? (apiMod as any)?.default ?? (typeof apiMod === 'function' ? apiMod : undefined)`
		)
		entryLines.push(`const resolved = typeof candidate === 'function' ? candidate() : candidate`)
		entryLines.push(`let baseApp: any = new Elysia().use(dexLoggerPlugin(${loggerOptsExpr}))`)
		if (hasCsrfSupport) {
			entryLines.push(`if (runtimeCsrfOpts) { baseApp = baseApp.use(dexCsrf(runtimeCsrfOpts)) }`)
		}
		if (apiPrefix === '/') {
			entryLines.push(`const app = resolved ? baseApp.use(resolved) : baseApp`)
		} else {
			entryLines.push(
				`const app = resolved ? baseApp.group(${JSON.stringify(apiPrefix)}, (api: any) => api.use(resolved)) : baseApp`
			)
		}
	} else {
		const healthBase = apiPrefix === '/' ? '/api' : apiPrefix
		entryLines.push(`let app: any = new Elysia().use(dexLoggerPlugin(${loggerOptsExpr}))`)
		if (hasCsrfSupport) {
			entryLines.push(`if (runtimeCsrfOpts) { app = app.use(dexCsrf(runtimeCsrfOpts)) }`)
		}
		entryLines.push(
			`app = app`,
			`\t.get(${JSON.stringify(`${healthBase}/v1/health`)}, () => ({ ok: true }))`,
			`\t.get(${JSON.stringify(`${healthBase}/health`)}, () => ({ ok: true }))`
		)
	}

	if (mountSsrRenderer) {
		const defaultStrategy = projectCfg?.build?.renderStrategy ?? projectCfg?.renderStrategy
		const fonts = projectCfg?.server?.fonts ?? projectCfg?.fonts
		const allowedHosts = Array.isArray(projectCfg?.server?.allowedHosts)
			? projectCfg.server.allowedHosts
			: undefined
		const hasAllowedHosts = Boolean(allowedHosts && allowedHosts.length > 0)
		const trustProxy = hasAllowedHosts ? projectCfg?.server?.trustProxy : undefined
		const ssrSubdomains = hasAllowedHosts ? subdomains : {}

		entryLines.push(
			``,
			`const funcDir = import.meta.dir ?? path.dirname(fileURLToPath(import.meta.url))`,
			`const runtimeDir = path.join(funcDir, '__dex')`,
			`const indexHtmlPath = path.join(runtimeDir, 'index.html')`,
			globalLayoutImportRel
				? `const GlobalLayout = (globalLayoutMod as any)?.default ?? globalLayoutMod`
				: `const GlobalLayout = undefined`,
			`const renderer = createDexRenderer({`,
			`\troutes: dexRoutes,`,
			layoutsImportRel ? `\tlayouts: dexLayouts,` : `\tlayouts: undefined,`,
			`\tGlobalLayout,`,
			`\tindexHtmlPath,`,
			defaultStrategy ? `\tdefaultStrategy: ${JSON.stringify(defaultStrategy)},` : `\tdefaultStrategy: undefined,`,
			fonts ? `\tfonts: ${JSON.stringify(fonts)},` : `\tfonts: undefined,`,
			`\tpprDir: path.join(runtimeDir, '__ppr'),`,
			`})`,
			`app.use(dexSpaFallback({`,
			`\tindexHtmlPath,`,
			`\tssgDir: path.join(runtimeDir, '__ssg'),`,
			`\tsubdomains: ${JSON.stringify(ssrSubdomains)},`,
			fonts ? `\tfonts: ${JSON.stringify(fonts)},` : `\tfonts: {},`,
			...(trustProxy !== undefined ? [`\ttrustProxy: ${JSON.stringify(trustProxy)},`] : []),
			...(hasAllowedHosts ? [`\tallowedHosts: ${JSON.stringify(allowedHosts)},`] : []),
			`\trenderRoute: renderer.renderRoute,`,
			`\tloadRouteData: renderer.loadRouteData,`,
			`}))`
		)
	} else if (routesImportRel) {
		entryLines.push(
			``,
			`app.get('/__dex/data', async ({ request }) => {`,
			`\tconst reqUrl = new URL(request.url)`,
			`\tconst rawTarget = reqUrl.searchParams.get('path')`,
			`\tif (!rawTarget || !rawTarget.startsWith('/') || rawTarget.startsWith('//') || rawTarget.includes('\\\\') || rawTarget.includes('\\0')) {`,
			`\t\treturn Response.json({ error: 'Bad Path' }, { status: 400, headers: { 'cache-control': 'no-store' } })`,
			`\t}`,
			`\tconst rawPathname = rawTarget.split(/[?#]/)[0] || '/'`,
			`\tfor (const seg of rawPathname.split('/').filter(Boolean)) {`,
			`\t\tlet dec: string`,
			`\t\ttry {`,
			`\t\t\tdec = decodeURIComponent(seg)`,
			`\t\t} catch {`,
			`\t\t\treturn Response.json({ error: 'Bad Path' }, { status: 400, headers: { 'cache-control': 'no-store' } })`,
			`\t\t}`,
			`\t\tif (seg === '.' || seg === '..' || dec === '.' || dec === '..' || dec.includes('\\\\') || dec.includes('\\0') || dec.includes('/')) {`,
			`\t\t\treturn Response.json({ error: 'Bad Path' }, { status: 400, headers: { 'cache-control': 'no-store' } })`,
			`\t\t}`,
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
			`\ttry {`,
			`\t\tconst pageMod: any = await importer()`,
			`\t\tif (typeof pageMod?.loader !== 'function') {`,
			`\t\t\treturn Response.json({ hasLoader: false }, { headers: { 'cache-control': 'no-store' } })`,
			`\t\t}`,
			`\t\tconst cookies = new Bun.CookieMap(request.headers.get('cookie') ?? '')`,
			`\t\tconst data = await pageMod.loader({ params: match.params, query: targetUrl.searchParams, request, url: targetUrl, cookies })`,
			`\t\treturn Response.json({ hasLoader: true, data }, { headers: { 'cache-control': 'no-store' } })`,
			`\t} catch (err) {`,
			`\t\tdexLogger.error('__dex/data loader failed', { error: err instanceof Error ? err.message : String(err) })`,
			`\t\treturn Response.json({ error: 'Internal Server Error' }, { status: 500, headers: { 'cache-control': 'no-store' } })`,
			`\t}`,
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
		let apiBuildResult: Bun.BuildOutput
		try {
			apiBuildResult = await Bun.build({
				entrypoints: [tempEntryPath],
				outdir: funcDir,
				target: 'bun',
				format: 'esm',
				minify: buildMinify,
				naming: {
					entry: 'index.mjs',
				},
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
	} finally {
		await rm(tempEntryPath, { force: true })
	}

	await writeFile(
		path.join(funcDir, '.vc-config.json'),
		JSON.stringify(
			{
				runtime: 'bun1.x',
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
	const config = buildVercelConfig(subdomains, apiPrefix, hasServerRoutes)
	await writeFile(path.join(outputDir, 'config.json'), JSON.stringify(config, null, 2) + '\n', 'utf8')

	return { outputDir, config }
}
