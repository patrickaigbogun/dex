import { createWriteStream, existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, stat, writeFile, mkdtemp } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import crypto from 'node:crypto'
import type { RenderStrategy } from '@dex/router'
import pkg from '../package.json'

type DexConfig = {
	mode?: string
	port?: number
	renderStrategy?: RenderStrategy
	packageVersions?: Record<string, string>
	apiSpec?: string
	apiUrl?: string
	outApiTs?: string
	apiPrefix?: string
}

export const DEFAULT_PACKAGES = ['core', 'router', 'server', 'dev', 'pie', 'validation']

function usage(exitCode = 0): never {
	const out = exitCode === 0 ? console.log : console.error
	out(`dex

Usage:
  dex scaffold <dir>
  dex install [--packages <list>] [--tag <tag>] [--no-install]
  dex sync [--dry-run] [--include-template] [--interactive] [--no-cache | --fresh] [--force]
  dex update [version] [--force]
  dex prune
  dex versions | dex list
  dex use <version>
  dex tag <patch|minor|major>
  dex build
  dex deploy <vercel|netlify|cloudflare|railway|render|docker> [--dry-run] [--prod]
  dex start [-p]
  dex pie generate [spec-url-or-file] [--out <path>] [--prefix <prefix>]
  dex template <list|cache|diff>

Update options:
  [version]                  Target version/tag (default: latest release)
  --force                    Force re-download even if already on this version

Pie options:
  --out <path>               Output file path (default: core/api/generated.ts)
  --prefix <prefix>          Path prefix to strip from route tree (default: /api)
  --url <baseUrl>            Default API base URL (default from dex.config or env)

Scaffold options:
  --repo <owner/repo>        GitHub repo containing release templates
  --tag <tag|latest>         Release tag (default: latest)
	--packages-repo <owner/repo>  GitHub repo containing dex-package-*.tgz assets
	--packages-tag <tag|latest>   Release tag for dex-package-*.tgz assets
	--template <path>          Use local template .tgz instead of GitHub
	--template-url <url>       Download template .tgz from a URL (skips GitHub)
  --no-install               Do not run bun install

Install options:
  --packages <list>          Comma-separated package list override (default: resolved from config/core/)
  --tag <tag>                Release tag (default: .dex/metadata.json or latest)
  --repo <owner/repo>        GitHub repo containing dex-package-*.tgz assets
  --no-install               Do not run bun install

Sync options:
  --dry-run                  Print packages that would be upgraded/added without modifying disk
  --include-template         Also sync upstream template file diffs
  --interactive              Interactively select files to sync (with --include-template)
  --repo <owner/repo>        Template/package repo (default from .dex/metadata.json)
  --tag <tag>                Release tag (default: latest)
  --no-install               Do not run bun install

Start options:
  -p                         Production mode (NODE_ENV=production)

Deploy options:
  --dry-run                  Prepare deployment artifacts without invoking provider CLI
  --prod                     Deploy to production (passed through to provider CLI)

Tag options:
	patch                      Bump SemVer patch (e.g. v0.1.44 -> v0.1.45)
	minor                      Bump SemVer minor (e.g. v0.1.44 -> v0.2.0)
	major                      Bump SemVer major (e.g. v0.1.44 -> v1.0.0)

Version:
  -v, --version              Show CLI version
  --version -f               Show framework template version (if in scaffolded project)

Environment:
  DEX_HOME                   Custom Dex directory (default: ~/.dex)
  DEX_TEMPLATE_REPO          Default template repo (owner/repo)
	DEX_TEMPLATE_TGZ           Local template .tgz path (skips GitHub)
	DEX_TEMPLATE_URL           Template .tgz URL (skips GitHub)
	DEX_PACKAGE_REPO           Package repo (owner/repo) for dex-package-*.tgz assets
	DEX_PACKAGE_TAG            Release tag for dex-package-*.tgz (default: template tag)
  DEX_CACHE_DIR              Optional cache directory for template downloads
  DEX_TEMPLATE_CACHE_TTL_MS   TTL for cached 'latest' template (default: 1800000)
	DEX_FETCH_TIMEOUT_MS        Network timeout for GitHub fetches (default: 30000)
  GITHUB_TOKEN               Optional GitHub token (avoids rate limits)
`)
	process.exit(exitCode)
}

function createSteps() {
	return async function step<T>(name: string, fn: () => Promise<T>): Promise<T> {
		const start = performance.now()
		process.stdout.write(`\n▶ ${name}\n`)
		try {
			const out = await fn()
			process.stdout.write(`✔ ${name} (${Math.round(performance.now() - start)}ms)\n`)
			return out
		} catch (err) {
			process.stderr.write(`✖ ${name} (${Math.round(performance.now() - start)}ms)\n`)
			throw err
		}
	}
}

function fetchTimeoutMs() {
	const raw = process.env.DEX_FETCH_TIMEOUT_MS
	if (!raw) return 30_000
	const n = Number(raw)
	return Number.isFinite(n) && n >= 0 ? n : 30_000
}

async function fetchWithTimeout(url: string, init?: RequestInit) {
	const controller = new AbortController()
	const t = setTimeout(() => controller.abort(), fetchTimeoutMs())
	try {
		return await fetch(url, { ...init, signal: controller.signal })
	} catch (err: any) {
		if (err?.name === 'AbortError') throw new Error(`Request timed out: ${url}`)
		throw err
	} finally {
		clearTimeout(t)
	}
}

export function parseArgs(argv: string[]) {
	const positional: string[] = []
	const flags: Record<string, string | boolean> = {}
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i]!
		if (!a.startsWith('-')) {
			positional.push(a)
			continue
		}
		if (a === '--no-install' || a === '-v' || a === '--version' || a === '-f' || a === '--no-cache' || a === '--fresh' || a === '--all' || a === '--force' || a === '--interactive' || a === '--dry-run' || a === '--prod' || a === '--include-template') {
			flags[a.replace(/^--?/, '')] = true
			continue
		}
		if (a === '-p') {
			flags['p'] = true
			continue
		}
		const next = argv[i + 1]
		if (!next || next.startsWith('-')) {
			flags[a.replace(/^--?/, '')] = true
			continue
		}
		flags[a.replace(/^--?/, '')] = next
		i++
	}
	return { positional, flags }
}

async function promptSelect(question: string, options: string[]) {
	const stdin = process.stdin
	const stdout = process.stdout
	stdout.write(`${question}\n`)
	for (let i = 0; i < options.length; i++) stdout.write(`  ${i + 1}) ${options[i]}\n`)
	stdout.write(`> `)

	stdin.setEncoding('utf8')
	const answer = await new Promise<string>((resolve) => {
		stdin.once('data', (d) => resolve(String(d).trim()))
	})
	const n = Number(answer)
	if (!Number.isFinite(n) || n < 1 || n > options.length) throw new Error('Invalid selection')
	return options[n - 1]!
}

async function promptMultiSelect(question: string, options: string[]): Promise<string[]> {
	const stdin = process.stdin
	const stdout = process.stdout
	stdout.write(`${question}\n`)
	const selected = new Set<number>()
	
	let displaying = true
	while (displaying) {
		stdout.write('\nOptions:\n')
		for (let i = 0; i < options.length; i++) {
			const checked = selected.has(i) ? '[x]' : '[ ]'
			stdout.write(`  ${checked} ${i + 1}) ${options[i]}\n`)
		}
		stdout.write('\nEnter number to toggle, or "done" to finish: > ')

		stdin.setEncoding('utf8')
		const answer = await new Promise<string>((resolve) => {
			stdin.once('data', (d) => resolve(String(d).trim()))
		})

		if (answer.toLowerCase() === 'done') {
			displaying = false
		} else {
			const n = Number(answer)
			if (Number.isFinite(n) && n >= 1 && n <= options.length) {
				const idx = n - 1
				if (selected.has(idx)) {
					selected.delete(idx)
				} else {
					selected.add(idx)
				}
			}
		}
	}

	return Array.from(selected)
		.sort((a, b) => a - b)
		.map((i) => options[i]!)
}

async function promptConfirm(question: string): Promise<boolean> {
	const stdin = process.stdin
	const stdout = process.stdout
	stdout.write(`${question} (y/n) > `)

	stdin.setEncoding('utf8')
	const answer = await new Promise<string>((resolve) => {
		stdin.once('data', (d) => resolve(String(d).trim().toLowerCase()))
	})

	return answer === 'y' || answer === 'yes'
}

async function getLatestReleaseTag(repo: string): Promise<string | null> {
	try {
		const release = await githubRelease(repo, 'latest')
		return release?.tag_name
	} catch {
		return null
	}
}

export type TemplateDiff = {
	version: string
	previousVersion: string | null
	changedFiles: string[]
	deletedFiles?: string[]
	checksums?: Record<string, string>
}

