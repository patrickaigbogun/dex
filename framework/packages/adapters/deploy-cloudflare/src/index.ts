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
	readonly name: 'cloudflare'
	prepare(opts: DexDeployPrepareOptions): Promise<DexDeployPrepareResult>
}

const CLOUDFLARE_TARGET_FILES = ['wrangler.toml', 'build/.assetsignore', '.env.example'] as const

/**
 * Create the opt-in Cloudflare Workers/Assets deploy adapter (`@dex/deploy-cloudflare`).
 * Delegates Cloudflare static/SPA configuration generation to `@dex/dev`.
 */
export function createCloudflareAdapter(): DexDeployAdapter {
	return {
		name: 'cloudflare',
		async prepare(opts: DexDeployPrepareOptions): Promise<DexDeployPrepareResult> {
			const rootDir = path.resolve(opts.rootDir)
			if (opts.force) {
				await Promise.all(
					CLOUDFLARE_TARGET_FILES.map((rel) => rm(path.join(rootDir, rel), { force: true }))
				)
			}
			return dexPrepareProvider({ rootDir, provider: 'cloudflare' })
		},
	}
}

/** Default Cloudflare deploy adapter instance. */
export const cloudflareAdapter: DexDeployAdapter = createCloudflareAdapter()
