import path from 'node:path'
import {
	closeSync,
	constants as fsConstants,
	existsSync,
	fsyncSync,
	lstatSync,
	mkdirSync,
	openSync,
	readdirSync,
	renameSync,
	unlinkSync,
	writeSync,
} from 'node:fs'
import { Elysia, StatusMap } from 'elysia'

export type DexLogLevel = 'debug' | 'info' | 'warn' | 'error'

export interface DexLoggerOptions {
	level?: DexLogLevel
	format?: 'pretty' | 'json'
	file?: boolean
	dir?: string
	filename?: string
	maxSizeBytes?: number
	maxFiles?: number
	stdout?: boolean
	bindings?: Record<string, unknown>
}

export interface DexLogger {
	debug(msg: string, meta?: Record<string, unknown>): void
	info(msg: string, meta?: Record<string, unknown>): void
	warn(msg: string, meta?: Record<string, unknown>): void
	error(msg: string, meta?: Record<string, unknown> | Error): void
	child(bindings: Record<string, unknown>): DexLogger
	flush(): Promise<void> | void
	close(): Promise<void> | void
}

export interface DexLoggerPluginOptions {
	logger?: DexLogger
	ignore?: (path: string) => boolean
}

const LEVEL_WEIGHT: Record<DexLogLevel, number> = {
	debug: 10,
	info: 20,
	warn: 30,
	error: 40,
}

const DEFAULT_MAX_SIZE_BYTES = 10 * 1024 * 1024
const DEFAULT_MAX_FILES = 7
const DEFAULT_FILENAME = 'dex.log'
const MAX_SERIALIZE_DEPTH = 32
const VALID_REQUEST_ID_RE = /^[a-zA-Z0-9._-]{1,128}$/

const RESERVED_RECORD_KEYS = new Set(['timestamp', 'level', 'msg'])

function isValidLevel(value: unknown): value is DexLogLevel {
	return value === 'debug' || value === 'info' || value === 'warn' || value === 'error'
}

function isProductionEnv(): boolean {
	return (Bun.env.NODE_ENV ?? process.env.NODE_ENV) === 'production'
}

function resolveEffectiveLevel(explicitLevel?: DexLogLevel): DexLogLevel {
	if (explicitLevel && isValidLevel(explicitLevel)) {
		return explicitLevel
	}
	const rawEnvLevel = Bun.env.DEX_LOG_LEVEL?.trim().toLowerCase()
	if (isValidLevel(rawEnvLevel)) {
		return rawEnvLevel
	}
	return isProductionEnv() ? 'info' : 'debug'
}

function resolveEffectiveFormat(explicitFormat?: 'pretty' | 'json'): 'pretty' | 'json' {
	if (explicitFormat === 'pretty' || explicitFormat === 'json') {
		return explicitFormat
	}
	return isProductionEnv() ? 'json' : 'pretty'
}

