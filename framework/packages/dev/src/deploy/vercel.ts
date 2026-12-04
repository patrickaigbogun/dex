import { existsSync } from 'node:fs'
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { generateFsRoutes, generateLayouts } from '@dex/router/generate'
import { dexBuildClient, dexPrepareBuild, dexPrerender, resolveProjectPaths } from '../tasks'

export type VercelBuildOptions = {
	rootDir: string
	defineArgs?: string[]
	outDir?: string
}

export type VercelConfigRoute = {
	src?: string
	dest?: string
	headers?: Record<string, string>
	status?: number
	handle?: string
	continue?: boolean
	has?: Array<{ type: string; value: string }>
}

export type VercelBuildOutputConfig = {
	version: 3
	routes: VercelConfigRoute[]
}

async function runChecked(cmd: string[], cwd: string, label: string): Promise<void> {
	const proc = Bun.spawn(cmd, {
		cwd,
		stdout: 'inherit',
		stderr: 'inherit',
		stdin: 'inherit',
	})
	const code = await proc.exited
	if (code !== 0) {
		throw new Error(`${label} failed with exit code ${code}`)
	}
}

async function computeShortHash(filePath: string): Promise<string | null> {
	if (!existsSync(filePath)) return null
	const content = await readFile(filePath)
	return new Bun.CryptoHasher('sha256').update(content).digest('hex').slice(0, 8)
}