async function fetchTemplateDiff(repo: string, tag: string): Promise<TemplateDiff | null> {
	validateTag(tag)
	const asset = `dex-diff-${tag}.json`
	const url = `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${asset}`
	
	const headers: Record<string, string> = {}
	if (process.env.GITHUB_TOKEN) {
		const parsedUrl = new URL(url)
		if (parsedUrl.protocol === 'https:' && (parsedUrl.hostname === 'api.github.com' || parsedUrl.hostname === 'github.com')) {
			headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`
		}
	}

	try {
		const res = await fetchWithTimeout(url, { headers })
		if (!res.ok) return null
		return (await res.json()) as TemplateDiff
	} catch {
		return null
	}
}

export function parseSHA256Sums(content: string): Record<string, string> {
	const sums: Record<string, string> = {}
	for (const rawLine of content.split('\n')) {
		const trimmed = rawLine.trim()
		if (!trimmed || trimmed.startsWith('#')) continue
		const parts = trimmed.split(/\s+/)
		if (parts.length < 2) continue
		const hash = parts[0]!.toLowerCase()
		if (!/^[0-9a-f]{64}$/.test(hash)) continue
		const name = parts[1]!.replace(/^\*/, '').replace(/^\.\//, '')
		if (name) sums[name] = hash
	}
	return sums
}

async function fetchReleaseSHA256Sums(repo: string, tag: string): Promise<Record<string, string> | null> {
	validateTag(tag)
	const url = `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/SHA256SUMS`
	const headers: Record<string, string> = {}
	if (process.env.GITHUB_TOKEN) {
		const parsedUrl = new URL(url)
		if (parsedUrl.protocol === 'https:' && (parsedUrl.hostname === 'api.github.com' || parsedUrl.hostname === 'github.com')) {
			headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`
		}
	}
	const res = await fetchWithTimeout(url, { headers, redirect: 'follow' })
	if (res.status === 404) return null
	if (!res.ok) throw new Error(`Failed to fetch SHA256SUMS (${res.status}): ${url}`)
	return parseSHA256Sums(await res.text())
}

async function computeFileSHA256(filePath: string): Promise<string> {
	const data = await readFile(filePath)
	return crypto.createHash('sha256').update(data).digest('hex')
}

function normalizeTagWithV(tag: string): string {
	if (!tag.startsWith('v') && /^\d+\.\d+\.\d+/.test(tag)) {
		return `v${tag}`
	}
	return tag
}

function resolvePackageRepo(flags: Record<string, string | boolean>): string {
	return packageRepoFromEnvOrFlag(flags) ?? repoFromEnvOrFlag(flags)
}

function detectInstalledPackages(root: string): string[] {
	const packagesDir = path.join(root, 'packages')
	const seen = new Set<string>()
	const result: string[] = []

	if (existsSync(packagesDir)) {
		try {
			const { readdirSync } = require('node:fs') as typeof import('node:fs')
			for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
				if (!entry.isDirectory()) continue
				if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
				if (existsSync(path.join(packagesDir, entry.name, 'package.json'))) {
					if (!seen.has(entry.name)) {
						seen.add(entry.name)
						result.push(entry.name)
					}
				}
			}
		} catch {}
	}

	for (const pkg of resolveEnabledPackages(root)) {
		if (!seen.has(pkg)) {
			seen.add(pkg)
			result.push(pkg)
		}
	}
	return result
}

async function downloadAndExtractPackages(
	root: string,
	repo: string,
	tag: string,
	packages: string[],
	noCache: boolean
): Promise<Record<string, string>> {
	const packagesDir = path.join(root, 'packages')
	await mkdir(packagesDir, { recursive: true })

	let sums: Record<string, string> | null = null
	let sumsErr: Error | null = null
	try {
		sums = await fetchReleaseSHA256Sums(repo, tag)
	} catch (err: any) {
		sumsErr = err instanceof Error ? err : new Error(String(err))
	}

	const versions: Record<string, string> = {}
	const { rm } = await import('node:fs/promises')

	for (const pkg of packages) {
		const asset = `dex-package-${pkg}.tgz`
		const { path: p, cache } = await getTemplateTgzPath(repo, tag, asset, { noCache })
		if (sumsErr && cache === 'miss') {
			throw new Error(`Failed to fetch SHA256SUMS for ${repo}@${tag}: ${sumsErr.message}`)
		}
		if (sums?.[asset]) {
			const actual = await computeFileSHA256(p)
			if (actual !== sums[asset]) {
				throw new Error(`Checksum verification failed for ${asset} (expected ${sums[asset]}, got ${actual})`)
			}
		}
		process.stdout.write(`   package ${pkg}: ${cache} (${asset})\n`)

		const outDir = path.join(packagesDir, pkg)
		const tmpExtract = path.join(packagesDir, `.tmp-${pkg}-${process.pid}-${Date.now()}`)
		await rm(tmpExtract, { recursive: true, force: true })
		try {
			await extractTemplate(p, tmpExtract)
			await rm(outDir, { recursive: true, force: true })
			await rename(tmpExtract, outDir)
		} catch (err) {
			await rm(tmpExtract, { recursive: true, force: true }).catch(() => {})
			throw err
		}

		const pkgJsonPath = path.join(outDir, 'package.json')
		if (!existsSync(pkgJsonPath)) continue
		try {
			const pkgJson = JSON.parse(await readFile(pkgJsonPath, 'utf8'))
			if (pkgJson?.name && pkgJson?.version) versions[pkgJson.name] = pkgJson.version
		} catch {
			// ignore
		}
	}

	return versions
}

async function writeFileIfMissing(filePath: string, content: string) {
	if (existsSync(filePath)) return
	await mkdir(path.dirname(filePath), { recursive: true })
	await writeFile(filePath, content)
}

export async function scaffoldMissingStarterFiles(root: string, packages: string[]) {
	if (packages.includes('router')) {
		if (!existsSync(path.join(root, 'web', 'pages'))) {
			await writeFileIfMissing(
				path.join(root, 'web', 'pages', 'index.tsx'),
				`export const metadata = { title: 'Dex App' }

export default function Page() {
	return (
		<main className="max-w-2xl mx-auto px-6 py-16 space-y-4">
			<h1 className="text-3xl font-semibold">Dex App</h1>
			<p>Edit web/pages/index.tsx to get started.</p>
		</main>
	)
}
`
			)
		}
		if (!existsSync(path.join(root, 'web', 'public', 'index.html'))) {
			await writeFileIfMissing(
				path.join(root, 'web', 'public', 'index.html'),
				`<!doctype html>
<html lang="en">
	<head>
		<meta charset="UTF-8" />
		<title>Dex App</title>
		<meta name="viewport" content="width=device-width, initial-scale=1.0" />
		<link rel="stylesheet" href="/assets/styles.css" />
	</head>
	<body>
		<div id="root"></div>
		<script>
			(() => {
				try {
					const es = new EventSource('/__dev/reload')
					let reloading = false
					es.addEventListener('reload', () => {
						if (reloading) return
						reloading = true
						location.reload()
					})
					es.onerror = () => {
						try {
							es.close()
						} catch {}
					}
				} catch {}
			})()
		</script>
		<script type="module" src="/assets/client.js"></script>
	</body>
</html>
`
			)
			await writeFileIfMissing(path.join(root, 'web', 'styles', 'index.css'), '@import "tailwindcss";\n')
		}
	}

	if (packages.includes('server') && !existsSync(path.join(root, 'routes', 'api'))) {
		await writeFileIfMissing(
			path.join(root, 'routes', 'api', 'index.ts'),
			`import { Elysia } from 'elysia'

export const apiRoutes = () =>
	new Elysia({ prefix: '/v1' }).get('/health', () => ({ ok: true }))
`
		)
	}

	if (packages.includes('pie') && !existsSync(path.join(root, 'lib', 'api.ts'))) {
		await writeFileIfMissing(
			path.join(root, 'lib', 'api.ts'),
			`import { createPie } from '@dex/pie'
import type { ApiRoutes } from '../.dex/generated/api'

export const api = createPie<ApiRoutes>({
	prefix: '/api',
})
`
		)
	}
}

async function cmdInstall(flags: Record<string, string | boolean>) {
	if (flags.h || flags.help) {
		console.log(`
Usage: dex install [options]

Install enabled framework packages into packages/ and scaffold missing starter files.

Options:
  --packages <list>   Comma-separated package list override (e.g. router,server)
  --tag <tag>         Target release tag (default: .dex/metadata.json or latest)
  --repo <repo>       GitHub repo (default: patrickaigbogun/dex)
  --no-install        Do not run bun install
  --no-cache, --fresh Bypass local package cache
  -h, --help          Show help
`)
		return
	}

	const step = createSteps()
	const found = await step('Locate project', async () => {
		const proj = await findProjectRoot(process.cwd())
		if (!proj) throw new Error('Not in a Dex project (missing config/core/index.* or dex.config.*)')
		return proj
	})

	let packages: string[]
	if (typeof flags.packages === 'string' && flags.packages.trim()) {
		packages = Array.from(new Set(flags.packages.split(',').map((s) => s.trim()).filter(Boolean)))
	} else {
		packages = resolveEnabledPackages(found.root)
	}
	if (packages.length === 0) throw new Error('No packages resolved for installation')

	const repo = resolvePackageRepo(flags)
	let targetTag =
		(typeof flags.tag === 'string' ? flags.tag : undefined) ??
		packageTagFromEnvOrFlag(flags) ??
		undefined
	if (!targetTag) {
		const meta = await getTemplateMetadata(found.root)
		const metaTag = meta?.releaseTag || meta?.version
		if (metaTag && metaTag !== 'unknown') targetTag = metaTag
	}
	if (!targetTag || targetTag === 'latest') {
		targetTag = await step('Fetch latest release info', async () => {
			const rel = await getLatestReleaseTag(repo)
			if (!rel) throw new Error(`Could not determine latest release tag for ${repo}`)
			return rel
		})
	}
	targetTag = validateTag(normalizeTagWithV(targetTag))

	const noCache = Boolean(flags['no-cache'] || flags.fresh)
	await step(`Install framework packages (${repo}@${targetTag})`, async () => {
		const versions = await downloadAndExtractPackages(found.root, repo, targetTag, packages, noCache)
		await writePackagesIndex(found.root, packages)
		await updateProjectPackageJson(found.root, packages, versions, true)
		await writeDexMetadata(found.root, targetTag, targetTag)
	})

	await step('Scaffold missing starter files', async () => {
		await scaffoldMissingStarterFiles(found.root, packages)
	})

	if (!flags['no-install']) {
		await step('Install dependencies (bun install)', async () => {
			const { cmd, env } = bunCmd()
			await run(cmd, ['install'], found.root, env)
		})
	}

	console.log(`\nInstalled ${packages.length} framework package(s) from ${repo}@${targetTag} ✓`)
	process.exit(0)
}