function serializeValue(value: unknown, seen: WeakSet<object>, depth: number): unknown {
	if (value === null || value === undefined) {
		return value
	}

	const type = typeof value
	if (type === 'string' || type === 'number' || type === 'boolean') {
		if (type === 'number' && !Number.isFinite(value as number)) {
			return String(value)
		}
		return value
	}
	if (type === 'bigint') {
		return String(value)
	}
	if (type === 'symbol') {
		return String(value)
	}
	if (type === 'function') {
		return undefined
	}

	if (depth >= MAX_SERIALIZE_DEPTH) {
		return '[MaxDepth]'
	}

	const obj = value as object
	if (seen.has(obj)) {
		return '[Circular]'
	}

	seen.add(obj)
	try {
		if (value instanceof Error) {
			const serializedError: Record<string, unknown> = {
				name: value.name,
				message: value.message,
				stack: value.stack,
			}
			const cause = (value as Error & { cause?: unknown }).cause
			if (cause !== undefined) {
				serializedError.cause = serializeValue(cause, seen, depth + 1)
			}
			for (const key of Object.keys(value)) {
				if (key === 'name' || key === 'message' || key === 'stack' || key === 'cause') {
					continue
				}
				try {
					const prop = (value as unknown as Record<string, unknown>)[key]
					const serializedProp = serializeValue(prop, seen, depth + 1)
					if (serializedProp !== undefined) {
						serializedError[key] = serializedProp
					}
				} catch {
					serializedError[key] = '[Unserializable]'
				}
			}
			return serializedError
		}

		if (value instanceof Date) {
			return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString()
		}

		if (value instanceof RegExp) {
			return value.toString()
		}

		if (Array.isArray(value)) {
			return value.map((item) => {
				const serialized = serializeValue(item, seen, depth + 1)
				return serialized === undefined ? null : serialized
			})
		}

		if (value instanceof Map) {
			const entries: Array<[unknown, unknown]> = []
			for (const [k, v] of value.entries()) {
				entries.push([
					serializeValue(k, seen, depth + 1),
					serializeValue(v, seen, depth + 1),
				])
			}
			return entries
		}

		if (value instanceof Set) {
			const items: unknown[] = []
			for (const item of value.values()) {
				items.push(serializeValue(item, seen, depth + 1))
			}
			return items
		}

		if (ArrayBuffer.isView(value)) {
			return `[${value.constructor.name}(${value.byteLength})]`
		}

		const toJson = (value as { toJSON?: unknown }).toJSON
		if (typeof toJson === 'function') {
			try {
				const jsonVal = (toJson as () => unknown).call(value)
				if (jsonVal !== value) {
					return serializeValue(jsonVal, seen, depth + 1)
				}
			} catch {
				return '[Unserializable]'
			}
		}

		const out: Record<string, unknown> = {}
		for (const key of Object.keys(obj)) {
			try {
				const prop = (obj as Record<string, unknown>)[key]
				const serializedProp = serializeValue(prop, seen, depth + 1)
				if (serializedProp !== undefined) {
					out[key] = serializedProp
				}
			} catch {
				out[key] = '[Unserializable]'
			}
		}
		return out
	} finally {
		seen.delete(obj)
	}
}

function safeJsonStringify(value: unknown): string {
	const seen = new WeakSet<object>()
	try {
		const sanitized = serializeValue(value, seen, 0)
		return JSON.stringify(sanitized) ?? 'null'
	} catch {
		return JSON.stringify({ error: '[Unserializable]' })
	}
}

function sanitizeRecordInto(
	target: Record<string, unknown>,
	source: Record<string, unknown> | undefined
): void {
	if (!source) return
	const seen = new WeakSet<object>()
	for (const key of Object.keys(source)) {
		if (RESERVED_RECORD_KEYS.has(key)) continue
		try {
			const val = serializeValue(source[key], seen, 0)
			if (val !== undefined) {
				target[key] = val
			}
		} catch {
			target[key] = '[Unserializable]'
		}
	}
}

function buildEntry(
	level: DexLogLevel,
	msg: string,
	bindings: Record<string, unknown> | undefined,
	meta: Record<string, unknown> | Error | undefined
): { entry: Record<string, unknown>; extra: Record<string, unknown> } {
	const timestamp = new Date().toISOString()
	const extra: Record<string, unknown> = {}

	sanitizeRecordInto(extra, bindings)

	if (meta instanceof Error) {
		const seen = new WeakSet<object>()
		extra.error = serializeValue(meta, seen, 0)
	} else if (meta && typeof meta === 'object') {
		sanitizeRecordInto(extra, meta)
	}

	const entry: Record<string, unknown> = {
		timestamp,
		level,
		msg,
		...extra,
	}

	return { entry, extra }
}

function shouldUseAnsiColor(): boolean {
	if (process.env.NO_COLOR || Bun.env.NO_COLOR) return false
	return Bun.enableANSIColors
}

const LEVEL_COLORS: Record<DexLogLevel, string> = {
	debug: '\x1b[90m',
	info: '\x1b[36m',
	warn: '\x1b[33m',
	error: '\x1b[31m',
}

const ANSI_ESCAPE_RE =
	/[\u001b\u009b](?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])|[\u001b\u009b]/g

function sanitizePrettyMessage(msg: string): string {
	return msg
		.replace(ANSI_ESCAPE_RE, '')
		.replace(/\r/g, '\\r')
		.replace(/\n/g, '\\n')
}

function formatPrettyLine(
	level: DexLogLevel,
	timestamp: string,
	msg: string,
	extra: Record<string, unknown>,
	useColor: boolean
): string {
	const safeMsg = sanitizePrettyMessage(msg)
	const hasExtra = Object.keys(extra).length > 0
	const extraStr = hasExtra ? ` ${safeJsonStringify(extra)}` : ''
	const levelLabel = level.toUpperCase().padEnd(5)

	if (!useColor) {
		return `[${timestamp}] ${levelLabel} ${safeMsg}${extraStr}`
	}

	const dim = '\x1b[2m'
	const reset = '\x1b[0m'
	const color = LEVEL_COLORS[level]
	const coloredExtra = extraStr ? `${dim}${extraStr}${reset}` : ''
	return `${dim}[${timestamp}]${reset} ${color}${levelLabel}${reset} ${safeMsg}${coloredExtra}`
}

