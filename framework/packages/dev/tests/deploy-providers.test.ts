import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { dexPrepareProvider, scanFrontendBunUsage, scanUnsupportedStaticRoutes } from '../src/deploy'

const tempDirs: string[] = []

async function makeTempDir(prefix = 'dex-deploy-providers-'): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
	tempDirs.push(dir)
	return dir
}

function assertDockerfileStructure(dockerfile: string, outDirRel = 'build', defaultPort = 7990): void {
	expect(dockerfile).not.toContain('dex.config.*')
	expect(dockerfile).not.toContain('ARG DEX_VERSION=')
	expect(dockerfile).not.toContain('/dex/master/install.sh')

	const builderIdx = dockerfile.indexOf('FROM oven/bun:1-slim AS builder')
	const runtimeIdx = dockerfile.indexOf('FROM debian:bookworm-slim AS runtime')
	expect(builderIdx).toBeGreaterThanOrEqual(0)
	expect(runtimeIdx).toBeGreaterThan(builderIdx)

	const builderStage = dockerfile.slice(builderIdx, runtimeIdx)
	const runtimeStage = dockerfile.slice(runtimeIdx)

	expect(builderStage).toContain('ENV DO_NOT_TRACK=1')
	expect(builderStage).toContain('RUN bun install --no-progress && mkdir -p /app/config && bun run build')

	const copyOutIdx = runtimeStage.indexOf(`COPY --from=builder --chown=dex:dex /app/${outDirRel} /app/${outDirRel}`)
	const copyConfigIdx = runtimeStage.indexOf('COPY --from=builder --chown=dex:dex /app/config /app/config')
	const copyPkgIdx = runtimeStage.indexOf('COPY --from=builder --chown=dex:dex /app/package.json /app/package.json')
	const chownIdx = runtimeStage.lastIndexOf('RUN chown -R dex:dex /app')
	const userDexIdx = runtimeStage.indexOf('USER dex')
	const cmdIdx = runtimeStage.indexOf(`CMD ["./${outDirRel}/server"]`)

	expect(copyOutIdx).toBeGreaterThanOrEqual(0)
	expect(copyConfigIdx).toBeGreaterThan(copyOutIdx)
	expect(copyPkgIdx).toBeGreaterThan(copyConfigIdx)
	expect(chownIdx).toBeGreaterThan(copyPkgIdx)
	expect(userDexIdx).toBeGreaterThan(chownIdx)
	expect(cmdIdx).toBeGreaterThan(userDexIdx)
	expect(runtimeStage).toContain(`ENV PORT=${defaultPort}`)
	expect(runtimeStage).toContain('ENV DO_NOT_TRACK=1')
	expect(runtimeStage).toContain(`EXPOSE ${defaultPort}`)
	expect(runtimeStage).toContain(`http://127.0.0.1:\${PORT:-${defaultPort}}/api/v1/health`)
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!
		await rm(dir, { recursive: true, force: true })
	}
})

