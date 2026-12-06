import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRailwayAdapter, railwayAdapter } from '../src/index'

const tempDirs: string[] = []

async function makeTempDir(prefix = 'dex-deploy-railway-'): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
	tempDirs.push(dir)
	return dir
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!
		await rm(dir, { recursive: true, force: true })
	}
})

describe('@dex/deploy-railway', () => {
	it('writes valid railway.toml, Dockerfile, .dockerignore, and .env.example', async () => {
		const dir = await makeTempDir()
		expect(railwayAdapter.name).toBe('railway')

		const res = await railwayAdapter.prepare({ rootDir: dir })
		expect(res.filesWritten).toEqual(['railway.toml', 'Dockerfile', '.dockerignore', '.env.example'])

		for (const rel of res.filesWritten) {
			expect(existsSync(path.join(dir, rel))).toBe(true)
		}

		const railwayRaw = await readFile(path.join(dir, 'railway.toml'), 'utf8')
		expect(Bun.TOML.parse(railwayRaw)).toEqual({
			build: {
				builder: 'DOCKERFILE',
				dockerfilePath: 'Dockerfile',
			},
			deploy: {
				healthcheckPath: '/api/v1/health',
				healthcheckTimeout: 60,
				restartPolicyType: 'ON_FAILURE',
				restartPolicyMaxRetries: 3,
			},
		})

		const dockerfile = await readFile(path.join(dir, 'Dockerfile'), 'utf8')
		const builderIdx = dockerfile.indexOf('FROM oven/bun:1-slim AS builder')
		const runtimeIdx = dockerfile.indexOf('FROM debian:bookworm-slim AS runtime')
		const userIdx = dockerfile.indexOf('USER dex')
		const cmdIdx = dockerfile.indexOf('CMD ["./build/server"]')
		expect(builderIdx).toBeGreaterThanOrEqual(0)
		expect(runtimeIdx).toBeGreaterThan(builderIdx)
		expect(dockerfile.slice(builderIdx, runtimeIdx)).toContain('bun run build')
		expect(dockerfile.slice(runtimeIdx)).toContain('COPY --from=builder --chown=dex:dex /app/build /app/build')
		expect(userIdx).toBeGreaterThan(runtimeIdx)
		expect(cmdIdx).toBeGreaterThan(userIdx)

		const dockerignore = await readFile(path.join(dir, '.dockerignore'), 'utf8')
		const ignoreLines = dockerignore.trim().split('\n')
		expect(ignoreLines).toContain('node_modules')
		expect(ignoreLines).toContain('build')
		expect(ignoreLines).toContain('.env')
		expect(ignoreLines).toContain('!.env.example')
		expect(ignoreLines).toContain('.git')

		const envExample = await readFile(path.join(dir, '.env.example'), 'utf8')
		expect(envExample).toContain('NODE_ENV=production')
		expect(envExample).toContain('PORT=7990')
		expect(envExample).toContain('PUBLIC_API_URL=http://localhost:7990')
	})

	it('does not overwrite existing user files unless force is true', async () => {
		const dir = await makeTempDir()
		const customRailway = '[build]\n  builder = "NIXPACKS"\n'
		const customDockerfile = 'FROM custom:1\n'
		await writeFile(path.join(dir, 'railway.toml'), customRailway, 'utf8')
		await writeFile(path.join(dir, 'Dockerfile'), customDockerfile, 'utf8')

		const adapter = createRailwayAdapter()
		const res = await adapter.prepare({ rootDir: dir })

		expect(res.filesWritten).toEqual(['.dockerignore', '.env.example'])
		expect(await readFile(path.join(dir, 'railway.toml'), 'utf8')).toBe(customRailway)
		expect(await readFile(path.join(dir, 'Dockerfile'), 'utf8')).toBe(customDockerfile)

		const forced = await adapter.prepare({ rootDir: dir, force: true })
		expect(forced.filesWritten).toEqual(['railway.toml', 'Dockerfile', '.dockerignore', '.env.example'])
		const parsedForced = Bun.TOML.parse(await readFile(path.join(dir, 'railway.toml'), 'utf8')) as {
			build: { builder: string }
		}
		expect(parsedForced.build.builder).toBe('DOCKERFILE')
	})
})