async function cmdSync(flags: Record<string, string | boolean>) {
	if (flags.h || flags.help) {
		console.log(`
Usage: dex sync [options]

Upgrade framework packages in packages/ (default), or sync upstream template diffs (--include-template).

Options:
  --dry-run           Print packages that would be upgraded/added without modifying disk
  --include-template  Also run upstream template file diff sync
  --interactive       Interactively select template files to sync (with --include-template)
  --tag <tag>         Target release tag to sync to (default: latest)
  --force             Force sync even if project is already on the target version
  --repo <repo>       GitHub repo (default: patrickaigbogun/dex)
  --no-install        Do not run bun install
  --no-cache, --fresh Bypass local cache
  -h, --help          Show help
`)
		return
	}

	const step = createSteps()

	const found = await step('Locate project', async () => {
		const proj = await findProjectRoot(process.cwd())
		if (!proj) throw new Error('Not in a Dex project (missing config/core/index.* or dex.config.*)')
		return proj
	})

	if (!flags['include-template']) {
		const meta = await getTemplateMetadata(found.root)
		const currentTag = meta?.version || meta?.releaseTag || null
		const repo = resolvePackageRepo(flags)

		let targetTag =
			(typeof flags.tag === 'string' ? flags.tag : undefined) ??
			(typeof flags.to === 'string' ? flags.to : undefined) ??
			packageTagFromEnvOrFlag(flags) ??
			undefined
		if (targetTag) validateTag(targetTag)
		if (!targetTag || targetTag === 'latest') {
			targetTag = await step('Fetch latest release info', async () => {
				const rel = await getLatestReleaseTag(repo)
				if (!rel) throw new Error(`Could not determine latest release tag for ${repo}`)
				return rel
			})
		}
		targetTag = validateTag(normalizeTagWithV(targetTag))

		const packages = detectInstalledPackages(found.root)
		if (flags['dry-run']) {
			const fromLabel = currentTag || 'untracked'
			console.log(`\nDry run: packages for ${found.root} (${fromLabel} -> ${targetTag}):`)
			for (const pkg of packages) {
				const pkgDir = path.join(found.root, 'packages', pkg)
				if (existsSync(pkgDir)) {
					console.log(`  - ${pkg}: ${fromLabel} -> ${targetTag} (upgrade)`)
				} else {
					console.log(`  - ${pkg}: (not installed) -> ${targetTag} (add)`)
				}
			}
			return
		}

		if (currentTag === targetTag && !flags.force) {
			console.log(`\nProject packages are already up to date with ${targetTag} (latest) ✓`)
			console.log('Use `dex sync --force` to re-sync packages.')
			return
		}

		const noCache = Boolean(flags['no-cache'] || flags.fresh)
		await step(`Upgrade framework packages (${repo}@${targetTag})`, async () => {
			const versions = await downloadAndExtractPackages(found.root, repo, targetTag, packages, noCache)
			await writePackagesIndex(found.root, packages)
			await updateProjectPackageJson(found.root, packages, versions, false)
			await writeDexMetadata(found.root, targetTag, targetTag)
		})

		if (!flags['no-install']) {
			await step('Install dependencies (bun install)', async () => {
				const { cmd, env } = bunCmd()
				await run(cmd, ['install'], found.root, env)
			})
		}

		console.log(`\nUpgraded ${packages.length} package(s) from ${repo}@${targetTag} ✓`)
		process.exit(0)
	}

	const metadata = await step('Load template metadata', async () => {
		const meta = await getTemplateMetadata(found.root)
		if (!meta) {
			// Metadata not found, but project exists. Ask if user wants to continue
			const proceed = await promptConfirm('This is an older Dex project without metadata. Continue syncing?')
			if (!proceed) {
				console.log('Cancelled.')
				process.exit(0)
			}
			// Return empty metadata; user must provide --repo
			return {}
		}
		return meta
	})

	const repo = repoFromEnvOrFlag(flags)
	const currentTag = metadata.version || metadata.releaseTag || null

	let targetTag = (flags.tag as string | undefined) ?? (flags.to as string | undefined)
	if (targetTag) validateTag(targetTag)
	if (!targetTag || targetTag === 'latest') {
		targetTag = await step('Fetch latest release info', async () => {
			const rel = await getLatestReleaseTag(repo)
			if (!rel) throw new Error(`Could not determine latest release tag for ${repo}`)
			return rel
		})
	}

	targetTag = normalizeTagWithV(targetTag)

	if (currentTag === targetTag && !flags.force) {
		console.log(`\nProject is already up to date with template ${targetTag} (latest) ✓`)
		console.log(`Use \`dex sync --force\` to re-sync files.`)
		return
	}

	const diff = await step(`Fetch template diff (${targetTag})`, async () => {
		const d = await fetchTemplateDiff(repo, targetTag)
		if (!d) throw new Error(`Diff not found for ${repo}@${targetTag}`)
		return d
	})

	let filesToSync: string[] = []
	if (flags.interactive) {
		filesToSync = await step('Select files to sync', async () => {
			const selected = await promptMultiSelect('Select files to sync:', diff.changedFiles)
			// Close stdin after interactive prompt to prevent process from hanging
			if (process.stdin.destroy) {
				try {
					process.stdin.destroy()
				} catch {}
			}
			return selected
		})
	} else {
		filesToSync = diff.changedFiles
		process.stdout.write(`\n▶ Auto-sync all ${filesToSync.length} changed files\n`)
	}

	if (filesToSync.length === 0) {
		console.log('No files selected. Exiting.')
		return
	}

	await step('Download and sync template', async () => {
		const templateAsset = 'dex-template-spa.tgz'
		const noCache = Boolean(flags['no-cache'] || flags.fresh)
		const { path: tgzPath } = await getTemplateTgzPath(repo, targetTag, templateAsset, { noCache })

		const tempExtractDir = await mkdtemp(path.join(os.tmpdir(), 'dex-sync-'))
		await mkdir(tempExtractDir, { recursive: true })

		try {
			await extractTemplate(tgzPath, tempExtractDir)

			for (const file of filesToSync) {
				const src = safeJoin(tempExtractDir, file)
				const dst = safeJoin(found.root, file)

				if (!existsSync(src)) {
					process.stdout.write(`   ⊘ source not found: ${file}\n`)
					continue
				}

				if (diff.checksums?.[file]) {
					const fileContent = await readFile(src)
					const actualHash = crypto.createHash('sha256').update(fileContent).digest('hex')
					const expectedHash = diff.checksums[file]
					if (actualHash !== expectedHash) {
						throw new Error(`Checksum verification failed for ${file} (expected ${expectedHash}, got ${actualHash})`)
					}
				}

				await mkdir(path.dirname(dst), { recursive: true })
				await Bun.write(dst, Bun.file(src))
				process.stdout.write(`   ✓ ${file}\n`)
			}

			if (diff.deletedFiles && diff.deletedFiles.length > 0) {
				const existingDeleted: string[] = []
				for (const dFile of diff.deletedFiles) {
					const dDst = safeJoin(found.root, dFile)
					if (existsSync(dDst)) {
						existingDeleted.push(dFile)
					}
				}
				if (existingDeleted.length > 0) {
					let shouldRemove = Boolean(flags.force)
					if (!shouldRemove) {
						shouldRemove = await promptConfirm(`Would you like to remove ${existingDeleted.length} obsolete upstream file(s) (${existingDeleted.join(', ')})?`)
					}
					if (shouldRemove) {
						const { rm } = await import('node:fs/promises')
						for (const dFile of existingDeleted) {
							const dDst = safeJoin(found.root, dFile)
							await rm(dDst, { force: true })
							process.stdout.write(`   🗑 removed obsolete: ${dFile}\n`)
						}
					}
				}
			}
		} finally {
			// cleanup temp dir
			try {
				await (await import('node:fs/promises')).rm(tempExtractDir, { recursive: true, force: true })
			} catch {
				// ignore
			}
		}
	})

	if (existsSync(path.join(found.root, 'packages'))) {
		const packages = detectInstalledPackages(found.root)
		const noCache = Boolean(flags['no-cache'] || flags.fresh)
		await step(`Upgrade framework packages (${repo}@${targetTag})`, async () => {
			const versions = await downloadAndExtractPackages(found.root, repo, targetTag, packages, noCache)
			await writePackagesIndex(found.root, packages)
			await updateProjectPackageJson(found.root, packages, versions, false)
		})
	}

	await step('Update metadata', async () => {
		await writeDexMetadata(found.root, targetTag, targetTag)
	})

	console.log(`\nSynced ${filesToSync.length} files from ${repo}@${targetTag} ✓`)

	// Exit process to ensure stdin is closed and process terminates
	process.exit(0)
}

export function validateTag(tag: string): string {
	if (typeof tag !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(tag) || tag.includes('..')) {
		throw new Error(`Invalid tag/version: ${tag}`)
	}
	return tag
}

function validateRepo(repo: string): string {
	if (typeof repo !== 'string' || !/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(repo)) {
		throw new Error(`Invalid repository format: ${repo}`)
	}
	const [owner, name] = repo.split('/')
	if (!owner || !name || owner === '.' || owner === '..' || owner.includes('..') || name === '.' || name === '..' || name.includes('..')) {
		throw new Error(`Invalid repository: ${repo}`)
	}
	return repo
}

