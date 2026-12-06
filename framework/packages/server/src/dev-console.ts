import { Elysia } from 'elysia'

export type DevConsoleLevel = 'log' | 'info' | 'warn' | 'error'

export interface DevConsolePayload {
	level?: DevConsoleLevel
	args?: unknown[]
}

export interface DexDevConsoleOptions {
	enabled?: boolean
}

const VALID_LEVELS = new Set<DevConsoleLevel>(['log', 'info', 'warn', 'error'])
const MAX_DEV_CONSOLE_ARGS = 20
const MAX_DEV_CONSOLE_CHARS = 2000
const MAX_DEV_CONSOLE_BODY_BYTES = 64 * 1024
const LOCAL_DEV_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

function isDevConsoleEnabled(explicit?: boolean): boolean {
	if (explicit !== undefined) return explicit
	return process.env.NODE_ENV === 'development'
}

function normalizeLevel(raw: unknown): DevConsoleLevel {
	if (typeof raw === 'string' && VALID_LEVELS.has(raw as DevConsoleLevel)) {
		return raw as DevConsoleLevel
	}
	return 'log'
}

function sanitizeLogString(value: string): string {
	return value
		.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
		.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
		.replace(/\x1b[@-Z\\-_a-z]/g, '')
		.replace(/\x9b[0-?]*[ -/]*[@-~]/g, '')
		.replace(/[\r\n\u2028\u2029]+/g, ' ')
		.replace(/[\x00-\x1f\x7f-\x9f]/g, '')
}

function formatArg(arg: unknown): string {
	let formatted: string
	if (typeof arg === 'string') {
		formatted = arg
	} else if (
		arg === null ||
		arg === undefined ||
		typeof arg === 'number' ||
		typeof arg === 'boolean'
	) {
		formatted = String(arg)
	} else {
		try {
			formatted = JSON.stringify(arg) ?? String(arg)
		} catch {
			formatted = String(arg)
		}
	}
	return sanitizeLogString(formatted)
}

function parseHostHeader(rawHost: string): { hostname: string; port: string } | null {
	const trimmed = rawHost.trim().toLowerCase()
	if (
		!trimmed ||
		trimmed.includes('@') ||
		trimmed.includes('/') ||
		trimmed.includes('\\') ||
		/\s/.test(trimmed)
	) {
		return null
	}
	const candidate = trimmed === '::1' ? '[::1]' : trimmed
	try {
		const parsed = new URL(`http://${candidate}`)
		if (parsed.username || parsed.password) return null
		return {
			hostname: parsed.hostname.toLowerCase(),
			port: parsed.port,
		}
	} catch {
		return null
	}
}

function isAllowedDevOrigin(request: Request): boolean {
	const origin = request.headers.get('origin')
	if (!origin) return false

	let originUrl: URL
	try {
		originUrl = new URL(origin)
	} catch {
		return false
	}

	if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') {
		return false
	}

	const reqUrl = new URL(request.url)
	const rawHost = request.headers.get('host') || reqUrl.host
	const parsedReqHost = parseHostHeader(rawHost)
	if (!parsedReqHost) return false

	const originHostname = originUrl.hostname.toLowerCase()
	if (!LOCAL_DEV_HOSTS.has(parsedReqHost.hostname) || !LOCAL_DEV_HOSTS.has(originHostname)) {
		return false
	}

	return parsedReqHost.port === originUrl.port
}

async function readBoundedBodyText(
	request: Request,
	maxBytes: number
): Promise<{ tooLarge: true } | { tooLarge: false; text: string }> {
	const contentLengthHeader = request.headers.get('content-length')
	if (contentLengthHeader !== null) {
		const parsedLength = Number(contentLengthHeader)
		if (!Number.isFinite(parsedLength) || parsedLength < 0 || parsedLength > maxBytes) {
			return { tooLarge: true }
		}
	}

	if (!request.body) {
		return { tooLarge: false, text: '' }
	}

	const reader = request.body.getReader()
	const chunks: Uint8Array[] = []
	let totalBytes = 0
	try {
		while (true) {
			const { done, value } = await reader.read()
			if (done) break
			if (value) {
				totalBytes += value.byteLength
				if (totalBytes > maxBytes) {
					await reader.cancel().catch(() => {})
					return { tooLarge: true }
				}
				chunks.push(value)
			}
		}
	} finally {
		reader.releaseLock()
	}

	const merged = new Uint8Array(totalBytes)
	let offset = 0
	for (const chunk of chunks) {
		merged.set(chunk, offset)
		offset += chunk.byteLength
	}
	return { tooLarge: false, text: new TextDecoder().decode(merged) }
}

