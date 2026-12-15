import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Elysia } from 'elysia'
import { generateIndexHtml, injectDevReloadScript } from '@dex/shared'
import * as dexServer from '@dex/server'
import {
	createDexRenderer,
	dexAssetsRoute,
	dexDevReloadRouter,
	dexPrettyLogger,
	dexSpaFallback,
	listenOnAvailablePort,
	registerGracefulShutdown,
} from '@dex/server'
import { loadProjectConfig, type DexCoreConfig } from './config'
import { runPluginHook } from './plugins'
import {
	API_ENTRY_CANDIDATES,
	loggerCleanups,
	mountApiRoutes,
	mountServerLogger,
	resolveApiEntry,
} from './server-shared'

function collectFilesInDir(dir: string): string[] {
	if (!existsSync(dir)) return []
	const out: string[] = []
	try {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const abs = path.join(dir, entry.name)
			if (entry.isDirectory()) {
				out.push(...collectFilesInDir(abs))
			} else if (entry.isFile()) {
				out.push(abs)
			}
		}
	} catch {
		// ignore unreadable directories during error recovery
	}
	return out
}

function escapeHtml(val: string): string {
	return val
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;')
}

function formatDevError(err: unknown): {
	message: string
	stack: string
	fix: string
	docsUrl: string
	logText: string
} {
	const rawMessage = err instanceof Error ? err.message : String(err)
	const lines = rawMessage.split('\n')
	const fixLine = lines.find((l) => l.startsWith('Fix:'))
	const docsLine = lines.find((l) => l.startsWith('Docs:'))

	const docsMatch = rawMessage.match(/https:\/\/framework\.dexx\.systems\/[^\s)]+/)
	const docsUrl = docsLine ? docsLine.replace(/^Docs:\s*/, '').trim() : (docsMatch?.[0] ?? 'https://framework.dexx.systems/docs/configuration')
	const fix = fixLine
		? fixLine.replace(/^Fix:\s*/, '').trim()
		: 'Check the file shown in the error details below, fix the syntax or export issue, and save to reload.'

	const message = lines
		.filter((l) => !l.startsWith('Fix:') && !l.startsWith('Docs:'))
		.join('\n')
		.trim()

	const stackParts: string[] = []
	if (err instanceof Error && err.stack) {
		stackParts.push(err.stack)
		const cause = (err as Error & { cause?: unknown }).cause
		if (cause instanceof Error && cause.stack) {
			stackParts.push(`Caused by: ${cause.stack}`)
		} else if (cause !== undefined) {
			stackParts.push(`Caused by: ${String(cause)}`)
		}
	} else {
		stackParts.push(rawMessage)
	}
	const stack = stackParts.join('\n\n')
	const logText = `[dex-dev] Initialization error:\n${rawMessage}\n${stack}\nFix: ${fix}\nDocs: ${docsUrl}`

	return { message, stack, fix, docsUrl, logText }
}

const ERROR_WATCH_FILE_CANDIDATES = [
	'config/core/index.ts',
	'config/core/index.js',
	'config/core/index.mjs',
	'config/core/index.json',
	'.dex/generated/routes.ts',
	'.dex/generated/layouts.ts',
	...API_ENTRY_CANDIDATES,
	'web/layouts/global.tsx',
	'web/layouts/global.ts',
] as const

function buildDevErrorApp(err: unknown, rootDir: string) {
	const info = formatDevError(err)
	console.error(info.logText)

	const apiDir = path.join(rootDir, 'routes', 'api')
	const layoutsDir = path.join(rootDir, 'web', 'layouts')
	const watchDirs = [
		path.join(rootDir, 'config', 'core'),
		path.join(rootDir, '.dex', 'generated'),
		apiDir,
		layoutsDir,
	]
	const watchFiles = Array.from(
		new Set([
			...ERROR_WATCH_FILE_CANDIDATES.map((rel) => path.join(rootDir, rel)).filter((abs) => existsSync(abs)),
			...collectFilesInDir(apiDir),
			...collectFilesInDir(layoutsDir),
		])
	)

	const html = `<!doctype html>
<html lang="en">
<head>
	<meta charset="UTF-8" />
	<meta name="viewport" content="width=device-width, initial-scale=1.0" />
	<title>Dex Dev Error</title>
	<style>
		body { font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background: #111827; color: #f9fafb; margin: 0; padding: 2rem; line-height: 1.5; }
		.card { max-width: 860px; margin: 0 auto; background: #1f2937; border: 1px solid #ef4444; border-radius: 10px; padding: 1.5rem; }
		.badge { display: inline-block; background: #7f1d1d; color: #fecaca; font-size: 0.75rem; font-weight: 700; padding: 0.2rem 0.6rem; border-radius: 999px; letter-spacing: 0.04em; text-transform: uppercase; }
		h1 { margin: 0.75rem 0 1rem; font-size: 1.35rem; color: #fca5a5; }
		.box { background: #111827; border: 1px solid #374151; border-radius: 8px; padding: 1rem; margin: 1rem 0; }
		.label { font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.05em; color: #9ca3af; margin-bottom: 0.35rem; font-weight: 600; }
		pre { margin: 0; white-space: pre-wrap; word-break: break-word; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 0.875rem; color: #e5e7eb; }
		a { color: #60a5fa; text-decoration: underline; }
	</style>
</head>
<body>
	<div class="card">
		<span class="badge">500 · Dev Server Error</span>
		<h1>Failed to initialize Dex dev server</h1>
		<div class="box">
			<div class="label">Error</div>
			<pre>${escapeHtml(info.message)}</pre>
		</div>
		<div class="box">
			<div class="label">Suggested Fix</div>
			<p style="margin:0">${escapeHtml(info.fix)}</p>
			<p style="margin:0.5rem 0 0">Docs: <a href="${escapeHtml(info.docsUrl)}" target="_blank" rel="noreferrer">${escapeHtml(info.docsUrl)}</a></p>
		</div>
		<div class="box">
			<div class="label">Stack Trace</div>
			<pre>${escapeHtml(info.stack)}</pre>
		</div>
	</div>
	<script>
		(() => {
			try {
				const es = new EventSource('/__dev/reload')
				es.addEventListener('reload', () => location.reload())
			} catch {}
		})()
	</script>
</body>
</html>`

	return new Elysia()
		.use(dexPrettyLogger({ ignore: (p) => p === '/__dev/reload' }))
		.use(dexDevReloadRouter({ watchFiles, watchDirs }))
		.all('*', ({ set }) => {
			set.status = 500
			return new Response(html, {
				status: 500,
				headers: {
					'content-type': 'text/html; charset=utf-8',
					'cache-control': 'no-store',
				},
			})
		})
}

