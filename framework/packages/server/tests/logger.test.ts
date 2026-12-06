import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import os from 'node:os'
import path from 'node:path'
import {
	existsSync,
	mkdtempSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from 'node:fs'
import { Elysia, t } from 'elysia'
import {
	createLogger,
	dexLoggerPlugin,
	installConsoleCapture,
	installFetchLogging,
	logger,
	setDefaultLogger,
	type DexLogger,
} from '../src/index'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function readNdjson(filePath: string): Array<Record<string, unknown>> {
	const raw = readFileSync(filePath, 'utf8').trim()
	if (!raw) return []
	return raw.split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
}

describe('logger', () => {
	let tmpDir: string

	beforeEach(() => {
		tmpDir = mkdtempSync(path.join(os.tmpdir(), 'dex-logger-test-'))
	})

	afterEach(() => {
		rmSync(tmpDir, { recursive: true, force: true })
	})

	it('exports a default singleton logger that writes formatted output to stdout', () => {
		expect(logger).toBeDefined()
		expect(typeof logger.debug).toBe('function')
		expect(typeof logger.info).toBe('function')
		expect(typeof logger.warn).toBe('function')
		expect(typeof logger.error).toBe('function')
		expect(typeof logger.child).toBe('function')
		expect(typeof logger.flush).toBe('function')
		expect(typeof logger.close).toBe('function')

		const prevNoColor = process.env.NO_COLOR
		process.env.NO_COLOR = '1'
		const stdoutSpy = spyOn(process.stdout, 'write').mockImplementation(() => true)
		try {
			logger.info('default-logger-smoke', { count: 42 })
			expect(stdoutSpy).toHaveBeenCalledTimes(1)
			const line = String(stdoutSpy.mock.calls[0]?.[0] ?? '')
			expect(line).toMatch(/info/i)
			expect(line).toContain('default-logger-smoke')
			expect(line).toContain('"count":42')
		} finally {
			stdoutSpy.mockRestore()
			if (prevNoColor === undefined) delete process.env.NO_COLOR
			else process.env.NO_COLOR = prevNoColor
		}
	})

	it('lazily creates log dir and writes NDJSON with child bindings, circular refs, and Errors', async () => {
		const logDir = path.join(tmpDir, 'logs')
		const logFile = path.join(logDir, 'dex.log')

		const log = createLogger({
			dir: logDir,
			stdout: false,
			bindings: { service: 'dex-app' },
		})

		// Directory must not be created until first actual write
		expect(existsSync(logDir)).toBe(false)

		const child = log.child({ module: 'auth', requestId: 'req-42' })
		const nestedChild = child.child({ userId: 99 })

		const circular: Record<string, unknown> = { ok: true }
		circular.self = circular
		const shared = { tag: 'shared' }
		const err = new Error('boom failed')

		child.info('login attempt', { payload: circular, a: shared, b: shared })
		nestedChild.error('login crashed', { err })
		await log.flush()
		await log.close()

		expect(existsSync(logDir)).toBe(true)
		expect(existsSync(logFile)).toBe(true)

		const entries = readNdjson(logFile)
		expect(entries).toHaveLength(2)

		const first = entries[0]!
		expect(first.level).toBe('info')
		expect(first.msg).toBe('login attempt')
		expect(first.service).toBe('dex-app')
		expect(first.module).toBe('auth')
		expect(first.requestId).toBe('req-42')
		expect(typeof first.timestamp).toBe('string')
		expect(first.payload).toEqual({ ok: true, self: '[Circular]' })
		// Shared non-circular references are preserved, not treated as circular
		expect(first.a).toEqual({ tag: 'shared' })
		expect(first.b).toEqual({ tag: 'shared' })

		const second = entries[1]!
		expect(second.level).toBe('error')
		expect(second.msg).toBe('login crashed')
		expect(second.userId).toBe(99)
		expect(second.module).toBe('auth')
		expect(second.err).toMatchObject({
			name: 'Error',
			message: 'boom failed',
		})
		expect(typeof (second.err as { stack?: string }).stack).toBe('string')
	})

	it('resolves Bun.env.DEX_LOG_LEVEL lazily when opts.level is omitted', () => {
		const prevLevel = Bun.env.DEX_LOG_LEVEL
		const prevNodeEnv = Bun.env.NODE_ENV
		const logDir = path.join(tmpDir, 'lazy-logs')
		const log = createLogger({ dir: logDir, stdout: false })

		try {
			delete Bun.env.DEX_LOG_LEVEL
			Bun.env.NODE_ENV = 'production'
			log.debug('prod-debug-dropped')
			log.info('prod-info-kept')

			Bun.env.DEX_LOG_LEVEL = 'warn'
			log.info('warn-filter-dropped')
			log.warn('warn-filter-kept')

			Bun.env.DEX_LOG_LEVEL = 'debug'
			log.debug('debug-now-kept')

			log.close()

			const entries = readNdjson(path.join(logDir, 'dex.log'))
			expect(entries.map((e) => e.msg)).toEqual([
				'prod-info-kept',
				'warn-filter-kept',
				'debug-now-kept',
			])
		} finally {
			if (prevLevel === undefined) delete Bun.env.DEX_LOG_LEVEL
			else Bun.env.DEX_LOG_LEVEL = prevLevel
			if (prevNodeEnv === undefined) delete Bun.env.NODE_ENV
			else Bun.env.NODE_ENV = prevNodeEnv
		}
	})

	it('routes debug/info to process.stdout and warn/error to process.stderr without calling console.*', () => {
		const stdoutSpy = spyOn(process.stdout, 'write').mockImplementation(() => true)
		const stderrSpy = spyOn(process.stderr, 'write').mockImplementation(() => true)
		const consoleLogSpy = spyOn(console, 'log')
		const consoleErrorSpy = spyOn(console, 'error')

		try {
			const log = createLogger({ format: 'json', level: 'debug', file: false })
			log.debug('dbg')
			log.info('inf')
			log.warn('wrn')
			log.error('err')

			expect(stdoutSpy).toHaveBeenCalledTimes(2)
			expect(stderrSpy).toHaveBeenCalledTimes(2)
			expect(consoleLogSpy).not.toHaveBeenCalled()
			expect(consoleErrorSpy).not.toHaveBeenCalled()

			const outLine = String(stdoutSpy.mock.calls[1]?.[0] ?? '').trim()
			const errLine = String(stderrSpy.mock.calls[1]?.[0] ?? '').trim()
			expect(JSON.parse(outLine).msg).toBe('inf')
			expect(JSON.parse(errLine).msg).toBe('err')
		} finally {
			stdoutSpy.mockRestore()
			stderrSpy.mockRestore()
			consoleLogSpy.mockRestore()
			consoleErrorSpy.mockRestore()
		}
	})

	it('performs real size-based rotation and maxFiles pruning', () => {
		const logDir = path.join(tmpDir, 'rotated-logs')
		const log = createLogger({
			dir: logDir,
			stdout: false,
			maxSizeBytes: 200,
			maxFiles: 2,
		})

		// Write enough entries (~110+ bytes each) to force > 4 rotations
		for (let i = 0; i < 12; i++) {
			log.info(`rotation entry #${i}`, { seq: i, padding: 'x'.repeat(50) })
		}
		log.flush()
		log.close()

		const files = readdirSync(logDir).sort()
		expect(files).toContain('dex.log')

		const rotated = files.filter((f) => /^dex-\d{4}-\d{2}-\d{2}\.\d+\.log$/.test(f))
		expect(rotated.length).toBe(2)

		// Collect all preserved lines across rotated + active dex.log and ensure they are valid NDJSON
		const allLines = [...rotated, 'dex.log'].flatMap((f) => readNdjson(path.join(logDir, f)))
		expect(allLines.length).toBeGreaterThan(2)
		expect(allLines[allLines.length - 1]?.seq).toBe(11)
	})

	it('rotates existing log file when UTC date changes', () => {
		const logDir = path.join(tmpDir, 'date-logs')
		mkdirSync(logDir, { recursive: true })
		const activePath = path.join(logDir, 'dex.log')
		writeFileSync(activePath, '{"msg":"yesterday"}\n')

		const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000)
		const yesterdayUtc = yesterday.toISOString().slice(0, 10)
		utimesSync(activePath, yesterday, yesterday)

		const log = createLogger({
			dir: logDir,
			stdout: false,
			maxSizeBytes: 10 * 1024 * 1024,
			maxFiles: 7,
		})
		log.info('today entry')
		log.close()

		const rotatedExpected = path.join(logDir, `dex-${yesterdayUtc}.1.log`)
		expect(existsSync(rotatedExpected)).toBe(true)
		expect(readFileSync(rotatedExpected, 'utf8')).toContain('yesterday')

		const todayEntries = readNdjson(activePath)
		expect(todayEntries).toHaveLength(1)
		expect(todayEntries[0]?.msg).toBe('today entry')
	})

	it('delegates singleton logger dynamically via setDefaultLogger and resets on null', () => {
		const logDir = path.join(tmpDir, 'singleton-logs')
		const custom = createLogger({ dir: logDir, stdout: false, bindings: { app: 'dex-test' } })
		const preChild = logger.child({ component: 'early' })

		try {
			setDefaultLogger(custom)
			logger.info('singleton-entry', { ok: true })
			preChild.warn('child-entry')
		} finally {
			setDefaultLogger(null)
			custom.close()
		}

		// After reset, singleton no longer writes to closed custom sink
		const stdoutSpy = spyOn(process.stdout, 'write').mockImplementation(() => true)
		try {
			logger.info('after-reset')
			expect(stdoutSpy).toHaveBeenCalledTimes(1)
		} finally {
			stdoutSpy.mockRestore()
		}

		const entries = readNdjson(path.join(logDir, 'dex.log'))
		expect(entries.map((e) => e.msg)).toEqual(['singleton-entry', 'child-entry'])
		expect(entries[0]).toMatchObject({ app: 'dex-test', ok: true })
		expect(entries[1]).toMatchObject({ app: 'dex-test', component: 'early' })
	})

	it('prevents child.close() from closing the shared parent sink', () => {
		const logDir = path.join(tmpDir, 'child-close-logs')
		const log = createLogger({ dir: logDir, stdout: false })
		const child = log.child({ requestId: 'req-1' })

		child.info('before-child-close')
		child.close()
		log.info('after-child-close')
		log.close()

		const entries = readNdjson(path.join(logDir, 'dex.log'))
		expect(entries.map((e) => e.msg)).toEqual(['before-child-close', 'after-child-close'])
	})

	it('sanitizes \\r, \\n, and ANSI escape sequences in pretty terminal output', () => {
		const stdoutSpy = spyOn(process.stdout, 'write').mockImplementation(() => true)
		try {
			const log = createLogger({ format: 'pretty', level: 'info', file: false })
			log.info('hello\r\n[FAKE] forged\x1b[31m red\x1b]8;;https://evil.test\x07link\x1b[0m')
			expect(stdoutSpy).toHaveBeenCalledTimes(1)
			const line = String(stdoutSpy.mock.calls[0]?.[0] ?? '')
			// Only the single trailing newline should exist
			expect(line.indexOf('\n')).toBe(line.length - 1)
			expect(line).not.toContain('\r')
			expect(line).toContain('hello\\r\\n[FAKE] forged redlink')
			expect(line).not.toContain('\x1b]8;;')
		} finally {
			stdoutSpy.mockRestore()
		}
	})

	it('rejects symlinked logs/dex.log, rejects path-traversal filenames, and handles NaN maxSizeBytes/maxFiles', () => {
		// 1. Reject path traversal / directory separators in filename
		expect(() =>
			createLogger({ dir: tmpDir, filename: '../escape.log', stdout: false })
		).toThrow()
		expect(() =>
			createLogger({ dir: tmpDir, filename: 'sub/dex.log', stdout: false })
		).toThrow()

		// 2. Reject symlinked active log file without writing to target
		const symDir = path.join(tmpDir, 'sym-logs')
		mkdirSync(symDir, { recursive: true })
		const targetFile = path.join(tmpDir, 'sensitive-target.txt')
		writeFileSync(targetFile, 'ORIGINAL_CONTENT\n', 'utf8')
		symlinkSync(targetFile, path.join(symDir, 'dex.log'))

		const stderrSpy = spyOn(process.stderr, 'write').mockImplementation(() => true)
		try {
			const symLog = createLogger({ dir: symDir, stdout: false })
			symLog.info('must-not-overwrite-symlink-target')
			symLog.close()

			expect(readFileSync(targetFile, 'utf8')).toBe('ORIGINAL_CONTENT\n')
			expect(stderrSpy).toHaveBeenCalledTimes(1)
		} finally {
			stderrSpy.mockRestore()
		}

		// 3. Handle NaN maxSizeBytes / maxFiles by falling back to safe defaults
		const nanDir = path.join(tmpDir, 'nan-logs')
		const nanLog = createLogger({
			dir: nanDir,
			stdout: false,
			maxSizeBytes: Number.NaN,
			maxFiles: Number.NaN,
		})
		nanLog.info('nan-config-still-writes')
		nanLog.close()

		const entries = readNdjson(path.join(nanDir, 'dex.log'))
		expect(entries).toHaveLength(1)
		expect(entries[0]?.msg).toBe('nan-config-still-writes')
	})

	it('redacts secrets on Error own properties and cause chains, guards __proto__, and allows app..log filename', async () => {
		// 1. Filename with consecutive dots (app..log) is allowed while traversal segments are rejected
		const dotDir = path.join(tmpDir, 'dot-filename-logs')
		const dotLog = createLogger({
			dir: dotDir,
			filename: 'app..log',
			stdout: false,
			bindings: JSON.parse('{"__proto__":{"polluted":"bind"},"service":"api"}') as Record<
				string,
				unknown
			>,
		})

		// 2. Secret redaction across Error own properties & nested cause chains
		const rootCause = Object.assign(new Error('db auth failed'), {
			password: 'db-secret-password',
			apiKey: 'sk_live_cause_key',
			host: 'db.internal',
		})
		const outerErr = Object.assign(new Error('request failed', { cause: rootCause }), {
			token: 'bearer-outer-token',
			authorization: 'Bearer outer-auth',
			cookie: 'sid=outer-cookie',
			statusCode: 502,
		})
		Object.defineProperty(outerErr, '__proto__', {
			value: Error.prototype,
			enumerable: true,
			configurable: true,
		})

		const protoMeta = JSON.parse(
			'{"__proto__":{"polluted":"meta"},"constructor":{"bad":1},"prototype":{"bad":2},"safe":"ok"}'
		) as Record<string, unknown>

		const child = dotLog.child(
			JSON.parse('{"__proto__":{"polluted":"child"},"reqId":"r-1"}') as Record<string, unknown>
		)
		child.error('outer failure', outerErr)
		child.info('proto check', protoMeta)
		await dotLog.flush()
		await dotLog.close()

		expect(({} as Record<string, unknown>).polluted).toBeUndefined()
		expect(existsSync(path.join(dotDir, 'app..log'))).toBe(true)

		const raw = readFileSync(path.join(dotDir, 'app..log'), 'utf8')
		expect(raw).not.toContain('db-secret-password')
		expect(raw).not.toContain('sk_live_cause_key')
		expect(raw).not.toContain('bearer-outer-token')
		expect(raw).not.toContain('outer-auth')
		expect(raw).not.toContain('outer-cookie')
		expect(raw).not.toContain('"polluted"')
		expect(raw).not.toContain('"__proto__"')

		const entries = readNdjson(path.join(dotDir, 'app..log'))
		expect(entries).toHaveLength(2)

		const errEntry = entries[0]!
		const errObj = errEntry.error as Record<string, unknown>
		expect(errObj.message).toBe('request failed')
		expect(errObj.statusCode).toBe(502)
		expect(errObj.token).toBe('[REDACTED]')
		expect(errObj.authorization).toBe('[REDACTED]')
		expect(errObj.cookie).toBe('[REDACTED]')

		const causeObj = errObj.cause as Record<string, unknown>
		expect(causeObj.message).toBe('db auth failed')
		expect(causeObj.host).toBe('db.internal')
		expect(causeObj.password).toBe('[REDACTED]')
		expect(causeObj.apiKey).toBe('[REDACTED]')

		const protoEntry = entries[1]!
		expect(protoEntry.service).toBe('api')
		expect(protoEntry.reqId).toBe('r-1')
		expect(protoEntry.safe).toBe('ok')
		expect(Object.prototype.hasOwnProperty.call(protoEntry, 'constructor')).toBe(false)
		expect(Object.prototype.hasOwnProperty.call(protoEntry, 'prototype')).toBe(false)
	})
})