function repoFromEnvOrFlag(flags: Record<string, string | boolean>): string {
	const repo = (flags.repo as string | undefined) ?? process.env.DEX_TEMPLATE_REPO
	if (!repo) return 'patrickaigbogun/dex'
	if (typeof repo !== 'string') {
		throw new Error('Missing template repo. Provide --repo <owner/repo> or set DEX_TEMPLATE_REPO.')
	}
	return validateRepo(repo)
}

function packageRepoFromEnvOrFlag(flags: Record<string, string | boolean>): string | null {
	const repo = (flags['packages-repo'] as string | undefined) ?? process.env.DEX_PACKAGE_REPO
	if (!repo) return null
	return validateRepo(repo)
}

function packageTagFromEnvOrFlag(flags: Record<string, string | boolean>): string | null {
	const tag = (flags['packages-tag'] as string | undefined) ?? process.env.DEX_PACKAGE_TAG
	if (!tag) return null
	return String(tag)
}

async function githubRelease(repo: string, tag: string) {
	const url =
		tag === 'latest'
			? `https://api.github.com/repos/${repo}/releases/latest`
			: `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`

	const headers: Record<string, string> = {
		Accept: 'application/vnd.github+json',
		'X-GitHub-Api-Version': '2022-11-28',
	}
	if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`

	const res = await fetchWithTimeout(url, { headers })
	if (!res.ok) throw new Error(`Failed to fetch release (${res.status}): ${await res.text()}`)
	return (await res.json()) as any
}

async function download(url: string) {
	const headers: Record<string, string> = {}
	if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`
	const res = await fetchWithTimeout(url, { headers, redirect: 'follow' })
	if (!res.ok) throw new Error(`Download failed (${res.status}): ${url}`)
	return new Uint8Array(await res.arrayBuffer())
}

function cacheRootDir() {
	const fromEnv = process.env.DEX_CACHE_DIR
	if (fromEnv && fromEnv.trim()) return fromEnv
	const xdg = process.env.XDG_CACHE_HOME
	if (xdg && xdg.trim()) return path.join(xdg, 'dex')
	const home = os.homedir()
	if (process.platform === 'darwin') return path.join(home, 'Library', 'Caches', 'dex')
	if (process.platform === 'win32') {
		const local = process.env.LOCALAPPDATA
		if (local && local.trim()) return path.join(local, 'dex', 'Cache')
	}
	return path.join(home, '.cache', 'dex')
}

function latestCacheTtlMs() {
	const raw = process.env.DEX_TEMPLATE_CACHE_TTL_MS
	if (!raw) return 30 * 60 * 1000
	const n = Number(raw)
	return Number.isFinite(n) && n >= 0 ? n : 30 * 60 * 1000
}

export function cachePathForTemplate(repo: string, tag: string, assetName: string) {
	const safeRepo = repo.replace(/\//g, '__')
	return path.join(cacheRootDir(), 'templates', safeRepo, tag, assetName)
}

async function downloadToFile(url: string, filePath: string) {
	process.stdout.write(`   downloading: ${url}\n`)
	const res = await fetchWithTimeout(url, { redirect: 'follow' })
	if (!res.ok) throw new Error(`Download failed (${res.status}): ${url}`)
	if (!res.body) throw new Error(`Download failed (empty body): ${url}`)

	const totalBytes = Number(res.headers.get('content-length') || 0)
	const fileStream = createWriteStream(filePath)
	const reader = res.body.getReader()
	let receivedBytes = 0
	let lastLog = 0

	try {
		while (true) {
			const { done, value } = await reader.read()
			if (done) break
			if (value) {
				fileStream.write(Buffer.from(value))
				receivedBytes += value.length
				const now = Date.now()
				if (now - lastLog > 400) {
					lastLog = now
					const mb = (receivedBytes / (1024 * 1024)).toFixed(1)
					if (totalBytes > 0) {
						const totalMb = (totalBytes / (1024 * 1024)).toFixed(1)
						const pct = Math.round((receivedBytes / totalBytes) * 100)
						process.stdout.write(`\r   progress: ${mb} MB / ${totalMb} MB (${pct}%)`)
					} else {
						process.stdout.write(`\r   progress: ${mb} MB`)
					}
				}
			}
		}
		if (totalBytes > 0) {
			const totalMb = (totalBytes / (1024 * 1024)).toFixed(1)
			process.stdout.write(`\r   progress: ${totalMb} MB / ${totalMb} MB (100%)\n`)
		} else {
			process.stdout.write(`\r   progress: ${(receivedBytes / (1024 * 1024)).toFixed(1)} MB (done)\n`)
		}
	} finally {
		await new Promise((resolve) => fileStream.end(resolve))
	}
}

export function cachePathForTemplateUrl(url: string) {
	const hash = crypto.createHash('sha256').update(url).digest('hex')
	return path.join(cacheRootDir(), 'templates', 'url', `${hash}.tgz`)
}

async function getTemplateTgzPathFromUrl(url: string, opts?: { noCache?: boolean }) {
	const cachePath = cachePathForTemplateUrl(url)
	if (!opts?.noCache && existsSync(cachePath)) return { path: cachePath, cache: 'hit' as const }
	await mkdir(path.dirname(cachePath), { recursive: true })
	const tmp = `${cachePath}.tmp-${process.pid}-${Date.now()}`
	await downloadToFile(url, tmp)
	await rename(tmp, cachePath)
	return { path: cachePath, cache: 'miss' as const }
}

async function getTemplateTgzPath(repo: string, tag: string, assetName: string, opts?: { noCache?: boolean }) {
	const cachePath = cachePathForTemplate(repo, tag, assetName)
	const ttlMs = latestCacheTtlMs()

	if (!opts?.noCache && existsSync(cachePath)) {
		if (tag !== 'latest') return { path: cachePath, cache: 'hit' as const }
		try {
			const s = await stat(cachePath)
			const age = Date.now() - s.mtimeMs
			if (age <= ttlMs) return { path: cachePath, cache: 'hit' as const }
		} catch {
			// ignore
		}
	}

	const rel = await githubRelease(repo, tag)
	const asset = (rel.assets as any[])?.find((a) => a?.name === assetName)
	if (!asset) {
		const names = ((rel.assets as any[]) ?? []).map((a) => a?.name).filter(Boolean)
		throw new Error(`Missing release asset ${assetName}. Available: ${names.join(', ') || '(none)'}`)
	}

	await mkdir(path.dirname(cachePath), { recursive: true })
	const tmp = `${cachePath}.tmp-${process.pid}-${Date.now()}`
	await downloadToFile(asset.browser_download_url, tmp)
	await rename(tmp, cachePath)
	return { path: cachePath, cache: 'miss' as const }
}

function templatePathFromEnvOrFlag(flags: Record<string, string | boolean>) {
	const p = (flags.template as string | undefined) ?? process.env.DEX_TEMPLATE_TGZ
	if (!p) return null
	if (typeof p !== 'string') return null
	return path.resolve(p)
}

function templateUrlFromEnvOrFlag(flags: Record<string, string | boolean>) {
	const u = (flags['template-url'] as string | undefined) ?? (flags.templateUrl as string | undefined) ?? process.env.DEX_TEMPLATE_URL
	if (!u) return null
	if (typeof u !== 'string') return null
	return u
}

function octalToNumber(oct: string) {
	const t = oct.replace(/\0.*$/, '').trim()
	if (!t) return 0
	return Number.parseInt(t, 8)
}

export function safeJoin(destRoot: string, rel: string) {
	if (typeof rel !== 'string' || rel.includes('\0') || !rel.trim() || rel === '.') {
		throw new Error(`Unsafe path in template: ${rel}`)
	}
	const normalized = rel.replace(/\\/g, '/')
	const parts = normalized.split(/[\\/]/)
	if (parts.some((p) => p === '.' || p === '..' || p.includes(':'))) {
		throw new Error(`Unsafe path in template: ${rel}`)
	}
	const resolvedDest = path.resolve(destRoot)
	const resolvedPath = path.resolve(resolvedDest, ...parts)
	if (!resolvedPath.startsWith(resolvedDest + path.sep)) {
		throw new Error(`Unsafe path in template: ${rel}`)
	}
	return resolvedPath
}

async function extractTarGz(buf: Uint8Array, destDir: string) {
	// gunzip
	const zlib = await import('node:zlib')
	const tar = zlib.gunzipSync(buf, { maxOutputLength: 256 * 1024 * 1024 })

	let offset = 0
	const block = 512
	while (offset + block <= tar.length) {
		const header = tar.subarray(offset, offset + block)
		offset += block

		const nameRaw = Buffer.from(header.subarray(0, 100)).toString('utf8')
		const name = nameRaw.replace(/\0.*$/, '')
		if (!name) break

		if (name.startsWith('/') || name.replace(/\\/g, '/').split('/').includes('..')) {
			throw new Error(`Unsafe path in archive: ${name}`)
		}

		const sizeRaw = Buffer.from(header.subarray(124, 136)).toString('utf8')
		const size = octalToNumber(sizeRaw)
		const typeflag = String.fromCharCode(header[156] || 0)

		if (typeflag === '1' || typeflag === '2') {
			throw new Error(`Unsafe symlink/hardlink in archive: ${name}`)
		}

		const fileData = tar.subarray(offset, offset + size)
		const padded = Math.ceil(size / block) * block
		offset += padded

		// Strip the top-level folder GitHub puts in archives if present.
		const parts = name.split('/').filter(Boolean)
		const rel = parts.length > 1 ? parts.slice(1).join('/') : ''
		if (!rel) continue

		const outPath = safeJoin(destDir, rel)

		if (typeflag === '5') {
			await mkdir(outPath, { recursive: true })
			continue
		}

		// regular file ('0' or '\0')
		if (typeflag === '0' || typeflag === '\u0000') {
			await mkdir(path.dirname(outPath), { recursive: true })
			await writeFile(outPath, fileData)
			continue
		}

		// ignore other entry types for now
	}
}

async function extractTemplate(tgzPath: string, destDir: string) {
	const bytes = new Uint8Array(await readFile(tgzPath))
	await extractTarGz(bytes, destDir)
}

function bunCmd(): { cmd: string; env: Record<string, string> } {
	// Prefer system bun; fallback to self with BUN_BE_BUN=1 (works for compiled exes).
	const env = { ...process.env } as Record<string, string>
	const which = (Bun as any).which?.('bun') as string | undefined
	if (which) return { cmd: which, env }
	env.BUN_BE_BUN = '1'
	return { cmd: process.execPath, env }
}

async function run(cmd: string, args: string[], cwd: string, extraEnv?: Record<string, string>) {
	const env = { ...(process.env as any), ...(extraEnv ?? {}) } as Record<string, string>
	const proc = Bun.spawn([cmd, ...args], { cwd, env, stdout: 'inherit', stderr: 'inherit', stdin: 'inherit' })
	const code = await proc.exited
	if (code !== 0) process.exit(code)
}

async function runText(cmd: string, args: string[], cwd: string): Promise<string> {
	const proc = Bun.spawn([cmd, ...args], { cwd, stdout: 'pipe', stderr: 'pipe' })
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	])
	if (code !== 0) {
		const msg = stderr.trim() || stdout.trim() || `${cmd} ${args.join(' ')} failed`
		throw new Error(msg)
	}
	return stdout
}

