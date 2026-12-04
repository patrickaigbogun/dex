import { Elysia, StatusMap } from 'elysia'

export interface DexCompressionOptions {
	threshold?: number
}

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

function acceptsEncoding(acceptEncoding: string, target: string): boolean {
	if (!acceptEncoding) return false
	const lowerTarget = target.toLowerCase()
	for (const part of acceptEncoding.split(',')) {
		const segments = part.trim().toLowerCase().split(';')
		const name = segments[0]?.trim()
		if (name !== lowerTarget) continue
		let q = 1
		for (let i = 1; i < segments.length; i++) {
			const param = segments[i]!.trim()
			if (param.startsWith('q=')) {
				const parsed = Number(param.slice(2))
				if (Number.isFinite(parsed)) {
					q = parsed
				}
			}
		}
		if (q > 0) return true
	}
	return false
}

function selectEncoding(acceptEncoding: string): 'zstd' | 'gzip' | null {
	if (acceptsEncoding(acceptEncoding, 'zstd') && typeof Bun.zstdCompressSync === 'function') {
		return 'zstd'
	}
	if (acceptsEncoding(acceptEncoding, 'gzip')) {
		return 'gzip'
	}
	return null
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
 * Elysia response compression plugin supporting `zstd` (via `Bun.zstdCompressSync`)
 * and `gzip` (via `Bun.gzipSync`).
 */
export function dexCompression(opts?: DexCompressionOptions) {
	const threshold = opts?.threshold ?? 1024

	return new Elysia({ name: 'dex-compression' }).onAfterHandle(
		{ as: 'global' },
		async ({ request, response, responseValue, set }) => {
			if (request.method === 'HEAD') return

			const payload = responseValue !== undefined ? responseValue : response
			if (payload === undefined || payload === null) return

			const encoding = selectEncoding(request.headers.get('accept-encoding') ?? '')
			if (!encoding) return

			const setHeaders = (set.headers ?? {}) as Record<string, unknown>
			if (getHeaderCaseInsensitive(setHeaders, 'content-encoding')) {
				return
			}

			if (payload instanceof Response) {
				const status = payload.status
				if (status === 204 || status === 304 || status < 200) return
				if (payload.headers.get('content-encoding')) return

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

				const rawBytes = new Uint8Array(await payload.arrayBuffer())
				if (rawBytes.byteLength < threshold) {
					return new Response(rawBytes, {
						status: payload.status,
						statusText: payload.statusText,
						headers: payload.headers,
					})
				}

				const compressed = compressBytes(rawBytes, encoding)
				const headers = buildResponseHeaders(setHeaders, contentType, encoding, payload.headers)
				return new Response(compressed, {
					status: payload.status,
					statusText: payload.statusText,
					headers,
				})
			}

			const status = resolveStatusCode(set.status, 200)
			if (status === 204 || status === 304 || status < 200) return

			let rawBytes: Uint8Array<ArrayBuffer> | null = null
			let defaultContentType = 'text/plain; charset=utf-8'

			if (typeof payload === 'string') {
				rawBytes = textEncoder.encode(payload)
			} else if (isPlainJsonObject(payload)) {
				const serialized = JSON.stringify(payload)
				if (serialized === undefined) return
				rawBytes = textEncoder.encode(serialized)
				defaultContentType = 'application/json; charset=utf-8'
			} else {
				return
			}

			if (rawBytes.byteLength < threshold) return

			const compressed = compressBytes(rawBytes, encoding)
			const headers = buildResponseHeaders(setHeaders, defaultContentType, encoding)
			return new Response(compressed, { status, headers })
		}
	)
}
