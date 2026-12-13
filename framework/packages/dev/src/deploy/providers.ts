import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { loadDeployConfig } from '@dex/core'
import { assertSafeRelativePath } from '@dex/shared'
import {
	CLOUDFLARE_ASSETSIGNORE_CONTENT,
	loadDevProjectConfig,
	resolveSafeBuildDir,
	resolveSafeSubdir,
} from '../internal'
import { scanFrontendBunUsage, scanUnsupportedStaticRoutes } from './checks'
import { dexBuildVercel, type VercelBuildOutputConfig } from './vercel'

export type DeployProvider = 'vercel' | 'netlify' | 'cloudflare' | 'railway' | 'render' | 'docker'

export type PrepareProviderOptions = {
	rootDir: string
	provider: DeployProvider
	silentWarnings?: boolean
	outDir?: string
	defineArgs?: string[]
}

export type PrepareProviderResult = {
	filesWritten: string[]
	warnings: string[]
	outputDir?: string
	config?: VercelBuildOutputConfig
}

const VERCEL_EPHEMERAL_LOG_WARNING =
	`Vercel's serverless filesystem is ephemeral, so local logs/dex.log files are not persisted across invocations. ` +
	`Dex automatically outputs structured JSON logs to stdout/stderr for Vercel Runtime Logs & Observability; ` +
	`for persistent log files, store logs in Vercel Blob or configure an external log drain.`

/**
 * Collect frontend Bun usage warnings for client files under `web/` and configured pages/layouts dirs.
 */
export async function collectFrontendBunWarnings(
	rootDir: string,
	projectCfg?: Record<string, any>
): Promise<string[]> {
	const resolvedRoot = path.resolve(rootDir)
	const cfg = projectCfg ?? (await loadDevProjectConfig(resolvedRoot))
	const frontendBunMatches = await scanFrontendBunUsage(resolvedRoot, cfg)
	return frontendBunMatches.map(
		(match) =>
			`Client file "${match.file}" ${match.reason}, which cannot run in browser bundles. Move Bun-specific APIs into a page loader() or routes/api/.`
	)
}

/**
 * Collect Vercel deployment warnings (ephemeral logs warning + frontend Bun usage warnings).
 */
export async function collectVercelWarnings(
	rootDir: string,
	projectCfg?: Record<string, any>
): Promise<string[]> {
	return [VERCEL_EPHEMERAL_LOG_WARNING, ...(await collectFrontendBunWarnings(rootDir, projectCfg))]
}

const ENV_EXAMPLE_CONTENT = `# Dex environment configuration
NODE_ENV=production
PORT=7990
PUBLIC_API_URL=http://localhost:7990
`

function buildNetlifyTomlContent(outDirRel: string, publishDir = outDirRel): string {
	return `# Dex static/SPA deployment configuration for Netlify.
# Note: Netlify serves static/SPA assets only; full-stack API routes
# require a container host (Docker, Railway, Render) or Vercel.
[build]
  command = "bun run build && rm -rf ${outDirRel}/server ${outDirRel}/server.exe ${outDirRel}/__ppr ${outDirRel}/__ssg ${outDirRel}/*.map"
  publish = "${publishDir}"

[[redirects]]
  from = "/*"
  to = "/index.html"
  status = 200
`
}

function buildRailwayTomlContent(healthcheckPath = '/api/v1/health'): string {
	return `[build]
  builder = "DOCKERFILE"
  dockerfilePath = "Dockerfile"

[deploy]
  healthcheckPath = "${healthcheckPath}"
  healthcheckTimeout = 60
  restartPolicyType = "ON_FAILURE"
  restartPolicyMaxRetries = 3
`
}