type SemverParts = [number, number, number]

export function parseSemverLikeTag(tag: string): { parts: SemverParts; strict: boolean } | null {
	const raw = tag.trim()
	if (!raw) return null
	const t = raw.startsWith('v') ? raw.slice(1) : raw
	const segments = t.split('.').filter(Boolean)
	if (segments.length < 2) return null

	// Accept numeric dotted tags; if there are extra numeric segments (e.g. v0.1.44.1),
	// normalize by taking the first 3 numbers for comparison.
	const nums: number[] = []
	for (const seg of segments) {
		if (!/^\d+$/.test(seg)) return null
		nums.push(Number(seg))
	}
	while (nums.length < 3) nums.push(0)
	const parts: SemverParts = [nums[0]!, nums[1]!, nums[2]!]
	const strict = segments.length === 3
	return { parts, strict }
}

export function compareSemver(a: SemverParts, b: SemverParts): number {
	for (let i = 0; i < 3; i++) {
		if (a[i] !== b[i]) return a[i] - b[i]
	}
	return 0
}

export function formatSemverTag(parts: SemverParts): string {
	return `v${parts[0]}.${parts[1]}.${parts[2]}`
}

export function bumpSemver(current: SemverParts, kind: 'patch' | 'minor' | 'major'): SemverParts {
	const [maj, min, pat] = current
	if (kind === 'patch') return [maj, min, pat + 1]
	if (kind === 'minor') return [maj, min + 1, 0]
	return [maj + 1, 0, 0]
}

export async function findProjectRoot(startDir: string) {
	let dir = path.resolve(startDir)
	while (true) {
		for (const rel of [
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
		]) {
			const p = path.join(dir, rel)
			if (existsSync(p)) return { root: dir, configPath: p }
		}

		const pkgPath = path.join(dir, 'package.json')
		if (existsSync(pkgPath)) {
			try {
				const pkg = JSON.parse(await readFile(pkgPath, 'utf8'))
				if (pkg && typeof pkg === 'object' && pkg.dex) return { root: dir, configPath: pkgPath }
			} catch {
				// ignore
			}
		}

		const parent = path.dirname(dir)
		if (parent === dir) return null
		dir = parent
	}
}

function hasConfigVariant(dir: string, base: string): boolean {
	for (const ext of ['.ts', '.js', '.mjs', '.json']) {
		if (existsSync(path.join(dir, `${base}${ext}`))) return true
	}
	return false
}

export function resolveEnabledPackages(root: string): string[] {
	const coreConfigDir = path.join(root, 'config', 'core')
	const mapping: Array<[string, string]> = [
		['router', 'router'],
		['server', 'server'],
		['build', 'dev'],
		['api', 'pie'],
		['validation', 'validation'],
	]
	const pkgs = ['core']
	let foundAnySplit = false
	for (const [configName, pkgName] of mapping) {
		if (hasConfigVariant(coreConfigDir, configName)) {
			foundAnySplit = true
			pkgs.push(pkgName)
		}
	}
	if (!foundAnySplit) return [...DEFAULT_PACKAGES]
	return pkgs
}

async function loadDexConfig(found: { root: string; configPath: string }): Promise<DexConfig> {
	if (found.configPath.endsWith('package.json')) {
		const pkg = JSON.parse(await readFile(found.configPath, 'utf8'))
		return (pkg.dex ?? {}) as DexConfig
	}
	if (found.configPath.endsWith('.json')) {
		return JSON.parse(await readFile(found.configPath, 'utf8')) as DexConfig
	}
	const { pathToFileURL } = await import('node:url')
	const url = pathToFileURL(found.configPath).href + `?t=${Date.now()}`
	const mod: any = await import(url)
	return (mod?.default ?? mod?.dexConfig ?? {}) as DexConfig
}

async function setPackageName(destDir: string) {
	const pkgPath = path.join(destDir, 'package.json')
	if (!existsSync(pkgPath)) return
	try {
		const pkg = JSON.parse(await readFile(pkgPath, 'utf8'))
		pkg.name = pkg.name && pkg.name !== 'dex-starter' ? pkg.name : path.basename(destDir)
		await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + '\n')
	} catch {
		// ignore
	}
}

async function updateProjectPackageJson(
	destDir: string,
	packageDirs: string[],
	versions: Record<string, string>,
	addWorkspaceDeps: boolean
) {
	const pkgPath = path.join(destDir, 'package.json')
	let pkg: Record<string, any> | null = null
	if (existsSync(pkgPath)) {
		try {
			pkg = JSON.parse(await readFile(pkgPath, 'utf8'))
		} catch {
			pkg = null
		}
	}
	if (!pkg || typeof pkg !== 'object') {
		pkg = {
			name: path.basename(destDir),
			private: true,
			type: 'module',
			workspaces: ['packages/*'],
		}
	}
	if (addWorkspaceDeps && packageDirs.length > 0) {
		const deps = pkg.dependencies && typeof pkg.dependencies === 'object' ? { ...pkg.dependencies } : {}
		for (const p of packageDirs) {
			const depName = `@dex/${p}`
			if (!(depName in deps)) deps[depName] = 'workspace:*'
		}
		pkg.dependencies = deps
	}
	if (Object.keys(versions).length > 0) {
		const dex = pkg.dex && typeof pkg.dex === 'object' ? { ...pkg.dex } : {}
		dex.packageVersions = { ...(dex.packageVersions ?? {}), ...versions }
		pkg.dex = dex
	}
	await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + '\n')
}

async function updateDexPackageVersions(destDir: string, versions: Record<string, string>) {
	await updateProjectPackageJson(destDir, [], versions, false)
}

async function writeDexMetadata(destDir: string, templateVersion: string, templateTag: string) {
	const dexDir = path.join(destDir, '.dex')
	await mkdir(dexDir, { recursive: true })
	const metadata: DexMetadata = {
		version: templateVersion,
		releaseTag: templateTag,
		syncedAt: new Date().toISOString(),
	}
	await writeFile(path.join(dexDir, 'metadata.json'), JSON.stringify(metadata, null, 2) + '\n')
}

async function writePackagesIndex(destDir: string, packageDirs: string[]) {
	const packagesDir = path.join(destDir, 'packages')
	await mkdir(packagesDir, { recursive: true })
	const lines = packageDirs.map((p) => `export * from './${p}/src/index'`)
	await writeFile(path.join(packagesDir, 'index.ts'), lines.join('\n') + '\n')
}

function findAnyExisting(baseDir: string, rels: string[]) {
	for (const rel of rels) {
		const p = path.join(baseDir, rel)
		if (existsSync(p)) return p
	}
	return null
}

function runScaffoldChecks(destDir: string, packageDirs: string[]) {
	const warnings: string[] = []
	const pkgJson = path.join(destDir, 'package.json')
	if (!existsSync(pkgJson)) warnings.push('Missing package.json in project root.')

	const dexConfig = findAnyExisting(destDir, [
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
	])
	if (!dexConfig) warnings.push('Missing config/core/index.* or dex.config.*.')

	const packagesDir = path.join(destDir, 'packages')
	if (!existsSync(packagesDir)) warnings.push('Missing packages/ directory.')

	for (const pkg of packageDirs) {
		const p = path.join(destDir, 'packages', pkg, 'package.json')
		if (!existsSync(p)) warnings.push(`Missing packages/${pkg}/package.json.`)
	}

	return warnings
}

