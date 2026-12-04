import fs from 'node:fs'
import path from 'node:path'

const PUBLIC_ENV_KEY_RE = /^(NEXT_PUBLIC_|PUBLIC_|VITE_)[A-Za-z0-9_]+$/

export type DexPublicEnvOptions = {
	rootDir?: string
	envFile?: string
}

function resolveEnvPath(opts?: string | DexPublicEnvOptions): string {
	if (typeof opts === 'string') {
		return path.resolve(opts, '.env')
	}
	const baseDir = opts?.rootDir ?? process.cwd()
	return path.resolve(baseDir, opts?.envFile ?? '.env')
}

function parseDotEnv(envContent: string): Record<string, string> {
	const parsed: Record<string, string> = Object.create(null)
	for (const line of envContent.split('\n')) {
		const trimmed = line.trim()
		if (!trimmed || trimmed.startsWith('#')) continue
		const withoutExport = trimmed.startsWith('export ') ? trimmed.slice('export '.length).trim() : trimmed
		const eqIdx = withoutExport.indexOf('=')
		if (eqIdx === -1) continue
		const key = withoutExport.slice(0, eqIdx).trim()
		let rawVal = withoutExport.slice(eqIdx + 1).trim()
		if (
			(rawVal.startsWith('"') && rawVal.endsWith('"') && rawVal.length >= 2) ||
			(rawVal.startsWith("'") && rawVal.endsWith("'") && rawVal.length >= 2)
		) {
			rawVal = rawVal.slice(1, -1)
		}
		if (key) {
			parsed[key] = rawVal
		}
	}
	return parsed
}

/**
 * Reads environment variables from `Bun.env` (plus an optional `.env` file for
 * keys not already defined in `Bun.env`), filtering for those safe for client-side
 * injection (`NEXT_PUBLIC_`, `PUBLIC_`, or `VITE_`).
 * Returns a define map compatible with `Bun.build({ define })`.
 */
export function getPublicEnvDefineMap(opts?: string | DexPublicEnvOptions): Record<string, string> {
	const envPath = resolveEnvPath(opts)
	const env: Record<string, string | undefined> = Object.create(null)

	if (fs.existsSync(envPath)) {
		Object.assign(env, parseDotEnv(fs.readFileSync(envPath, 'utf-8')))
	}

	// Bun.env takes precedence over .env file entries
	Object.assign(env, Bun.env)

	const defineMap: Record<string, string> = {}
	for (const [key, value] of Object.entries(env)) {
		if (value !== undefined && PUBLIC_ENV_KEY_RE.test(key)) {
			defineMap[`process.env.${key}`] = JSON.stringify(value)
		}
	}

	return defineMap
}

/**
 * Reads environment variables from `.env` and `Bun.env`, filtering for those
 * safe for client-side injection (prefixed with NEXT_PUBLIC_, PUBLIC_, or VITE_).
 * Returns an array of `--define` arguments for Bun build/spawn.
 */
export function getPublicEnvDefines(opts: string | DexPublicEnvOptions = process.cwd()): string[] {
	const defineArgs: string[] = []
	for (const [key, value] of Object.entries(getPublicEnvDefineMap(opts))) {
		defineArgs.push('--define', `${key}=${value}`)
	}
	return defineArgs
}
