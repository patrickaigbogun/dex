import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { cloudflareAdapter, createCloudflareAdapter } from '../src/index'

const tempDirs: string[] = []

async function makeTempDir(prefix = 'dex-deploy-cloudflare-'): Promise<string> {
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

describe('@dex/deploy-cloudflare', () => {
	it('writes valid wrangler.toml, build/.assetsignore, and .env.example', async () => {
		const dir = await makeTempDir()
		await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: '@acme/cf-app' }), 'utf8')
		expect(cloudflareAdapter.name).toBe('cloudflare')

		const res = await cloudflareAdapter.prepare({ rootDir: dir })
		expect(res.filesWritten).toEqual(['wrangler.toml', 'build/.assetsignore', '.env.example'])

		for (const rel of res.filesWritten) {
			expect(existsSync(path.join(dir, rel))).toBe(true)
		}

		const wranglerRaw = await readFile(path.join(dir, 'wrangler.toml'), 'utf8')
		const wrangler = Bun.TOML.parse(wranglerRaw)
		expect(wrangler).toEqual({
			name: 'cf-app',
			compatibility_date: '2025-01-01',
			compatibility_flags: ['nodejs_compat'],
			assets: {
				directory: 'build',
				not_found_handling: 'single-page-application',
			},
		})

		const assetsIgnore = await readFile(path.join(dir, 'build/.assetsignore'), 'utf8')
		expect(assetsIgnore.trim().split('\n')).toEqual([
			'server',
			'server.exe',
			'__ssg',
			'__ppr/',
			'*.map',
		])

		const envExample = await readFile(path.join(dir, '.env.example'), 'utf8')
		expect(envExample).toContain('NODE_ENV=production')
		expect(envExample).toContain('PORT=7990')
		expect(envExample).toContain('PUBLIC_API_URL=http://localhost:7990')
	})

	it('does not overwrite existing user files unless force is true', async () => {
		const dir = await makeTempDir()
		const customWrangler = 'name = "user-custom-worker"\n'
		await writeFile(path.join(dir, 'wrangler.toml'), customWrangler, 'utf8')

		const adapter = createCloudflareAdapter()
		const res = await adapter.prepare({ rootDir: dir })

		expect(res.filesWritten).toEqual(['build/.assetsignore', '.env.example'])
		expect(await readFile(path.join(dir, 'wrangler.toml'), 'utf8')).toBe(customWrangler)

		const forced = await adapter.prepare({ rootDir: dir, force: true })
		expect(forced.filesWritten).toEqual(['wrangler.toml', 'build/.assetsignore', '.env.example'])
		const parsedForced = Bun.TOML.parse(await readFile(path.join(dir, 'wrangler.toml'), 'utf8'))
		expect(parsedForced).toMatchObject({
			compatibility_date: '2025-01-01',
			compatibility_flags: ['nodejs_compat'],
			assets: {
				directory: 'build',
				not_found_handling: 'single-page-application',
			},
		})
	})
})
