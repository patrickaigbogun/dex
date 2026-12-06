import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createVercelAdapter, vercelAdapter } from '../src/index'

const tempDirs: string[] = []
const FRAMEWORK_NODE_MODULES = path.resolve(import.meta.dir, '../../../../node_modules')

async function makeTempDir(prefix = 'dex-deploy-vercel-'): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
	tempDirs.push(dir)
	await symlink(FRAMEWORK_NODE_MODULES, path.join(dir, 'node_modules'))
	return dir
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!
		await rm(dir, { recursive: true, force: true })
	}
})

describe('@dex/deploy-vercel', () => {
	it('prepares valid .vercel/output artifacts, config, and executable api.func in a temp directory', async () => {
		const dir = await makeTempDir()
		expect(vercelAdapter.name).toBe('vercel')

		const res = await vercelAdapter.prepare({ rootDir: dir })

		expect(res.filesWritten).toContain('.vercel/output/config.json')
		expect(res.filesWritten).toContain('.vercel/output/functions/api.func/index.mjs')
		expect(res.filesWritten).toContain('.env.example')
		expect(
			res.warnings?.some((w) => w.includes('logs/dex.log') && w.includes('Observability'))
		).toBe(true)

		const configPath = path.join(dir, '.vercel', 'output', 'config.json')
		expect(existsSync(configPath)).toBe(true)
		const parsedConfig = JSON.parse(await readFile(configPath, 'utf8'))
		expect(parsedConfig).toEqual({
			version: 3,
			routes: [
				{
					src: '/assets/(.*)',
					headers: { 'cache-control': 'public, max-age=31536000, immutable' },
					continue: true,
				},
				{ src: '/__dev/(.*)', status: 404 },
				{ src: '/__dex/data', dest: '/api' },
				{ src: '/api', dest: '/api' },
				{ src: '/api/(.*)', dest: '/api' },
				{ handle: 'filesystem' },
				{ src: '/(.*)', dest: '/index.html' },
			],
		})

		expect(existsSync(path.join(dir, '.vercel', 'output', 'static'))).toBe(true)

		const vcConfigPath = path.join(dir, '.vercel', 'output', 'functions', 'api.func', '.vc-config.json')
		const funcPkgPath = path.join(dir, '.vercel', 'output', 'functions', 'api.func', 'package.json')
		const funcEntryPath = path.join(dir, '.vercel', 'output', 'functions', 'api.func', 'index.mjs')
		expect(existsSync(vcConfigPath)).toBe(true)
		expect(existsSync(funcPkgPath)).toBe(true)
		expect(existsSync(funcEntryPath)).toBe(true)

		expect(JSON.parse(await readFile(vcConfigPath, 'utf8'))).toEqual({
			runtime: 'bun1.x',
			handler: 'index.mjs',
			launcherType: 'Nodejs',
			shouldAddHelpers: true,
		})
		expect(JSON.parse(await readFile(funcPkgPath, 'utf8'))).toEqual({ type: 'module' })

		const funcMod = await import(`${pathToFileURL(funcEntryPath).href}?t=${Date.now()}`)
		expect(typeof funcMod.fetch).toBe('function')
		expect(typeof funcMod.default?.fetch).toBe('function')

		const healthRes = await funcMod.default.fetch(new Request('http://localhost/api/v1/health'))
		expect(healthRes.status).toBe(200)
		expect(await healthRes.json()).toEqual({ ok: true })

		const envExample = await readFile(path.join(dir, '.env.example'), 'utf8')
		expect(envExample).toContain('NODE_ENV=production')
		expect(envExample).toContain('PORT=7990')
		expect(envExample).toContain('PUBLIC_API_URL=http://localhost:7990')
	})

	it('does not overwrite existing user .env.example without force: true', async () => {
		const dir = await makeTempDir()
		const customEnv = 'CUSTOM_VERCEL_VAR=1\n'
		await writeFile(path.join(dir, '.env.example'), customEnv, 'utf8')

		const adapter = createVercelAdapter()
		const res = await adapter.prepare({ rootDir: dir })

		expect(res.filesWritten).not.toContain('.env.example')
		expect(await readFile(path.join(dir, '.env.example'), 'utf8')).toBe(customEnv)

		const forced = await adapter.prepare({ rootDir: dir, force: true })
		expect(forced.filesWritten).toContain('.env.example')
		expect(await readFile(path.join(dir, '.env.example'), 'utf8')).toContain('NODE_ENV=production')
	})

	it('supports custom outDir and defineArgs routed via dexPrepareProvider (warnings, .env.example, deployCfg false, real filesWritten)', async () => {
		const dir = await makeTempDir()
		await mkdir(path.join(dir, 'web', 'public'), { recursive: true })
		await mkdir(path.join(dir, 'web', 'components'), { recursive: true })
		await mkdir(path.join(dir, 'web', 'pages'), { recursive: true })
		await writeFile(
			path.join(dir, 'web', 'public', 'index.html'),
			`<!doctype html><html><body><div id="root"></div><script type="module" src="/assets/client.js"></script></body></html>\n`,
			'utf8'
		)
		await writeFile(
			path.join(dir, 'web', 'components', 'ClientEnv.tsx'),
			`export function ClientEnv() { return <span>{process.env.PUBLIC_CUSTOM_TAG ?? Bun.version}</span> }\n`,
			'utf8'
		)
		await writeFile(
			path.join(dir, 'web', 'pages', 'index.tsx'),
			`import { ClientEnv } from '../components/ClientEnv'\nexport default function Home() { return <ClientEnv /> }\n`,
			'utf8'
		)

		const adapter = createVercelAdapter({
			outDir: '.custom-vercel/output',
			defineArgs: ['PUBLIC_CUSTOM_TAG="from-adapter-define"'],
		})
		const res = await adapter.prepare({ rootDir: dir })

		expect(res.outputDir).toBe(path.join(dir, '.custom-vercel', 'output'))
		expect(res.config?.version).toBe(3)
		expect(res.filesWritten).toContain('.custom-vercel/output/config.json')
		expect(res.filesWritten).toContain('.custom-vercel/output/static/assets/client.js')
		expect(res.filesWritten).toContain('.env.example')
		expect(res.warnings?.some((w) => w.includes('logs/dex.log'))).toBe(true)
		expect(res.warnings?.some((w) => w.includes('web/components/ClientEnv.tsx'))).toBe(true)
		expect(existsSync(path.join(dir, '.custom-vercel', 'output', 'config.json'))).toBe(true)

		// Respects deploy.vercel === false even when custom outDir is passed
		await mkdir(path.join(dir, 'config', 'deploy'), { recursive: true })
		await writeFile(
			path.join(dir, 'config', 'deploy', 'index.ts'),
			`export default { vercel: false }\n`,
			'utf8'
		)
		await expect(
			createVercelAdapter({ outDir: '.custom-vercel/output' }).prepare({ rootDir: dir, force: true })
		).rejects.toThrow(/disabled/i)

		await expect(
			createVercelAdapter().prepare({ rootDir: dir, outDir: '../escape' }),
		).rejects.toThrow(/Invalid outDir "\.\.\/escape"/i)

		await expect(
			createVercelAdapter({ outDir: '.' }).prepare({ rootDir: dir }),
		).rejects.toThrow(/Invalid outDir "\."/i)
	})

	it('preserves existing non-empty .vercel/output when force is false and still computes warnings', async () => {
		const dir = await makeTempDir()
		const outputDir = path.join(dir, '.vercel', 'output')
		await mkdir(outputDir, { recursive: true })
		await mkdir(path.join(dir, 'web', 'components'), { recursive: true })
		await writeFile(
			path.join(dir, 'web', 'components', 'BadClient.tsx'),
			`export const v = Bun.version\n`,
			'utf8'
		)

		const existingConfig = { version: 3 as const, routes: [{ src: '/custom', dest: '/custom' }] }
		const configPath = path.join(outputDir, 'config.json')
		const markerPath = path.join(outputDir, 'marker.txt')
		await writeFile(configPath, JSON.stringify(existingConfig), 'utf8')
		await writeFile(markerPath, 'keep-existing-output', 'utf8')

		const adapter = createVercelAdapter()
		const res = await adapter.prepare({ rootDir: dir, force: false })

		expect(res.filesWritten).toEqual([])
		expect(res.outputDir).toBe(outputDir)
		expect(res.config).toEqual(existingConfig)
		expect(res.warnings?.some((w) => w.includes('logs/dex.log') && w.includes('Observability'))).toBe(true)
		expect(res.warnings?.some((w) => w.includes('web/components/BadClient.tsx'))).toBe(true)
		expect(await readFile(markerPath, 'utf8')).toBe('keep-existing-output')
		expect(JSON.parse(await readFile(configPath, 'utf8'))).toEqual(existingConfig)
	})
})
