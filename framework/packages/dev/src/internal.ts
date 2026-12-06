import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { assertSafeRelativePath, loadConfigFile } from '@dex/shared'

export const CONFIG_CANDIDATES = [
	'config/core/index.ts',
	'config/core/index.js',
	'config/core/index.mjs',
	'config/core/index.json',
	'dex.config.ts',
	'dex.config.js',
	'dex.config.mjs',
	'dex.config.json',
	'dex.config.cjs',
	'config/dex.config.ts',
	'config/dex.config.js',
	'config/dex.config.mjs',
	'config/dex.config.json',
	'config/dex.config.cjs',
] as const

export const API_ENTRY_CANDIDATES = [
	'routes/api/index.ts',
	'routes/api/index.js',
	'routes/api.ts',
	'routes/api.js',
] as const

export const CLOUDFLARE_ASSETSIGNORE_CONTENT = `server
server.exe
__ssg
__ppr/
*.map
`

export async function loadDevProjectConfig(rootDir: string): Promise<Record<string, any>> {
	const loaded = await loadConfigFile<Record<string, any>>(rootDir, CONFIG_CANDIDATES, {
		docsPath: '/configuration',
		exportKeys: ['default', 'dexConfig', 'config'],
	})
	return loaded?.config ?? {}
}

/**
 * Validate a relative or root-contained directory path via `assertSafeRelativePath`.
 */
export function resolveSafeSubdir(rootDir: string, targetDir: string, label = 'outDir'): string {
	const resolvedRoot = path.resolve(rootDir)
	const canonicalRoot = assertSafeRelativePath(resolvedRoot, '.', { allowRoot: true })
	if (typeof targetDir !== 'string' || targetDir.trim().length === 0) {
		throw new Error(`Invalid ${label}: path must be a non-empty relative path inside rootDir.`)
	}
	const trimmed = targetDir.trim()
	if (path.isAbsolute(trimmed)) {
		const canonicalTarget = assertSafeRelativePath(path.resolve(trimmed), '.', { allowRoot: true })
		const rel = path.relative(canonicalRoot, canonicalTarget).split(path.sep).join('/')
		if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) {
			throw new Error(`Invalid ${label} "${targetDir}": resolved path escapes rootDir.`)
		}
		return assertSafeRelativePath(canonicalRoot, rel)
	}
	const withoutTrailing = trimmed.replace(/\/+$/, '')
	return assertSafeRelativePath(canonicalRoot, withoutTrailing)
}

/**
 * Resolve and validate `config.build.outDir` (defaulting to `'build'`) via `assertSafeRelativePath`.
 */
export function resolveSafeBuildDir(
	rootDir: string,
	cfg: Record<string, any>
): { outDirRel: string; buildDir: string } {
	const resolvedRoot = path.resolve(rootDir)
	const canonicalRoot = assertSafeRelativePath(resolvedRoot, '.', { allowRoot: true })
	const raw = cfg?.build?.outDir
	if (raw === undefined) {
		const outDirRel = 'build'
		return { outDirRel, buildDir: assertSafeRelativePath(canonicalRoot, outDirRel) }
	}
	if (typeof raw !== 'string') {
		throw new Error(`Invalid build.outDir: expected a relative directory path inside rootDir.`)
	}
	const trimmed = raw.trim()
	const normalizedRel = trimmed === '/' ? '' : trimmed.replace(/\/+$/, '')
	const buildDir = assertSafeRelativePath(canonicalRoot, normalizedRel)
	const outDirRel = path.relative(canonicalRoot, buildDir).split(path.sep).join('/')
	return { outDirRel, buildDir }
}

export function resolveConfigEntryRel(rootDir: string): string | null {
	for (const rel of CONFIG_CANDIDATES) {
		if (existsSync(path.join(rootDir, rel))) {
			return rel
		}
	}
	return null
}

export function resolveApiEntryRel(rootDir: string): string | null {
	for (const rel of API_ENTRY_CANDIDATES) {
		if (existsSync(path.join(rootDir, rel))) {
			return rel
		}
	}
	return null
}