describe('dexLoggerPlugin', () => {
	let tmpDir: string

	beforeEach(() => {
		tmpDir = mkdtempSync(path.join(os.tmpdir(), 'dex-plugin-test-'))
	})

	afterEach(() => {
		rmSync(tmpDir, { recursive: true, force: true })
	})

	it('generates/validates x-request-id, derives log & requestId, and logs status/latency and errors', async () => {
		const logDir = path.join(tmpDir, 'logs')
		const log = createLogger({ dir: logDir, stdout: false, level: 'debug' })

		const app = new Elysia()
			.use(
				dexLoggerPlugin({
					logger: log,
					ignore: (p) => p === '/healthz',
				})
			)
			.get('/hello', ({ requestId, log: reqLog }) => {
				reqLog.info('inside handler', { custom: 'yes' })
				return { requestId }
			})
			.get('/created', () => new Response('created', { status: 201 }))
			.get('/healthz', () => 'ok')
			.get('/boom', () => {
				throw new Error('route failure')
			})

		// 1. Missing x-request-id -> generates UUID
		const res1 = await app.handle(new Request('http://localhost/hello'))
		expect(res1.status).toBe(200)
		const genId = res1.headers.get('x-request-id')
		expect(genId).toMatch(UUID_RE)
		const body1 = (await res1.json()) as { requestId: string }
		expect(body1.requestId).toBe(genId!)

		// 2. Incoming x-request-id is ignored by default (trustProxy !== true) -> replaced with UUID
		const res2 = await app.handle(
			new Request('http://localhost/hello', {
				headers: { 'x-request-id': 'trace_abc-123.xyz' },
			})
		)
		expect(res2.status).toBe(200)
		const untrustedId = res2.headers.get('x-request-id')
		expect(untrustedId).toMatch(UUID_RE)
		expect(untrustedId).not.toBe('trace_abc-123.xyz')
		expect(((await res2.json()) as { requestId: string }).requestId).toBe(untrustedId!)

		// 3. Invalid incoming x-request-id -> replaced with UUID
		const res3 = await app.handle(
			new Request('http://localhost/hello', {
				headers: { 'x-request-id': 'invalid/id with spaces!' },
			})
		)
		expect(res3.status).toBe(200)
		const replacedId = res3.headers.get('x-request-id')
		expect(replacedId).toMatch(UUID_RE)
		expect(replacedId).not.toBe('invalid/id with spaces!')

		// 3b. With trustProxy: true, valid incoming x-request-id is preserved, invalid is still replaced
		const trustedApp = new Elysia()
			.use(dexLoggerPlugin({ logger: log, trustProxy: true }))
			.get('/hello', ({ requestId }) => ({ requestId }))

		const resTrustedValid = await trustedApp.handle(
			new Request('http://localhost/hello', {
				headers: { 'x-request-id': 'trace_abc-123.xyz' },
			})
		)
		expect(resTrustedValid.status).toBe(200)
		expect(resTrustedValid.headers.get('x-request-id')).toBe('trace_abc-123.xyz')
		expect(((await resTrustedValid.json()) as { requestId: string }).requestId).toBe(
			'trace_abc-123.xyz'
		)

		const resTrustedInvalid = await trustedApp.handle(
			new Request('http://localhost/hello', {
				headers: { 'x-request-id': 'invalid/id with spaces!' },
			})
		)
		expect(resTrustedInvalid.status).toBe(200)
		expect(resTrustedInvalid.headers.get('x-request-id')).toMatch(UUID_RE)
		expect(resTrustedInvalid.headers.get('x-request-id')).not.toBe('invalid/id with spaces!')

		// 4. Custom Response status (201) + ignored path
		const resCreated = await app.handle(new Request('http://localhost/created'))
		expect(resCreated.status).toBe(201)
		const resHealth = await app.handle(new Request('http://localhost/healthz'))
		expect(resHealth.status).toBe(200)

		// 5. Error route -> logs error and completed status 500
		const resBoom = await app.handle(new Request('http://localhost/boom'))
		expect(resBoom.status).toBe(500)
		expect(resBoom.headers.get('x-request-id')).toMatch(UUID_RE)

		await Bun.sleep(20)
		log.close()
		const entries = readNdjson(path.join(logDir, 'dex.log'))

		// Handler log for res1 carries requestId
		const handlerLog = entries.find(
			(e) => e.msg === 'inside handler' && e.requestId === genId
		)
		expect(handlerLog).toBeDefined()
		expect(handlerLog?.custom).toBe('yes')

		// Completed request log for /hello
		const completedHello = entries.find(
			(e) =>
				e.msg === 'request completed' &&
				e.path === '/hello' &&
				e.requestId === 'trace_abc-123.xyz'
		)
		expect(completedHello).toMatchObject({
			method: 'GET',
			path: '/hello',
			status: 200,
			requestId: 'trace_abc-123.xyz',
		})
		expect(typeof completedHello?.durationMs).toBe('number')

		// Custom Response status 201 logged accurately
		const completedCreated = entries.find(
			(e) => e.msg === 'request completed' && e.path === '/created'
		)
		expect(completedCreated?.status).toBe(201)

		// Ignored path /healthz was not logged
		expect(entries.some((e) => e.path === '/healthz')).toBe(false)

		// Error log for /boom
		const errorBoom = entries.find((e) => e.level === 'error' && e.path === '/boom')
		expect(errorBoom).toBeDefined()
		expect(errorBoom?.status).toBe(500)
		expect((errorBoom?.error as { message?: string })?.message).toBe('route failure')
	})

	it('does NOT leak request body password or validator on VALIDATION errors', async () => {
		const logDir = path.join(tmpDir, 'validation-logs')
		const log = createLogger({ dir: logDir, stdout: false, level: 'debug' })

		const app = new Elysia()
			.use(dexLoggerPlugin({ logger: log }))
			.post(
				'/login',
				({ body }) => body,
				{
					body: t.Object({
						email: t.String(),
						password: t.String({ minLength: 64 }),
					}),
				}
			)

		const secretPassword = 'super-secret-password-leak-check'
		const res = await app.handle(
			new Request('http://localhost/login', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					email: 'alice@example.com',
					password: secretPassword,
				}),
			})
		)
		expect(res.status).toBe(422)
		log.close()

		const raw = readFileSync(path.join(logDir, 'dex.log'), 'utf8')
		expect(raw).not.toContain(secretPassword)
		expect(raw).not.toContain('alice@example.com')

		const entries = readNdjson(path.join(logDir, 'dex.log'))
		const errEntry = entries.find((e) => e.level === 'error' && e.path === '/login')
		expect(errEntry).toBeDefined()
		expect((errEntry?.error as { code?: string })?.code).toBe('VALIDATION')
		expect((errEntry?.error as Record<string, unknown>)?.value).toBeUndefined()
		expect((errEntry?.error as Record<string, unknown>)?.validator).toBeUndefined()
	})
})

