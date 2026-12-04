import { rm } from 'node:fs/promises'
import path from 'node:path'
import { dexPrepareProvider } from '@dex/dev'

export type DexDeployPrepareOptions = {
	rootDir: string
	force?: boolean
}

export type DexDeployPrepareResult = {
	filesWritten: string[]
}

export type DexDeployAdapter = {
	readonly name: 'railway'
	prepare(opts: DexDeployPrepareOptions): Promise<DexDeployPrepareResult>
}

const RAILWAY_TARGET_FILES = ['railway.toml', 'Dockerfile', '.dockerignore', '.env.example'] as const

/**
 * Create the opt-in Railway deploy adapter (`@dex/deploy-railway`).
 * Delegates Railway and Dockerfile configuration generation to `@dex/dev`.
 */
export function createRailwayAdapter(): DexDeployAdapter {
	return {
		name: 'railway',
		async prepare(opts: DexDeployPrepareOptions): Promise<DexDeployPrepareResult> {
			const rootDir = path.resolve(opts.rootDir)
			if (opts.force) {
				await Promise.all(
					RAILWAY_TARGET_FILES.map((rel) => rm(path.join(rootDir, rel), { force: true }))
				)
			}
			return dexPrepareProvider({ rootDir, provider: 'railway' })
		},
	}
}

/** Default Railway deploy adapter instance. */
export const railwayAdapter: DexDeployAdapter = createRailwayAdapter()
