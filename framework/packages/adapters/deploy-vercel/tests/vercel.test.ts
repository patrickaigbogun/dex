import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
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
	it('prepares .vercel/output artifacts and .env.example in a temp directory', async () => {
		const dir = await makeTempDir()
		expect(vercelAdapter.name).toBe('vercel')

		const res = await vercelAdapter.prepare({ rootDir: dir })

		expect(res.filesWritten).toContain('.vercel/output/config.json')
		expect(res.filesWritten).toContain('.vercel/output/functions/api.func/index.mjs')
		expect(res.filesWritten).toContain('.env.example')

		const configPath = path.join(dir, '.vercel', 'output', 'config.json')
		expect(existsSync(configPath)).toBe(true)
		const parsedConfig = JSON.parse(await readFile(configPath, 'utf8'))
		expect(parsedConfig.version).toBe(3)

		expect(existsSync(path.join(dir, '.vercel', 'output', 'static'))).toBe(true)
		expect(existsSync(path.join(dir, '.vercel', 'output', 'functions', 'api.func', 'index.mjs'))).toBe(true)
		expect(existsSync(path.join(dir, '.vercel', 'output', 'functions', 'api.func', '.vc-config.json'))).toBe(true)
		expect(existsSync(path.join(dir, '.vercel', 'output', 'functions', 'api.func', 'package.json'))).toBe(true)
		expect(existsSync(path.join(dir, '.env.example'))).toBe(true)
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

	it('supports custom outDir option via createVercelAdapter', async () => {
		const dir = await makeTempDir()
		const adapter = createVercelAdapter({ outDir: '.custom-vercel/output' })
		const res = await adapter.prepare({ rootDir: dir })

		expect(res.outputDir).toBe(path.join(dir, '.custom-vercel', 'output'))
		expect(existsSync(path.join(dir, '.custom-vercel', 'output', 'config.json'))).toBe(true)
	})

	it('preserves existing non-empty .vercel/output when force is false', async () => {
		const dir = await makeTempDir()
		const outputDir = path.join(dir, '.vercel', 'output')
		await mkdir(outputDir, { recursive: true })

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
		expect(await readFile(markerPath, 'utf8')).toBe('keep-existing-output')
		expect(JSON.parse(await readFile(configPath, 'utf8'))).toEqual(existingConfig)
	})
})