function buildDockerfileContent(outDirRel: string, defaultPort = 7990): string {
	return `# syntax=docker/dockerfile:1

FROM oven/bun:1-slim AS builder
WORKDIR /app

ENV DO_NOT_TRACK=1

COPY . .
RUN bun install --no-progress && mkdir -p /app/config && bun run build

FROM debian:bookworm-slim AS runtime
WORKDIR /app

RUN apt-get update \\
    && apt-get install -y --no-install-recommends ca-certificates curl \\
    && rm -rf /var/lib/apt/lists/* \\
    && groupadd --system --gid 1001 dex \\
    && useradd --system --uid 1001 --gid dex --no-create-home dex \\
    && mkdir -p /app/data /app/logs /app/config \\
    && chown -R dex:dex /app

COPY --from=builder --chown=dex:dex /app/${outDirRel} /app/${outDirRel}
COPY --from=builder --chown=dex:dex /app/config /app/config
COPY --from=builder --chown=dex:dex /app/package.json /app/package.json
RUN chown -R dex:dex /app

ENV NODE_ENV=production
ENV PORT=${defaultPort}
ENV DO_NOT_TRACK=1

USER dex
EXPOSE ${defaultPort}

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \\
    CMD curl -fsS http://127.0.0.1:\${PORT:-${defaultPort}}/api/v1/health || exit 1

CMD ["./${outDirRel}/server"]
`
}

function buildDockerComposeContent(defaultPort = 7990): string {
	return `services:
  app:
    build:
      context: .
      dockerfile: Dockerfile
    ports:
      - "\${PORT:-${defaultPort}}:\${PORT:-${defaultPort}}"
    environment:
      NODE_ENV: production
      PORT: "\${PORT:-${defaultPort}}"
    env_file:
      - path: .env
        required: false
    restart: unless-stopped
    healthcheck:
      test: ["CMD-SHELL", "curl -fsS http://127.0.0.1:\${PORT:-${defaultPort}}/api/v1/health || exit 1"]
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 10s

  dev:
    image: oven/bun:1-slim
    profiles: ["dev"]
    working_dir: /app
    volumes:
      - .:/app
      - /app/node_modules
    ports:
      - "\${PORT:-${defaultPort}}:\${PORT:-${defaultPort}}"
    environment:
      NODE_ENV: development
      PORT: "\${PORT:-${defaultPort}}"
    env_file:
      - path: .env
        required: false
    command: sh -c "bun install --no-progress && bun run dev"
`
}

function buildDockerignoreContent(outDirRel: string): string {
	const ignoreOut = outDirRel === 'build' ? 'build' : `${outDirRel}\nbuild`
	return `node_modules
${ignoreOut}
.vercel
.git
.gitignore
.env
.env.*
!.env.example
*.log
*.sqlite*
*.db
*.pem
*.key
.dex/
.DS_Store
coverage
.cache
`
}