describe('dexPrepareProvider (non-Vercel providers)', () => {
	test('docker generates valid Dockerfile stages and structured docker-compose.yml', async () => {
		const tmpDir = await makeTempDir()
		const res = await dexPrepareProvider({ rootDir: tmpDir, provider: 'docker' })

		expect(res.filesWritten).toEqual(['Dockerfile', 'docker-compose.yml', '.dockerignore', '.env.example'])

		const dockerfile = await readFile(path.join(tmpDir, 'Dockerfile'), 'utf8')
		assertDockerfileStructure(dockerfile, 'build', 7990)

		const composeRaw = await readFile(path.join(tmpDir, 'docker-compose.yml'), 'utf8')
		expect(composeRaw).not.toContain('/dex/master/install.sh')
		const compose = Bun.YAML.parse(composeRaw) as Record<string, any>
		expect(compose.services).toBeDefined()
		expect(compose.services.app.build.context).toBe('.')
		expect(compose.services.app.build.dockerfile).toBe('Dockerfile')
		expect(compose.services.app.environment.NODE_ENV).toBe('production')
		expect(compose.services.app.environment.PORT).toBe('${PORT:-7990}')
		expect(typeof compose.services.app.environment.PORT).toBe('string')
		expect(compose.services.app.restart).toBe('unless-stopped')
		expect(compose.services.app.healthcheck.test).toEqual([
			'CMD-SHELL',
			'curl -fsS http://127.0.0.1:${PORT:-7990}/api/v1/health || exit 1',
		])
		expect(compose.services.dev.profiles).toEqual(['dev'])
		expect(compose.services.dev.environment.NODE_ENV).toBe('development')
		expect(compose.services.dev.environment.PORT).toBe('${PORT:-7990}')

		const dockerignore = await readFile(path.join(tmpDir, '.dockerignore'), 'utf8')
		expect(dockerignore).toContain('node_modules')
		expect(dockerignore).toContain('.dex/')
	})

	test('railway generates parsed railway.toml AND Dockerfile + .dockerignore', async () => {
		const tmpDir = await makeTempDir()
		const res = await dexPrepareProvider({ rootDir: tmpDir, provider: 'railway' })

		expect(res.filesWritten).toEqual(['railway.toml', 'Dockerfile', '.dockerignore', '.env.example'])
		expect(existsSync(path.join(tmpDir, 'railway.toml'))).toBe(true)
		expect(existsSync(path.join(tmpDir, 'Dockerfile'))).toBe(true)
		expect(existsSync(path.join(tmpDir, '.dockerignore'))).toBe(true)

		const railwayRaw = await readFile(path.join(tmpDir, 'railway.toml'), 'utf8')
		const railway = Bun.TOML.parse(railwayRaw) as Record<string, any>
		expect(railway.build.builder).toBe('DOCKERFILE')
		expect(railway.build.dockerfilePath).toBe('Dockerfile')
		expect(railway.deploy.healthcheckPath).toBe('/api/v1/health')
		expect(railway.deploy.healthcheckTimeout).toBe(60)
		expect(railway.deploy.restartPolicyType).toBe('ON_FAILURE')
		expect(railway.deploy.restartPolicyMaxRetries).toBe(3)

		const dockerfile = await readFile(path.join(tmpDir, 'Dockerfile'), 'utf8')
		assertDockerfileStructure(dockerfile, 'build', 7990)
	})

	test('render generates parsed render.yaml AND Dockerfile + .dockerignore', async () => {
		const tmpDir = await makeTempDir()
		await writeFile(path.join(tmpDir, 'package.json'), JSON.stringify({ name: '@acme/My_App' }), 'utf8')

		const res = await dexPrepareProvider({ rootDir: tmpDir, provider: 'render' })

		expect(res.filesWritten).toEqual(['render.yaml', 'Dockerfile', '.dockerignore', '.env.example'])
		expect(existsSync(path.join(tmpDir, 'render.yaml'))).toBe(true)
		expect(existsSync(path.join(tmpDir, 'Dockerfile'))).toBe(true)
		expect(existsSync(path.join(tmpDir, '.dockerignore'))).toBe(true)

		const renderRaw = await readFile(path.join(tmpDir, 'render.yaml'), 'utf8')
		const renderYaml = Bun.YAML.parse(renderRaw) as Record<string, any>
		expect(Array.isArray(renderYaml.services)).toBe(true)
		expect(renderYaml.services).toHaveLength(1)
		const service = renderYaml.services[0]
		expect(service.type).toBe('web')
		expect(service.name).toBe('my-app')
		expect(service.runtime).toBe('docker')
		expect(service.plan).toBe('free')
		expect(service.healthCheckPath).toBe('/api/v1/health')
		const portEnv = service.envVars.find((v: any) => v.key === 'PORT')
		expect(portEnv).toEqual({ key: 'PORT', value: '7990' })
		expect(typeof portEnv.value).toBe('string')
		expect(service.envVars.find((v: any) => v.key === 'NODE_ENV')).toEqual({
			key: 'NODE_ENV',
			value: 'production',
		})

		const dockerfile = await readFile(path.join(tmpDir, 'Dockerfile'), 'utf8')
		assertDockerfileStructure(dockerfile, 'build', 7990)
	})

	test('netlify generates parsed static SPA netlify.toml without /.netlify/functions/api and strips server/PPR artifacts', async () => {
		const tmpDir = await makeTempDir()
		const res = await dexPrepareProvider({ rootDir: tmpDir, provider: 'netlify' })

		expect(res.filesWritten).toEqual(['netlify.toml', '.env.example'])

		const netlifyRaw = await readFile(path.join(tmpDir, 'netlify.toml'), 'utf8')
		expect(netlifyRaw).not.toContain('/.netlify/functions/api')
		const netlify = Bun.TOML.parse(netlifyRaw) as Record<string, any>
		expect(netlify.build.command).toBe(
			'bun run build && rm -rf build/server build/server.exe build/__ppr build/__ssg build/*.map'
		)
		expect(netlify.build.publish).toBe('build')
		expect(netlify.redirects).toEqual([{ from: '/*', to: '/index.html', status: 200 }])
	})

	test('cloudflare generates parsed wrangler.toml in static/SPA assets mode and build/.assetsignore', async () => {
		const tmpDir = await makeTempDir()
		await writeFile(path.join(tmpDir, 'package.json'), JSON.stringify({ name: '@acme/cf-site' }), 'utf8')

		const res = await dexPrepareProvider({ rootDir: tmpDir, provider: 'cloudflare' })

		expect(res.filesWritten).toEqual(['wrangler.toml', 'build/.assetsignore', '.env.example'])

		const wranglerRaw = await readFile(path.join(tmpDir, 'wrangler.toml'), 'utf8')
		const wrangler = Bun.TOML.parse(wranglerRaw) as Record<string, any>
		expect(wrangler.name).toBe('cf-site')
		expect(wrangler.compatibility_date).toBe('2025-01-01')
		expect(wrangler.compatibility_flags).toEqual(['nodejs_compat'])
		expect(wrangler.assets).toEqual({
			directory: 'build',
			not_found_handling: 'single-page-application',
		})

		const assetsIgnore = await readFile(path.join(tmpDir, 'build', '.assetsignore'), 'utf8')
		expect(assetsIgnore).toContain('server')
		expect(assetsIgnore).toContain('server.exe')
		expect(assetsIgnore).toContain('__ssg')
	})

	test('respects custom build.outDir: "dist" across docker, netlify, and cloudflare', async () => {
		const dockerDir = await makeTempDir('dex-custom-outdir-docker-')
		await mkdir(path.join(dockerDir, 'config', 'core'), { recursive: true })
		await writeFile(path.join(dockerDir, 'config', 'core', 'index.ts'), `export default { build: { outDir: 'dist' } }\n`, 'utf8')
		await dexPrepareProvider({ rootDir: dockerDir, provider: 'docker' })
		const dockerfile = await readFile(path.join(dockerDir, 'Dockerfile'), 'utf8')
		assertDockerfileStructure(dockerfile, 'dist', 7990)
		const dockerignore = await readFile(path.join(dockerDir, '.dockerignore'), 'utf8')
		expect(dockerignore.split('\n')).toContain('dist')

		const netlifyDir = await makeTempDir('dex-custom-outdir-netlify-')
		await mkdir(path.join(netlifyDir, 'config', 'core'), { recursive: true })
		await writeFile(path.join(netlifyDir, 'config', 'core', 'index.ts'), `export default { build: { outDir: 'dist' } }\n`, 'utf8')
		await dexPrepareProvider({ rootDir: netlifyDir, provider: 'netlify' })
		const netlify = Bun.TOML.parse(await readFile(path.join(netlifyDir, 'netlify.toml'), 'utf8')) as Record<string, any>
		expect(netlify.build.publish).toBe('dist')
		expect(netlify.build.command).toBe(
			'bun run build && rm -rf dist/server dist/server.exe dist/__ppr dist/__ssg dist/*.map'
		)

		const cfDir = await makeTempDir('dex-custom-outdir-cf-')
		await mkdir(path.join(cfDir, 'config', 'core'), { recursive: true })
		await writeFile(path.join(cfDir, 'config', 'core', 'index.ts'), `export default { build: { outDir: 'dist' } }\n`, 'utf8')
		const cfRes = await dexPrepareProvider({ rootDir: cfDir, provider: 'cloudflare' })
		expect(cfRes.filesWritten).toEqual(['wrangler.toml', 'dist/.assetsignore', '.env.example'])
		const wrangler = Bun.TOML.parse(await readFile(path.join(cfDir, 'wrangler.toml'), 'utf8')) as Record<string, any>
		expect(wrangler.assets.directory).toBe('dist')
		expect(existsSync(path.join(cfDir, 'dist', '.assetsignore'))).toBe(true)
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

describe('deploy guardrails and warnings', () => {
	test('blocks cloudflare and netlify deploys when SSR/ISR/PPR default or per-page strategies exist', async () => {
		for (const provider of ['cloudflare', 'netlify'] as const) {
			// 1. Default renderStrategy in config
			const cfgDir = await makeTempDir(`dex-block-cfg-${provider}-`)
			await mkdir(path.join(cfgDir, 'config', 'core'), { recursive: true })
			await writeFile(
				path.join(cfgDir, 'config', 'core', 'index.ts'),
				`export default { build: { renderStrategy: 'ssr' } }\n`,
				'utf8'
			)
			await expect(dexPrepareProvider({ rootDir: cfgDir, provider })).rejects.toThrow(
				/ssr[\s\S]*spa[\s\S]*ssg[\s\S]*docker, railway, render, or vercel/i
			)
			expect(existsSync(path.join(cfgDir, 'wrangler.toml'))).toBe(false)
			expect(existsSync(path.join(cfgDir, 'netlify.toml'))).toBe(false)

			// 2. Per-page metadata.renderStrategy and export const render
			const pageDir = await makeTempDir(`dex-block-page-${provider}-`)
			await mkdir(path.join(pageDir, 'web', 'pages', 'admin'), { recursive: true })
			await writeFile(
				path.join(pageDir, 'web', 'pages', 'index.tsx'),
				`export const metadata = { renderStrategy: 'spa' }\nexport default function Home() { return <main>Home</main> }\n`,
				'utf8'
			)
			await writeFile(
				path.join(pageDir, 'web', 'pages', 'dash.tsx'),
				`export const metadata = { renderStrategy: 'ppr' }\nexport default function Dash() { return <main>Dash</main> }\n`,
				'utf8'
			)
			await writeFile(
				path.join(pageDir, 'web', 'pages', 'admin', 'stats.tsx'),
				`export const render = 'isr'\nexport default function Stats() { return <main>Stats</main> }\n`,
				'utf8'
			)

			const scan = await scanUnsupportedStaticRoutes(pageDir, {})
			expect(scan.defaultStrategy).toBeUndefined()
			expect(scan.pages).toEqual([
				{ file: 'web/pages/admin/stats.tsx', strategy: 'isr' },
				{ file: 'web/pages/dash.tsx', strategy: 'ppr' },
			])

			await expect(dexPrepareProvider({ rootDir: pageDir, provider })).rejects.toThrow(
				/web\/pages\/admin\/stats\.tsx \(isr\)[\s\S]*web\/pages\/dash\.tsx \(ppr\)/
			)
		}
	})

	test('warns on cloudflare and netlify when routes/api/ exists', async () => {
		for (const provider of ['cloudflare', 'netlify'] as const) {
			const dir = await makeTempDir(`dex-api-warn-${provider}-`)
			await mkdir(path.join(dir, 'routes', 'api'), { recursive: true })
			await writeFile(
				path.join(dir, 'routes', 'api', 'index.ts'),
				`export const api = {}\n`,
				'utf8'
			)

			const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
			try {
				const res = await dexPrepareProvider({ rootDir: dir, provider })
				expect(res.warnings.length).toBeGreaterThanOrEqual(1)
				expect(
					res.warnings.some(
						(w) =>
							w.includes('routes/api/') &&
							w.includes('static/assets mode') &&
							w.includes('vercel')
					)
				).toBe(true)
				expect(warnSpy).toHaveBeenCalled()
				expect(String(warnSpy.mock.calls[0]?.[0])).toContain('[dex deploy] Warning:')
			} finally {
				warnSpy.mockRestore()
			}
		}
	})

	test('warns on client-side Bun.* / bun: usage while ignoring server-only loader() code', async () => {
		const dir = await makeTempDir('dex-frontend-bun-')
		await mkdir(path.join(dir, 'web', 'pages'), { recursive: true })
		await mkdir(path.join(dir, 'web', 'components'), { recursive: true })
		await mkdir(path.join(dir, 'web', 'public'), { recursive: true })

		// Server-only loader() using Bun.file and bun:sqlite should NOT be flagged
		await writeFile(
			path.join(dir, 'web', 'pages', 'safe-loader.tsx'),
			`import { Database } from 'bun:sqlite'
export async function loader() {
	const db = new Database(':memory:')
	const text = await Bun.file('README.md').text()
	return { ok: Boolean(db), text }
}
export default function SafePage() {
	return <main>Safe client component</main>
}
`,
			'utf8'
		)

		// Public asset script should NOT be scanned
		await writeFile(
			path.join(dir, 'web', 'public', 'ignored.js'),
			`console.log(Bun.version)\n`,
			'utf8'
		)

		// Client component using Bun.version SHOULD be flagged
		await writeFile(
			path.join(dir, 'web', 'components', 'BadBanner.tsx'),
			`export function BadBanner() {
	return <div>{Bun.version}</div>
}
`,
			'utf8'
		)

		// Client module importing bun:sqlite directly SHOULD be flagged
		await writeFile(
			path.join(dir, 'web', 'pages', 'bad-client.tsx'),
			`import { Database } from 'bun:sqlite'
export default function BadClient() {
	const db = new Database(':memory:')
	return <main>{String(Boolean(db))}</main>
}
`,
			'utf8'
		)

		const matches = await scanFrontendBunUsage(dir, {})
		expect(matches.map((m) => m.file)).toEqual([
			'web/components/BadBanner.tsx',
			'web/pages/bad-client.tsx',
		])

		const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
		try {
			const res = await dexPrepareProvider({ rootDir: dir, provider: 'docker' })
			expect(
				res.warnings.some(
					(w) =>
						w.includes('web/components/BadBanner.tsx') &&
						w.includes('loader()') &&
						w.includes('routes/api/')
				)
			).toBe(true)
			expect(
				res.warnings.some(
					(w) =>
						w.includes('web/pages/bad-client.tsx') &&
						w.includes('bun:sqlite') &&
						w.includes('loader()')
				)
			).toBe(true)
			expect(res.warnings.some((w) => w.includes('safe-loader.tsx'))).toBe(false)
			expect(res.warnings.some((w) => w.includes('ignored.js'))).toBe(false)
		} finally {
			warnSpy.mockRestore()
		}
	})

	test('emits Vercel ephemeral logs/dex.log and Observability warning', async () => {
		const dir = await makeTempDir('dex-vercel-log-warn-')
		const { symlink } = await import('node:fs/promises')
		await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(dir, 'node_modules'))

		const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
		try {
			const res = await dexPrepareProvider({ rootDir: dir, provider: 'vercel' })
			expect(
				res.warnings.some(
					(w) =>
						w.includes('ephemeral') &&
						w.includes('logs/dex.log') &&
						w.includes('stdout') &&
						w.includes('Vercel Runtime Logs & Observability') &&
						w.includes('Vercel Blob')
				)
			).toBe(true)
			expect(warnSpy).toHaveBeenCalled()
			expect(String(warnSpy.mock.calls[0]?.[0])).toContain('[dex deploy] Warning:')
		} finally {
			warnSpy.mockRestore()
		}
	})

	test('scanUnsupportedStaticRoutes handles aliased re-exports, shorthand properties, and cross-module re-exports', async () => {
		const dir = await makeTempDir('dex-scan-static-edges-')
		await mkdir(path.join(dir, 'web', 'pages'), { recursive: true })
		await mkdir(path.join(dir, 'web', 'shared'), { recursive: true })

		await writeFile(
			path.join(dir, 'web', 'shared', 'ssr-meta.ts'),
			`export const sharedMeta = { renderStrategy: 'ssr' }\n`,
			'utf8'
		)
		await writeFile(
			path.join(dir, 'web', 'shared', 'spa-meta.ts'),
			`export const metadata = { renderStrategy: 'spa', title: 'Static' }\n`,
			'utf8'
		)

		await writeFile(
			path.join(dir, 'web', 'pages', 'aliased.tsx'),
			`const meta = { renderStrategy: 'ssr' }\nexport { meta as metadata }\nexport default function Aliased() { return <main /> }\n`,
			'utf8'
		)
		await writeFile(
			path.join(dir, 'web', 'pages', 'shorthand.tsx'),
			`const renderStrategy = 'isr'\nexport const metadata = { renderStrategy }\nexport default function Shorthand() { return <main /> }\n`,
			'utf8'
		)
		await writeFile(
			path.join(dir, 'web', 'pages', 'render-alias.tsx'),
			`let mode = 'ppr'\nexport { mode as render }\nexport default function RenderAlias() { return <main /> }\n`,
			'utf8'
		)
		await writeFile(
			path.join(dir, 'web', 'pages', 'reexport-ssr.tsx'),
			`export { sharedMeta as metadata } from '../shared/ssr-meta'\nexport default function ReexportSsr() { return <main /> }\n`,
			'utf8'
		)
		await writeFile(
			path.join(dir, 'web', 'pages', 'reexport-spa.tsx'),
			`export { metadata } from '../shared/spa-meta'\nexport default function ReexportSpa() { return <main /> }\n`,
			'utf8'
		)
		await writeFile(
			path.join(dir, 'web', 'pages', 'reexport-ext.tsx'),
			`export { metadata } from '@acme/external-meta'\nexport default function ReexportExt() { return <main /> }\n`,
			'utf8'
		)

		const scan = await scanUnsupportedStaticRoutes(dir, {})
		expect(scan.pages).toEqual([
			{ file: 'web/pages/aliased.tsx', strategy: 'ssr' },
			{ file: 'web/pages/reexport-ext.tsx', strategy: 're-exported' },
			{ file: 'web/pages/reexport-ssr.tsx', strategy: 'ssr' },
			{ file: 'web/pages/render-alias.tsx', strategy: 'ppr' },
			{ file: 'web/pages/shorthand.tsx', strategy: 'isr' },
		])
	})

	test('collectSourceFiles skips symlinks and handles EACCES and ENOTDIR gracefully', async () => {
		const dir = await makeTempDir('dex-collect-fs-edges-')
		await mkdir(path.join(dir, 'web', 'components', 'locked'), { recursive: true })
		await writeFile(path.join(dir, 'web', 'pages'), 'not-a-directory', 'utf8')
		await writeFile(
			path.join(dir, 'web', 'components', 'locked', 'Hidden.tsx'),
			`export const x = Bun.version\n`,
			'utf8'
		)
		await writeFile(
			path.join(dir, 'web', 'components', 'VisibleBad.tsx'),
			`export const y = Bun.version\n`,
			'utf8'
		)
		await writeFile(
			path.join(dir, 'outside-secret.ts'),
			`export const z = Bun.version\n`,
			'utf8'
		)
		await symlink(
			path.join(dir, 'outside-secret.ts'),
			path.join(dir, 'web', 'components', 'SymBad.ts')
		)

		await chmod(path.join(dir, 'web', 'components', 'locked'), 0o000)
		try {
			const staticScan = await scanUnsupportedStaticRoutes(dir, {})
			expect(staticScan.pages).toEqual([])

			const bunMatches = await scanFrontendBunUsage(dir, {})
			expect(bunMatches.map((m) => m.file)).toEqual(['web/components/VisibleBad.tsx'])
		} finally {
			await chmod(path.join(dir, 'web', 'components', 'locked'), 0o755)
		}
	})

	test('scanFrontendBunUsage covers AST edge cases, non-page loader stripping, and custom pagesDir/layoutsDir', async () => {
		const dir = await makeTempDir('dex-frontend-bun-edges-')
		await mkdir(path.join(dir, 'web', 'components'), { recursive: true })
		await mkdir(path.join(dir, 'web', 'layouts'), { recursive: true })
		await mkdir(path.join(dir, 'app', 'pages'), { recursive: true })
		await mkdir(path.join(dir, 'app', 'layouts'), { recursive: true })

		// Components/layouts are NOT stripped by createStripLoaderPlugin, so loader() there must still be flagged
		await writeFile(
			path.join(dir, 'web', 'components', 'CompWithLoader.tsx'),
			`export async function loader() { return Bun.version }\nexport function Comp() { return <div /> }\n`,
			'utf8'
		)
		await writeFile(
			path.join(dir, 'web', 'layouts', 'LayoutWithLoader.tsx'),
			`export const loader = () => Bun.version\nexport default function L({ children }: any) { return children }\n`,
			'utf8'
		)
		// ElementAccessExpression + bare Bun aliasing/destructuring
		await writeFile(
			path.join(dir, 'web', 'components', 'ElementAndAlias.tsx'),
			`const f = Bun['file']\nconst g = globalThis['Bun']\nconst b = Bun\nconst { version } = Bun\nexport { f, g, b, version }\n`,
			'utf8'
		)
		// Safe patterns: userObj.Bun.foo, type-only export from bun:sqlite, JsxAttribute matching import name
		await writeFile(
			path.join(dir, 'web', 'components', 'SafePatterns.tsx'),
			`export { type Database } from 'bun:sqlite'\nexport function readUser(userObj: any) { return userObj.Bun.foo }\n`,
			'utf8'
		)
		await writeFile(
			path.join(dir, 'app', 'pages', 'SafePage.tsx'),
			`import { Database } from 'bun:sqlite'\nexport async function loader() { return new Database(':memory:') }\nexport default function SafePage() { return <div Database="ok" /> }\n`,
			'utf8'
		)
		await writeFile(
			path.join(dir, 'app', 'pages', 'BadCustomPage.tsx'),
			`export default function BadCustomPage() { return <span>{window['Bun'].version}</span> }\n`,
			'utf8'
		)
		await writeFile(
			path.join(dir, 'app', 'layouts', 'BadCustomLayout.tsx'),
			`export default function BadCustomLayout() { return <span>{Bun['version']}</span> }\n`,
			'utf8'
		)

		const matches = await scanFrontendBunUsage(dir, {
			router: {
				pagesDir: 'app/pages',
				layoutsDir: 'app/layouts',
			},
		})
		expect(matches.map((m) => m.file)).toEqual([
			'app/layouts/BadCustomLayout.tsx',
			'app/pages/BadCustomPage.tsx',
			'web/components/CompWithLoader.tsx',
			'web/components/ElementAndAlias.tsx',
			'web/layouts/LayoutWithLoader.tsx',
		])
	})

	test('dexPrepareProvider supports silentWarnings, outDir, and defineArgs overrides', async () => {
		const dir = await makeTempDir('dex-prepare-opts-')
		await symlink(path.resolve(import.meta.dir, '../../../node_modules'), path.join(dir, 'node_modules'))
		await mkdir(path.join(dir, 'web', 'public'), { recursive: true })
		await mkdir(path.join(dir, 'web', 'pages'), { recursive: true })
		await writeFile(
			path.join(dir, 'web', 'public', 'index.html'),
			`<!doctype html><html><body><div id="root"></div><script type="module" src="/assets/client.js"></script></body></html>\n`,
			'utf8'
		)
		await writeFile(
			path.join(dir, 'web', 'pages', 'index.tsx'),
			`export default function Home() { return <main>{process.env.PUBLIC_TAG}</main> }\n`,
			'utf8'
		)

		const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
		try {
			const res = await dexPrepareProvider({
				rootDir: dir,
				provider: 'vercel',
				silentWarnings: true,
				outDir: '.vercel-custom/output',
				defineArgs: ['PUBLIC_TAG="hello-define"'],
			})
			expect(warnSpy).not.toHaveBeenCalled()
			expect(res.warnings.length).toBeGreaterThanOrEqual(1)
			expect(res.outputDir).toBe(path.join(dir, '.vercel-custom', 'output'))
			expect(res.config?.version).toBe(3)
			expect(res.filesWritten).toContain('.vercel-custom/output/config.json')
			expect(existsSync(path.join(dir, '.vercel-custom', 'output', 'config.json'))).toBe(true)
		} finally {
			warnSpy.mockRestore()
		}
	})

	test('generated Dockerfiles include ENV DO_NOT_TRACK=1 across docker, railway, and render', async () => {
		for (const provider of ['docker', 'railway', 'render'] as const) {
			const dir = await makeTempDir(`dex-dockerfile-dnt-${provider}-`)
			await dexPrepareProvider({ rootDir: dir, provider })
			const dockerfile = await readFile(path.join(dir, 'Dockerfile'), 'utf8')
			const runtimeIdx = dockerfile.indexOf('FROM debian:bookworm-slim AS runtime')
			expect(runtimeIdx).toBeGreaterThan(0)
			expect(dockerfile.slice(0, runtimeIdx)).toContain('ENV DO_NOT_TRACK=1')
			expect(dockerfile.slice(runtimeIdx)).toContain('ENV DO_NOT_TRACK=1')
		}
	})
})