function parseConsolePayload(rawText: string): DevConsolePayload | null {
	if (!rawText.trim()) return {}
	try {
		const parsed = JSON.parse(rawText)
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			return parsed as DevConsolePayload
		}
	} catch {
		return null
	}
	return null
}

/**
 * Dev-only Elysia plugin that forwards browser `console.*` and uncaught error reports
 * sent to `POST /__dev/console` into the server terminal.
 */
export function dexDevConsoleRouter(opts?: DexDevConsoleOptions) {
	if (opts?.enabled === false || (opts?.enabled === undefined && process.env.NODE_ENV === 'production')) {
		return new Elysia()
	}

	return new Elysia({ name: 'dex-dev-console' }).post(
		'/__dev/console',
		async ({ request, set }) => {
			if (!isDevConsoleEnabled(opts?.enabled)) {
				set.status = 404
				return 'Not found'
			}

			if (!isAllowedDevOrigin(request)) {
				set.status = 403
				return 'Forbidden'
			}

			const bodyRead = await readBoundedBodyText(request, MAX_DEV_CONSOLE_BODY_BYTES)
			if (bodyRead.tooLarge) {
				set.status = 413
				return 'Payload Too Large'
			}

			const payload = parseConsolePayload(bodyRead.text)
			if (!payload) {
				set.status = 400
				return 'Invalid JSON'
			}

			const level = normalizeLevel(payload.level)
			const args = Array.isArray(payload.args)
				? payload.args.slice(0, MAX_DEV_CONSOLE_ARGS).map(formatArg)
				: []
			let argsText = args.join(' ')
			if (argsText.length > MAX_DEV_CONSOLE_CHARS) {
				argsText = argsText.slice(0, MAX_DEV_CONSOLE_CHARS)
			}
			const message = `[browser:${level}] ${argsText}`

			if (level === 'error') {
				console.error(message)
			} else if (level === 'warn') {
				console.warn(message)
			} else {
				console.log(message)
			}

			set.status = 204
			return new Response(null, { status: 204 })
		},
		{ parse: 'none' }
	)
}

const DEV_CONSOLE_SCRIPT = `<script>(function(){try{if(window.__dexDevConsoleInstalled)return;window.__dexDevConsoleInstalled=true;var fmt=function(v){if(typeof v==='string')return v;if(v instanceof Error)return v.stack||v.message||String(v);try{return JSON.stringify(v);}catch(_){return String(v);}};var send=function(level,args){try{if(typeof navigator==='undefined'||typeof navigator.sendBeacon!=='function')return;var body=JSON.stringify({level:level,args:args.map(fmt),url:typeof location!=='undefined'?location.href:''});navigator.sendBeacon('/__dev/console',new Blob([body],{type:'application/json'}));}catch(_){}};['log','info','warn','error'].forEach(function(level){var orig=console[level];if(typeof orig!=='function')return;console[level]=function(){var args=Array.prototype.slice.call(arguments);send(level,args);return orig.apply(console,args);};});window.addEventListener('error',function(e){var msg=e&&(e.message||(e.error&&e.error.message))||'Uncaught error';send('error',[msg]);});window.addEventListener('unhandledrejection',function(e){var r=e&&e.reason;send('error',['Unhandled rejection:',r]);});}catch(_){}})();</script>`

/**
 * Inject a dev-only script into `<body>` that forwards browser console calls and
 * unhandled errors to `POST /__dev/console` via `navigator.sendBeacon`.
 */
export function injectDevConsoleScript(html: string): string
export function injectDevConsoleScript(res: Response): Response
export function injectDevConsoleScript(input: string | Response): string | Response {
	const rewriter = new HTMLRewriter().on('body', {
		element(el) {
			el.append(DEV_CONSOLE_SCRIPT, { html: true })
		},
	})
	return typeof input === 'string' ? rewriter.transform(input) : rewriter.transform(input)
}