const DEV_LOGGER_IGNORE = (p: string) => p === '/__dev/reload' || p === '/__dev/console'
let apiImportSeq = 0

/**
 * Compose the Elysia dev server for a Dex project with opt-in API and frontend mounting.
 */
export async function createDevServer(
	rootDir = process.cwd(),
	opts?: { preloadedConfig?: DexCoreConfig; configError?: unknown }
): Promise<any> {
	const resolvedRoot = path.resolve(rootDir)
	let cleanupServerLogger: (() => void) | undefined

	try {
		if (opts && 'configError' in opts && opts.configError !== undefined) {
			throw opts.configError
		}
		const config = opts?.preloadedConfig ?? (await loadProjectConfig(resolvedRoot))

		const mounted = mountServerLogger(new Elysia(), resolvedRoot, config.server?.logging, {
			ignore: DEV_LOGGER_IGNORE,
		})
		let app: any = mounted.app
		cleanupServerLogger = mounted.cleanup

		const serverExtras = dexServer as Record<string, any>
		if (typeof serverExtras.dexDevConsoleRouter === 'function') {
			app = app.use(serverExtras.dexDevConsoleRouter())
		}

		if (config.server?.csrf && typeof serverExtras.dexCsrf === 'function') {
			app = app.use(
				serverExtras.dexCsrf({
					trustProxy: config.server?.trustProxy,
					...(typeof config.server.csrf === 'object' ? config.server.csrf : {}),
				})
			)
		}

		const apiEntry = resolveApiEntry(resolvedRoot)
		if (apiEntry) {
			const mtimeMs = statSync(apiEntry).mtimeMs
			const apiMod: any = await import(`${pathToFileURL(apiEntry).href}?t=${mtimeMs}-${++apiImportSeq}`)
			app = mountApiRoutes(app, apiMod, config.api?.prefix ?? config.api?.apiPrefix)
		}

		const apiOnly = process.env.DEX_API_ONLY === '1' || process.env.DEX_API_ONLY === 'true'
		const generatedIndexHtmlPath = path.join(resolvedRoot, '.dex', 'generated', 'index.html')
		const publicIndexHtmlPath = path.join(resolvedRoot, 'web', 'public', 'index.html')
		const assetsDir = path.join(resolvedRoot, '.dex', 'generated', 'assets')
		const publicDir = path.join(resolvedRoot, 'web', 'public')
		const pagesDirRel = config.router?.pagesDir ?? 'web/pages'
		const routesPath = path.join(resolvedRoot, config.router?.outRoutesTs ?? '.dex/generated/routes.ts')
		const hasWebApp =
			existsSync(generatedIndexHtmlPath) ||
			existsSync(publicIndexHtmlPath) ||
			existsSync(path.join(resolvedRoot, pagesDirRel)) ||
			existsSync(routesPath)

		if (!apiOnly && hasWebApp) {
			mkdirSync(path.dirname(generatedIndexHtmlPath), { recursive: true })
			const hasStyles = existsSync(path.join(resolvedRoot, 'web', 'styles', 'index.css'))
			const devHtml = existsSync(publicIndexHtmlPath)
				? injectDevReloadScript(readFileSync(publicIndexHtmlPath, 'utf8'))
				: generateIndexHtml({ dev: true, hasStyles })
			let existingHtml: string | undefined
			try {
				if (existsSync(generatedIndexHtmlPath)) {
					existingHtml = readFileSync(generatedIndexHtmlPath, 'utf8')
				}
			} catch {
				// fall through and rewrite
			}
			if (existingHtml !== devHtml) {
				writeFileSync(generatedIndexHtmlPath, devHtml, 'utf8')
			}
			const indexHtmlPath = generatedIndexHtmlPath

			const watchFiles = (
				config.server?.watchFiles && config.server.watchFiles.length > 0
					? config.server.watchFiles
					: ['.dex/generated/assets/client.js', '.dex/generated/assets/styles.css']
			).map((p) => path.resolve(resolvedRoot, p))

			const watchDirs = (
				config.server?.watchDirs && config.server.watchDirs.length > 0
					? config.server.watchDirs
					: ['.dex/generated/assets']
			).map((p) => path.resolve(resolvedRoot, p))

			const effectiveRenderStrategy = config.build?.renderStrategy ?? config.renderStrategy
			const effectiveFonts = config.server?.fonts ?? config.fonts
			const effectiveSubdomains = config.server?.subdomains ?? config.subdomains

			let renderRoute: any = undefined
			let loadRouteData: any = undefined
			if (existsSync(routesPath)) {
				const routesMod: any = await import(`${pathToFileURL(routesPath).href}?t=${Date.now()}`)
				const routes = routesMod?.routes
				if (Array.isArray(routes) && routes.length > 0) {
					let layouts: Record<string, () => Promise<any>> | undefined
					const layoutsPath = path.join(resolvedRoot, config.router?.outLayoutsTs ?? '.dex/generated/layouts.ts')
					if (existsSync(layoutsPath)) {
						const layoutsMod: any = await import(`${pathToFileURL(layoutsPath).href}?t=${Date.now()}`)
						layouts = layoutsMod?.layouts
					}
					let GlobalLayout: any
					for (const rel of ['web/layouts/global.tsx', 'web/layouts/global.ts']) {
						const glPath = path.join(resolvedRoot, rel)
						if (existsSync(glPath)) {
							const glMod: any = await import(`${pathToFileURL(glPath).href}?t=${Date.now()}`)
							GlobalLayout = glMod?.default ?? glMod
							break
						}
					}
					const renderer = createDexRenderer({
						routes,
						layouts,
						GlobalLayout,
						indexHtmlPath,
						defaultStrategy: effectiveRenderStrategy,
						fonts: effectiveFonts,
					})
					renderRoute = renderer.renderRoute
					loadRouteData = renderer.loadRouteData
				}
			}

			app = app
				.use(
					dexAssetsRoute({
						assetsDir,
						publicDir,
						apiPrefix: config.api?.prefix ?? config.api?.apiPrefix,
					})
				)
				.use(dexDevReloadRouter({ watchFiles, watchDirs }))
				.use(
					dexSpaFallback({
						indexHtmlPath,
						subdomains: effectiveSubdomains ?? {},
						fonts: effectiveFonts ?? {},
						trustProxy: config.server?.trustProxy,
						allowedHosts: config.server?.allowedHosts,
						injectDevConsole: true,
						renderRoute,
						loadRouteData,
					})
				)
		}

		app = await runPluginHook(config.plugins, 'onServer', app, { rootDir: resolvedRoot, mode: 'dev' })
		if (cleanupServerLogger && app && typeof app === 'object') {
			loggerCleanups.set(app, cleanupServerLogger)
		}
		return app
	} catch (err) {
		cleanupServerLogger?.()
		return buildDevErrorApp(err, resolvedRoot)
	}
}

