import { Elysia } from 'elysia'

export type DevConsoleLevel = 'log' | 'info' | 'warn' | 'error'

export interface DevConsolePayload {
	level?: DevConsoleLevel
	args?: unknown[]
	url?: string
}

const VALID_LEVELS = new Set<DevConsoleLevel>(['log', 'info', 'warn', 'error'])
const MAX_DEV_CONSOLE_ARGS = 20
const MAX_DEV_CONSOLE_CHARS = 2000
const LOCAL_DEV_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

function normalizeLevel(raw: unknown): DevConsoleLevel {
	if (typeof raw === 'string' && VALID_LEVELS.has(raw as DevConsoleLevel)) {
		return raw as DevConsoleLevel
	}
	return 'log'
}

function sanitizeLogString(value: string): string {
	return value.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '').replace(/[\r\n]+/g, ' ')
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

function isAllowedDevOrigin(request: Request): boolean {
	const origin = request.headers.get('origin')
	if (origin === null) return true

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
	const reqHost = (request.headers.get('host') || reqUrl.host).toLowerCase()
	const originHost = originUrl.host.toLowerCase()
	if (originHost === reqHost) {
		return true
	}

	const reqHostname = reqHost.replace(/:\d+$/, '')
	const originHostname = originUrl.hostname.toLowerCase()
	if (LOCAL_DEV_HOSTS.has(reqHostname) && LOCAL_DEV_HOSTS.has(originHostname)) {
		const reqPort = reqHost.includes(':') && !reqHost.endsWith(']') ? reqHost.split(':').pop() ?? '' : ''
		return reqPort === originUrl.port
	}

	return false
}

function parseConsolePayload(body: unknown): DevConsolePayload {
	if (typeof body === 'string') {
		try {
			const parsed = JSON.parse(body)
			if (parsed && typeof parsed === 'object') {
				return parsed as DevConsolePayload
			}
		} catch {
			return {}
		}
	} else if (body && typeof body === 'object') {
		return body as DevConsolePayload
	}
	return {}
}

/**
 * Dev-only Elysia plugin that forwards browser `console.*` and uncaught error reports
 * sent to `POST /__dev/console` into the server terminal.
 */
export function dexDevConsoleRouter() {
	if (process.env.NODE_ENV === 'production') {
		return new Elysia()
	}

	return new Elysia({ name: 'dex-dev-console' }).post('/__dev/console', ({ request, body, set }) => {
		if (process.env.NODE_ENV === 'production') {
			set.status = 404
			return 'Not found'
		}

		if (!isAllowedDevOrigin(request)) {
			set.status = 403
			return 'Forbidden'
		}

		const payload = parseConsolePayload(body)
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
	})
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
