import { existsSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Elysia } from 'elysia'
import * as dexServer from '@dex/server'
import {
	createDexRenderer,
	createLogger,
	dexAssetsRoute,
	dexLoggerPlugin,
	dexPrettyLogger,
	dexSpaFallback,
	installConsoleCapture,
	installFetchLogging,
	listenOnAvailablePort,
	registerGracefulShutdown,
	setDefaultLogger,
} from '@dex/server'
import { loadProjectConfig, normalizeConfig, type DexCoreConfig, type DexServerConfig } from './config'
import { runPluginHook } from './plugins'

const API_ENTRY_CANDIDATES = [
	'routes/api/index.ts',
	'routes/api/index.js',
	'routes/api.ts',
	'routes/api.js',
] as const

function resolveApiEntry(rootDir: string): string | null {
	for (const rel of API_ENTRY_CANDIDATES) {
		const abs = path.join(rootDir, rel)
		if (existsSync(abs)) return abs
	}
	return null
}

function resolveProdRoot(explicitRootDir?: string): { rootDir: string; compiledBuildDir?: string } {
	if (explicitRootDir) {
		return { rootDir: path.resolve(explicitRootDir) }
	}

	const execBase = path.basename(process.execPath || '')
	const isCompiledBinary = execBase !== '' && execBase !== 'bun' && execBase !== 'bun.exe'
	if (isCompiledBinary) {
		const exeDir = path.dirname(process.execPath)
		if (
			existsSync(path.join(exeDir, 'index.html')) ||
			existsSync(path.join(exeDir, 'assets')) ||
			existsSync(path.join(exeDir, '__ssg')) ||
			existsSync(path.join(exeDir, '__ppr'))
		) {
			return { rootDir: path.dirname(exeDir), compiledBuildDir: exeDir }
		}
	}

	return { rootDir: path.resolve(process.cwd()) }
}

export type ProdServerOptions = {
	rootDir?: string
	config?: DexCoreConfig
	apiModule?: any
	routes?: any[]
	layouts?: Record<string, () => Promise<any>>
	GlobalLayout?: any
}

function normalizeProdServerArgs(rootDirOrOpts?: string | ProdServerOptions): ProdServerOptions {
	if (typeof rootDirOrOpts === 'string') {
		return { rootDir: rootDirOrOpts }
	}
	return rootDirOrOpts ?? {}
}

const loggerCleanups = new WeakMap<object, () => void>()

function mountServerLogger(
	app: any,
	resolvedRoot: string,
	logging: DexServerConfig['logging']
): { app: any; cleanup: () => void } {
	if (!logging) {
		setDefaultLogger(null)
		return {
			app: app.use(dexPrettyLogger()),
			cleanup: () => {},
		}
	}
	const opts = typeof logging === 'object' ? logging : {}
	const logDir = opts.dir ? path.resolve(resolvedRoot, opts.dir) : path.join(resolvedRoot, 'logs')
	const serverLogger = createLogger({
		level: opts.level,
		format: opts.format,
		file: opts.file ?? true,
		dir: logDir,
		maxSizeBytes: opts.maxSizeBytes,
		maxFiles: opts.maxFiles,
	})
	const cleanups: Array<() => void> = []
	let cleaned = false
	const cleanup = () => {
		if (cleaned) return
		cleaned = true
		for (let i = cleanups.length - 1; i >= 0; i--) {
			try {
				cleanups[i]!()
			} catch {
				// ignore cleanup errors
			}
		}
		setDefaultLogger(null)
		try {
			serverLogger.close()
		} catch {
			// ignore close errors
		}
	}

	try {
		setDefaultLogger(serverLogger)
		if (opts.captureConsole) {
			cleanups.push(installConsoleCapture(serverLogger))
		}
		if (opts.logFetch) {
			cleanups.push(installFetchLogging(serverLogger))
		}
		const mountedApp = app
			.use(dexLoggerPlugin({ logger: serverLogger }))
			.onStop(cleanup)
		return { app: mountedApp, cleanup }
	} catch (err) {
		cleanup()
		throw err
	}
}

/**
 * Compose the Elysia production server for a Dex project with opt-in API and static build mounting.
 */
