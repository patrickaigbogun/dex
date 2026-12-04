import { readFile, writeFile } from 'node:fs/promises'
import { generateApi } from './generator'

export type ElysiaAppLike = {
	handle: (req: Request) => Response | Promise<Response>
}

export type GeneratePieFromElysiaOptions = {
	/** Path where Elysia exposes its OpenAPI JSON spec (default: '/openapi/json') */
	openapiPath?: string
	/** Output TypeScript file path for the generated Pie client */
	outFile: string
	/** Optional exported client alias name */
	clientName?: string
	/** Prefix to strip from route property tree (default: '/api') */
	prefix?: string
	/** Default API base URL to embed in generated client helper */
	defaultBaseUrl?: string
	/** Root directory for path resolution */
	root?: string
}

const TS_RESERVED_WORDS = new Set([
	'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default',
	'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for',
	'function', 'if', 'import', 'in', 'instanceof', 'new', 'null', 'return', 'super',
	'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while',
	'with', 'yield', 'let', 'static', 'implements', 'interface', 'package', 'private',
	'protected', 'public', 'any', 'boolean', 'number', 'string', 'symbol', 'type',
	'from', 'of',
])

const COLLIDING_CLIENT_IDENTIFIERS = new Set(['createPie', 'PieOptions', 'PieResponse', 'ApiRoutes'])

function sanitizeClientName(name: string): string {
	const trimmed = name.trim()
	if (
		/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(trimmed) &&
		!TS_RESERVED_WORDS.has(trimmed) &&
		!COLLIDING_CLIENT_IDENTIFIERS.has(trimmed)
	) {
		return trimmed
	}
	return '_' + trimmed.replace(/[^a-zA-Z0-9_$]/g, '_')
}

/**
 * Fetch an OpenAPI JSON specification directly from an in-memory Elysia app
 * via `app.handle()` and generate a typed `@dex/pie` client file.
 */
export async function generatePieFromElysia(
	app: ElysiaAppLike,
	opts: GeneratePieFromElysiaOptions
): Promise<string> {
	const rawPath = opts.openapiPath ?? '/openapi/json'
	const normalizedPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`
	const url = `http://localhost${normalizedPath}`

	const res = await app.handle(new Request(url))
	if (res.status !== 200) {
		throw new Error(
			`[dex-pie] Failed to fetch OpenAPI spec from Elysia app at ${normalizedPath}: expected 200 OK, got ${res.status} ${res.statusText}`
		)
	}

	const rawBody = await res.text()
	let spec: unknown
	try {
		spec = JSON.parse(rawBody)
	} catch (err) {
		throw new Error(
			`[dex-pie] Invalid JSON returned from Elysia OpenAPI endpoint ${normalizedPath}: ${err instanceof Error ? err.message : String(err)}`
		)
	}

	if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
		throw new Error(
			`[dex-pie] Invalid OpenAPI specification object returned from Elysia endpoint ${normalizedPath}`
		)
	}

	const outPath = await generateApi({
		spec,
		outTs: opts.outFile,
		root: opts.root,
		prefix: opts.prefix,
		defaultBaseUrl: opts.defaultBaseUrl,
	})

	if (opts.clientName && opts.clientName.trim()) {
		const safeClientName = sanitizeClientName(opts.clientName)
		if (safeClientName !== 'createApiClient') {
			const generated = await readFile(outPath, 'utf8')
			const aliasLine = `export const ${safeClientName} = createApiClient\n`
			if (!generated.includes(aliasLine)) {
				await writeFile(outPath, `${generated.trimEnd()}\n\n${aliasLine}`, 'utf8')
			}
		}
	}

	return outPath
}