export async function cmdScaffold(dirArg: string, flags: Record<string, string | boolean>) {
	if (flags.mode !== undefined && flags.mode !== 'spa') {
		throw new Error(`Unsupported mode "${String(flags.mode)}": only "spa" is supported`)
	}

	const step = createSteps()

	const destDir = await step('Prepare destination directory', async () => {
		const resolved = path.resolve(dirArg)
		await mkdir(resolved, { recursive: true })
		const contents = await readdir(resolved)
		if (contents.length > 0) throw new Error(`Destination is not empty: ${resolved}`)
		return resolved
	})

	const assetName = 'dex-template-spa.tgz'
	const localTemplate = templatePathFromEnvOrFlag(flags)
	const templateUrl = templateUrlFromEnvOrFlag(flags)

	const template = await step(`Resolve template (${assetName})`, async () => {
		if (localTemplate) {
			if (!existsSync(localTemplate)) throw new Error(`Template not found: ${localTemplate}`)
			process.stdout.write(`   template source: local (${localTemplate})\n`)
			return { path: localTemplate, source: 'local' as const }
		}

		if (templateUrl) {
			const { path: p, cache } = await getTemplateTgzPathFromUrl(templateUrl)
			process.stdout.write(`   template source: url (${templateUrl})\n`)
			process.stdout.write(`   template cache: ${cache}\n`)
			return { path: p, source: 'url' as const }
		}

		const repo = repoFromEnvOrFlag(flags)
		let tag = (flags.tag as string | undefined) ?? 'latest'
		
		// If tag is 'latest', resolve it to the actual version tag so we record the specific version
		if (tag === 'latest') {
			try {
				const release = await githubRelease(repo, 'latest')
				if (release.tag_name) tag = release.tag_name
			} catch (err: any) {
				// If we can't resolve latest (e.g. offline), we might fail later in getTemplateTgzPath
				// or we might hit a cached 'latest' artifact if we didn't resolve.
				// But since user wants specific version, we prefer to fail or warn?
				// For now, let's proceed with 'latest' and let getTemplateTgzPath handle it.
			}
		}

		try {
			const { path: p, cache } = await getTemplateTgzPath(repo, tag, assetName)
			process.stdout.write(`   template source: github (${repo}@${tag})\n`)
			process.stdout.write(`   template cache: ${cache}\n`)
			return { path: p, source: 'github' as const, repo, tag }
		} catch (err: any) {
			const msg = err?.message ?? String(err)
			if (String(msg).includes('Request timed out')) {
				throw new Error(
					`${msg}\n\nGitHub release asset downloads are timing out. This is often caused by a network policy blocking github.com downloads.\n` +
					`Workarounds:\n` +
					`- Provide a local template: --template /path/to/${assetName}  (or set DEX_TEMPLATE_TGZ)\n` +
					`- Provide a direct URL: --template-url https://.../${assetName} (or set DEX_TEMPLATE_URL)\n` +
					`- Increase timeout: set DEX_FETCH_TIMEOUT_MS=60000\n` +
					`- If you hit rate limits, set GITHUB_TOKEN`
				)
			}
			throw err
		}
	})

	await step('Extract template', async () => {
		await extractTemplate(template.path, destDir)
	})

	await step('Finalize project files', async () => {
		await setPackageName(destDir)
	})

	await step('Fetch framework packages', async () => {
		const repo =
			packageRepoFromEnvOrFlag(flags) ??
			(template.source === 'github' ? template.repo : null)
		if (!repo) {
			throw new Error(
				'Missing package repo. Set DEX_PACKAGE_REPO (or pass --packages-repo) to fetch dex-package-*.tgz assets.'
			)
		}
		const tag =
			packageTagFromEnvOrFlag(flags) ??
			(template.source === 'github' ? template.tag : 'latest')

		const packagesDir = path.join(destDir, 'packages')
		await mkdir(packagesDir, { recursive: true })

		const packageDirs = DEFAULT_PACKAGES
		const versions: Record<string, string> = {}
		for (const pkg of packageDirs) {
			const asset = `dex-package-${pkg}.tgz`
			const { path: p, cache } = await getTemplateTgzPath(repo, tag, asset)
			process.stdout.write(`   package ${pkg}: ${cache} (${asset})\n`)
			const outDir = path.join(packagesDir, pkg)
			await extractTemplate(p, outDir)

			const pkgJsonPath = path.join(outDir, 'package.json')
			if (!existsSync(pkgJsonPath)) continue
			try {
				const pkgJson = JSON.parse(await readFile(pkgJsonPath, 'utf8'))
				if (pkgJson?.name && pkgJson?.version) versions[pkgJson.name] = pkgJson.version
			} catch {
				// ignore
			}
		}

		await writePackagesIndex(destDir, packageDirs)
		await updateDexPackageVersions(destDir, versions)

		// Track template version in metadata
		const templateVersion = template.source === 'github' && template.tag ? template.tag : 'unknown'
		await writeDexMetadata(destDir, templateVersion, templateVersion)
	})

	await step('Verify scaffolded files', async () => {
		const warnings = runScaffoldChecks(destDir, DEFAULT_PACKAGES)
		if (warnings.length) {
			process.stderr.write(`\n⚠ Scaffold checks reported issues:\n`)
			for (const w of warnings) process.stderr.write(`  - ${w}\n`)
			process.stderr.write('  (Continuing as requested.)\n')
		}
	})

	if (!flags['no-install']) {
		await step('Install dependencies (bun install)', async () => {
			const { cmd, env } = bunCmd()
			await run(cmd, ['install'], destDir, env)
		})
	} else {
		process.stdout.write(`\nℹ Skipping install (use bun install in ${destDir})\n`)
	}

	console.log(`\nScaffolded spa project in ${destDir}`)
	process.exit(0)
}

const VALID_DEPLOY_PROVIDERS = ['vercel', 'netlify', 'cloudflare', 'railway', 'render', 'docker'] as const
type DeployProviderArg = (typeof VALID_DEPLOY_PROVIDERS)[number]

function deployCommandHint(provider: DeployProviderArg, prod: boolean): string {
	switch (provider) {
		case 'vercel':
			return prod ? 'vercel deploy --prebuilt --prod' : 'vercel deploy --prebuilt'
		case 'netlify':
			return prod ? 'netlify deploy --prod --dir=build' : 'netlify deploy --dir=build'
		case 'cloudflare':
			return 'wrangler deploy'
		case 'railway':
			return 'railway up'
		case 'render':
			return 'render blueprint apply'
		case 'docker':
			return 'docker compose up --build -d'
	}
}

async function cmdDeploy(providerArg: string | undefined, flags: Record<string, string | boolean>) {
	if (!providerArg) {
		throw new Error(`Missing deploy provider (expected one of: ${VALID_DEPLOY_PROVIDERS.join(', ')})`)
	}
	if (!VALID_DEPLOY_PROVIDERS.includes(providerArg as DeployProviderArg)) {
		throw new Error(`Unsupported deploy provider "${providerArg}" (expected one of: ${VALID_DEPLOY_PROVIDERS.join(', ')})`)
	}
	const provider = providerArg as DeployProviderArg
	const found = await findProjectRoot(process.cwd())
	if (!found) throw new Error('Not in a Dex project (missing dex.config.*)')

	const { cmd, env } = bunCmd()
	const script =
		"import { dexPrepareProvider } from '@dex/dev'; const provider = process.env.DEX_DEPLOY_PROVIDER; if (!provider) throw new Error('Missing DEX_DEPLOY_PROVIDER'); const res = await dexPrepareProvider({ rootDir: process.cwd(), provider: provider as any }); if (res.filesWritten.length > 0) { console.log('Generated deployment files:'); for (const f of res.filesWritten) console.log('  - ' + f); }"

	await run(cmd, ['-e', script], found.root, { ...env, DEX_DEPLOY_PROVIDER: provider })

	const dryRun = Boolean(flags['dry-run'])
	const prod = Boolean(flags.prod)
	if (!dryRun && provider === 'vercel') {
		const vercelBin = (Bun as any).which?.('vercel') as string | undefined
		if (vercelBin) {
			const args = ['deploy', '--prebuilt']
			if (prod) args.push('--prod')
			await run(vercelBin, args, found.root, env)
			return
		}
	}

	console.log(`\nNext step (${provider}): run \`${deployCommandHint(provider, prod)}\``)
}

async function cmdBuild() {
	const found = await findProjectRoot(process.cwd())
	if (!found) throw new Error('Not in a Dex project (missing dex.config.*)')
	const { cmd, env } = bunCmd()
	const bootstrapBuild = path.join(found.root, 'core/bootstrap/build.ts')
	const coreBuild = path.join(found.root, 'packages/core/src/build.ts')
	const bootstrapScripts = path.join(found.root, 'core/bootstrap/scripts.ts')
	if (existsSync(bootstrapBuild)) {
		await run(cmd, ['core/bootstrap/build.ts'], found.root, env)
	} else if (existsSync(coreBuild)) {
		await run(cmd, ['-e', "import { runBuild } from '@dex/core/build'; await runBuild()"], found.root, env)
	} else if (existsSync(bootstrapScripts)) {
		await run(cmd, ['-e', "import('./core/bootstrap/scripts').then(m => m.runBuild())"], found.root, env)
	} else {
		await run(cmd, ['run', 'build'], found.root, env)
	}
}

async function cmdStart(prod: boolean) {
	const found = await findProjectRoot(process.cwd())
	if (!found) throw new Error('Not in a Dex project (missing dex.config.*)')
	const cfg = await loadDexConfig(found)

	const { cmd, env } = bunCmd()
	const extraEnv: Record<string, string> = { ...env }
	if (prod) extraEnv.NODE_ENV = 'production'
	if (typeof extraEnv.PORT !== 'string' && typeof cfg.port === 'number') extraEnv.PORT = String(cfg.port)

	if (prod) {
		const prodServer = path.join(found.root, 'build/server')
		if (existsSync(prodServer)) {
			await run(prodServer, [], found.root, extraEnv)
		} else {
			await run(cmd, ['run', 'start'], found.root, extraEnv)
		}
	} else {
		const bootstrapDev = path.join(found.root, 'core/bootstrap/dev.ts')
		const coreDev = path.join(found.root, 'packages/core/src/dev.ts')
		const bootstrapScripts = path.join(found.root, 'core/bootstrap/scripts.ts')
		if (existsSync(bootstrapDev)) {
			await run(cmd, ['core/bootstrap/dev.ts'], found.root, extraEnv)
		} else if (existsSync(coreDev)) {
			await run(cmd, ['-e', "import { runDev } from '@dex/core/dev'; await runDev()"], found.root, extraEnv)
		} else if (existsSync(bootstrapScripts)) {
			await run(cmd, ['-e', "import('./core/bootstrap/scripts').then(m => m.runDev())"], found.root, extraEnv)
		} else {
			await run(cmd, ['run', 'dev'], found.root, extraEnv)
		}
	}
}

