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
	it('writes valid Dockerfile, docker-compose.yml, .dockerignore, and .env.example', async () => {
		const dir = await makeTempDir()
		expect(dockerAdapter.name).toBe('docker')

		const res = await dockerAdapter.prepare({ rootDir: dir })
		expect(res.filesWritten).toEqual(['Dockerfile', 'docker-compose.yml', '.dockerignore', '.env.example'])

		for (const rel of res.filesWritten) {
			expect(existsSync(path.join(dir, rel))).toBe(true)
		}

		const dockerfile = await readFile(path.join(dir, 'Dockerfile'), 'utf8')
		const builderIdx = dockerfile.indexOf('FROM oven/bun:1-slim AS builder')
		const runtimeIdx = dockerfile.indexOf('FROM debian:bookworm-slim AS runtime')
		const userIdx = dockerfile.indexOf('USER dex')
		const cmdIdx = dockerfile.indexOf('CMD ["./build/server"]')
		expect(builderIdx).toBeGreaterThanOrEqual(0)
		expect(runtimeIdx).toBeGreaterThan(builderIdx)
		expect(dockerfile.slice(builderIdx, runtimeIdx)).toContain('bun run build')
		expect(dockerfile.slice(runtimeIdx)).toContain('chown -R dex:dex /app')
		expect(dockerfile.slice(runtimeIdx)).toContain('${PORT:-7990}')
		expect(userIdx).toBeGreaterThan(runtimeIdx)
		expect(cmdIdx).toBeGreaterThan(userIdx)

		const composeRaw = await readFile(path.join(dir, 'docker-compose.yml'), 'utf8')
		const compose = Bun.YAML.parse(composeRaw) as Record<string, any>
		expect(compose).toEqual({
			services: {
				app: {
					build: {
						context: '.',
						dockerfile: 'Dockerfile',
					},
					ports: ['${PORT:-7990}:${PORT:-7990}'],
					environment: {
						NODE_ENV: 'production',
						PORT: '${PORT:-7990}',
					},
					env_file: [{ path: '.env', required: false }],
					restart: 'unless-stopped',
					healthcheck: {
						test: ['CMD-SHELL', 'curl -fsS http://127.0.0.1:${PORT:-7990}/api/v1/health || exit 1'],
						interval: '30s',
						timeout: '5s',
						retries: 3,
						start_period: '10s',
					},
				},
				dev: {
					image: 'oven/bun:1-slim',
					profiles: ['dev'],
					working_dir: '/app',
					volumes: ['.:/app', '/app/node_modules'],
					ports: ['${PORT:-7990}:${PORT:-7990}'],
					environment: {
						NODE_ENV: 'development',
						PORT: '${PORT:-7990}',
					},
					env_file: [{ path: '.env', required: false }],
					command: 'sh -c "bun install --no-progress && bun run dev"',
				},
			},
		})

		const dockerignore = await readFile(path.join(dir, '.dockerignore'), 'utf8')
		const ignoreLines = dockerignore.trim().split('\n')
		expect(ignoreLines).toContain('node_modules')
		expect(ignoreLines).toContain('build')
		expect(ignoreLines).toContain('.env')
		expect(ignoreLines).toContain('!.env.example')
		expect(ignoreLines).toContain('*.db')

		const envExample = await readFile(path.join(dir, '.env.example'), 'utf8')
		expect(envExample).toContain('NODE_ENV=production')
		expect(envExample).toContain('PORT=7990')
		expect(envExample).toContain('PUBLIC_API_URL=http://localhost:7990')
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
		expect(forcedDockerfile).toContain('FROM oven/bun:1-slim AS builder')
		expect(forcedDockerfile).toContain('FROM debian:bookworm-slim AS runtime')
		expect(forcedDockerfile).toContain('USER dex')
		expect(forcedDockerfile).toContain('CMD ["./build/server"]')
	})
})
