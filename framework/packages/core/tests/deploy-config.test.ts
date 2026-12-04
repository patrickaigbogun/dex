import { afterEach, describe, expect, it } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
	defineDeployConfig,
	getEnabledDeployTargets,
	loadDeployConfig,
	type DexDeployConfig,
} from '../src/index'

const tempDirs: string[] = []

async function makeTempDir(prefix = 'dex-deploy-config-test-'): Promise<string> {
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

describe('@dex/core deploy config', () => {
	it('returns empty object when config/deploy/index.* does not exist', async () => {
		const dir = await makeTempDir()
		const cfg = await loadDeployConfig(dir)
		expect(cfg).toEqual({})
		expect(getEnabledDeployTargets(cfg)).toEqual([])
	})

	it('defineDeployConfig preserves target configuration objects and booleans', () => {
		const cfg = defineDeployConfig({
			vercel: true,
			docker: { port: 7990 },
			cloudflare: false,
			netlify: { publish: 'build' },
			railway: true,
			render: false,
		})

		expect(cfg.vercel).toBe(true)
		expect(cfg.docker).toEqual({ port: 7990 })
		expect(cfg.cloudflare).toBe(false)
		expect(getEnabledDeployTargets(cfg)).toEqual(['vercel', 'docker', 'netlify', 'railway'])
	})

	it('loads config/deploy/index.ts and prefers .ts over .js/.mjs/.json', async () => {
		const dir = await makeTempDir()
		const deployDir = path.join(dir, 'config', 'deploy')
		await mkdir(deployDir, { recursive: true })

		await writeFile(
			path.join(deployDir, 'index.json'),
			JSON.stringify({ vercel: false, render: true }),
			'utf8'
		)
		await writeFile(
			path.join(deployDir, 'index.ts'),
			`export default {
				vercel: { regions: ['iad1'] },
				docker: true,
				netlify: false,
			}\n`,
			'utf8'
		)

		const cfg = await loadDeployConfig(dir)
		expect(cfg.vercel).toEqual({ regions: ['iad1'] })
		expect(cfg.docker).toBe(true)
		expect(cfg.netlify).toBe(false)
		expect(getEnabledDeployTargets(cfg)).toEqual(['vercel', 'docker'])
	})

	it('loads config/deploy/index.js, .mjs, and .json', async () => {
		const dirJs = await makeTempDir()
		await mkdir(path.join(dirJs, 'config', 'deploy'), { recursive: true })
		await writeFile(
			path.join(dirJs, 'config', 'deploy', 'index.js'),
			`export default { cloudflare: { compatibilityDate: '2025-01-01' } }\n`,
			'utf8'
		)
		const jsCfg = await loadDeployConfig(dirJs)
		expect(getEnabledDeployTargets(jsCfg)).toEqual(['cloudflare'])

		const dirMjs = await makeTempDir()
		await mkdir(path.join(dirMjs, 'config', 'deploy'), { recursive: true })
		await writeFile(
			path.join(dirMjs, 'config', 'deploy', 'index.mjs'),
			`export default { railway: true, render: false }\n`,
			'utf8'
		)
		const mjsCfg = await loadDeployConfig(dirMjs)
		expect(getEnabledDeployTargets(mjsCfg)).toEqual(['railway'])

		const dirJson = await makeTempDir()
		await mkdir(path.join(dirJson, 'config', 'deploy'), { recursive: true })
		await writeFile(
			path.join(dirJson, 'config', 'deploy', 'index.json'),
			JSON.stringify({ docker: true, netlify: { publish: 'build' }, vercel: false }),
			'utf8'
		)
		const jsonCfg = await loadDeployConfig(dirJson)
		expect(getEnabledDeployTargets(jsonCfg)).toEqual(['docker', 'netlify'])
	})

	it('supports named deployConfig export in config/deploy/index.ts', async () => {
		const dir = await makeTempDir()
		await mkdir(path.join(dir, 'config', 'deploy'), { recursive: true })
		await writeFile(
			path.join(dir, 'config', 'deploy', 'index.ts'),
			`export const deployConfig = { render: true, vercel: false }\n`,
			'utf8'
		)
		const cfg = await loadDeployConfig(dir)
		expect(getEnabledDeployTargets(cfg)).toEqual(['render'])
	})

	it('throws a descriptive error when an existing deploy config file is broken', async () => {
		const dirBrokenJson = await makeTempDir()
		await mkdir(path.join(dirBrokenJson, 'config', 'deploy'), { recursive: true })
		await writeFile(
			path.join(dirBrokenJson, 'config', 'deploy', 'index.json'),
			'{ invalid json',
			'utf8'
		)
		await expect(loadDeployConfig(dirBrokenJson)).rejects.toThrow(
			/Failed to load Dex deploy configuration/
		)

		const dirBrokenTs = await makeTempDir()
		await mkdir(path.join(dirBrokenTs, 'config', 'deploy'), { recursive: true })
		await writeFile(
			path.join(dirBrokenTs, 'config', 'deploy', 'index.ts'),
			'export default { vercel: ',
			'utf8'
		)
		await expect(loadDeployConfig(dirBrokenTs)).rejects.toThrow(
			/Failed to load Dex deploy configuration/
		)

		const dirNullExport = await makeTempDir()
		await mkdir(path.join(dirNullExport, 'config', 'deploy'), { recursive: true })
		await writeFile(
			path.join(dirNullExport, 'config', 'deploy', 'index.ts'),
			'export default null\n',
			'utf8'
		)
		await expect(loadDeployConfig(dirNullExport)).rejects.toThrow(
			/Failed to load Dex deploy configuration/
		)
	})

	it('getEnabledDeployTargets filters out false, undefined, null, and unknown keys', () => {
		const cfg = {
			vercel: true,
			docker: false,
			cloudflare: undefined,
			netlify: null,
			railway: {},
			render: { plan: 'free' },
			unknownTarget: true,
		} as unknown as DexDeployConfig

		expect(getEnabledDeployTargets(cfg)).toEqual(['vercel', 'railway', 'render'])
	})
})
