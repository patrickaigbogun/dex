import { Elysia } from 'elysia'

export interface DexCompressionOptions {
	threshold?: number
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

function buildResponseHeaders(
	setHeaders: Record<string, unknown>,
	defaultContentType: string,
	encoding: 'zstd' | 'gzip'
): Headers {
	const headers = new Headers()
	for (const [key, value] of Object.entries(setHeaders)) {
		if (value === undefined || value === null) continue
		if (key.toLowerCase() === 'content-length') continue
		if (Array.isArray(value)) {
			for (const item of value) {
				if (item !== undefined && item !== null) {
					headers.append(key, String(item))
				}
			}
		} else {
			headers.set(key, String(value))
		}
	}

	if (!headers.has('content-type')) {
		headers.set('content-type', defaultContentType)
	}
	headers.set('content-encoding', encoding)

	const existingVary = headers.get('vary')
	if (!existingVary) {
		headers.set('vary', 'Accept-Encoding')
	} else if (!existingVary.toLowerCase().split(',').some((v) => v.trim() === 'accept-encoding')) {
		headers.set('vary', `${existingVary}, Accept-Encoding`)
	}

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
		({ request, response, responseValue, set }) => {
			if (request.method === 'HEAD') return

			const payload = responseValue !== undefined ? responseValue : response
			if (payload === undefined || payload === null) return
			if (payload instanceof Response) return

			const status = typeof set.status === 'number' ? set.status : 200
			if (status === 204 || status === 304 || status < 200) return

			const setHeaders = (set.headers ?? {}) as Record<string, unknown>
			for (const [k, v] of Object.entries(setHeaders)) {
				if (k.toLowerCase() === 'content-encoding' && v) {
					return
				}
			}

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

			const acceptEncoding = request.headers.get('accept-encoding') ?? ''
			if (acceptsEncoding(acceptEncoding, 'zstd') && typeof Bun.zstdCompressSync === 'function') {
				const compressed = Bun.zstdCompressSync(rawBytes)
				const headers = buildResponseHeaders(setHeaders, defaultContentType, 'zstd')
				return new Response(new Uint8Array(compressed), { status, headers })
			}

			if (acceptsEncoding(acceptEncoding, 'gzip')) {
				const compressed = Bun.gzipSync(rawBytes)
				const headers = buildResponseHeaders(setHeaders, defaultContentType, 'gzip')
				return new Response(new Uint8Array(compressed), { status, headers })
			}
		}
	)
}