function escapeRegex(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

interface RotatedFileInfo {
	filename: string
	fullPath: string
	date: string
	seq: number
}

class RotatingFileSink {
	private readonly dir: string
	private readonly filename: string
	private readonly baseName: string
	private readonly ext: string
	private readonly activePath: string
	private readonly maxSizeBytes: number
	private readonly maxFiles: number
	private readonly rotatedPattern: RegExp

	private fd: number | null = null
	private currentSize = 0
	private currentDate = ''
	private closed = false
	private writeErrorReported = false

	constructor(opts: {
		dir: string
		filename: string
		maxSizeBytes?: number
		maxFiles?: number
	}) {
		const rawFilename = opts.filename
		if (
			!rawFilename ||
			rawFilename.includes('/') ||
			rawFilename.includes('\\') ||
			rawFilename.includes('\0') ||
			rawFilename.includes('..') ||
			rawFilename === '.' ||
			path.basename(rawFilename) !== rawFilename
		) {
			throw new Error(`Invalid log filename: ${String(rawFilename)}`)
		}
		this.dir = path.resolve(opts.dir)
		this.filename = rawFilename
		const parsed = path.parse(rawFilename)
		this.baseName = parsed.name || 'dex'
		this.ext = parsed.ext || '.log'
		this.activePath = path.join(this.dir, this.filename)
		this.maxSizeBytes =
			typeof opts.maxSizeBytes === 'number' &&
			Number.isFinite(opts.maxSizeBytes) &&
			opts.maxSizeBytes > 0
				? Math.floor(opts.maxSizeBytes)
				: DEFAULT_MAX_SIZE_BYTES
		this.maxFiles =
			typeof opts.maxFiles === 'number' &&
			Number.isFinite(opts.maxFiles) &&
			opts.maxFiles >= 0
				? Math.floor(opts.maxFiles)
				: DEFAULT_MAX_FILES
		this.rotatedPattern = new RegExp(
			`^${escapeRegex(this.baseName)}-(\\d{4}-\\d{2}-\\d{2})\\.(\\d+)${escapeRegex(this.ext)}$`
		)
	}

	private reportError(context: string, err: unknown): void {
		if (this.writeErrorReported) return
		this.writeErrorReported = true
		const msg = err instanceof Error ? err.message : String(err)
		try {
			process.stderr.write(`[dex-logger] ${context}: ${msg}\n`)
		} catch {
			// ignore stderr write errors
		}
	}

	private validateActivePathNotSymlink(): boolean {
		try {
			const st = lstatSync(this.activePath)
			if (st.isSymbolicLink() || !st.isFile()) {
				this.reportError(
					'Refusing to open symlinked or non-regular log file',
					this.activePath
				)
				return false
			}
			return true
		} catch (err) {
			const code = (err as { code?: string } | null)?.code
			if (code === 'ENOENT') {
				return true
			}
			this.reportError('Failed to inspect log file', err)
			return false
		}
	}

	private getUtcDateString(date: Date = new Date()): string {
		return date.toISOString().slice(0, 10)
	}

	private listRotatedFiles(): RotatedFileInfo[] {
		let entries: string[]
		try {
			entries = readdirSync(this.dir)
		} catch {
			return []
		}
		const results: RotatedFileInfo[] = []
		for (const name of entries) {
			const match = this.rotatedPattern.exec(name)
			if (!match) continue
			const date = match[1]!
			const seq = Number.parseInt(match[2]!, 10)
			if (!Number.isFinite(seq)) continue
			results.push({
				filename: name,
				fullPath: path.join(this.dir, name),
				date,
				seq,
			})
		}
		results.sort((a, b) => {
			if (a.date !== b.date) return a.date < b.date ? -1 : 1
			return a.seq - b.seq
		})
		return results
	}

	private nextRotatedPath(dateStr: string): string {
		const rotated = this.listRotatedFiles()
		let maxSeq = 0
		for (const item of rotated) {
			if (item.date === dateStr && item.seq > maxSeq) {
				maxSeq = item.seq
			}
		}
		let seq = maxSeq + 1
		let candidate = path.join(this.dir, `${this.baseName}-${dateStr}.${seq}${this.ext}`)
		while (existsSync(candidate)) {
			seq += 1
			candidate = path.join(this.dir, `${this.baseName}-${dateStr}.${seq}${this.ext}`)
		}
		return candidate
	}

	private pruneOldRotatedFiles(): void {
		const rotated = this.listRotatedFiles()
		while (rotated.length > this.maxFiles) {
			const oldest = rotated.shift()
			if (!oldest) break
			try {
				unlinkSync(oldest.fullPath)
			} catch {
				// ignore prune errors
			}
		}
	}

	private rotate(dateForRotated: string): boolean {
		if (this.fd !== null) {
			try {
				fsyncSync(this.fd)
			} catch {
				// ignore fsync error before close
			}
			try {
				closeSync(this.fd)
			} catch {
				// ignore close error
			}
			this.fd = null
		}

		if (!this.validateActivePathNotSymlink()) {
			return false
		}

		try {
			if (existsSync(this.activePath)) {
				const targetPath = this.nextRotatedPath(dateForRotated)
				renameSync(this.activePath, targetPath)
			}
		} catch (err) {
			this.reportError('Failed to rotate log file', err)
			return false
		}

		this.currentSize = 0
		this.pruneOldRotatedFiles()
		return true
	}

	private ensureOpen(todayUtc: string): void {
		if (this.fd === null) {
			try {
				mkdirSync(this.dir, { recursive: true })
			} catch (err) {
				this.reportError('Failed to create log directory', err)
				return
			}

			if (!this.validateActivePathNotSymlink()) {
				return
			}

			try {
				const st = lstatSync(this.activePath)
				this.currentSize = st.size
				this.currentDate = this.getUtcDateString(st.mtime)
			} catch (err) {
				const code = (err as { code?: string } | null)?.code
				if (code === 'ENOENT') {
					this.currentSize = 0
					this.currentDate = todayUtc
				} else {
					this.reportError('Failed to inspect log file', err)
					return
				}
			}
		}

		if (
			this.currentSize > 0 &&
			(this.currentDate !== todayUtc || this.currentSize >= this.maxSizeBytes)
		) {
			if (!this.rotate(this.currentDate || todayUtc)) {
				return
			}
			this.currentDate = todayUtc
		}

		if (this.fd === null) {
			if (!this.validateActivePathNotSymlink()) {
				return
			}
			try {
				const flags =
					fsConstants.O_WRONLY |
					fsConstants.O_APPEND |
					fsConstants.O_CREAT |
					(fsConstants.O_NOFOLLOW ?? 0)
				this.fd = openSync(this.activePath, flags, 0o644)
				this.currentDate = todayUtc
			} catch (err) {
				this.reportError('Failed to open log file', err)
				this.fd = null
			}
		}
	}

	writeLine(line: string): void {
		if (this.closed) return
		const todayUtc = this.getUtcDateString()
		this.ensureOpen(todayUtc)
		if (this.fd === null) return

		const payload = `${line}\n`
		const byteLen = Buffer.byteLength(payload, 'utf8')
		try {
			writeSync(this.fd, payload)
			this.currentSize += byteLen
		} catch (err) {
			this.reportError('Failed to write log entry', err)
		}
	}

	flush(): void {
		if (this.fd !== null) {
			try {
				fsyncSync(this.fd)
			} catch {
				// ignore fsync errors on unsupported filesystems
			}
		}
	}

	close(): void {
		if (this.closed) return
		this.closed = true
		if (this.fd !== null) {
			this.flush()
			try {
				closeSync(this.fd)
			} catch {
				// ignore close errors
			}
			this.fd = null
		}
	}
}

interface LoggerCore {
	explicitLevel?: DexLogLevel
	explicitFormat?: 'pretty' | 'json'
	stdout: boolean
	sink: RotatingFileSink | null
}

type InternalLoggerWriteFn = (
	level: DexLogLevel,
	msg: string,
	meta?: Record<string, unknown> | Error,
	opts?: { fileOnly?: boolean }
) => void

const loggerWriteFns = new WeakMap<DexLogger, InternalLoggerWriteFn>()

function createLoggerWithBindings(
	core: LoggerCore,
	bindings?: Record<string, unknown>,
	isChild = false
): DexLogger {
	function write(
		level: DexLogLevel,
		msg: string,
		meta?: Record<string, unknown> | Error,
		writeOpts?: { fileOnly?: boolean }
	): void {
		const effectiveLevel = resolveEffectiveLevel(core.explicitLevel)
		if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[effectiveLevel]) {
			return
		}

		const { entry, extra } = buildEntry(level, msg, bindings, meta)
		const jsonLine = safeJsonStringify(entry)

		if (core.stdout && !writeOpts?.fileOnly) {
			const format = resolveEffectiveFormat(core.explicitFormat)
			const terminalLine =
				format === 'json'
					? jsonLine
					: formatPrettyLine(
							level,
							String(entry.timestamp),
							msg,
							extra,
							shouldUseAnsiColor()
						)
			const stream = level === 'warn' || level === 'error' ? process.stderr : process.stdout
			stream.write(`${terminalLine}\n`)
		}

		if (core.sink) {
			core.sink.writeLine(jsonLine)
		}
	}

	const instance: DexLogger = {
		debug(msg: string, meta?: Record<string, unknown>) {
			write('debug', msg, meta)
		},
		info(msg: string, meta?: Record<string, unknown>) {
			write('info', msg, meta)
		},
		warn(msg: string, meta?: Record<string, unknown>) {
			write('warn', msg, meta)
		},
		error(msg: string, meta?: Record<string, unknown> | Error) {
			write('error', msg, meta)
		},
		child(childBindings: Record<string, unknown>): DexLogger {
			const merged = { ...(bindings ?? {}), ...childBindings }
			return createLoggerWithBindings(core, merged, true)
		},
		flush(): void {
			core.sink?.flush()
		},
		close(): void {
			if (isChild) return
			core.sink?.close()
		},
	}

	loggerWriteFns.set(instance, write)
	return instance
}

