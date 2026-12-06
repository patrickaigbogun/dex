import { describe, expect, it } from 'bun:test'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { getPublicEnvDefineMap, getPublicEnvDefines } from '../src/env'

function withTempEnv(vars: Record<string, string>, fn: () => void) {
	const previous = new Map<string, string | undefined>()
	for (const [k, v] of Object.entries(vars)) {
		previous.set(k, Bun.env[k])
		Bun.env[k] = v
	}
	try {
		fn()
	} finally {
		for (const [k, prev] of previous.entries()) {
			if (prev === undefined) {
				delete Bun.env[k]
			} else {
				Bun.env[k] = prev
			}
		}
	}
}

describe('getPublicEnvDefines', () => {
	it('filters and converts public environment variables into bun define flags', () => {
		withTempEnv(
			{
				PUBLIC_API_URL: 'https://api.example.com',
				NEXT_PUBLIC_CLIENT_ID: 'client_12345',
				VITE_APP_NAME: 'Concord',
				SECRET_KEY: 'super_secret',
			},
			() => {
				const defines = getPublicEnvDefines()

				expect(defines).toContain('--define')
				expect(defines).toContain('process.env.PUBLIC_API_URL="https://api.example.com"')
				expect(defines).toContain('process.env.NEXT_PUBLIC_CLIENT_ID="client_12345"')
				expect(defines).toContain('process.env.VITE_APP_NAME="Concord"')

				// Secret key should NOT be included
				const secretPresent = defines.some((d) => d.includes('SECRET_KEY'))
				expect(secretPresent).toBe(false)
			}
		)
	})
})

