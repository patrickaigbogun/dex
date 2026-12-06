import { existsSync } from 'node:fs'
import path from 'node:path'
import {
	createLogger,
	dexLoggerPlugin,
	dexPrettyLogger,
	installConsoleCapture,
	installFetchLogging,
	setDefaultLogger,
} from '@dex/server'
import type { DexServerConfig } from './config'

export const API_ENTRY_CANDIDATES = [
	'routes/api/index.ts',
	'routes/api/index.js',
	'routes/api.ts',
	'routes/api.js',
] as const

export function resolveApiEntry(rootDir: string): string | null {
	for (const rel of API_ENTRY_CANDIDATES) {
		const abs = path.join(rootDir, rel)
		if (existsSync(abs)) return abs
	}
	return null
}

/**
 * Normalize an API mount prefix: ensure a leading `/`, and strip trailing `/`
 * unless the normalized prefix is `'/'`.
 */
export function normalizeApiPrefix(rawPrefix?: string): string {
	if (rawPrefix === undefined) return '/api'
	const trimmed = rawPrefix.trim()
	let normalized = trimmed.startsWith('/') ? trimmed : `/${trimmed}`
	if (normalized.length > 1) {
		normalized = normalized.replace(/\/+$/, '') || '/'
	}
	return normalized
}

export function mountApiRoutes(app: any, apiMod: any, rawPrefix?: string): any {
	const apiRoutes =
		apiMod?.apiRoutes ?? apiMod?.api ?? apiMod?.default ?? (typeof apiMod === 'function' ? apiMod : undefined)
	if (!apiRoutes) return app

	const apiPrefix = normalizeApiPrefix(rawPrefix)
	const mountPrefix = apiPrefix === '/' ? '' : apiPrefix
	if (typeof apiRoutes === 'function') {
		return app.group(mountPrefix, (api: any) => api.use(apiRoutes()))
	}
	return app.group(mountPrefix, (api: any) => api.use(apiRoutes))
}

export const loggerCleanups = new WeakMap<object, () => void>()

export function mountServerLogger(
	app: any,
	resolvedRoot: string,
	logging: DexServerConfig['logging'],
	opts?: { ignore?: (pathname: string) => boolean }
): { app: any; cleanup: () => void } {
	const ignore = opts?.ignore
	if (!logging) {
		setDefaultLogger(null)
		return {
			app: app.use(dexPrettyLogger(ignore ? { ignore } : undefined)),
			cleanup: () => {},
		}
	}
	const logOpts = typeof logging === 'object' ? logging : {}
	const logDir = logOpts.dir ? path.resolve(resolvedRoot, logOpts.dir) : path.join(resolvedRoot, 'logs')
	const serverLogger = createLogger({
		level: logOpts.level,
		format: logOpts.format,
		file: logOpts.file ?? true,
		dir: logDir,
		maxSizeBytes: logOpts.maxSizeBytes,
		maxFiles: logOpts.maxFiles,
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
		if (logOpts.captureConsole) {
			cleanups.push(installConsoleCapture(serverLogger))
		}
		if (logOpts.logFetch) {
			cleanups.push(installFetchLogging(serverLogger))
		}
		const mountedApp = app
			.use(dexLoggerPlugin(ignore ? { logger: serverLogger, ignore } : { logger: serverLogger }))
			.onStop(cleanup)
		return { app: mountedApp, cleanup }
	} catch (err) {
		cleanup()
		throw err
	}
}