declare const DEX_CLI_VERSION: string | undefined

async function getCliVersion(): Promise<string> {
	if (typeof DEX_CLI_VERSION !== 'undefined' && DEX_CLI_VERSION) {
		return DEX_CLI_VERSION.replace(/^v/, '')
	}
	if (process.env.DEX_CLI_VERSION) {
		return process.env.DEX_CLI_VERSION.replace(/^v/, '')
	}
	if ((pkg as any)?.version) {
		return String((pkg as any).version).replace(/^v/, '')
	}
	try {
		const exec = process.execPath
		const match = exec.match(/[/\\]versions[/\\]v?(\d+\.\d+\.\d+(?:\.[^/\\]+)?)/)
		if (match && match[1]) {
			return match[1]
		}
	} catch {}
	return '0.2.1'
}

type DexMetadata = {
	version?: string
	syncedAt?: string
	releaseTag?: string
}

async function getTemplateMetadata(root = process.cwd()): Promise<DexMetadata | null> {
	const metadataPath = path.join(root, '.dex', 'metadata.json')
	if (!existsSync(metadataPath)) return null
	try {
		return JSON.parse(await readFile(metadataPath, 'utf8'))
	} catch {
		return null
	}
}

async function cmdVersion(showTemplate: boolean) {
	const cliVersion = await getCliVersion()
	console.log(`dex ${cliVersion}`)

	if (showTemplate) {
		const metadata = await getTemplateMetadata()
		if (!metadata) {
			console.error('Not in a scaffolded Dex project (no .dex/metadata.json found)')
			process.exit(1)
		}
		if (metadata.version) {
			console.log(`template: ${metadata.version}`)
		}
	}
}

async function cmdTag(kind: 'patch' | 'minor' | 'major') {
	const git = ((Bun as any).which?.('git') as string | undefined) ?? 'git'
	const cwd = process.cwd()
	const tagsText = await runText(git, ['tag', '--list', 'v*'], cwd)
	const tags = tagsText
		.split('\n')
		.map((s) => s.trim())
		.filter(Boolean)

	const parsed = tags
		.map((tag) => {
			const parsed = parseSemverLikeTag(tag)
			return parsed ? { tag, parts: parsed.parts, strict: parsed.strict } : null
		})
		.filter((x): x is { tag: string; parts: SemverParts; strict: boolean } => Boolean(x))

	if (parsed.length === 0) {
		throw new Error('No version tags found (expected tags like v0.1.44)')
	}

	let current = parsed[0]!
	for (const cand of parsed.slice(1)) {
		const cmp = compareSemver(cand.parts, current.parts)
		if (cmp > 0) current = cand
		if (cmp === 0 && cand.strict && !current.strict) current = cand
	}

	const nextParts = bumpSemver(current.parts, kind)
	const nextTag = formatSemverTag(nextParts)

	console.log(`current: ${current.tag}`)
	console.log(`next:    ${nextTag}`)

	const exists = (await runText(git, ['tag', '--list', nextTag], cwd)).trim()
	if (exists) throw new Error(`Tag already exists: ${nextTag}`)

	await run(git, ['tag', nextTag], cwd)
	await run(git, ['push', 'origin', nextTag], cwd)
}

async function cmdPieGenerate(positional: string[], flags: Record<string, string | boolean>) {
	const step = createSteps()

	const found = await step('Locate project', async () => {
		const proj = await findProjectRoot(process.cwd())
		if (!proj) throw new Error('Not in a Dex project (missing dex.config.*)')
		return proj
	})

	const cfg = await loadDexConfig(found)

	const spec =
		(positional[2] as string | undefined) ??
		(flags.spec as string | undefined) ??
		cfg.apiSpec ??
		process.env.DEX_API_SPEC

	if (!spec) {
		throw new Error(
			'Missing OpenAPI spec. Provide spec URL/path: dex pie generate <url-or-path>, or set `apiSpec` in dex.config.ts'
		)
	}

	const outTs =
		(flags.out as string | undefined) ??
		(flags.outTs as string | undefined) ??
		cfg.outApiTs ??
		'core/api/generated.ts'

	const prefix =
		(flags.prefix as string | undefined) ??
		cfg.apiPrefix ??
		'/api'

	const defaultBaseUrl =
		(flags.url as string | undefined) ??
		cfg.apiUrl ??
		process.env.PUBLIC_API_URL ??
		process.env.NEXT_PUBLIC_API_URL ??
		''

	const { generateApi } = await import('@dex/pie/generator')

	const generatedPath = await step('Generate API client from OpenAPI', async () => {
		return await generateApi({
			spec,
			outTs,
			root: found.root,
			prefix,
			defaultBaseUrl,
		})
	})

	console.log(`\nGenerated typed API route tree: ${path.relative(found.root, generatedPath)} ✓`)
}

function getDexHome(): string {
	const fromEnv = process.env.DEX_HOME
	if (fromEnv && fromEnv.trim()) return path.resolve(fromEnv)
	return path.join(os.homedir(), '.dex')
}

function getHostPlatformAsset(): { os: string; arch: string; ext: string; asset: string } {
	let osName: string = process.platform
	if (osName === 'linux') osName = 'linux'
	else if (osName === 'darwin') osName = 'darwin'
	else if (osName === 'win32') osName = 'windows'
	else throw new Error(`Unsupported OS platform: ${process.platform}`)

	let archName: string = process.arch
	if (archName === 'x64') archName = 'x64'
	else if (archName === 'arm64') archName = 'arm64'
	else throw new Error(`Unsupported CPU architecture: ${process.arch}`)

	const ext = osName === 'windows' ? '.exe' : ''
	const asset = `dex-${osName}-${archName}${ext}`
	return { os: osName, arch: archName, ext, asset }
}

async function setActiveDexVersion(dexHome: string, version: string, ext = ''): Promise<void> {
	const versionsDir = path.join(dexHome, 'versions')
	const targetVersionDir = path.join(versionsDir, version)
	const targetBinary = path.join(targetVersionDir, `dex${ext}`)

	if (!existsSync(targetBinary)) {
		throw new Error(`Version ${version} is not installed (expected ${targetBinary})`)
	}

	const binDir = path.join(dexHome, 'bin')
	await mkdir(binDir, { recursive: true })

	const currentLink = path.join(dexHome, 'current')
	const binDex = path.join(binDir, `dex${ext}`)

	const { symlink, unlink, chmod, rm } = await import('node:fs/promises')

	try {
		await rm(currentLink, { recursive: true, force: true })
	} catch {}

	if (process.platform === 'win32') {
		try {
			await symlink(targetVersionDir, currentLink, 'junction')
		} catch {
			// fallback
		}
		const cmdContent = `@echo off\r\n"%~dp0\\..\\current\\dex.exe" %*\r\n`
		await writeFile(path.join(binDir, 'dex.cmd'), cmdContent)
	} else {
		await symlink(targetVersionDir, currentLink)
		try {
			await unlink(binDex)
		} catch {}
		await symlink(path.join(currentLink, 'dex'), binDex)
		await chmod(targetBinary, 0o755)
	}
}

async function cmdUpdate(positional: string[], flags: Record<string, string | boolean>) {
	const step = createSteps()
	const repo = repoFromEnvOrFlag(flags)
	let targetTag = (positional[1] as string | undefined) ?? (flags.tag as string | undefined)

	const dexHome = getDexHome()
	const { asset, ext } = getHostPlatformAsset()

	if (!targetTag || targetTag === 'latest') {
		targetTag = await step('Check for latest release', async () => {
			const release = await githubRelease(repo, 'latest')
			if (!release?.tag_name) throw new Error(`Could not find latest release for ${repo}`)
			return release.tag_name as string
		})
	}

	if (!targetTag.startsWith('v') && /^\d+\.\d+\.\d+/.test(targetTag)) {
		targetTag = `v${targetTag}`
	}

	const cliVer = await getCliVersion()
	const currentVer = cliVer.startsWith('v') ? cliVer : `v${cliVer}`
	if (currentVer === targetTag && !flags.force) {
		console.log(`Already on ${targetTag} (latest) ✓`)
		return
	}

	const versionDir = path.join(dexHome, 'versions', targetTag)
	const destBinary = path.join(versionDir, `dex${ext}`)

	await step(`Download dex ${targetTag} (${asset})`, async () => {
		await mkdir(versionDir, { recursive: true })
		const base = `https://github.com/${repo}/releases/download/${encodeURIComponent(targetTag)}/${asset}`
		const tmp = `${destBinary}.tmp-${process.pid}-${Date.now()}`
		const { rm } = await import('node:fs/promises')
		try {
			await downloadToFile(base, tmp)
			const sums = await fetchReleaseSHA256Sums(repo, targetTag)
			if (sums?.[asset]) {
				const actual = await computeFileSHA256(tmp)
				if (actual !== sums[asset]) {
					throw new Error(`Checksum verification failed for ${asset} (expected ${sums[asset]}, got ${actual})`)
				}
			}
			await rename(tmp, destBinary)
		} catch (err) {
			await rm(tmp, { force: true }).catch(() => {})
			throw err
		}
		if (process.platform !== 'win32') {
			const { chmod } = await import('node:fs/promises')
			await chmod(destBinary, 0o755)
		}
	})

	await step(`Switch active version to ${targetTag}`, async () => {
		await setActiveDexVersion(dexHome, targetTag, ext)
	})

	console.log(`\nSuccessfully updated Dex to ${targetTag} in ${dexHome} ✓`)
	console.log(`Active binary: ${path.join(dexHome, 'bin', `dex${ext}`)}`)
}