export async function createProdServer(rootDirOrOpts?: string | ProdServerOptions): Promise<any> {
	const opts = normalizeProdServerArgs(rootDirOrOpts)
	const resolved = resolveProdRoot(opts.rootDir)
	const resolvedRoot = resolved.rootDir
	const config = opts.config ? normalizeConfig(opts.config) : await loadProjectConfig(resolvedRoot)

	let cleanupServerLogger: (() => void) | undefined
	try {
		const mounted = mountServerLogger(new Elysia(), resolvedRoot, config.server?.logging)
		let app: any = mounted.app
		cleanupServerLogger = mounted.cleanup

	const serverExtras = dexServer as Record<string, any>
	if (config.server?.compression !== false && typeof serverExtras.dexCompression === 'function') {
		app = app.use(
			serverExtras.dexCompression(
				typeof config.server?.compression === 'object' ? config.server.compression : {}
			)
		)
	}

	if (config.server?.csrf && typeof serverExtras.dexCsrf === 'function') {
		app = app.use(
			serverExtras.dexCsrf(typeof config.server.csrf === 'object' ? config.server.csrf : {})
		)
	}

	let apiMod: any = opts.apiModule
	if (!apiMod) {
		const apiEntry = resolveApiEntry(resolvedRoot)
		if (apiEntry) {
			apiMod = await import(pathToFileURL(apiEntry).href)
		}
	}
	if (apiMod) {
		const apiRoutes =
			apiMod?.apiRoutes ?? apiMod?.api ?? apiMod?.default ?? (typeof apiMod === 'function' ? apiMod : undefined)
		const apiPrefix = config.apiPrefix ?? config.api?.prefix ?? '/api'
		if (typeof apiRoutes === 'function') {
			app = app.group(apiPrefix, (api: any) => api.use(apiRoutes()))
		} else if (apiRoutes) {
			app = app.group(apiPrefix, (api: any) => api.use(apiRoutes))
		}
	}

	const apiOnly = process.env.DEX_API_ONLY === '1' || process.env.DEX_API_ONLY === 'true'
	const buildDir = resolved.compiledBuildDir ?? path.resolve(resolvedRoot, config.build?.outDir ?? 'build')
	const assetsDir = path.join(buildDir, 'assets')
	const indexHtmlPath = path.join(buildDir, 'index.html')
	const ssgDir = path.join(buildDir, '__ssg')

	if (!apiOnly && existsSync(assetsDir)) {
		app = app.use(dexAssetsRoute({ assetsDir }))
	}

	const requiresServerRoutes =
		config.renderStrategy === 'ssr' || config.renderStrategy === 'isr' || config.renderStrategy === 'ppr'

	if (!apiOnly && existsSync(indexHtmlPath)) {
		let routes = opts.routes
		let layouts = opts.layouts
		let GlobalLayout = opts.GlobalLayout
		if (!routes) {
			const routesPath = path.join(resolvedRoot, config.outRoutesTs ?? '.dex/generated/routes.ts')
			if (existsSync(routesPath)) {
				try {
					const routesMod: any = await import(pathToFileURL(routesPath).href)
					routes = routesMod?.routes
				} catch (err) {
					const cause = err instanceof Error ? err.message : String(err)
					throw new Error(
						`Failed to import production routes at ${routesPath}: ${cause}\n` +
							`Fix: Re-run 'dex build' or check the generated routes file.\n` +
							`Docs: https://framework.dexx.systems/docs/configuration`,
						{ cause: err }
					)
				}
			}
		}
		if (!layouts) {
			const layoutsPath = path.join(resolvedRoot, config.outLayoutsTs ?? '.dex/generated/layouts.ts')
			if (existsSync(layoutsPath)) {
				try {
					const layoutsMod: any = await import(pathToFileURL(layoutsPath).href)
					layouts = layoutsMod?.layouts
				} catch (err) {
					const cause = err instanceof Error ? err.message : String(err)
					throw new Error(
						`Failed to import production layouts at ${layoutsPath}: ${cause}\n` +
							`Fix: Re-run 'dex build' or check your web/layouts/ files.\n` +
							`Docs: https://framework.dexx.systems/docs/configuration`,
						{ cause: err }
					)
				}
			}
		}
		if (!GlobalLayout) {
			for (const rel of ['web/layouts/global.tsx', 'web/layouts/global.ts']) {
				const glPath = path.join(resolvedRoot, rel)
				if (existsSync(glPath)) {
					try {
						const glMod: any = await import(pathToFileURL(glPath).href)
						GlobalLayout = glMod?.default ?? glMod
					} catch (err) {
						const cause = err instanceof Error ? err.message : String(err)
						throw new Error(
							`Failed to import global layout at ${glPath}: ${cause}\n` +
								`Fix: Check ${rel} for syntax or import errors.\n` +
								`Docs: https://framework.dexx.systems/docs/configuration`,
							{ cause: err }
						)
					}
					break
				}
			}
		}

		if (requiresServerRoutes && (!Array.isArray(routes) || routes.length === 0)) {
			throw new Error(
				`Production server configured with renderStrategy='${config.renderStrategy}', but no routes were found or loaded. ` +
					`Refusing to fall back to SPA.\n` +
					`Fix: Run 'dex build' to generate routes, or pass { routes } to createProdServer/startProdServer.\n` +
					`Docs: https://framework.dexx.systems/docs/configuration`
			)
		}

		let renderRoute: any = undefined
		let loadRouteData: any = undefined
		if (Array.isArray(routes) && routes.length > 0) {
			const renderer = createDexRenderer({
				routes,
				layouts,
				GlobalLayout,
				indexHtmlPath,
				defaultStrategy: config.renderStrategy,
				fonts: config.fonts,
				pprDir: path.join(buildDir, '__ppr'),
			})
			renderRoute = renderer.renderRoute
			loadRouteData = renderer.loadRouteData
		}

		app = app.use(
			dexSpaFallback({
				indexHtmlPath,
				ssgDir,
				subdomains: config.subdomains ?? {},
				fonts: config.fonts ?? {},
				trustProxy: config.server?.trustProxy,
				allowedHosts: config.server?.allowedHosts,
				renderRoute,
				loadRouteData,
			})
		)
	} else if (!apiOnly && requiresServerRoutes) {
		if (!Array.isArray(opts.routes) || opts.routes.length === 0) {
			throw new Error(
				`Production server configured with renderStrategy='${config.renderStrategy}', but no routes or build HTML shell (${indexHtmlPath}) were found. ` +
					`Refusing to fall back to SPA.\n` +
					`Fix: Run 'dex build' before starting the production server, or pass { routes } to createProdServer/startProdServer.\n` +
					`Docs: https://framework.dexx.systems/docs/configuration`
			)
		}
		throw new Error(
			`Production server configured with renderStrategy='${config.renderStrategy}', but build HTML shell is missing at ${indexHtmlPath}.\n` +
				`Fix: Run 'dex build' before starting the production server.\n` +
				`Docs: https://framework.dexx.systems/docs/configuration`
		)
	}

		app = await runPluginHook(config.plugins, 'onServer', app, { rootDir: resolvedRoot, mode: 'prod' })
		if (cleanupServerLogger && app && typeof app === 'object') {
			loggerCleanups.set(app, cleanupServerLogger)
		}
		return app
	} catch (err) {
		cleanupServerLogger?.()
		throw err
	}
}

/**
 * Create and start listening with the Dex production server on an available port.
 */
export async function startProdServer(rootDirOrOpts?: string | ProdServerOptions): Promise<any> {
	const opts = normalizeProdServerArgs(rootDirOrOpts)
	const resolved = resolveProdRoot(opts.rootDir)
	const config = opts.config ? normalizeConfig(opts.config) : await loadProjectConfig(resolved.rootDir)
	const app = await createProdServer({ ...opts, config })

	let port: number
	const basePort = Number(process.env.PORT ?? config.port ?? config.server?.port ?? 7990)
	try {
		if (!Number.isFinite(basePort) || basePort <= 0) {
			throw new Error(`Invalid PORT: ${process.env.PORT ?? config.port}`)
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

	console.log(`Dex prod server running at http://${app.server?.hostname ?? 'localhost'}:${app.server?.port ?? port}`)
	return app
}

if (import.meta.main) {
	await startProdServer()
}