/**
 * Create a structured Dex logger with optional lazy-created rotating NDJSON file output.
 */
export function createLogger(opts?: DexLoggerOptions): DexLogger {
	const fileEnabled = opts?.file !== false && (Boolean(opts?.dir) || opts?.file === true)
	const resolvedDir = opts?.dir ?? (opts?.file === true ? 'logs' : undefined)

	const sink =
		fileEnabled && resolvedDir
			? new RotatingFileSink({
					dir: resolvedDir,
					filename: opts?.filename ?? DEFAULT_FILENAME,
					maxSizeBytes: opts?.maxSizeBytes ?? DEFAULT_MAX_SIZE_BYTES,
					maxFiles: opts?.maxFiles ?? DEFAULT_MAX_FILES,
				})
			: null

	const core: LoggerCore = {
		explicitLevel: opts?.level,
		explicitFormat: opts?.format,
		stdout: opts?.stdout ?? true,
		sink,
	}

	return createLoggerWithBindings(core, opts?.bindings)
}

const defaultStdoutLogger: DexLogger = createLogger({ file: false })
let activeDefaultLogger: DexLogger = defaultStdoutLogger

/**
 * Set or reset the active logger backing the exported `logger` singleton.
 * Passing `null` restores the default stdout/stderr logger.
 */
