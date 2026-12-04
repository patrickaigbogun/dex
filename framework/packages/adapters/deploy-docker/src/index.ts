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
	readonly name: 'docker'
	prepare(opts: DexDeployPrepareOptions): Promise<DexDeployPrepareResult>
}

const DOCKER_TARGET_FILES = ['Dockerfile', 'docker-compose.yml', '.dockerignore', '.env.example'] as const

/**
 * Create the opt-in Docker deploy adapter (`@dex/deploy-docker`).
 * Delegates container artifact generation to `@dex/dev`.
 */
export function createDockerAdapter(): DexDeployAdapter {
	return {
		name: 'docker',
		async prepare(opts: DexDeployPrepareOptions): Promise<DexDeployPrepareResult> {
			const rootDir = path.resolve(opts.rootDir)
			if (opts.force) {
				await Promise.all(
					DOCKER_TARGET_FILES.map((rel) => rm(path.join(rootDir, rel), { force: true }))
				)
			}
			return dexPrepareProvider({ rootDir, provider: 'docker' })
		},
	}
}

/** Default Docker deploy adapter instance. */
export const dockerAdapter: DexDeployAdapter = createDockerAdapter()
