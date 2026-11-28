import { test, expect, describe } from 'bun:test'
import {
	parseArgs,
	parseSemverLikeTag,
	compareSemver,
	bumpSemver,
	formatSemverTag,
	cachePathForTemplate,
	validateTag,
	safeJoin,
	DEFAULT_PACKAGES,
	findProjectRoot,
	resolveEnabledPackages,
	parseSHA256Sums,
	cmdScaffold,
	cmdTemplate,
	scaffoldMissingStarterFiles,
} from '../src/cli'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

describe('CLI utilities', () => {
	test('parseArgs correctly handles boolean flags and positional arguments', () => {
		const argv = ['scaffold', 'my-app', '--no-cache', '--fresh', '--all', '--force', '--interactive', '--no-install', '--dry-run', '--include-template', '-p', '-v', '-f', '--repo', 'owner/repo', 'extra']
		const res = parseArgs(argv)
		expect(res.positional).toEqual(['scaffold', 'my-app', 'extra'])
		expect(res.flags['no-cache']).toBe(true)
		expect(res.flags['fresh']).toBe(true)
		expect(res.flags['all']).toBe(true)
		expect(res.flags['force']).toBe(true)
		expect(res.flags['interactive']).toBe(true)
		expect(res.flags['no-install']).toBe(true)
		expect(res.flags['dry-run']).toBe(true)
		expect(res.flags['include-template']).toBe(true)
		expect(res.flags['p']).toBe(true)
		expect(res.flags['v']).toBe(true)
		expect(res.flags['f']).toBe(true)
		expect(res.flags['repo']).toBe('owner/repo')
	})

	test('DEFAULT_PACKAGES includes core and validation', () => {
		expect(DEFAULT_PACKAGES).toEqual(['core', 'router', 'server', 'dev', 'pie', 'validation'])
	})

	test('findProjectRoot prefers config/core/index.ts and resolveEnabledPackages resolves split configs', async () => {
		const root = mkdtempSync(path.join(os.tmpdir(), 'dex-cli-test-'))
		try {
			const coreDir = path.join(root, 'config', 'core')
			mkdirSync(coreDir, { recursive: true })
			writeFileSync(path.join(coreDir, 'index.ts'), 'export default {}\n')
			writeFileSync(path.join(coreDir, 'router.ts'), 'export default {}\n')
			writeFileSync(path.join(coreDir, 'server.ts'), 'export default {}\n')
			writeFileSync(path.join(root, 'dex.config.ts'), 'export default {}\n')

			const nested = path.join(root, 'web', 'pages')
			mkdirSync(nested, { recursive: true })

			const found = await findProjectRoot(nested)
			expect(found?.root).toBe(root)
			expect(found?.configPath).toBe(path.join(coreDir, 'index.ts'))
			expect(resolveEnabledPackages(root)).toEqual(['core', 'router', 'server'])
		} finally {
			rmSync(root, { recursive: true, force: true })
		}
	})

	test('parseSHA256Sums parses valid lines', () => {
		const sums = parseSHA256Sums(
			'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90  dex-package-core.tgz\n'
		)
		expect(sums['dex-package-core.tgz']).toBe('a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90')
	})

	test('Semver parsing, comparison, bumping and formatting', () => {
		const parsed = parseSemverLikeTag('v0.2.1')
		expect(parsed).not.toBeNull()
		expect(parsed?.parts).toEqual([0, 2, 1])
		expect(parsed?.strict).toBe(true)

		const loose = parseSemverLikeTag('1.2')
		expect(loose?.parts).toEqual([1, 2, 0])

		expect(compareSemver([0, 2, 2], [0, 2, 1])).toBeGreaterThan(0)
		expect(compareSemver([0, 2, 1], [0, 2, 2])).toBeLessThan(0)
		expect(compareSemver([0, 2, 1], [0, 2, 1])).toBe(0)

		expect(bumpSemver([0, 2, 1], 'patch')).toEqual([0, 2, 2])
		expect(bumpSemver([0, 2, 1], 'minor')).toEqual([0, 3, 0])
		expect(bumpSemver([0, 2, 1], 'major')).toEqual([1, 0, 0])

		expect(formatSemverTag([0, 2, 6])).toBe('v0.2.6')
	})

	test('cachePathForTemplate', () => {
		const p = cachePathForTemplate('foo/bar', 'v1.0.0', 'asset.tgz')
		expect(p).toContain('foo__bar')
		expect(p).toContain('v1.0.0')
		expect(p).toContain('asset.tgz')
	})

	test('validateTag', () => {
		expect(validateTag('v1.0.0')).toBe('v1.0.0')
		expect(validateTag('1.2.3-beta.1')).toBe('1.2.3-beta.1')
		expect(() => validateTag('v1..0')).toThrow()
		expect(() => validateTag('-v1')).toThrow()
		expect(() => validateTag('')).toThrow()
	})

	test('safeJoin', () => {
		const root = '/tmp/dest'
		expect(safeJoin(root, 'foo/bar.ts')).toBe(path.resolve(root, 'foo/bar.ts'))
		expect(() => safeJoin(root, '../outside')).toThrow()
		expect(() => safeJoin(root, 'foo/../../outside')).toThrow()
		expect(() => safeJoin(root, '')).toThrow()
		expect(() => safeJoin(root, '\0')).toThrow()
	})

	test('cmdScaffold rejects obsolete --mode mpa cleanly', async () => {
		const root = mkdtempSync(path.join(os.tmpdir(), 'dex-cli-mpa-'))
		const target = path.join(root, 'my-app')
		try {
			await expect(cmdScaffold(target, { mode: 'mpa' })).rejects.toThrow(/unsupported mode "mpa"/i)
			expect(existsSync(target)).toBe(false)
		} finally {
			rmSync(root, { recursive: true, force: true })
		}
	})

	test('cmdTemplate list shows only spa as official template', async () => {
		const logs: string[] = []
		const origLog = console.log
		console.log = (...args: any[]) => {
			logs.push(args.map(String).join(' '))
		}
		try {
			await cmdTemplate(['template', 'list'], {})
		} finally {
			console.log = origLog
		}
		const output = logs.join('\n')
		expect(output).toContain('- spa')
		expect(output).not.toContain('mpa')
	})

	test('scaffoldMissingStarterFiles creates index.css, index.html, and updated lib/api.ts without overwriting user files', async () => {
		const root = mkdtempSync(path.join(os.tmpdir(), 'dex-cli-starter-'))
		try {
			const pagesDir = path.join(root, 'web', 'pages')
			mkdirSync(pagesDir, { recursive: true })
			const customPage = 'export default function CustomHome() { return <div>Keep Me</div> }\n'
			writeFileSync(path.join(pagesDir, 'index.tsx'), customPage)

			await scaffoldMissingStarterFiles(root, ['core', 'router', 'server', 'pie'])

			expect(readFileSync(path.join(pagesDir, 'index.tsx'), 'utf8')).toBe(customPage)
			expect(existsSync(path.join(root, 'web', 'public', 'index.html'))).toBe(true)
			expect(readFileSync(path.join(root, 'web', 'styles', 'index.css'), 'utf8')).toBe('@import "tailwindcss";\n')
			expect(existsSync(path.join(root, 'routes', 'api', 'index.ts'))).toBe(true)

			const apiTs = readFileSync(path.join(root, 'lib', 'api.ts'), 'utf8')
			expect(apiTs).toContain("import type { ApiRoutes } from '../.dex/generated/api'")
			expect(apiTs).not.toContain('@core/api/generated')
		} finally {
			rmSync(root, { recursive: true, force: true })
		}
	})
})
