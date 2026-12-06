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

function parseDotEnvValue(rawAfterEq: string): string {
	const trimmedStart = rawAfterEq.trimStart()
	if (!trimmedStart) return ''

	const quote = trimmedStart[0]
	if (quote === '"') {
		let out = ''
		let i = 1
		while (i < trimmedStart.length) {
			const ch = trimmedStart[i]!
			if (ch === '\\' && i + 1 < trimmedStart.length) {
				const next = trimmedStart[i + 1]!
				if (next === 'n') out += '\n'
				else if (next === 'r') out += '\r'
				else if (next === 't') out += '\t'
				else if (next === '"') out += '"'
				else if (next === '\\') out += '\\'
				else if (next === '$') out += '$'
				else out += `\\${next}`
				i += 2
				continue
			}
			if (ch === '"') {
				return out
			}
			out += ch
			i++
		}
		return out
	}

	if (quote === "'") {
		let out = ''
		let i = 1
		while (i < trimmedStart.length) {
			const ch = trimmedStart[i]!
			if (ch === "'") {
				return out
			}
			out += ch
			i++
		}
		return out
	}

	const hashIdx = trimmedStart.indexOf('#')
	const unquoted = hashIdx === -1 ? trimmedStart : trimmedStart.slice(0, hashIdx)
	return unquoted.trim()
}

function parseDotEnv(envContent: string): Record<string, string> {
	const parsed: Record<string, string> = Object.create(null)
	for (const line of envContent.split(/\r?\n/)) {
		const trimmed = line.trim()
		if (!trimmed || trimmed.startsWith('#')) continue
		const withoutExport = /^export\s+/.test(trimmed)
			? trimmed.replace(/^export\s+/, '').trim()
			: trimmed
		const eqIdx = withoutExport.indexOf('=')
		if (eqIdx === -1) continue
		const key = withoutExport.slice(0, eqIdx).trim()
		if (!key) continue
		parsed[key] = parseDotEnvValue(withoutExport.slice(eqIdx + 1))
	}
	return parsed
}

function readCwdAutoLoadedDotEnv(excludePath: string): Record<string, string> {
	const loaded: Record<string, string> = Object.create(null)
	const cwd = process.cwd()
	const nodeEnv = process.env.NODE_ENV
	const candidates = ['.env', '.env.local']
	if (nodeEnv) {
		candidates.push(`.env.${nodeEnv}`, `.env.${nodeEnv}.local`)
	}
	for (const file of candidates) {
		const candidatePath = path.resolve(cwd, file)
		if (candidatePath === excludePath) continue
		if (!fs.existsSync(candidatePath)) continue
		try {
			Object.assign(loaded, parseDotEnv(fs.readFileSync(candidatePath, 'utf-8')))
		} catch {
			// ignore unreadable optional cwd dotenv files
		}
	}
	return loaded
}

/**
 * Reads environment variables from `Bun.env` (plus an optional `.env` file for
 * keys not already defined in `Bun.env`), filtering for those safe for client-side
 * injection (`NEXT_PUBLIC_`, `PUBLIC_`, or `VITE_`).
 * Returns a define map compatible with `Bun.build({ define })`.
 */
export function getPublicEnvDefineMap(opts?: string | DexPublicEnvOptions): Record<string, string> {
	const envPath = resolveEnvPath(opts)
	const hasExplicitEnvFile = typeof opts === 'object' && opts?.envFile !== undefined
	const env: Record<string, string | undefined> = Object.create(null)

	if (fs.existsSync(envPath)) {
		Object.assign(env, parseDotEnv(fs.readFileSync(envPath, 'utf-8')))
	}

	const cwdAutoLoaded = hasExplicitEnvFile
		? readCwdAutoLoadedDotEnv(envPath)
		: (Object.create(null) as Record<string, string>)

	// Real process.env / Bun.env takes precedence over .env file entries,
	// while ignoring entries auto-loaded by Bun from CWD .env when an explicit envFile was passed.
	for (const [key, value] of Object.entries(Bun.env)) {
		if (value === undefined) continue
		if (
			hasExplicitEnvFile &&
			Object.prototype.hasOwnProperty.call(cwdAutoLoaded, key) &&
			cwdAutoLoaded[key] === value
		) {
			continue
		}
		env[key] = value
	}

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