function applyCacheBustingToHtml(html: string, clientHash: string | null, cssHash: string | null): string {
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

async function collectHtmlFiles(dir: string): Promise<string[]> {
	const files: string[] = []
	const glob = new Bun.Glob('**/*.html')
	for await (const rel of glob.scan({ cwd: dir, onlyFiles: true })) {
		const norm = rel.split(path.sep).join('/')
		if (norm.startsWith('assets/') || norm.startsWith('__ssg/')) continue
		files.push(path.join(dir, rel))
	}
	return files
}

async function updateBuildHtmlCacheBusting(buildDir: string, clientHash: string | null, cssHash: string | null): Promise<void> {
	if (!clientHash && !cssHash) return
	const htmlFiles = await collectHtmlFiles(buildDir)
	for (const htmlFile of htmlFiles) {
		const raw = await readFile(htmlFile, 'utf8')
		const updated = applyCacheBustingToHtml(raw, clientHash, cssHash)
		if (updated !== raw) {
			await writeFile(htmlFile, updated, 'utf8')
		}
	}
}

async function loadSubdomainsConfig(rootDir: string): Promise<Record<string, string>> {
	const candidates = [
		'config/core/index.ts',
		'config/core/index.js',
		'config/core/index.mjs',
		'config/core/index.json',
		'dex.config.ts',
		'dex.config.js',
		'dex.config.mjs',
		'dex.config.json',
		'config/dex.config.ts',
		'config/dex.config.js',
		'config/dex.config.mjs',
		'config/dex.config.json',
	]
	for (const filename of candidates) {
		const cfgPath = path.join(rootDir, filename)
		if (!existsSync(cfgPath)) continue
		try {
			if (filename.endsWith('.json')) {
				const raw = JSON.parse(await readFile(cfgPath, 'utf8'))
				const subdomains = raw?.subdomains ?? raw?.server?.subdomains
				if (subdomains && typeof subdomains === 'object') {
					return subdomains as Record<string, string>
				}
				return {}
			}
			const mod: any = await import(pathToFileURL(cfgPath).href + `?t=${Date.now()}`)
			const cfg = mod?.default ?? mod?.dexConfig ?? mod?.config ?? mod
			const subdomains = cfg?.subdomains ?? cfg?.server?.subdomains
			if (subdomains && typeof subdomains === 'object') {
				return subdomains as Record<string, string>
			}
			return {}
		} catch (err) {
			const cause = err instanceof Error ? err.message : String(err)
			throw new Error(
				`Failed to load Dex configuration at ${cfgPath}: ${cause}\n` +
					`Fix: Check the syntax and exports of ${filename}.\n` +
					`Docs: https://dex.dev/docs/configuration`,
				{ cause: err }
			)
		}
	}
	return {}
}

function hasTailwindInstalled(rootDir: string): boolean {
	return (
		existsSync(path.join(rootDir, 'node_modules', 'tailwindcss')) ||
		existsSync(path.join(rootDir, 'node_modules', '@tailwindcss', 'cli')) ||
		existsSync(path.join(rootDir, 'node_modules', '.bin', 'tailwindcss'))
	)
}

async function copyStaticArtifacts(buildDir: string, staticDir: string): Promise<void> {
	await mkdir(staticDir, { recursive: true })
	const entries = await readdir(buildDir, { withFileTypes: true })
	for (const entry of entries) {
		if (entry.name === '__ssg' || entry.name === 'server' || entry.name === 'server.exe') continue
		const src = path.join(buildDir, entry.name)
		const dest = path.join(staticDir, entry.name)
		await cp(src, dest, { recursive: true, force: true })
	}
}

const API_ENTRY_CANDIDATES = [
	'routes/api/index.ts',
	'routes/api/index.js',
	'routes/api.ts',
	'routes/api.js',
] as const

function resolveApiRoutesModule(rootDir: string): string | null {
	for (const rel of API_ENTRY_CANDIDATES) {
		if (existsSync(path.join(rootDir, rel))) {
			return `./${rel}`
		}
	}
	return null
}

function buildVercelConfig(subdomains: Record<string, string>): VercelBuildOutputConfig {
	const routes: VercelConfigRoute[] = [
		{
			src: '/assets/(.*)',
			headers: { 'cache-control': 'public, max-age=31536000, immutable' },
			continue: true,
		},
	]

	for (const [sub, prefix] of Object.entries(subdomains)) {
		const cleanSub = sub.trim()
		if (!cleanSub || typeof prefix !== 'string' || !prefix.trim()) continue
		const normPrefix = prefix.startsWith('/') ? prefix : `/${prefix}`
		const trimmedPrefix = normPrefix.length > 1 && normPrefix.endsWith('/') ? normPrefix.slice(0, -1) : normPrefix
		const destPrefix = trimmedPrefix === '/' ? '' : trimmedPrefix
		const escapedSub = cleanSub.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
		routes.push({
			src: '^/(?!assets/|api/)(.*)',
			dest: `${destPrefix}/$1`,
			has: [{ type: 'host', value: `^${escapedSub}\\..*` }],
			continue: true,
		})
	}

	routes.push(
		{ src: '/__dev/(.*)', status: 404 },
		{ src: '/api/(.*)', dest: '/api' },
		{ handle: 'filesystem' },
		{ src: '/(.*)', dest: '/index.html' }
	)

	return {
		version: 3,
		routes,
	}
}

/**
 * Build a Dex application into Vercel Build Output API v3 format (.vercel/output).
 */
export async function dexBuildVercel(
	opts: VercelBuildOptions
): Promise<{ outputDir: string; config: VercelBuildOutputConfig }> {
	const rootDir = path.resolve(opts.rootDir)
	const defineArgs = opts.defineArgs ?? []
	const outputDir = opts.outDir ? path.resolve(rootDir, opts.outDir) : path.join(rootDir, '.vercel', 'output')

	if (outputDir === rootDir || !outputDir.startsWith(rootDir + path.sep)) {
		throw new Error(`Invalid outDir "${opts.outDir}": output directory must be a subdirectory inside rootDir`)
	}

	// 1. Generate routes
	const paths = resolveProjectPaths(rootDir)
	const hasPages = existsSync(path.join(rootDir, 'web', 'pages'))
	const hasWebHtml = existsSync(path.join(rootDir, 'web', 'public', 'index.html'))

	if (paths.isLegacy || hasPages) {
		await generateFsRoutes({
			pagesDir: path.join(rootDir, 'web/pages'),
			outTs: path.join(rootDir, paths.outRoutesTs),
			outJson: path.join(rootDir, paths.outRoutesJson),
		})
		await generateLayouts({
			layoutsDir: path.join(rootDir, 'web/layouts'),
			outTs: path.join(rootDir, paths.outLayoutsTs),
		})
	}

	const buildDir = path.join(rootDir, 'build')
	if (paths.isLegacy || hasWebHtml) {
		// 2. Prepare build directory
		await dexPrepareBuild({ rootDir })

		// 3. Prerender static pages
		if (paths.isLegacy || hasPages) {
			await dexPrerender({ rootDir })
		}

		// 4. Build CSS if tailwindcss is present
		const stylesInput = path.join(rootDir, 'web', 'styles', 'index.css')
		if (existsSync(stylesInput) && hasTailwindInstalled(rootDir)) {
			await runChecked(
				['bun', 'tailwindcss', '-i', 'web/styles/index.css', '-o', 'build/assets/styles.css', '--minify'],
				rootDir,
				'tailwindcss'
			)
		}

		// 5. Build client ESM bundle
		await dexBuildClient({ rootDir, defineArgs })

		// 6. Content-hash busting on build/index.html and prerendered HTML files
		const clientHash = await computeShortHash(path.join(buildDir, 'assets', 'client.js'))
		const cssHash = await computeShortHash(path.join(buildDir, 'assets', 'styles.css'))
		await updateBuildHtmlCacheBusting(buildDir, clientHash, cssHash)
	} else {
		await rm(buildDir, { recursive: true, force: true })
		await mkdir(buildDir, { recursive: true })
	}

	// 7. Assemble .vercel/output structure
	if (outputDir === path.resolve(rootDir) || !outputDir.startsWith(path.resolve(rootDir) + path.sep)) {
		throw new Error(`Refusing to remove unsafe outputDir: ${outputDir}`)
	}
	await rm(outputDir, { recursive: true, force: true })
	const staticDir = path.join(outputDir, 'static')
	const funcDir = path.join(outputDir, 'functions', 'api.func')
	await mkdir(staticDir, { recursive: true })
	await mkdir(funcDir, { recursive: true })

	await copyStaticArtifacts(buildDir, staticDir)

	// 8. Bundle Elysia API routes into serverless function
	const tempEntryPath = path.join(rootDir, `.dex-vercel-api-${process.pid}-${Date.now()}.ts`)
	const apiEntryRel = resolveApiRoutesModule(rootDir)
	const entrySource = apiEntryRel
		? [
				`import { Elysia } from 'elysia'`,
				`import * as apiMod from ${JSON.stringify(apiEntryRel)}`,
				``,
				`const candidate: any = (apiMod as any)?.apiRoutes ?? (apiMod as any)?.default`,
				`const resolved = typeof candidate === 'function' ? candidate() : candidate`,
				`const app = resolved ? new Elysia().group('/api', (api) => api.use(resolved)) : new Elysia()`,
				``,
				`export const fetch = (req: Request) => app.fetch(req)`,
				`export default { fetch }`,
				``,
			].join('\n')
		: [
				`import { Elysia } from 'elysia'`,
				``,
				`const app = new Elysia()`,
				`\t.get('/api/v1/health', () => ({ ok: true }))`,
				`\t.get('/api/health', () => ({ ok: true }))`,
				``,
				`export const fetch = (req: Request) => app.fetch(req)`,
				`export default { fetch }`,
				``,
			].join('\n')

	await writeFile(tempEntryPath, entrySource, 'utf8')
	try {
		const formatLogs = (logs: Array<{ message: string; position?: { file?: string; line?: number; column?: number } | null }>) =>
			logs
				.map((log) => {
					const pos = log.position
					const loc = pos?.file ? `${pos.file}:${pos.line ?? 0}:${pos.column ?? 0}: ` : ''
					return `${loc}${log.message}`
				})
				.join('\n')

		let apiBuildResult: Bun.BuildOutput
		try {
			apiBuildResult = await Bun.build({
				entrypoints: [tempEntryPath],
				outdir: funcDir,
				target: 'node',
				format: 'esm',
				naming: {
					entry: 'index.mjs',
				},
			})
		} catch (err: any) {
			const logs = Array.isArray(err?.errors) ? err.errors : []
			const details = formatLogs(logs)
			const fallback = err instanceof Error ? err.message : String(err)
			throw new Error(`bun build api.func failed:\n${details || fallback}`, { cause: err })
		}
		if (!apiBuildResult.success) {
			const details = formatLogs(apiBuildResult.logs)
			throw new Error(`bun build api.func failed:\n${details || 'Unknown Bun.build() error'}`)
		}
	} finally {
		await rm(tempEntryPath, { force: true })
	}

	await writeFile(
		path.join(funcDir, '.vc-config.json'),
		JSON.stringify(
			{
				runtime: 'nodejs20.x',
				handler: 'index.mjs',
				launcherType: 'Nodejs',
				shouldAddHelpers: true,
			},
			null,
			2
		) + '\n',
		'utf8'
	)

	await writeFile(
		path.join(funcDir, 'package.json'),
		JSON.stringify({ type: 'module' }, null, 2) + '\n',
		'utf8'
	)

	// 9. Write .vercel/output/config.json
	const subdomains = await loadSubdomainsConfig(rootDir)
	const config = buildVercelConfig(subdomains)
	await writeFile(path.join(outputDir, 'config.json'), JSON.stringify(config, null, 2) + '\n', 'utf8')

	return { outputDir, config }
}
