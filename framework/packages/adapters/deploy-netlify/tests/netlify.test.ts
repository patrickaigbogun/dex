import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createNetlifyAdapter, netlifyAdapter } from '../src/index'

const tempDirs: string[] = []

async function makeTempDir(prefix = 'dex-deploy-netlify-'): Promise<string> {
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

describe('@dex/deploy-netlify', () => {
	it('writes netlify.toml and .env.example', async () => {
		const dir = await makeTempDir()
		expect(netlifyAdapter.name).toBe('netlify')

		const res = await netlifyAdapter.prepare({ rootDir: dir })
		expect(res.filesWritten).toEqual(['netlify.toml', '.env.example'])

		for (const rel of res.filesWritten) {
			expect(existsSync(path.join(dir, rel))).toBe(true)
		}

		const netlifyToml = await readFile(path.join(dir, 'netlify.toml'), 'utf8')
		expect(netlifyToml).toContain('command = "bun run build && rm -rf build/server')
		expect(netlifyToml).toContain('rm -rf build/server')
		expect(netlifyToml).toContain('publish = "build"')
	})

	it('does not overwrite existing user files unless force is true', async () => {
		const dir = await makeTempDir()
		const customToml = '[build]\n  publish = "dist"\n'
		await writeFile(path.join(dir, 'netlify.toml'), customToml, 'utf8')

		const adapter = createNetlifyAdapter()
		const res = await adapter.prepare({ rootDir: dir })

		expect(res.filesWritten).toEqual(['.env.example'])
		expect(await readFile(path.join(dir, 'netlify.toml'), 'utf8')).toBe(customToml)

		const forced = await adapter.prepare({ rootDir: dir, force: true })
		expect(forced.filesWritten).toEqual(['netlify.toml', '.env.example'])
		expect(await readFile(path.join(dir, 'netlify.toml'), 'utf8')).toContain('publish = "build"')
	})
})