async function cmdPrune() {
	const dexHome = getDexHome()
	const versionsDir = path.join(dexHome, 'versions')
	if (!existsSync(versionsDir)) {
		console.log(`Removed 0 inactive versions (no versions directory in ${dexHome})`)
		return
	}

	const entries = await readdir(versionsDir, { withFileTypes: true })
	const versionDirs = entries.filter((e) => e.isDirectory()).map((e) => e.name)
	if (versionDirs.length === 0) {
		console.log(`Removed 0 inactive versions from ${versionsDir}`)
		return
	}

	const currentLink = path.join(dexHome, 'current')
	let activeVersion: string | null = null
	try {
		const { readlink } = await import('node:fs/promises')
		const target = await readlink(currentLink)
		activeVersion = path.basename(target)
	} catch {}

	if (!activeVersion) {
		throw new Error(`Cannot determine active version from ${currentLink}; refusing to prune all versions`)
	}

	const { rm } = await import('node:fs/promises')
	let removed = 0
	for (const v of versionDirs) {
		if (v === activeVersion) continue
		await rm(path.join(versionsDir, v), { recursive: true, force: true })
		removed++
	}
	console.log(`Removed ${removed} inactive version(s) from ${versionsDir} (kept ${activeVersion}) ✓`)
}

async function cmdVersions() {
	const dexHome = getDexHome()
	const versionsDir = path.join(dexHome, 'versions')
	if (!existsSync(versionsDir)) {
		console.log(`No versions installed in ${dexHome}`)
		return
	}
	const entries = await readdir(versionsDir)
	const currentLink = path.join(dexHome, 'current')
	let activeVersion: string | null = null
	try {
		const { readlink } = await import('node:fs/promises')
		const target = await readlink(currentLink)
		activeVersion = path.basename(target)
	} catch {}

	if (entries.length === 0) {
		console.log(`No versions installed in ${dexHome}`)
		return
	}

	console.log(`Dex installed versions (${dexHome}):\n`)
	for (const v of entries) {
		if (v === activeVersion) {
			console.log(`  * ${v} (active)`)
		} else {
			console.log(`    ${v}`)
		}
	}
}

async function cmdUse(versionArg?: string) {
	if (!versionArg) {
		throw new Error('Usage: dex use <version> (e.g. dex use v0.2.0)')
	}
	let tag = versionArg.trim()
	if (!tag.startsWith('v') && /^\d+\.\d+\.\d+/.test(tag)) {
		tag = `v${tag}`
	}
	const dexHome = getDexHome()
	const { ext } = getHostPlatformAsset()
	await setActiveDexVersion(dexHome, tag, ext)
	console.log(`Now using Dex ${tag} ✓`)
}

export async function cmdTemplate(positional: string[], flags: Record<string, string | boolean>) {
	const sub = positional[1]
	const templatesDir = path.join(cacheRootDir(), 'templates')

	if (!sub || sub === 'list' || sub === 'ls') {
		console.log('Official templates:\n  - spa\n')
		console.log(`Locally cached templates (${templatesDir}):\n`)
		if (existsSync(templatesDir)) {
			const repos = await readdir(templatesDir, { withFileTypes: true })
			for (const repoEnt of repos) {
				if (!repoEnt.isDirectory()) continue
				const repoName = repoEnt.name.replace(/__/g, '/')
				const repoDir = path.join(templatesDir, repoEnt.name)
				const tags = await readdir(repoDir, { withFileTypes: true })
				for (const tagEnt of tags) {
					if (!tagEnt.isDirectory()) continue
					const tagName = tagEnt.name
					console.log(`  - ${repoName}@${tagName}`)
				}
			}
		}
		return
	}

	if (sub === 'cache') {
		const action = positional[2]
		if (!action || action === 'list' || action === 'ls') {
			console.log(`Cached template assets (${templatesDir}):\n`)
			if (existsSync(templatesDir)) {
				const walkCache = async (dir: string, base = ''): Promise<{ path: string; sizeKb: number }[]> => {
					const entries = await readdir(dir, { withFileTypes: true })
					const results: { path: string; sizeKb: number }[] = []
					for (const e of entries) {
						const full = path.join(dir, e.name)
						const rel = path.join(base, e.name)
						if (e.isDirectory()) {
							results.push(...(await walkCache(full, rel)))
						} else {
							try {
								const s = await stat(full)
								results.push({ path: rel, sizeKb: Math.round(s.size / 1024) })
							} catch {}
						}
					}
					return results
				}
				const files = await walkCache(templatesDir)
				if (files.length === 0) {
					console.log('  (none)')
				} else {
					for (const f of files) {
						console.log(`  - ${f.path} (${f.sizeKb} KB)`)
					}
				}
			}
			return
		}

		if (action === 'clean') {
			const tagArg = positional[3]
			const all = Boolean(flags.all)
			const { rm } = await import('node:fs/promises')
			if (all) {
				if (existsSync(templatesDir)) {
					await rm(templatesDir, { recursive: true, force: true })
					console.log(`Removed all cached templates from ${templatesDir} ✓`)
				} else {
					console.log('No cache found.')
				}
				return
			}
			if (tagArg) {
				// remove specific tag across repos or matching repo/tag
				let removedCount = 0
				if (existsSync(templatesDir)) {
					const repos = await readdir(templatesDir, { withFileTypes: true })
					for (const repoEnt of repos) {
						if (!repoEnt.isDirectory()) continue
						const tagDir = path.join(templatesDir, repoEnt.name, tagArg)
						if (existsSync(tagDir)) {
							await rm(tagDir, { recursive: true, force: true })
							removedCount++
							console.log(`Removed cached template ${repoEnt.name}@${tagArg} ✓`)
						}
					}
				}
				if (removedCount === 0) {
					console.log(`No cached template found for tag ${tagArg}`)
				}
				return
			}
			// default clean: remove templates dir
			if (existsSync(templatesDir)) {
				await rm(templatesDir, { recursive: true, force: true })
				console.log(`Removed cached templates from ${templatesDir} ✓`)
			} else {
				console.log('No cache found.')
			}
			return
		}
	}

	if (sub === 'diff') {
		const repo = repoFromEnvOrFlag(flags)
		let tag = positional[2] || 'latest'
		if (tag === 'latest') {
			const latest = await getLatestReleaseTag(repo)
			if (!latest) throw new Error(`Could not determine latest release tag for ${repo}`)
			tag = latest
		}
		if (!tag.startsWith('v') && /^\d+\.\d+\.\d+/.test(tag)) {
			tag = `v${tag}`
		}
		const diff = await fetchTemplateDiff(repo, tag)
		if (!diff) throw new Error(`Diff not found for ${repo}@${tag}`)
		console.log(JSON.stringify({
			version: diff.version,
			previousVersion: diff.previousVersion,
			changedFiles: diff.changedFiles,
			deletedFiles: diff.deletedFiles || [],
		}, null, 2))
		return
	}

	console.error(`Unknown template command: ${sub}`)
	usage(1)
}


async function main() {
	const argv = process.argv.slice(2)
	const { positional, flags } = parseArgs(argv)
	const cmd = positional[0]

	// Check version first (before help check)
	if (flags.v || flags.version) {
		await cmdVersion(Boolean(flags.f))
		return
	}

	if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help' || flags.h || flags.help) {
		if (cmd !== 'sync' && cmd !== 'install') {
			usage(0)
		}
	}

	try {
		if (cmd === 'update' || cmd === 'upgrade') {
			await cmdUpdate(positional, flags)
			return
		}

		if (cmd === 'prune') {
			await cmdPrune()
			return
		}

		if (cmd === 'versions' || cmd === 'list' || cmd === 'ls') {
			await cmdVersions()
			return
		}

		if (cmd === 'use') {
			await cmdUse(positional[1])
			return
		}

		if (cmd === 'scaffold') {
			const dir = positional[1]
			if (!dir) usage(1)
			await cmdScaffold(dir, flags)
			return
		}

		if (cmd === 'install') {
			await cmdInstall(flags)
			return
		}

		if (cmd === 'sync') {
			await cmdSync(flags)
			return
		}

		if (cmd === 'template') {
			await cmdTemplate(positional, flags)
			return
		}

		if (cmd === 'build') {
			await cmdBuild()
			return
		}

		if (cmd === 'deploy') {
			await cmdDeploy(positional[1], flags)
			return
		}

		if (cmd === 'start') {
			await cmdStart(Boolean(flags.p))
			return
		}

		if (cmd === 'tag') {
			const kind = positional[1]
			if (kind !== 'patch' && kind !== 'minor' && kind !== 'major') usage(1)
			await cmdTag(kind)
			return
		}

		if (cmd === 'pie' || cmd === 'api') {
			const sub = positional[1]
			if (!sub || sub === 'generate') {
				await cmdPieGenerate(positional, flags)
				return
			}
			usage(1)
		}

		console.error(`Unknown command: ${cmd}`)
		usage(1)
	} catch (err: any) {
		console.error(err?.message ?? String(err))
		process.exit(1)
	}
}

if (import.meta.main) {
	await main()
}

