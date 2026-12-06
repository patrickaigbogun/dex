import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRenderAdapter, renderAdapter } from '../src/index'

const tempDirs: string[] = []

async function makeTempDir(prefix = 'dex-deploy-render-'): Promise<string> {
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

describe('@dex/deploy-render', () => {
	it('writes valid render.yaml, Dockerfile, .dockerignore, and .env.example', async () => {
		const dir = await makeTempDir()
		await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: '@acme/Render_App' }), 'utf8')
		expect(renderAdapter.name).toBe('render')

		const res = await renderAdapter.prepare({ rootDir: dir })
		expect(res.filesWritten).toEqual(['render.yaml', 'Dockerfile', '.dockerignore', '.env.example'])

		for (const rel of res.filesWritten) {
			expect(existsSync(path.join(dir, rel))).toBe(true)
		}

		const renderRaw = await readFile(path.join(dir, 'render.yaml'), 'utf8')
		const renderYaml = Bun.YAML.parse(renderRaw) as {
			services: Array<{
				type: string
				name: string
				runtime: string
				plan: string
				healthCheckPath: string
				envVars: Array<{ key: string; value: unknown }>
			}>
		}
		expect(renderYaml).toEqual({
			services: [
				{
					type: 'web',
					name: 'render-app',
					runtime: 'docker',
					plan: 'free',
					healthCheckPath: '/api/v1/health',
					envVars: [
						{ key: 'NODE_ENV', value: 'production' },
						{ key: 'PORT', value: '7990' },
					],
				},
			],
		})
		// Render envVar PORT value must be a YAML string, not a number
		expect(typeof renderYaml.services[0]!.envVars[1]!.value).toBe('string')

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

		const envExample = await readFile(path.join(dir, '.env.example'), 'utf8')
		expect(envExample).toContain('NODE_ENV=production')
		expect(envExample).toContain('PORT=7990')
		expect(envExample).toContain('PUBLIC_API_URL=http://localhost:7990')
	})

	it('does not overwrite existing user files unless force is true', async () => {
		const dir = await makeTempDir()
		const customRender = 'services:\n  - type: web\n    name: custom\n'
		await writeFile(path.join(dir, 'render.yaml'), customRender, 'utf8')

		const adapter = createRenderAdapter()
		const res = await adapter.prepare({ rootDir: dir })

		expect(res.filesWritten).toEqual(['Dockerfile', '.dockerignore', '.env.example'])
		expect(await readFile(path.join(dir, 'render.yaml'), 'utf8')).toBe(customRender)

		const forced = await adapter.prepare({ rootDir: dir, force: true })
		expect(forced.filesWritten).toEqual(['render.yaml', 'Dockerfile', '.dockerignore', '.env.example'])
		const parsedForced = Bun.YAML.parse(await readFile(path.join(dir, 'render.yaml'), 'utf8')) as {
			services: Array<{ runtime: string }>
		}
		expect(parsedForced.services[0]!.runtime).toBe('docker')
	})
})