async function resolveAppName(rootDir: string, overrideName?: unknown): Promise<string> {
	const fallback = path.basename(rootDir) || 'dex-app'
	let rawName = typeof overrideName === 'string' && overrideName.trim() ? overrideName.trim() : fallback
	if (rawName === fallback) {
		const pkgPath = path.join(rootDir, 'package.json')
		if (existsSync(pkgPath)) {
			try {
				const pkg = JSON.parse(await readFile(pkgPath, 'utf8'))
				if (typeof pkg?.name === 'string' && pkg.name.trim()) {
					rawName = pkg.name.trim()
				}
			} catch (err) {
				const cause = err instanceof Error ? err.message : String(err)
				throw new Error(
					`Failed to parse package.json at ${pkgPath}: ${cause}\n` +
						`Fix: Ensure package.json contains valid JSON.`,
					{ cause: err }
				)
			}
		}
	}
	const sanitized = rawName
		.replace(/^@[^/]+\//, '')
		.toLowerCase()
		.replace(/[^a-z0-9-]+/g, '-')
		.replace(/^-+|-+$/g, '')
	return sanitized || 'dex-app'
}

async function writeIfMissing(rootDir: string, relPath: string, content: string, filesWritten: string[]): Promise<void> {
	const fullPath = path.join(rootDir, relPath)
	if (existsSync(fullPath)) return
	await mkdir(path.dirname(fullPath), { recursive: true })
	await writeFile(fullPath, content, 'utf8')
	filesWritten.push(relPath)
}

async function collectFilesRelative(rootDir: string, targetDir: string): Promise<string[]> {
	const canonicalRoot = assertSafeRelativePath(path.resolve(rootDir), '.', { allowRoot: true })
	const canonicalTarget = assertSafeRelativePath(path.resolve(targetDir), '.', { allowRoot: true })
	const files: string[] = []
	const glob = new Bun.Glob('**/*')
	for await (const rel of glob.scan({ cwd: canonicalTarget, onlyFiles: true, dot: true })) {
		const abs = path.join(canonicalTarget, rel)
		files.push(path.relative(canonicalRoot, abs).split(path.sep).join('/'))
	}
	files.sort()
	return files
}

async function assertStaticProviderCompatibility(
	provider: 'cloudflare' | 'netlify',
	rootDir: string,
	projectCfg: any,
	warnings: string[]
): Promise<void> {
	const { defaultStrategy, pages, hasApiRoutes } = await scanUnsupportedStaticRoutes(rootDir, projectCfg)
	if (
		defaultStrategy === 'ssr' ||
		defaultStrategy === 'isr' ||
		defaultStrategy === 'ppr' ||
		pages.length > 0
	) {
		const offending: string[] = []
		if (defaultStrategy) {
			offending.push(`config/core/ default renderStrategy: "${defaultStrategy}"`)
		}
		for (const page of pages) {
			offending.push(`${page.file} (${page.strategy})`)
		}
		throw new Error(
			`Deploy provider "${provider}" only supports static/SPA deployments and cannot serve SSR/ISR/PPR routes.\n` +
				`Unsupported render configuration detected:\n  - ${offending.join('\n  - ')}\n` +
				`Fix: Switch renderStrategy to "spa" or "ssg", or choose a full-stack deploy target (docker, railway, render, or vercel).`
		)
	}
	if (hasApiRoutes) {
		warnings.push(
			`API routes in routes/api/ are not deployed in "${provider}" static/assets mode. To deploy API routes, choose a full-stack target (docker, railway, render, or vercel).`
		)
	}
}

/**
 * Prepare deployment artifacts and configuration files for a target provider.
 */
export async function dexPrepareProvider(opts: PrepareProviderOptions): Promise<PrepareProviderResult> {
	const rootDir = path.resolve(opts.rootDir)
	const filesWritten: string[] = []
	const warnings: string[] = []
	let vercelOutputDir: string | undefined
	let vercelConfig: VercelBuildOutputConfig | undefined

	const deployCfg = await loadDeployConfig(rootDir)
	const providerEntry = deployCfg?.[opts.provider]
	if (providerEntry === false) {
		throw new Error(
			`Deploy provider "${opts.provider}" is disabled in Dex deploy configuration (set to false).`
		)
	}
	const providerOpts =
		providerEntry && typeof providerEntry === 'object' ? (providerEntry as Record<string, any>) : {}

	const projectCfg = await loadDevProjectConfig(rootDir)
	const { outDirRel } = resolveSafeBuildDir(rootDir, projectCfg)

	switch (opts.provider) {
		case 'vercel': {
			const outDir =
				opts.outDir !== undefined
					? opts.outDir
					: typeof providerOpts.outDir === 'string' && providerOpts.outDir.trim()
						? providerOpts.outDir.trim()
						: undefined
			const defineArgs =
				opts.defineArgs !== undefined
					? opts.defineArgs
					: Array.isArray(providerOpts.defineArgs)
						? (providerOpts.defineArgs as string[])
						: undefined
			const built = await dexBuildVercel({ rootDir, outDir, defineArgs })
			vercelOutputDir = built.outputDir
			vercelConfig = built.config
			const vercelFiles = await collectFilesRelative(rootDir, built.outputDir)
			filesWritten.push(...vercelFiles)
			warnings.push(VERCEL_EPHEMERAL_LOG_WARNING)
			break
		}
		case 'netlify': {
			await assertStaticProviderCompatibility('netlify', rootDir, projectCfg, warnings)
			const publishDir =
				typeof providerOpts.publish === 'string' && providerOpts.publish.trim()
					? providerOpts.publish.trim()
					: outDirRel
			await writeIfMissing(
				rootDir,
				'netlify.toml',
				buildNetlifyTomlContent(outDirRel, publishDir),
				filesWritten
			)
			break
		}
		case 'cloudflare': {
			await assertStaticProviderCompatibility('cloudflare', rootDir, projectCfg, warnings)
			const appName = await resolveAppName(rootDir, providerOpts.name)
			const compatibilityDate =
				typeof providerOpts.compatibilityDate === 'string' && providerOpts.compatibilityDate.trim()
					? providerOpts.compatibilityDate.trim()
					: '2025-01-01'
			const canonicalRoot = assertSafeRelativePath(path.resolve(rootDir), '.', { allowRoot: true })
			const assetsDirRel =
				typeof providerOpts.directory === 'string' && providerOpts.directory.trim()
					? path
							.relative(
								canonicalRoot,
								resolveSafeSubdir(rootDir, providerOpts.directory, 'cloudflare.directory')
							)
							.split(path.sep)
							.join('/')
					: outDirRel
			const wranglerToml = `# Dex static/SPA assets mode for Cloudflare Workers/Assets.
# Note: Static/SPA assets only; full-stack API routes require a container host (Docker, Railway, Render) or Vercel.
name = "${appName}"
compatibility_date = "${compatibilityDate}"
compatibility_flags = ["nodejs_compat"]

[assets]
  directory = "${assetsDirRel}"
  not_found_handling = "single-page-application"
`
			await writeIfMissing(rootDir, 'wrangler.toml', wranglerToml, filesWritten)
			await writeIfMissing(
				rootDir,
				path.posix.join(assetsDirRel, '.assetsignore'),
				CLOUDFLARE_ASSETSIGNORE_CONTENT,
				filesWritten
			)
			break
		}
		case 'railway': {
			const healthcheckPath =
				typeof providerOpts.healthcheckPath === 'string' && providerOpts.healthcheckPath.trim()
					? providerOpts.healthcheckPath.trim()
					: '/api/v1/health'
			await writeIfMissing(rootDir, 'railway.toml', buildRailwayTomlContent(healthcheckPath), filesWritten)
			await writeIfMissing(rootDir, 'Dockerfile', buildDockerfileContent(outDirRel), filesWritten)
			await writeIfMissing(rootDir, '.dockerignore', buildDockerignoreContent(outDirRel), filesWritten)
			break
		}
		case 'render': {
			const appName = await resolveAppName(rootDir, providerOpts.name)
			const plan =
				typeof providerOpts.plan === 'string' && providerOpts.plan.trim()
					? providerOpts.plan.trim()
					: 'free'
			const healthCheckPath =
				typeof providerOpts.healthCheckPath === 'string' && providerOpts.healthCheckPath.trim()
					? providerOpts.healthCheckPath.trim()
					: '/api/v1/health'
			const renderPort =
				typeof providerOpts.port === 'number' && Number.isFinite(providerOpts.port) && providerOpts.port > 0
					? Math.floor(providerOpts.port)
					: 7990
			const renderYaml = `services:
  - type: web
    name: ${appName}
    runtime: docker
    plan: ${plan}
    healthCheckPath: ${healthCheckPath}
    envVars:
      - key: NODE_ENV
        value: production
      - key: PORT
        value: "${renderPort}"
`
			await writeIfMissing(rootDir, 'render.yaml', renderYaml, filesWritten)
			await writeIfMissing(rootDir, 'Dockerfile', buildDockerfileContent(outDirRel, renderPort), filesWritten)
			await writeIfMissing(rootDir, '.dockerignore', buildDockerignoreContent(outDirRel), filesWritten)
			break
		}
		case 'docker': {
			const dockerPort =
				typeof providerOpts.port === 'number' && Number.isFinite(providerOpts.port) && providerOpts.port > 0
					? Math.floor(providerOpts.port)
					: 7990
			await writeIfMissing(rootDir, 'Dockerfile', buildDockerfileContent(outDirRel, dockerPort), filesWritten)
			await writeIfMissing(
				rootDir,
				'docker-compose.yml',
				buildDockerComposeContent(dockerPort),
				filesWritten
			)
			await writeIfMissing(rootDir, '.dockerignore', buildDockerignoreContent(outDirRel), filesWritten)
			break
		}
		default: {
			throw new Error(`Unsupported deploy provider: ${String(opts.provider)}`)
		}
	}

	await writeIfMissing(rootDir, '.env.example', ENV_EXAMPLE_CONTENT, filesWritten)

	warnings.push(...(await collectFrontendBunWarnings(rootDir, projectCfg)))

	if (!opts.silentWarnings) {
		for (const warning of warnings) {
			console.warn(`[dex deploy] Warning: ${warning}`)
		}
	}

	return {
		filesWritten,
		warnings,
		...(vercelOutputDir !== undefined ? { outputDir: vercelOutputDir } : {}),
		...(vercelConfig !== undefined ? { config: vercelConfig } : {}),
	}
}