export async function computeShortHash(filePath: string): Promise<string | null> {
	if (!existsSync(filePath)) return null
	const content = await readFile(filePath)
	return new Bun.CryptoHasher('sha256').update(content).digest('hex').slice(0, 8)
}

export function applyCacheBustingToHtml(
	html: string,
	clientHash: string | null,
	cssHash: string | null
): string {
	let out = html
	if (clientHash) {
		out = out.replace(
			/<script\b([^>]*?)\bsrc=["']\/assets\/client\.js(?:\?v=[^"']*)?["']([^>]*)>/gi,
			(_match, before: string, after: string) => {
				const attrs = `${before}${after}`
				const hasType = /\btype\s*=/i.test(attrs)
				const normalizedBefore = hasType ? before : `${before} type="module"`
				return `<script${normalizedBefore} src="/assets/client.js?v=${clientHash}"${after}>`
			}
		)
	}
	if (cssHash) {
		out = out.replace(
			/\bhref=["']\/assets\/styles\.css(?:\?v=[^"']*)?["']/gi,
			`href="/assets/styles.css?v=${cssHash}"`
		)
	}
	return out
}

export async function collectHtmlFiles(
	dir: string,
	opts?: { excludePrefixes?: readonly string[] }
): Promise<string[]> {
	const excludePrefixes = opts?.excludePrefixes ?? ['assets/', '__ssg/', '__ppr/']
	const files: string[] = []
	const glob = new Bun.Glob('**/*.html')
	for await (const rel of glob.scan({ cwd: dir, onlyFiles: true })) {
		const norm = rel.split(path.sep).join('/')
		if (excludePrefixes.some((prefix) => norm.startsWith(prefix))) continue
		files.push(path.join(dir, rel))
	}
	return files
}

export async function updateBuildHtmlCacheBusting(
	buildDir: string,
	clientHash: string | null,
	cssHash: string | null,
	opts?: { excludePrefixes?: readonly string[] }
): Promise<void> {
	if (!clientHash && !cssHash) return
	const htmlFiles = await collectHtmlFiles(buildDir, opts)
	for (const htmlFile of htmlFiles) {
		const raw = await readFile(htmlFile, 'utf8')
		const updated = applyCacheBustingToHtml(raw, clientHash, cssHash)
		if (updated !== raw) {
			await writeFile(htmlFile, updated, 'utf8')
		}
	}
}

export function formatBuildLogs(
	logs: Array<{ message: string; position?: { file?: string; line?: number; column?: number } | null }>
): string {
	return logs
		.map((log) => {
			const pos = log.position
			const loc = pos?.file ? `${pos.file}:${pos.line ?? 0}:${pos.column ?? 0}: ` : ''
			return `${loc}${log.message}`
		})
		.join('\n')
}

export function hasTailwindInstalled(rootDir: string): boolean {
	if (
		existsSync(path.join(rootDir, 'node_modules', 'tailwindcss')) ||
		existsSync(path.join(rootDir, 'node_modules', '@tailwindcss', 'cli')) ||
		existsSync(path.join(rootDir, 'node_modules', '.bin', 'tailwindcss'))
	) {
		return true
	}
	for (const pkg of ['@tailwindcss/cli/package.json', 'tailwindcss/package.json']) {
		try {
			Bun.resolveSync(pkg, rootDir)
			return true
		} catch {
			// continue
		}
	}
	return Boolean(Bun.which('tailwindcss'))
}

export function ensureTailwindAvailable(rootDir: string): void {
	if (!hasTailwindInstalled(rootDir)) {
		throw new Error(
			`Tailwind CSS is required to compile "web/styles/index.css", but neither "@tailwindcss/cli" nor "tailwindcss" could be resolved from "${rootDir}".\n` +
				`Fix: Install Tailwind CSS with "bun add -d tailwindcss @tailwindcss/cli" or remove "web/styles/index.css".`
		)
	}
}
