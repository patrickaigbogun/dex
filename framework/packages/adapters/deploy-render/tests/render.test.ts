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
	it('writes render.yaml, Dockerfile, .dockerignore, and .env.example', async () => {
		const dir = await makeTempDir()
		await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: '@acme/Render_App' }), 'utf8')
		expect(renderAdapter.name).toBe('render')

		const res = await renderAdapter.prepare({ rootDir: dir })
		expect(res.filesWritten).toEqual(['render.yaml', 'Dockerfile', '.dockerignore', '.env.example'])

		for (const rel of res.filesWritten) {
			expect(existsSync(path.join(dir, rel))).toBe(true)
		}

		const renderYaml = await readFile(path.join(dir, 'render.yaml'), 'utf8')
		expect(renderYaml).toContain('name: render-app')
		expect(renderYaml).toContain('runtime: docker')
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
		expect(await readFile(path.join(dir, 'render.yaml'), 'utf8')).toContain('runtime: docker')
	})
})
