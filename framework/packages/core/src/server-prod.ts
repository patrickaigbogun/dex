import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Elysia } from 'elysia'
import * as dexServer from '@dex/server'
import {
	createDexRenderer,
	dexAssetsRoute,
	dexSpaFallback,
	registerGracefulShutdown,
} from '@dex/server'
import { loadProjectConfig, normalizeConfig, type DexCoreConfig } from './config'
import { runPluginHook } from './plugins'
import { loggerCleanups, mountApiRoutes, mountServerLogger, resolveApiEntry } from './server-shared'

const PROD_ROOT_CONFIG_MARKERS = [
	'config/core/index.ts',
	'config/core/index.js',
	'config/core/index.mjs',
	'config/core/index.json',
] as const

const SERVER_RENDER_STRATEGIES = new Set(['ssr', 'isr', 'ppr'])
const PRELOADED_PROD_STATE = Symbol('dex.preloadedProdState')

function hasDexRootMarker(dir: string): boolean {
	for (const rel of PROD_ROOT_CONFIG_MARKERS) {
		if (existsSync(path.join(dir, rel))) return true
	}
	return (
		existsSync(path.join(dir, '.dex')) ||
		existsSync(path.join(dir, 'routes')) ||
		existsSync(path.join(dir, 'web'))
	)
}

