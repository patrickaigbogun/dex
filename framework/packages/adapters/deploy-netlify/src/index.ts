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
	readonly name: 'netlify'
	prepare(opts: DexDeployPrepareOptions): Promise<DexDeployPrepareResult>
}

const NETLIFY_TARGET_FILES = ['netlify.toml', '.env.example'] as const

/**
 * Create the opt-in Netlify deploy adapter (`@dex/deploy-netlify`).
 * Delegates Netlify static/SPA configuration generation to `@dex/dev`.
 */
export function createNetlifyAdapter(): DexDeployAdapter {
	return {
		name: 'netlify',
		async prepare(opts: DexDeployPrepareOptions): Promise<DexDeployPrepareResult> {
			const rootDir = path.resolve(opts.rootDir)
			if (opts.force) {
				await Promise.all(
					NETLIFY_TARGET_FILES.map((rel) => rm(path.join(rootDir, rel), { force: true }))
				)
			}
			return dexPrepareProvider({ rootDir, provider: 'netlify' })
		},
	}
}

/** Default Netlify deploy adapter instance. */
export const netlifyAdapter: DexDeployAdapter = createNetlifyAdapter()