export function setDefaultLogger(next: DexLogger | null): void {
	activeDefaultLogger = next ?? defaultStdoutLogger
}

function createDelegatingChild(bindings: Record<string, unknown>): DexLogger {
	let cachedTarget: DexLogger | null = null
	let cachedChild: DexLogger | null = null

	const getChild = (): DexLogger => {
		if (cachedTarget !== activeDefaultLogger || !cachedChild) {
			cachedTarget = activeDefaultLogger
			cachedChild = activeDefaultLogger.child(bindings)
		}
		return cachedChild
	}

	const childProxy: DexLogger = {
		debug(msg: string, meta?: Record<string, unknown>) {
			getChild().debug(msg, meta)
		},
		info(msg: string, meta?: Record<string, unknown>) {
			getChild().info(msg, meta)
		},
		warn(msg: string, meta?: Record<string, unknown>) {
			getChild().warn(msg, meta)
		},
		error(msg: string, meta?: Record<string, unknown> | Error) {
			getChild().error(msg, meta)
		},
		child(moreBindings: Record<string, unknown>): DexLogger {
			return createDelegatingChild({ ...bindings, ...moreBindings })
		},
		flush() {
			return getChild().flush()
		},
		close() {
			// Child loggers never close the shared parent/server sink.
		},
	}

	loggerWriteFns.set(childProxy, (level, msg, meta, writeOpts) => {
		const targetChild = getChild()
		const fn = loggerWriteFns.get(targetChild)
		if (fn) {
			fn(level, msg, meta, writeOpts)
		} else {
			targetChild[level](msg, meta as Record<string, unknown>)
		}
	})

	return childProxy
}

