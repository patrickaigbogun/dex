import { rm } from 'node:fs/promises'
import path from 'node:path'
import {
	dexBuildVercel,
	dexPrepareProvider,
	type VercelBuildOptions,
	type VercelBuildOutputConfig,
} from '@dex/dev'

export { dexBuildVercel, type VercelBuildOptions, type VercelBuildOutputConfig }

export type DexDeployPrepareOptions = {
	rootDir: string
	force?: boolean
	outDir?: string
	defineArgs?: string[]
}

export type DexDeployPrepareResult = {
	filesWritten: string[]
	outputDir?: string
	config?: VercelBuildOutputConfig
}

export type DexDeployAdapter = {
	readonly name: 'vercel'
	prepare(opts: DexDeployPrepareOptions): Promise<DexDeployPrepareResult>
}

export type VercelAdapterOptions = {
	outDir?: string
	defineArgs?: string[]
}

/**
 * Create the opt-in Vercel deploy adapter (`@dex/deploy-vercel`).
 * Delegates Vercel Build Output API v3 generation to `@dex/dev`.
 */
export function createVercelAdapter(defaults: VercelAdapterOptions = {}): DexDeployAdapter {
	return {
		name: 'vercel',
		async prepare(opts: DexDeployPrepareOptions): Promise<DexDeployPrepareResult> {
			const rootDir = path.resolve(opts.rootDir)
			const outDir = opts.outDir && opts.outDir.length > 0 ? opts.outDir : defaults.outDir
			const defineArgs = opts.defineArgs ?? defaults.defineArgs

			if (outDir !== undefined || defineArgs !== undefined) {
				const { outputDir, config } = await dexBuildVercel({ rootDir, outDir, defineArgs })
				const relOut = path.relative(rootDir, outputDir) || '.vercel/output'
				return {
					filesWritten: [
						path.join(relOut, 'config.json'),
						path.join(relOut, 'static'),
						path.join(relOut, 'functions', 'api.func', 'index.mjs'),
						path.join(relOut, 'functions', 'api.func', '.vc-config.json'),
						path.join(relOut, 'functions', 'api.func', 'package.json'),
					],
					outputDir,
					config,
				}
			}

			if (opts.force) {
				await rm(path.join(rootDir, '.env.example'), { force: true })
			}

			return dexPrepareProvider({ rootDir, provider: 'vercel' })
		},
	}
}

/** Default Vercel deploy adapter instance. */
export const vercelAdapter: DexDeployAdapter = createVercelAdapter()
