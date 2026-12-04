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
	readonly name: 'render'
	prepare(opts: DexDeployPrepareOptions): Promise<DexDeployPrepareResult>
}

const RENDER_TARGET_FILES = ['render.yaml', 'Dockerfile', '.dockerignore', '.env.example'] as const

/**
 * Create the opt-in Render deploy adapter (`@dex/deploy-render`).
 * Delegates Render blueprint and Dockerfile configuration generation to `@dex/dev`.
 */
export function createRenderAdapter(): DexDeployAdapter {
	return {
		name: 'render',
		async prepare(opts: DexDeployPrepareOptions): Promise<DexDeployPrepareResult> {
			const rootDir = path.resolve(opts.rootDir)
			if (opts.force) {
				await Promise.all(
					RENDER_TARGET_FILES.map((rel) => rm(path.join(rootDir, rel), { force: true }))
				)
			}
			return dexPrepareProvider({ rootDir, provider: 'render' })
		},
	}
}

/** Default Render deploy adapter instance. */
export const renderAdapter: DexDeployAdapter = createRenderAdapter()
