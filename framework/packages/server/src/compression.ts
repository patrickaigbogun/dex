import { Elysia, StatusMap } from 'elysia'

export interface DexCompressionOptions {
	threshold?: number
	maxPayloadBytes?: number
}

const DEFAULT_MAX_PAYLOAD_BYTES = 10 * 1024 * 1024
const Q_VALUE_RE = /^(?:0(?:\.\d{1,3})?|1(?:\.0{1,3})?)$/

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

function isCompressibleContentType(contentType: string): boolean {
	const mime = contentType.split(';', 1)[0]!.trim().toLowerCase()
	if (!mime || mime === 'text/event-stream') return false
	if (mime.startsWith('text/')) return true
	if (
		mime === 'application/json' ||
		mime === 'application/javascript' ||
		mime === 'application/xml' ||
		mime === 'image/svg+xml'
	) {
		return true
	}
	return mime.endsWith('+json') || mime.endsWith('+xml')
}

function getHeaderCaseInsensitive(
	headersObj: Record<string, unknown>,
	targetLower: string
): string | undefined {
	for (const [k, v] of Object.entries(headersObj)) {
		if (k.toLowerCase() === targetLower && v !== undefined && v !== null) {
			const str = String(v)
			if (str.length > 0) return str
		}
	}
	return undefined
}

function isPlainJsonObject(value: unknown): value is Record<string, unknown> | unknown[] {
	if (value === null || typeof value !== 'object') return false
	if (
		value instanceof Response ||
		value instanceof Blob ||
		value instanceof ReadableStream ||
		value instanceof ArrayBuffer ||
		ArrayBuffer.isView(value)
	) {
		return false
	}
	if (Array.isArray(value)) return true
	const proto = Object.getPrototypeOf(value)
	return proto === Object.prototype || proto === null
}

function hasNoTransformCacheControl(cacheControl: string | null | undefined): boolean {
	if (!cacheControl) return false
	return cacheControl
		.split(',')
		.some((directive) => directive.trim().toLowerCase() === 'no-transform')
}

function getAcceptedEncodings(acceptEncoding: string): Array<'zstd' | 'gzip'> {
	if (!acceptEncoding) return []
	const explicit = new Map<'zstd' | 'gzip', number>()
	let wildcardQ: number | null = null

	for (const part of acceptEncoding.split(',')) {
		const trimmedPart = part.trim()
		if (!trimmedPart) continue
		const segments = trimmedPart.toLowerCase().split(';')
		const coding = segments[0]?.trim()
		if (!coding) continue

		let q = 1
		let valid = true
		let sawQ = false
		for (let i = 1; i < segments.length; i++) {
			const param = segments[i]!.trim()
			if (!param) continue
			const eqIdx = param.indexOf('=')
			if (eqIdx === -1) {
				valid = false
				break
			}
			const paramName = param.slice(0, eqIdx).trim()
			const paramVal = param.slice(eqIdx + 1).trim()
			if (paramName !== 'q' || sawQ || !Q_VALUE_RE.test(paramVal)) {
				valid = false
				break
			}
			sawQ = true
			q = Number(paramVal)
		}
		if (!valid || !Number.isFinite(q)) continue

		if (coding === 'zstd' || coding === 'gzip') {
			const prev = explicit.get(coding)
			// If explicitly forbidden (q=0), keep 0; otherwise take highest explicit q
			if (prev === undefined) {
				explicit.set(coding, q)
			} else if (q === 0 || prev === 0) {
				explicit.set(coding, 0)
			} else if (q > prev) {
				explicit.set(coding, q)
			}
		} else if (coding === '*') {
			if (wildcardQ === null || q === 0 || (wildcardQ > 0 && q > wildcardQ)) {
				wildcardQ = q
			}
		}
	}

	const candidates: Array<{ encoding: 'zstd' | 'gzip'; q: number }> = []
	for (const encoding of ['zstd', 'gzip'] as const) {
		const q = explicit.has(encoding) ? explicit.get(encoding)! : (wildcardQ ?? 0)
		if (q > 0) {
			candidates.push({ encoding, q })
		}
	}

	candidates.sort((a, b) => {
		if (b.q !== a.q) return b.q - a.q
		return a.encoding === 'zstd' ? -1 : 1
	})

	return candidates.map((c) => c.encoding)
}

function selectSyncEncoding(candidates: Array<'zstd' | 'gzip'>): 'zstd' | 'gzip' | null {
	for (const encoding of candidates) {
		if (encoding === 'zstd' && typeof Bun.zstdCompressSync === 'function') {
			return 'zstd'
		}
		if (encoding === 'gzip') {
			return 'gzip'
		}
	}
	return null
}

function tryCreateCompressionStream(encoding: 'zstd' | 'gzip'): CompressionStream | null {
	if (typeof CompressionStream !== 'function') return null
	try {
		return new CompressionStream(encoding as CompressionFormat)
	} catch {
		return null
	}
}

function compressBytes(rawBytes: Uint8Array<ArrayBuffer>, encoding: 'zstd' | 'gzip'): Uint8Array<ArrayBuffer> {
	const compressed = encoding === 'zstd' ? Bun.zstdCompressSync(rawBytes) : Bun.gzipSync(rawBytes)
	return new Uint8Array(compressed)
}

function appendVaryToken(headers: Headers, value: string): void {
	const existing = headers.get('vary')
	if (!existing) {
		headers.set('vary', value)
		return
	}
	const existingTokens = existing.split(',').map((v) => v.trim().toLowerCase())
	const additions = value
		.split(',')
		.map((v) => v.trim())
		.filter((v) => v && !existingTokens.includes(v.toLowerCase()))
	if (additions.length > 0) {
		headers.set('vary', `${existing}, ${additions.join(', ')}`)
	}
}