/**
 * Default Dex logger singleton (delegates dynamically to the active server logger when configured).
 */
export const logger: DexLogger = {
	debug(msg: string, meta?: Record<string, unknown>) {
		activeDefaultLogger.debug(msg, meta)
	},
	info(msg: string, meta?: Record<string, unknown>) {
		activeDefaultLogger.info(msg, meta)
	},
	warn(msg: string, meta?: Record<string, unknown>) {
		activeDefaultLogger.warn(msg, meta)
	},
	error(msg: string, meta?: Record<string, unknown> | Error) {
		activeDefaultLogger.error(msg, meta)
	},
	child(bindings: Record<string, unknown>): DexLogger {
		return createDelegatingChild({ ...bindings })
	},
	flush() {
		return activeDefaultLogger.flush()
	},
	close() {
		return activeDefaultLogger.close()
	},
}

loggerWriteFns.set(logger, (level, msg, meta, writeOpts) => {
	const fn = loggerWriteFns.get(activeDefaultLogger)
	if (fn) {
		fn(level, msg, meta, writeOpts)
	} else {
		activeDefaultLogger[level](msg, meta as Record<string, unknown>)
	}
})

function resolveStatusCode(rawStatus: unknown, fallback = 200): number {
	if (typeof rawStatus === 'number' && Number.isFinite(rawStatus)) {
		return rawStatus
	}
	if (typeof rawStatus === 'string') {
		const mapped = (StatusMap as Record<string, number>)[rawStatus]
		if (typeof mapped === 'number') {
			return mapped
		}
		const parsed = Number(rawStatus)
		if (Number.isFinite(parsed) && parsed > 0) {
			return parsed
		}
	}
	return fallback
}

function resolveRequestId(rawHeader: string | null): string {
	if (rawHeader && VALID_REQUEST_ID_RE.test(rawHeader)) {
		return rawHeader
	}
	return crypto.randomUUID()
}

function getPathname(request: Request, pathFromCtx?: string): string {
	if (pathFromCtx && pathFromCtx.length > 0) {
		return pathFromCtx
	}
	try {
		return new URL(request.url).pathname
	} catch {
		return '/'
	}
}

function summarizeRequestError(error: unknown, code: unknown): Record<string, unknown> {
	const isProd = isProductionEnv()
	const record =
		error && typeof error === 'object' ? (error as Record<string, unknown>) : undefined
	const rawCode =
		code ?? record?.code ?? (error instanceof Error ? error.name : undefined) ?? 'UNKNOWN'
	const codeStr = String(rawCode)
	const isValidation =
		codeStr === 'VALIDATION' ||
		(record !== undefined && 'validator' in record && 'value' in record)

	if (isValidation) {
		const name =
			error instanceof Error && error.name
				? error.name
				: typeof record?.name === 'string' && record.name
					? record.name
					: 'ValidationError'
		const onField = typeof record?.type === 'string' ? record.type : undefined
		const valueErr =
			record?.valueError && typeof record.valueError === 'object'
				? (record.valueError as Record<string, unknown>)
				: undefined
		const propertyPath = typeof valueErr?.path === 'string' ? valueErr.path : undefined
		const reason = typeof valueErr?.message === 'string' ? valueErr.message : undefined
		const safeMessage = `Validation failed${onField ? ` (${onField})` : ''}${propertyPath ? ` at ${propertyPath}` : ''}${reason ? `: ${reason}` : ''}`

		let safeStack: string | undefined
		if (!isProd && error instanceof Error && typeof error.stack === 'string') {
			const atIdx = error.stack.indexOf('\n    at ')
			if (atIdx !== -1) {
				safeStack = `${name}: ${safeMessage}${error.stack.slice(atIdx)}`
			}
		}

		return {
			name,
			message: safeMessage,
			code: codeStr,
			...(safeStack ? { stack: safeStack } : {}),
		}
	}

	if (error instanceof Error) {
		return {
			name: error.name || 'Error',
			message: error.message || 'Request error',
			code: codeStr,
			...(isProd || !error.stack ? {} : { stack: error.stack }),
		}
	}

	if (record) {
		const name = typeof record.name === 'string' && record.name ? record.name : 'Error'
		const message =
			typeof record.message === 'string' && record.message ? record.message : 'Request error'
		const stack = !isProd && typeof record.stack === 'string' ? record.stack : undefined
		return {
			name,
			message,
			code: codeStr,
			...(stack ? { stack } : {}),
		}
	}

	return {
		name: 'Error',
		message: typeof error === 'string' ? error : String(error ?? 'Request error'),
		code: codeStr,
	}
}

