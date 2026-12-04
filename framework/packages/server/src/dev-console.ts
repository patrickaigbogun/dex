import { Elysia } from 'elysia'

export type DevConsoleLevel = 'log' | 'info' | 'warn' | 'error'

export interface DevConsolePayload {
	level?: DevConsoleLevel
	args?: unknown[]
	url?: string
}

const VALID_LEVELS = new Set<DevConsoleLevel>(['log', 'info', 'warn', 'error'])

function normalizeLevel(raw: unknown): DevConsoleLevel {
	if (typeof raw === 'string' && VALID_LEVELS.has(raw as DevConsoleLevel)) {
		return raw as DevConsoleLevel
	}
	return 'log'
}

function formatArg(arg: unknown): string {
	if (typeof arg === 'string') return arg
	if (arg === null || arg === undefined || typeof arg === 'number' || typeof arg === 'boolean') {
		return String(arg)
	}
	try {
		return JSON.stringify(arg) ?? String(arg)
	} catch {
		return String(arg)
	}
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

	return new Elysia({ name: 'dex-dev-console' }).post('/__dev/console', ({ body, set }) => {
		if (process.env.NODE_ENV === 'production') {
			set.status = 404
			return 'Not found'
		}

		const payload = parseConsolePayload(body)
		const level = normalizeLevel(payload.level)
		const args = Array.isArray(payload.args) ? payload.args.map(formatArg) : []
		const message = `[browser:${level}] ${args.join(' ')}`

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
export function injectDevConsoleScript(html: string): string {
	const rewriter = new HTMLRewriter().on('body', {
		element(el) {
			el.append(DEV_CONSOLE_SCRIPT, { html: true })
		},
	})
	return rewriter.transform(html)
}