describe('installConsoleCapture', () => {
	let tmpDir: string

	beforeEach(() => {
		tmpDir = mkdtempSync(path.join(os.tmpdir(), 'dex-console-test-'))
	})

	afterEach(() => {
		rmSync(tmpDir, { recursive: true, force: true })
	})

	it('captures console.* calls including console.debug without infinite recursion and restores originals', () => {
		const origDebug = console.debug
		const origLog = console.log
		const origWarn = console.warn
		const origError = console.error

		const logDir = path.join(tmpDir, 'logs')
		const log = createLogger({ dir: logDir, stdout: false, level: 'debug' })

		const restore = installConsoleCapture(log)
		try {
			console.debug('console debug trace', { step: 1 })
			console.log('console hello', { count: 3 })
			console.warn('console warning')
			console.error('console failure', new Error('bad state'))
		} finally {
			restore()
		}

		expect(console.debug).toBe(origDebug)
		expect(console.log).toBe(origLog)
		expect(console.warn).toBe(origWarn)
		expect(console.error).toBe(origError)

		// Calls after restore are NOT recorded
		console.debug('after restore debug should not be in dex.log')
		console.log('after restore should not be in dex.log')
		log.close()

		const entries = readNdjson(path.join(logDir, 'dex.log'))
		expect(entries).toHaveLength(4)
		expect(entries[0]?.level).toBe('debug')
		expect(entries[0]?.msg).toContain('console debug trace')
		expect(entries[1]?.level).toBe('info')
		expect(entries[1]?.msg).toContain('console hello')
		expect(entries[2]?.level).toBe('warn')
		expect(entries[2]?.msg).toBe('console warning')
		expect(entries[3]?.level).toBe('error')
		expect((entries[3]?.error as { message?: string })?.message).toBe('bad state')
	})

	it('guards against re-entrancy if logger itself invokes console.*', () => {
		const recorded: string[] = []
		const reentrantLogger: DexLogger = {
			debug() {},
			info(msg) {
				recorded.push(msg)
				console.log('nested console call inside logger')
			},
			warn() {},
			error() {},
			child() {
				return this
			},
			flush() {},
			close() {},
		}

		const restore = installConsoleCapture(reentrantLogger)
		try {
			console.log('outer message')
		} finally {
			restore()
		}

		expect(recorded).toEqual(['outer message'])
	})

	it('does NOT double-write to stdout/stderr when logger has stdout: true', () => {
		const logDir = path.join(tmpDir, 'no-double-logs')
		const log = createLogger({ dir: logDir, stdout: true })
		const stdoutSpy = spyOn(process.stdout, 'write').mockImplementation(() => true)
		const stderrSpy = spyOn(process.stderr, 'write').mockImplementation(() => true)

		const restore = installConsoleCapture(log)
		try {
			console.log('single-stdout-info')
			console.warn('single-stderr-warn')
			console.error('single-stderr-error')

			// origFn handles console output; logger must NOT write a duplicate line to stdout/stderr
			expect(stdoutSpy).not.toHaveBeenCalled()
			expect(stderrSpy).not.toHaveBeenCalled()
		} finally {
			restore()
			stdoutSpy.mockRestore()
			stderrSpy.mockRestore()
			log.close()
		}

		const entries = readNdjson(path.join(logDir, 'dex.log'))
		expect(entries.map((e) => e.msg)).toEqual([
			'single-stdout-info',
			'single-stderr-warn',
			'single-stderr-error',
		])
	})
})

