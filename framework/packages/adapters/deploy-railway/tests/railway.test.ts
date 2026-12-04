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
	it('writes railway.toml, Dockerfile, .dockerignore, and .env.example', async () => {
		const dir = await makeTempDir()
		expect(railwayAdapter.name).toBe('railway')

		const res = await railwayAdapter.prepare({ rootDir: dir })
		expect(res.filesWritten).toEqual(['railway.toml', 'Dockerfile', '.dockerignore', '.env.example'])

		for (const rel of res.filesWritten) {
			expect(existsSync(path.join(dir, rel))).toBe(true)
		}

		const railwayToml = await readFile(path.join(dir, 'railway.toml'), 'utf8')
		expect(railwayToml).toContain('builder = "DOCKERFILE"')
		expect(railwayToml).toContain('healthcheckPath = "/api/v1/health"')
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
		expect(await readFile(path.join(dir, 'railway.toml'), 'utf8')).toContain('builder = "DOCKERFILE"')
	})
})
