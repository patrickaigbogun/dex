import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { dexPrepareProvider } from '../src/deploy'

const tempDirs: string[] = []

async function makeTempDir(prefix = 'dex-deploy-providers-'): Promise<string> {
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

describe('dexPrepareProvider (non-Vercel providers)', () => {
	test('docker generates Dockerfile without dex.config.*, runs bun run build, chowns /app, and copies config', async () => {
		const tmpDir = await makeTempDir()
		const res = await dexPrepareProvider({ rootDir: tmpDir, provider: 'docker' })

		expect(res.filesWritten).toEqual(['Dockerfile', 'docker-compose.yml', '.dockerignore', '.env.example'])

		const dockerfile = await readFile(path.join(tmpDir, 'Dockerfile'), 'utf8')
		expect(dockerfile).not.toContain('dex.config.*')
		expect(dockerfile).not.toContain('ARG DEX_VERSION=')
		expect(dockerfile).not.toContain('/dex/master/install.sh')
		expect(dockerfile).toContain('/app/config')
		expect(dockerfile).toContain('COPY --from=builder --chown=dex:dex /app/build /app/build')
		expect(dockerfile).toContain('COPY --from=builder --chown=dex:dex /app/config /app/config')
		expect(dockerfile).toContain('COPY --from=builder --chown=dex:dex /app/package.json /app/package.json')
		expect(dockerfile).toContain('RUN bun install --no-progress && mkdir -p /app/config && bun run build')
		expect(dockerfile).toContain('RUN chown -R dex:dex /app')
		expect(dockerfile).toContain('http://127.0.0.1:${PORT:-7990}/api/v1/health')
		expect(dockerfile).toContain('CMD ["./build/server"]')

		const compose = await readFile(path.join(tmpDir, 'docker-compose.yml'), 'utf8')
		expect(compose).toContain('dockerfile: Dockerfile')
		expect(compose).not.toContain('/dex/master/install.sh')

		const dockerignore = await readFile(path.join(tmpDir, '.dockerignore'), 'utf8')
		expect(dockerignore).toContain('node_modules')
		expect(dockerignore).toContain('.dex/')
	})

	test('railway generates railway.toml AND Dockerfile + .dockerignore', async () => {
		const tmpDir = await makeTempDir()
		const res = await dexPrepareProvider({ rootDir: tmpDir, provider: 'railway' })

		expect(res.filesWritten).toEqual(['railway.toml', 'Dockerfile', '.dockerignore', '.env.example'])
		expect(existsSync(path.join(tmpDir, 'railway.toml'))).toBe(true)
		expect(existsSync(path.join(tmpDir, 'Dockerfile'))).toBe(true)
		expect(existsSync(path.join(tmpDir, '.dockerignore'))).toBe(true)

		const railwayToml = await readFile(path.join(tmpDir, 'railway.toml'), 'utf8')
		expect(railwayToml).toContain('builder = "DOCKERFILE"')
		expect(railwayToml).toContain('healthcheckPath = "/api/v1/health"')

		const dockerfile = await readFile(path.join(tmpDir, 'Dockerfile'), 'utf8')
		expect(dockerfile).not.toContain('dex.config.*')
		expect(dockerfile).toContain('bun run build')
		expect(dockerfile).toContain('RUN chown -R dex:dex /app')
		expect(dockerfile).toContain('http://127.0.0.1:${PORT:-7990}/api/v1/health')
		expect(dockerfile).toContain('COPY --from=builder --chown=dex:dex /app/config /app/config')
		expect(dockerfile).toContain('CMD ["./build/server"]')
	})

	test('render generates render.yaml AND Dockerfile + .dockerignore', async () => {
		const tmpDir = await makeTempDir()
		await writeFile(path.join(tmpDir, 'package.json'), JSON.stringify({ name: '@acme/My_App' }), 'utf8')

		const res = await dexPrepareProvider({ rootDir: tmpDir, provider: 'render' })

		expect(res.filesWritten).toEqual(['render.yaml', 'Dockerfile', '.dockerignore', '.env.example'])
		expect(existsSync(path.join(tmpDir, 'render.yaml'))).toBe(true)
		expect(existsSync(path.join(tmpDir, 'Dockerfile'))).toBe(true)
		expect(existsSync(path.join(tmpDir, '.dockerignore'))).toBe(true)

		const renderYaml = await readFile(path.join(tmpDir, 'render.yaml'), 'utf8')
		expect(renderYaml).toContain('name: my-app')
		expect(renderYaml).toContain('runtime: docker')
		expect(renderYaml).toContain('healthCheckPath: /api/v1/health')

		const dockerfile = await readFile(path.join(tmpDir, 'Dockerfile'), 'utf8')
		expect(dockerfile).not.toContain('dex.config.*')
		expect(dockerfile).toContain('bun run build')
		expect(dockerfile).toContain('RUN chown -R dex:dex /app')
		expect(dockerfile).toContain('http://127.0.0.1:${PORT:-7990}/api/v1/health')
		expect(dockerfile).toContain('CMD ["./build/server"]')
	})

	test('netlify generates clean static SPA netlify.toml without /.netlify/functions/api and strips server/PPR artifacts', async () => {
		const tmpDir = await makeTempDir()
		const res = await dexPrepareProvider({ rootDir: tmpDir, provider: 'netlify' })

		expect(res.filesWritten).toEqual(['netlify.toml', '.env.example'])

		const netlifyToml = await readFile(path.join(tmpDir, 'netlify.toml'), 'utf8')
		expect(netlifyToml).not.toContain('/.netlify/functions/api')
		expect(netlifyToml).toContain(
			'command = "bun run build && rm -rf build/server build/server.exe build/__ppr build/__ssg build/*.map"'
		)
		expect(netlifyToml).toContain('build/server')
		expect(netlifyToml).toContain('build/__ppr')
		expect(netlifyToml).toContain('publish = "build"')
		expect(netlifyToml).toContain('to = "/index.html"')
		expect(netlifyToml).toContain('Docker')
		expect(netlifyToml).toContain('Vercel')
	})

	test('cloudflare generates wrangler.toml in static/SPA assets mode and build/.assetsignore', async () => {
		const tmpDir = await makeTempDir()
		await writeFile(path.join(tmpDir, 'package.json'), JSON.stringify({ name: '@acme/cf-site' }), 'utf8')

		const res = await dexPrepareProvider({ rootDir: tmpDir, provider: 'cloudflare' })

		expect(res.filesWritten).toEqual(['wrangler.toml', 'build/.assetsignore', '.env.example'])

		const wranglerToml = await readFile(path.join(tmpDir, 'wrangler.toml'), 'utf8')
		expect(wranglerToml).toContain('name = "cf-site"')
		expect(wranglerToml).toContain('directory = "build"')
		expect(wranglerToml).toContain('not_found_handling = "single-page-application"')
		expect(wranglerToml.toLowerCase()).toContain('static/spa')

		const assetsIgnore = await readFile(path.join(tmpDir, 'build', '.assetsignore'), 'utf8')
		expect(assetsIgnore).toContain('server')
		expect(assetsIgnore).toContain('server.exe')
		expect(assetsIgnore).toContain('__ssg')
	})

	test('writeIfMissing does not overwrite existing user files', async () => {
		const tmpDir = await makeTempDir()
		const customDockerfile = 'FROM custom:latest\n'
		const customRailway = '[build]\nbuilder = "NIXPACKS"\n'
		const customEnvExample = 'CUSTOM_VAR=1\n'

		await writeFile(path.join(tmpDir, 'Dockerfile'), customDockerfile, 'utf8')
		await writeFile(path.join(tmpDir, 'railway.toml'), customRailway, 'utf8')
		await writeFile(path.join(tmpDir, '.env.example'), customEnvExample, 'utf8')

		const res = await dexPrepareProvider({ rootDir: tmpDir, provider: 'railway' })

		expect(res.filesWritten).toEqual(['.dockerignore'])
		expect(await readFile(path.join(tmpDir, 'Dockerfile'), 'utf8')).toBe(customDockerfile)
		expect(await readFile(path.join(tmpDir, 'railway.toml'), 'utf8')).toBe(customRailway)
		expect(await readFile(path.join(tmpDir, '.env.example'), 'utf8')).toBe(customEnvExample)
	})
})