describe('installFetchLogging', () => {
	let tmpDir: string

	beforeEach(() => {
		tmpDir = mkdtempSync(path.join(os.tmpdir(), 'dex-fetch-test-'))
	})

	afterEach(() => {
		rmSync(tmpDir, { recursive: true, force: true })
	})

	it('logs outgoing fetch calls against a real Bun.serve endpoint, strips query secrets, and restores fetch', async () => {
		const origFetch = globalThis.fetch
		const logDir = path.join(tmpDir, 'logs')
		const log = createLogger({ dir: logDir, stdout: false })

		const server = Bun.serve({
			port: 0,
			fetch(req) {
				const url = new URL(req.url)
				if (url.pathname === '/v1/data') {
					return Response.json({ ok: true }, { status: 201 })
				}
				return new Response('not found', { status: 404 })
			},
		})
		const serverPort = server.port

		const restore = installFetchLogging(log)
		try {
			const res = await fetch(
				`http://127.0.0.1:${serverPort}/v1/data?apiKey=super-secret-token&user=alice`,
				{ method: 'POST' }
			)
			expect(res.status).toBe(201)
			expect(await res.json()).toEqual({ ok: true })

			const resMissing = await fetch(new URL(`http://127.0.0.1:${serverPort}/missing?secret=123`))
			expect(resMissing.status).toBe(404)
		} finally {
			restore()
			server.stop(true)
		}

		expect(globalThis.fetch).toBe(origFetch)

		// Fetch after restore should not be logged
		const server2 = Bun.serve({
			port: 0,
			fetch: () => new Response('after-restore'),
		})
		try {
			const afterRes = await fetch(`http://127.0.0.1:${server2.port}/quiet`)
			expect(await afterRes.text()).toBe('after-restore')
		} finally {
			server2.stop(true)
		}

		log.close()

		const entries = readNdjson(path.join(logDir, 'dex.log'))
		expect(entries).toHaveLength(2)

		expect(entries[0]).toMatchObject({
			level: 'info',
			method: 'POST',
			url: `http://127.0.0.1:${serverPort}/v1/data`,
			status: 201,
		})
		expect(typeof entries[0]?.durationMs).toBe('number')
		expect(JSON.stringify(entries[0])).not.toContain('super-secret-token')
		expect(JSON.stringify(entries[0])).not.toContain('apiKey')

		expect(entries[1]).toMatchObject({
			level: 'info',
			method: 'GET',
			url: `http://127.0.0.1:${serverPort}/missing`,
			status: 404,
		})
		expect(JSON.stringify(entries[1])).not.toContain('secret=123')
	})

	it('strips user:secret@ credentials from both valid URLs and protocol-relative fallback URLs', async () => {
		const origFetch = globalThis.fetch
		const logDir = path.join(tmpDir, 'fetch-creds-logs')
		const log = createLogger({ dir: logDir, stdout: false })

		const server = Bun.serve({
			port: 0,
			fetch: () => Response.json({ ok: true }),
		})
		const serverPort = server.port

		// Stub globalThis.fetch before installFetchLogging so protocol-relative URL resolves cleanly
		globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
			if (typeof input === 'string' && input.startsWith('//')) {
				return new Response('ok', { status: 200 })
			}
			return origFetch(input, init)
		}) as typeof globalThis.fetch

		const restore = installFetchLogging(log)
		try {
			const resValid = await fetch(
				`http://user:secret@127.0.0.1:${serverPort}/v1/auth?token=xyz`
			)
			expect(resValid.status).toBe(200)

			const resProtoRel = await fetch(
				'//user:secret@api.example.com/v1/items?secret=123'
			)
			expect(resProtoRel.status).toBe(200)
		} finally {
			restore()
			globalThis.fetch = origFetch
			server.stop(true)
			log.close()
		}

		const raw = readFileSync(path.join(logDir, 'dex.log'), 'utf8')
		expect(raw).not.toContain('user:secret')
		expect(raw).not.toContain('secret')
		expect(raw).not.toContain('token=xyz')

		const entries = readNdjson(path.join(logDir, 'dex.log'))
		expect(entries).toHaveLength(2)
		expect(entries[0]?.url).toBe(`http://127.0.0.1:${serverPort}/v1/auth`)
		expect(entries[1]?.url).toBe('//api.example.com/v1/items')
	})
})