function buildResponseHeaders(
	setHeaders: Record<string, unknown>,
	defaultContentType: string,
	encoding: 'zstd' | 'gzip',
	baseHeaders?: Headers
): Headers {
	const headers = baseHeaders ? new Headers(baseHeaders) : new Headers()
	headers.delete('content-length')

	for (const [key, value] of Object.entries(setHeaders)) {
		if (value === undefined || value === null) continue
		const lower = key.toLowerCase()
		if (lower === 'content-length' || lower === 'set-cookie') continue
		if (lower === 'vary') {
			const val = Array.isArray(value) ? value.join(', ') : String(value)
			appendVaryToken(headers, val)
			continue
		}
		if (Array.isArray(value)) {
			for (const item of value) {
				if (item !== undefined && item !== null) {
					headers.append(key, String(item))
				}
			}
		} else if (!headers.has(key)) {
			headers.set(key, String(value))
		}
	}

	if (!headers.has('content-type') && defaultContentType) {
		headers.set('content-type', defaultContentType)
	}
	headers.set('content-encoding', encoding)
	appendVaryToken(headers, 'Accept-Encoding')

	return headers
}

const textEncoder = new TextEncoder()

/**
 * Elysia response compression plugin supporting `zstd` and `gzip`
 * (streaming `Response` bodies via `CompressionStream` and buffered payloads via `Bun.zstdCompressSync`/`Bun.gzipSync`).
 */
export function dexCompression(opts?: DexCompressionOptions) {
	const threshold = opts?.threshold ?? 1024
	const rawMaxPayloadBytes = opts?.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES
	const maxPayloadBytes =
		typeof rawMaxPayloadBytes === 'number' &&
		Number.isFinite(rawMaxPayloadBytes) &&
		rawMaxPayloadBytes > 0
			? Math.floor(rawMaxPayloadBytes)
			: DEFAULT_MAX_PAYLOAD_BYTES

	return new Elysia({ name: 'dex-compression' }).onAfterHandle(
		{ as: 'global' },
		async ({ request, response, responseValue, set }) => {
			if (request.method === 'HEAD') return

			const payload = responseValue !== undefined ? responseValue : response
			if (payload === undefined || payload === null) return

			const candidates = getAcceptedEncodings(request.headers.get('accept-encoding') ?? '')
			if (candidates.length === 0) return

			const setHeaders = (set.headers ?? {}) as Record<string, unknown>
			if (getHeaderCaseInsensitive(setHeaders, 'content-encoding')) {
				return
			}
			if (hasNoTransformCacheControl(getHeaderCaseInsensitive(setHeaders, 'cache-control'))) {
				return
			}

			if (payload instanceof Response) {
				const status = payload.status
				if (status < 200 || status === 204 || status === 206 || status === 304) return
				if (payload.headers.get('content-encoding')) return
				if (hasNoTransformCacheControl(payload.headers.get('cache-control'))) return

				const contentType =
					payload.headers.get('content-type') ??
					getHeaderCaseInsensitive(setHeaders, 'content-type') ??
					''
				if (!isCompressibleContentType(contentType)) return

				const contentLengthHeader = payload.headers.get('content-length')
				if (contentLengthHeader !== null) {
					const parsedLength = Number(contentLengthHeader)
					if (Number.isFinite(parsedLength) && parsedLength < threshold) return
				}

				if (!payload.body) return

				let streamEncoding: 'zstd' | 'gzip' | null = null
				let compressionStream: CompressionStream | null = null
				for (const candidate of candidates) {
					const cs = tryCreateCompressionStream(candidate)
					if (cs) {
						streamEncoding = candidate
						compressionStream = cs
						break
					}
				}
				if (!streamEncoding || !compressionStream) return

				const compressedBody = payload.body.pipeThrough(
					compressionStream as unknown as TransformStream<Uint8Array, Uint8Array>
				)
				const headers = buildResponseHeaders(
					setHeaders,
					contentType,
					streamEncoding,
					payload.headers
				)
				return new Response(compressedBody, {
					status: payload.status,
					statusText: payload.statusText,
					headers,
				})
			}

			const status = resolveStatusCode(set.status, 200)
			if (status < 200 || status === 204 || status === 206 || status === 304) return

			const encoding = selectSyncEncoding(candidates)
			if (!encoding) return

			const setContentType = getHeaderCaseInsensitive(setHeaders, 'content-type')
			let rawBytes: Uint8Array<ArrayBuffer> | null = null
			let defaultContentType = 'text/plain; charset=utf-8'

			if (typeof payload === 'string') {
				defaultContentType = setContentType ?? 'text/plain; charset=utf-8'
				if (!isCompressibleContentType(defaultContentType)) return
				const byteLength = Buffer.byteLength(payload, 'utf8')
				if (byteLength < threshold || byteLength > maxPayloadBytes) return
				rawBytes = textEncoder.encode(payload)
			} else if (isPlainJsonObject(payload)) {
				defaultContentType = setContentType ?? 'application/json; charset=utf-8'
				if (!isCompressibleContentType(defaultContentType)) return
				const serialized = JSON.stringify(payload)
				if (serialized === undefined) return
				const byteLength = Buffer.byteLength(serialized, 'utf8')
				if (byteLength < threshold || byteLength > maxPayloadBytes) return
				rawBytes = textEncoder.encode(serialized)
			} else {
				return
			}

			const compressed = compressBytes(rawBytes, encoding)
			const headers = buildResponseHeaders(setHeaders, defaultContentType, encoding)
			return new Response(compressed, { status, headers })
		}
	)
}