interface RequestLogState {
	requestId: string
	startMs: number
	log: DexLogger
	completedLogged: boolean
}

/**
 * Global Elysia observability plugin that assigns/propagates `x-request-id`,
 * derives `requestId` and `log` (`logger.child({ requestId })`), and logs
 * completed requests and errors.
 */
export function dexLoggerPlugin(opts?: DexLoggerPluginOptions) {
	const baseLogger = opts?.logger ?? logger
	const ignore = opts?.ignore
	const states = new WeakMap<Request, RequestLogState>()

	function getOrInitState(request: Request, set: { headers: Record<string, unknown> }): RequestLogState {
		let state = states.get(request)
		if (!state) {
			const requestId = resolveRequestId(request.headers.get('x-request-id'))
			state = {
				requestId,
				startMs: performance.now(),
				log: baseLogger.child({ requestId }),
				completedLogged: false,
			}
			states.set(request, state)
		}
		set.headers['x-request-id'] = state.requestId
		return state
	}

	function logCompleted(
		request: Request,
		pathname: string,
		status: number,
		set: { headers: Record<string, unknown> }
	): void {
		const state = getOrInitState(request, set)
		if (state.completedLogged) return
		state.completedLogged = true
		if (ignore?.(pathname)) return
		const durationMs = Math.max(0, Number((performance.now() - state.startMs).toFixed(2)))
		state.log.info('request completed', {
			method: request.method,
			path: pathname,
			status,
			durationMs,
			requestId: state.requestId,
		})
	}

	return new Elysia({ name: 'dex-logger' })
		.onRequest(({ request, set }) => {
			getOrInitState(request, set)
		})
		.derive({ as: 'global' }, ({ request, set }) => {
			const state = getOrInitState(request, set)
			return {
				requestId: state.requestId,
				log: state.log,
			}
		})
		.onError({ as: 'global' }, ({ request, path: ctxPath, error, code, set }) => {
			const state = getOrInitState(request, set)
			const pathname = getPathname(request, ctxPath)
			if (ignore?.(pathname)) return
			const errStatus =
				typeof (error as { status?: unknown })?.status === 'number'
					? (error as { status: number }).status
					: undefined
			const status = errStatus ?? resolveStatusCode(set.status, 500)
			state.log.error('request error', {
				method: request.method,
				path: pathname,
				status,
				requestId: state.requestId,
				error: summarizeRequestError(error, code),
			})
		})
		.mapResponse({ as: 'global' }, (ctx) => {
			const responseValue = (ctx as { responseValue?: unknown }).responseValue
			const status =
				responseValue instanceof Response
					? responseValue.status
					: resolveStatusCode(ctx.set.status, 200)
			const pathname = getPathname(ctx.request, ctx.path)
			logCompleted(ctx.request, pathname, status, ctx.set)
		})
		.onAfterResponse({ as: 'global' }, (ctx) => {
			const responseValue = (ctx as { responseValue?: unknown }).responseValue
			const status =
				responseValue instanceof Response
					? responseValue.status
					: resolveStatusCode(ctx.set.status, 200)
			const pathname = getPathname(ctx.request, ctx.path)
			logCompleted(ctx.request, pathname, status, ctx.set)
		})
}

function formatConsoleArgs(args: unknown[]): {
	msg: string
	meta: Record<string, unknown> | undefined
} {
	if (args.length === 0) {
		return { msg: '', meta: { source: 'console' } }
	}

	if (args.length === 1) {
		const first = args[0]
		if (typeof first === 'string') {
			return { msg: first, meta: { source: 'console' } }
		}
		if (first instanceof Error) {
			return {
				msg: first.message || first.name,
				meta: { source: 'console', error: first },
			}
		}
		if (first !== null && typeof first === 'object') {
			return {
				msg: safeJsonStringify(first),
				meta: { source: 'console', data: first },
			}
		}
		return { msg: String(first), meta: { source: 'console' } }
	}

	const parts: string[] = []
	let errArg: Error | undefined
	const extraArgs: unknown[] = []

	for (const arg of args) {
		if (typeof arg === 'string' || typeof arg === 'number' || typeof arg === 'boolean') {
			parts.push(String(arg))
		} else if (arg instanceof Error) {
			parts.push(arg.message || arg.name)
			if (!errArg) errArg = arg
			else extraArgs.push(arg)
		} else if (arg === null || arg === undefined) {
			parts.push(String(arg))
		} else {
			parts.push(safeJsonStringify(arg))
			extraArgs.push(arg)
		}
	}

	const meta: Record<string, unknown> = { source: 'console' }
	if (errArg) meta.error = errArg
	if (extraArgs.length > 0) meta.args = extraArgs

	return { msg: parts.join(' '), meta }
}