function resolveProdRoot(
	explicitRootDir?: string,
	configuredOutDir?: string
): { rootDir: string; compiledBuildDir?: string } {
	if (explicitRootDir) {
		return { rootDir: path.resolve(explicitRootDir) }
	}

	let exePath = process.execPath || ''
	if (exePath) {
		try {
			exePath = realpathSync(exePath)
		} catch {
			// Fall back to raw process.execPath if canonicalization fails
		}
	}

	const execBase = path.basename(exePath)
	const isCompiledBinary = execBase !== '' && execBase !== 'bun' && execBase !== 'bun.exe'
	if (isCompiledBinary) {
		const exeDir = path.dirname(exePath)
		if (
			existsSync(path.join(exeDir, 'index.html')) ||
			existsSync(path.join(exeDir, '__dex-shell.html')) ||
			existsSync(path.join(exeDir, 'assets')) ||
			existsSync(path.join(exeDir, '__ssg')) ||
			existsSync(path.join(exeDir, '__ppr'))
		) {
			if (configuredOutDir) {
				const segments = configuredOutDir
					.replace(/\\/g, '/')
					.replace(/^\/+|\/+$/g, '')
					.split('/')
					.filter((s) => s && s !== '.')
				if (segments.length > 0 && !segments.includes('..')) {
					let candidate = exeDir
					for (let i = 0; i < segments.length; i++) {
						candidate = path.dirname(candidate)
					}
					if (path.resolve(candidate, configuredOutDir) === exeDir) {
						return { rootDir: candidate, compiledBuildDir: exeDir }
					}
				}
			}

			let cur = path.dirname(exeDir)
			let packageJsonFallback: string | undefined
			while (true) {
				if (hasDexRootMarker(cur)) {
					return { rootDir: cur, compiledBuildDir: exeDir }
				}
				if (!packageJsonFallback && existsSync(path.join(cur, 'package.json'))) {
					packageJsonFallback = cur
				}
				const parent = path.dirname(cur)
				if (parent === cur) break
				cur = parent
			}

			return { rootDir: packageJsonFallback ?? path.dirname(exeDir), compiledBuildDir: exeDir }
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

/**
 * Compose the Elysia production server for a Dex project with opt-in API and static build mounting.
 */
export async function createProdServer(rootDirOrOpts?: string | ProdServerOptions): Promise<any> {
	const opts = normalizeProdServerArgs(rootDirOrOpts)
	const preloaded = (opts as Record<symbol, any>)[PRELOADED_PROD_STATE] as
		| { resolved: { rootDir: string; compiledBuildDir?: string }; config: DexCoreConfig }
		| undefined
	const resolved = preloaded?.resolved ?? resolveProdRoot(opts.rootDir, opts.config?.build?.outDir)
	const resolvedRoot = resolved.rootDir
	const config = preloaded?.config ?? (opts.config ? normalizeConfig(opts.config) : await loadProjectConfig(resolvedRoot))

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
				serverExtras.dexCsrf({
					trustProxy: config.server?.trustProxy,
					...(typeof config.server.csrf === 'object' ? config.server.csrf : {}),
				})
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
			app = mountApiRoutes(app, apiMod, config.api?.prefix ?? config.api?.apiPrefix)
		}

		const apiOnly = process.env.DEX_API_ONLY === '1' || process.env.DEX_API_ONLY === 'true'
		const buildDir = resolved.compiledBuildDir ?? path.resolve(resolvedRoot, config.build?.outDir ?? 'build')
		const assetsDir = path.join(buildDir, 'assets')
		const shellHtmlPath = path.join(buildDir, '__dex-shell.html')
		const indexHtmlPath = existsSync(shellHtmlPath) ? shellHtmlPath : path.join(buildDir, 'index.html')
		const ssgDir = path.join(buildDir, '__ssg')

		if (!apiOnly && (existsSync(assetsDir) || existsSync(buildDir))) {
			app = app.use(
				dexAssetsRoute({
					assetsDir,
					publicDir: buildDir,
					apiPrefix: config.api?.prefix ?? config.api?.apiPrefix,
				})
			)
		}

		let routes = opts.routes
		let layouts = opts.layouts
		let GlobalLayout = opts.GlobalLayout

		if (!apiOnly) {
			if (!routes) {
				const routesPath = path.join(resolvedRoot, config.router?.outRoutesTs ?? '.dex/generated/routes.ts')
				if (existsSync(routesPath)) {
					try {
						const routesMod: any = await import(pathToFileURL(routesPath).href)
						if (!Array.isArray(routesMod?.routes)) {
							throw new Error(`Expected an exported "routes" array in ${routesPath}.`)
						}
						routes = routesMod.routes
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
				const layoutsPath = path.join(resolvedRoot, config.router?.outLayoutsTs ?? '.dex/generated/layouts.ts')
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
		}

		const effectiveRenderStrategy = config.build?.renderStrategy ?? config.renderStrategy
		const effectiveFonts = config.server?.fonts ?? config.fonts
		const effectiveSubdomains = config.server?.subdomains ?? config.subdomains
		const hasPerRouteServerStrategy =
			Array.isArray(routes) &&
			routes.some((r: any) => {
				const strategy = r?.renderStrategy ?? r?.metadata?.renderStrategy
				return typeof strategy === 'string' && SERVER_RENDER_STRATEGIES.has(strategy)
			})
		const requiresServerRoutes =
			(typeof effectiveRenderStrategy === 'string' && SERVER_RENDER_STRATEGIES.has(effectiveRenderStrategy)) ||
			hasPerRouteServerStrategy

		if (!apiOnly && existsSync(indexHtmlPath)) {
			if (requiresServerRoutes && (!Array.isArray(routes) || routes.length === 0)) {
				throw new Error(
					`Production server configured with renderStrategy='${effectiveRenderStrategy}', but no routes were found or loaded. ` +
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
					defaultStrategy: effectiveRenderStrategy,
					fonts: effectiveFonts,
					pprDir: path.join(buildDir, '__ppr'),
				})
				renderRoute = renderer.renderRoute
				loadRouteData = renderer.loadRouteData
			}

			app = app.use(
				dexSpaFallback({
					indexHtmlPath,
					ssgDir,
					subdomains: effectiveSubdomains ?? {},
					fonts: effectiveFonts ?? {},
					trustProxy: config.server?.trustProxy,
					allowedHosts: config.server?.allowedHosts,
					renderRoute,
					loadRouteData,
				})
			)
		} else if (!apiOnly && requiresServerRoutes) {
			if (!Array.isArray(routes) || routes.length === 0) {
				throw new Error(
					`Production server configured with renderStrategy='${effectiveRenderStrategy}', but no routes or build HTML shell (${indexHtmlPath}) were found. ` +
						`Refusing to fall back to SPA.\n` +
						`Fix: Run 'dex build' before starting the production server, or pass { routes } to createProdServer/startProdServer.\n` +
						`Docs: https://framework.dexx.systems/docs/configuration`
				)
			}
			throw new Error(
				`Production server configured with renderStrategy='${effectiveRenderStrategy ?? 'per-route'}', but build HTML shell is missing at ${indexHtmlPath}.\n` +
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
 * Create and start listening with the Dex production server strictly on the configured port.
 */
export async function startProdServer(rootDirOrOpts?: string | ProdServerOptions): Promise<any> {
	const opts = normalizeProdServerArgs(rootDirOrOpts)
	const resolved = resolveProdRoot(opts.rootDir, opts.config?.build?.outDir)
	const config = opts.config ? normalizeConfig(opts.config) : await loadProjectConfig(resolved.rootDir)
	const app = await createProdServer({
		...opts,
		config,
		[PRELOADED_PROD_STATE]: { resolved, config },
	} as ProdServerOptions)

	let port: number
	const basePort = Number(process.env.PORT ?? config.server?.port ?? config.port ?? 7990)
	try {
		if (!Number.isFinite(basePort) || basePort <= 0) {
			throw new Error(`Invalid PORT: ${process.env.PORT ?? config.server?.port ?? config.port}`)
		}

		app.listen({ port: basePort, reusePort: false })
		port = app.server?.port ?? basePort
	} catch (err) {
		loggerCleanups.get(app)?.()
		throw err
	}
	registerGracefulShutdown(app)

	console.log(`Dex prod server running at http://${app.server?.hostname ?? 'localhost'}:${app.server?.port ?? port}`)
	return app
}

if (import.meta.main) {
	await startProdServer()
}
