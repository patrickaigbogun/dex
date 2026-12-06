import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createDockerAdapter, dockerAdapter } from '../src/index'

const tempDirs: string[] = []

async function makeTempDir(prefix = 'dex-deploy-docker-'): Promise<string> {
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

describe('@dex/deploy-docker', () => {
	it('writes Dockerfile, docker-compose.yml, .dockerignore, and .env.example', async () => {
		const dir = await makeTempDir()
		expect(dockerAdapter.name).toBe('docker')

		const res = await dockerAdapter.prepare({ rootDir: dir })
		expect(res.filesWritten).toEqual(['Dockerfile', 'docker-compose.yml', '.dockerignore', '.env.example'])

		for (const rel of res.filesWritten) {
			expect(existsSync(path.join(dir, rel))).toBe(true)
		}

		const dockerfile = await readFile(path.join(dir, 'Dockerfile'), 'utf8')
		expect(dockerfile).toContain('bun run build')
		expect(dockerfile).toContain('chown -R dex:dex /app')
		expect(dockerfile).toContain('${PORT:-7990}')
		expect(dockerfile).toContain('USER dex')
		expect(dockerfile).toContain('CMD ["./build/server"]')

		const compose = await readFile(path.join(dir, 'docker-compose.yml'), 'utf8')
		expect(compose).toContain('dockerfile: Dockerfile')
	})

	it('does not overwrite existing user files unless force is true', async () => {
		const dir = await makeTempDir()
		const customDockerfile = 'FROM custom:latest\n'
		const customEnv = 'CUSTOM_PORT=8080\n'
		await writeFile(path.join(dir, 'Dockerfile'), customDockerfile, 'utf8')
		await writeFile(path.join(dir, '.env.example'), customEnv, 'utf8')

		const adapter = createDockerAdapter()
		const res = await adapter.prepare({ rootDir: dir })

		expect(res.filesWritten).toEqual(['docker-compose.yml', '.dockerignore'])
		expect(await readFile(path.join(dir, 'Dockerfile'), 'utf8')).toBe(customDockerfile)
		expect(await readFile(path.join(dir, '.env.example'), 'utf8')).toBe(customEnv)

		const forced = await adapter.prepare({ rootDir: dir, force: true })
		expect(forced.filesWritten).toEqual(['Dockerfile', 'docker-compose.yml', '.dockerignore', '.env.example'])
		const forcedDockerfile = await readFile(path.join(dir, 'Dockerfile'), 'utf8')
		expect(forcedDockerfile).toContain('bun run build')
		expect(forcedDockerfile).toContain('chown -R dex:dex /app')
		expect(forcedDockerfile).toContain('${PORT:-7990}')
		expect(forcedDockerfile).toContain('CMD ["./build/server"]')
	})
})