describe('getPublicEnvDefineMap', () => {
	it('returns a Bun.build define map from Bun.env and optional .env with Bun.env precedence', () => {
		const tmpDir = path.join(os.tmpdir(), `dex-test-env-${Date.now()}`)
		mkdirSync(tmpDir, { recursive: true })
		const envPath = path.join(tmpDir, '.env.custom')
		writeFileSync(
			envPath,
			[
				'PUBLIC_FROM_FILE="from-file"',
				'PUBLIC_OVERRIDE_ME="from-file"',
				'PRIVATE_FROM_FILE="hidden"',
			].join('\n')
		)

		try {
			withTempEnv(
				{
					PUBLIC_OVERRIDE_ME: 'from-bun-env',
					NEXT_PUBLIC_FEATURE: 'enabled',
					SECRET_TOKEN: 'nope',
				},
				() => {
					const map = getPublicEnvDefineMap({ rootDir: tmpDir, envFile: '.env.custom' })
					expect(map['process.env.PUBLIC_FROM_FILE']).toBe('"from-file"')
					expect(map['process.env.PUBLIC_OVERRIDE_ME']).toBe('"from-bun-env"')
					expect(map['process.env.NEXT_PUBLIC_FEATURE']).toBe('"enabled"')
					expect(map['process.env.PRIVATE_FROM_FILE']).toBeUndefined()
					expect(map['process.env.SECRET_TOKEN']).toBeUndefined()
				}
			)
		} finally {
			rmSync(tmpDir, { recursive: true, force: true })
		}
	})

	it('strips unquoted inline # comments, handles escaped quotes/newlines, and does not let CWD .env override explicit envFile', () => {
		const tmpDir = path.join(os.tmpdir(), `dex-test-env-hardening-${Date.now()}`)
		mkdirSync(tmpDir, { recursive: true })
		writeFileSync(
			path.join(tmpDir, '.env'),
			[
				'PUBLIC_API_URL=http://cwd-default.local # inline comment',
				'PUBLIC_OS_OVERRIDE=cwd_default',
				'PUBLIC_CWD_ONLY=from-cwd-only',
			].join('\n')
		)
		writeFileSync(
			path.join(tmpDir, '.env.prod'),
			[
				'PUBLIC_API_URL=https://prod.example.com # prod comment',
				'PUBLIC_OS_OVERRIDE=prod_file',
				'PUBLIC_QUOTED="line1\\n\\"quoted\\"#kept" # trailing comment',
				"PUBLIC_SINGLE='single # kept' # trailing",
			].join('\r\n')
		)

		const envSrcPath = path.resolve(import.meta.dir, '../src/env.ts')
		try {
			const proc = Bun.spawnSync(
				[
					'bun',
					'-e',
					`import { getPublicEnvDefineMap } from ${JSON.stringify(envSrcPath)}; console.log(JSON.stringify(getPublicEnvDefineMap({ envFile: '.env.prod' })));`,
				],
				{
					cwd: tmpDir,
					env: {
						...process.env,
						PUBLIC_OS_OVERRIDE: 'from-real-os',
					},
				}
			)
			expect(proc.exitCode).toBe(0)
			const map = JSON.parse(proc.stdout.toString().trim()) as Record<string, string>
			expect(map['process.env.PUBLIC_API_URL']).toBe('"https://prod.example.com"')
			expect(map['process.env.PUBLIC_OS_OVERRIDE']).toBe('"from-real-os"')
			expect(map['process.env.PUBLIC_CWD_ONLY']).toBeUndefined()
			expect(map['process.env.PUBLIC_QUOTED']).toBe(JSON.stringify('line1\n"quoted"#kept'))
			expect(map['process.env.PUBLIC_SINGLE']).toBe('"single # kept"')
		} finally {
			rmSync(tmpDir, { recursive: true, force: true })
		}
	})

	it('inlines exact runtime string values when passed to Bun.build({ define })', async () => {
		const tmpDir = path.join(os.tmpdir(), `dex-test-env-bunbuild-${Date.now()}`)
		mkdirSync(tmpDir, { recursive: true })
		const envPath = path.join(tmpDir, '.env.build')
		const entryPath = path.join(tmpDir, 'entry.ts')
		const outDir = path.join(tmpDir, 'out')

		writeFileSync(
			envPath,
			[
				'PUBLIC_API_URL=https://api.dexx.systems # inline comment',
				'PUBLIC_QUOTED="line1\\n\\"quoted\\"#kept" # trailing',
				"PUBLIC_SINGLE='single # kept'",
				'SECRET_FROM_FILE="top-secret-file-value"',
			].join('\n')
		)
		writeFileSync(
			entryPath,
			[
				'export const apiUrl = process.env.PUBLIC_API_URL',
				'export const quoted = process.env.PUBLIC_QUOTED',
				'export const single = process.env.PUBLIC_SINGLE',
				'export const overrideVal = process.env.PUBLIC_OVERRIDE_ME',
				'export const secretFile = process.env.SECRET_FROM_FILE',
				'export const secretEnv = process.env.SECRET_TOKEN',
			].join('\n')
		)

		let defineMap: Record<string, string> = {}
		try {
			withTempEnv(
				{
					PUBLIC_OVERRIDE_ME: 'bun-env-value',
					SECRET_TOKEN: 'top-secret-env-value',
				},
				() => {
					defineMap = getPublicEnvDefineMap({ rootDir: tmpDir, envFile: '.env.build' })
				}
			)

			const buildResult = await Bun.build({
				entrypoints: [entryPath],
				outdir: outDir,
				format: 'esm',
				target: 'bun',
				minify: false,
				define: defineMap,
			})
			expect(buildResult.success).toBe(true)

			const builtPath = path.join(outDir, 'entry.js')
			const builtCode = readFileSync(builtPath, 'utf8')
			expect(builtCode).not.toContain('top-secret-file-value')
			expect(builtCode).not.toContain('top-secret-env-value')

			const mod = await import(pathToFileURL(builtPath).href + `?t=${Date.now()}`)
			expect(mod.apiUrl).toBe('https://api.dexx.systems')
			expect(mod.quoted).toBe('line1\n"quoted"#kept')
			expect(mod.single).toBe('single # kept')
			expect(mod.overrideVal).toBe('bun-env-value')
			expect(mod.secretFile).toBeUndefined()
			expect(mod.secretEnv).toBeUndefined()
		} finally {
			rmSync(tmpDir, { recursive: true, force: true })
		}
	})
})