/**
 * Intercept `console.log`, `console.info`, `console.warn`, and `console.error`
 * and record calls into `log` with a re-entrancy guard. Returns a `restore()` function.
 */
export function installConsoleCapture(log: DexLogger): () => void {
	const origLog = console.log
	const origInfo = console.info
	const origWarn = console.warn
	const origError = console.error
	const internalWrite = loggerWriteFns.get(log)

	let inCapture = false
	let restored = false

	function wrap(
		targetLevel: 'info' | 'warn' | 'error',
		origFn: (...args: unknown[]) => void
	): (...args: unknown[]) => void {
		return (...args: unknown[]) => {
			if (restored || inCapture) {
				origFn.apply(console, args)
				return
			}
			inCapture = true
			try {
				origFn.apply(console, args)
				const { msg, meta } = formatConsoleArgs(args)
				if (internalWrite) {
					internalWrite(targetLevel, msg, meta, { fileOnly: true })
				} else {
					log[targetLevel](msg, meta)
				}
			} finally {
				inCapture = false
			}
		}
	}

	console.log = wrap('info', origLog)
	console.info = wrap('info', origInfo)
	console.warn = wrap('warn', origWarn)
	console.error = wrap('error', origError)

	return () => {
		if (restored) return
		restored = true
		console.log = origLog
		console.info = origInfo
		console.warn = origWarn
		console.error = origError
	}
}

function sanitizeFetchUrl(input: string | URL | Request): string {
	const raw =
		typeof input === 'string'
			? input
			: input instanceof URL
				? input.href
				: input && typeof input === 'object' && typeof (input as { url?: unknown }).url === 'string'
					? (input as { url: string }).url
					: input == null
						? ''
						: String(input)
	try {
		const parsed = new URL(raw)
		if (parsed.origin && parsed.origin !== 'null') {
			return `${parsed.origin}${parsed.pathname}`
		}
		return `${parsed.protocol}//${parsed.host}${parsed.pathname}`
	} catch {
		const stripped = raw
			.split(/[?#]/, 1)[0]!
			.replace(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/|\/\/)[^/@]+@/, '$1')
		return stripped || '/'
	}
}

function resolveFetchMethod(input: string | URL | Request, init?: RequestInit): string {
	if (init?.method) {
		return init.method.toUpperCase()
	}
	if (input instanceof Request) {
		return input.method.toUpperCase()
	}
	return 'GET'
}

/**
 * Wrap `globalThis.fetch` to log outgoing HTTP method, sanitized URL
 * (`origin + pathname`, stripping query parameters and secrets), status,
 * duration, and errors. Returns a `restore()` function.
 */
export function installFetchLogging(log: DexLogger): () => void {
	const origFetch = globalThis.fetch
	let restored = false

	const wrappedFetch = async (
		input: string | URL | Request,
		init?: RequestInit
	): Promise<Response> => {
		if (restored) {
			return origFetch(input, init)
		}

		const method = resolveFetchMethod(input, init)
		const url = sanitizeFetchUrl(input)
		const start = performance.now()

		try {
			const response = await origFetch(input, init)
			const durationMs = Math.max(0, Number((performance.now() - start).toFixed(2)))
			log.info('fetch completed', {
				method,
				url,
				status: response.status,
				durationMs,
			})
			return response
		} catch (error) {
			const durationMs = Math.max(0, Number((performance.now() - start).toFixed(2)))
			log.error('fetch failed', {
				method,
				url,
				durationMs,
				error,
			})
			throw error
		}
	}

	if (typeof origFetch.preconnect === 'function') {
		;(wrappedFetch as typeof globalThis.fetch).preconnect = origFetch.preconnect.bind(origFetch)
	}

	globalThis.fetch = wrappedFetch as typeof globalThis.fetch

	return () => {
		if (restored) return
		restored = true
		globalThis.fetch = origFetch
	}
}
