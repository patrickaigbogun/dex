import { describe, expect, it } from 'bun:test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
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
})