/**
 * Create and start listening with the Dex dev server on an available port.
 */
export async function startDevServer(rootDir = process.cwd()): Promise<any> {
	const resolvedRoot = path.resolve(rootDir)
	let config: DexCoreConfig = {}
	let preloadedConfig: DexCoreConfig | undefined
	let configError: unknown
	try {
		config = await loadProjectConfig(resolvedRoot)
		preloadedConfig = config
	} catch (err) {
		configError = err
		// createDevServer logs the config error and serves a dev error page while staying alive
	}
	const app = await createDevServer(resolvedRoot, { preloadedConfig, configError })

	let port: number
	const basePort = Number(process.env.PORT ?? config.server?.port ?? config.port ?? 7990)
	try {
		if (!Number.isFinite(basePort) || basePort <= 0) {
			throw new Error(`Invalid PORT: ${process.env.PORT ?? config.server?.port ?? config.port}`)
		}

		port = listenOnAvailablePort(app, basePort)
	} catch (err) {
		loggerCleanups.get(app)?.()
		throw err
	}
	registerGracefulShutdown(app)
	if (port !== basePort) {
		console.log(`Port ${basePort} is in use. Using ${port} instead.`)
	}

	console.log(`Dex dev server running at http://${app.server?.hostname ?? 'localhost'}:${app.server?.port ?? port}`)
	return app
}

if (import.meta.main) {
	await startDevServer(process.cwd())
}
