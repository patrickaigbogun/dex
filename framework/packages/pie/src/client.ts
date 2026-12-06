import type {
	PieClient,
	PieOptions,
	PieRequestOptions,
	PieResponse,
} from './types'
import { computeDelayMs, createAbortError, normalizeRetryOptions, shouldRetryAttempt, sleep } from './retry'

const HTTP_VERBS = new Set(['get', 'post', 'put', 'delete', 'patch', 'head', 'options'])

async function resolveHeaders(
	globalHeaders: PieOptions['headers'],
	callHeaders?: Record<string, string>
): Promise<Headers> {
	const headers = new Headers()

	if (globalHeaders) {
		const resolved = typeof globalHeaders === 'function' ? await globalHeaders() : globalHeaders
		if (resolved && typeof resolved === 'object') {
			for (const [k, v] of Object.entries(resolved)) {
				if (v !== undefined && v !== null) headers.set(k, String(v))
			}
		}
	}

	if (callHeaders && typeof callHeaders === 'object') {
		for (const [k, v] of Object.entries(callHeaders)) {
			if (v !== undefined && v !== null) headers.set(k, String(v))
		}
	}

	return headers
}

function getDefaultBaseUrl(): string {
	if (typeof process !== 'undefined' && process.env) {
		return (
			process.env.PUBLIC_API_URL ||
			process.env.NEXT_PUBLIC_API_URL ||
			process.env.VITE_API_URL ||
			''
		)
	}
	return ''
}

function formatQueryString(query?: Record<string, any>): string {
	if (!query) return ''
	const searchParams = new URLSearchParams()

	for (const [key, val] of Object.entries(query)) {
		if (val === undefined || val === null) continue
		if (Array.isArray(val)) {
			for (const item of val) {
				if (item !== undefined && item !== null) searchParams.append(key, String(item))
			}
		} else {
			searchParams.append(key, String(val))
		}
	}

	const qs = searchParams.toString()
	return qs ? `?${qs}` : ''
}

function validateBaseUrl(rawBase: string, isExplicitOverride: boolean): string {
	if (rawBase === '') {
		if (isExplicitOverride) {
			throw new Error('[dex-pie] Invalid baseUrl override: cannot be empty')
		}
		return ''
	}

	if (/[\x00-\x1f\x7f]/.test(rawBase)) {
		throw new Error('[dex-pie] Invalid baseUrl: control characters are not allowed')
	}

	const trimmed = rawBase.trim()
	if (!trimmed) {
		throw new Error('[dex-pie] Invalid baseUrl: cannot be empty or whitespace')
	}

	if (trimmed.includes('\\')) {
		throw new Error('[dex-pie] Invalid baseUrl: backslashes are not allowed')
	}

	if (/^\/{2,}/.test(trimmed)) {
		throw new Error('[dex-pie] Invalid baseUrl: protocol-relative URLs are not allowed')
	}

	if (trimmed.startsWith('/')) {
		return trimmed.replace(/\/+$/, '')
	}

	let parsed: URL
	try {
		parsed = new URL(trimmed)
	} catch {
		throw new Error(`[dex-pie] Invalid baseUrl: ${rawBase}`)
	}

	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
		throw new Error(`[dex-pie] Unsupported baseUrl protocol: ${parsed.protocol}`)
	}

	return trimmed.replace(/\/+$/, '')
}

function getOverrideCrossOriginState(
	effectiveClientBase: string,
	validatedOverride: string
): { isCrossOrigin: boolean; overrideOrigin: string | null } {
	const browserOrigin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : null
	const isRelativeOverride = validatedOverride === '' || validatedOverride.startsWith('/')

	if (!isRelativeOverride) {
		const overrideOrigin = new URL(validatedOverride).origin
		if (effectiveClientBase && !effectiveClientBase.startsWith('/')) {
			return {
				isCrossOrigin: overrideOrigin !== new URL(effectiveClientBase).origin,
				overrideOrigin,
			}
		}
		if (browserOrigin) {
			return {
				isCrossOrigin: overrideOrigin !== browserOrigin,
				overrideOrigin,
			}
		}
		return { isCrossOrigin: true, overrideOrigin }
	}

	if (effectiveClientBase && !effectiveClientBase.startsWith('/')) {
		const clientOrigin = new URL(effectiveClientBase).origin
		if (browserOrigin) {
			return {
				isCrossOrigin: new URL(validatedOverride || '/', browserOrigin).origin !== clientOrigin,
				overrideOrigin: browserOrigin,
			}
		}
		return { isCrossOrigin: true, overrideOrigin: null }
	}

	return { isCrossOrigin: false, overrideOrigin: browserOrigin }
}

function isAllowedCrossOrigin(clientOptions: PieOptions, overrideOrigin: string | null): boolean {
	if (clientOptions.allowCrossOriginBaseUrl === true) {
		return true
	}
	if (!overrideOrigin || !Array.isArray(clientOptions.allowedOrigins)) {
		return false
	}
	for (const entry of clientOptions.allowedOrigins) {
		if (typeof entry !== 'string') continue
		try {
			const parsed = new URL(entry.trim())
			if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.origin === overrideOrigin) {
				return true
			}
		} catch {
			continue
		}
	}
	return false
}

async function executeRequest<TData, TError>(
	method: string,
	segments: string[],
	options: PieRequestOptions | undefined,
	clientOptions: PieOptions,
	segmentError?: string | null
): Promise<PieResponse<TData, TError>> {
	if (segmentError) {
		throw new Error(segmentError)
	}

	const rawClientBase = clientOptions.baseUrl ?? getDefaultBaseUrl()
	const effectiveClientBase = validateBaseUrl(rawClientBase, false)

	let base = effectiveClientBase
	let skipGlobalHeaders = false

	if (options?.baseUrl !== undefined) {
		const validatedOverride = validateBaseUrl(options.baseUrl, true)
		const { isCrossOrigin, overrideOrigin } = getOverrideCrossOriginState(effectiveClientBase, validatedOverride)
		if (isCrossOrigin) {
			if (!isAllowedCrossOrigin(clientOptions, overrideOrigin)) {
				throw new Error(`[dex-pie] Cross-origin baseUrl override is not allowed: ${options.baseUrl}`)
			}
			skipGlobalHeaders = true
		}
		base = validatedOverride
	}

	const prefix = (clientOptions.prefix ?? '').replace(/^\/+|\/+$/g, '')

	const normalizedSegments: string[] = []
	for (const s of segments) {
		if (s === undefined || s === null) {
			throw new Error('[dex-pie] Invalid path segment: dynamic path segment cannot be empty')
		}
		const trimmed = String(s).trim()
		if (!trimmed) {
			throw new Error('[dex-pie] Invalid path segment: dynamic path segment cannot be empty')
		}
		if (trimmed === '.' || trimmed === '..' || trimmed.includes('/') || trimmed.includes('\\')) {
			throw new Error(`[dex-pie] Invalid path segment: ${s}`)
		}
		normalizedSegments.push(encodeURIComponent(trimmed))
	}
	const allParts = [prefix, ...normalizedSegments].filter(Boolean)
	const path = '/' + allParts.join('/')
	const qs = formatQueryString(options?.query)
	const fullUrl = `${base}${path}${qs}`

	let body: BodyInit | undefined = undefined
	let needsJsonContentType = false
	let isUnbufferedStream = false
	if (options?.body !== undefined) {
		const rawBody = options.body
		if (typeof ReadableStream !== 'undefined' && rawBody instanceof ReadableStream) {
			body = rawBody as BodyInit
			isUnbufferedStream = true
		} else if (
			typeof rawBody === 'string' ||
			rawBody instanceof FormData ||
			rawBody instanceof Blob ||
			rawBody instanceof URLSearchParams ||
			rawBody instanceof ArrayBuffer ||
			ArrayBuffer.isView(rawBody)
		) {
			body = rawBody as BodyInit
		} else {
			body = JSON.stringify(rawBody)
			needsJsonContentType = true
		}
	}

	const fetchFn = clientOptions.fetch ?? globalThis.fetch
	const retry = normalizeRetryOptions(clientOptions.retry)
	const effectiveRetries = isUnbufferedStream ? 0 : retry.retries
	const effectiveRetry = effectiveRetries === retry.retries ? retry : { ...retry, retries: effectiveRetries }
	const upperMethod = method.toUpperCase()

	let lastResponse: Response | null = null
	let lastError: unknown | null = null

	for (let attempt = 1; attempt <= effectiveRetries + 1; attempt++) {
		lastError = null
		lastResponse = null

		const headers = await resolveHeaders(skipGlobalHeaders ? undefined : clientOptions.headers, options?.headers)
		if (needsJsonContentType && !headers.has('content-type')) {
			headers.set('content-type', 'application/json')
		}

		const timeoutSignal =
			options?.timeoutMs && options.timeoutMs > 0
				? AbortSignal.timeout(options.timeoutMs)
				: undefined
		const signal =
			options?.signal && timeoutSignal
				? AbortSignal.any([options.signal, timeoutSignal])
				: (options?.signal ?? timeoutSignal)

		const init: RequestInit = {
			method: upperMethod,
			headers,
			body,
			signal,
		}

		if (clientOptions.onRequest) {
			await clientOptions.onRequest({ url: fullUrl, init })
		}

		try {
			const res = await fetchFn(fullUrl, init)
			lastResponse = res

			if (clientOptions.onResponse) {
				await clientOptions.onResponse({ response: res, url: fullUrl })
			}

			if (attempt > effectiveRetries) {
				break
			}
			const shouldRetry = shouldRetryAttempt(effectiveRetry, {
				attempt,
				method: upperMethod,
				response: res,
				error: null,
				signal: options?.signal,
			})
			if (!shouldRetry) {
				break
			}
		} catch (err) {
			lastError = err
			if (clientOptions.onError) {
				await clientOptions.onError({ error: err, url: fullUrl })
			}

			if (attempt > effectiveRetries) {
				break
			}
			const shouldRetry = shouldRetryAttempt(effectiveRetry, {
				attempt,
				method: upperMethod,
				response: null,
				error: err,
				signal: options?.signal,
			})
			if (!shouldRetry) {
				break
			}
		}

		if (attempt <= effectiveRetries) {
			try {
				await sleep(computeDelayMs(effectiveRetry, attempt), options?.signal)
			} catch (abortErr) {
				lastError = abortErr
				lastResponse = null
				break
			}
			if (options?.signal?.aborted) {
				lastError = createAbortError(options.signal.reason)
				lastResponse = null
				break
			}
		}
	}

	if (lastError && !lastResponse) {
		return {
			data: null,
			error: lastError as TError,
			status: 0,
			ok: false,
			headers: new Headers(),
			response: null as any,
		}
	}

	const res = lastResponse!
	const contentType = (res.headers.get('content-type') ?? '').toLowerCase()
	let parsedBody: any = null

	if (res.status !== 204 && res.status !== 205 && upperMethod !== 'HEAD') {
		try {
			if (contentType.includes('application/json') || contentType.includes('+json')) {
				if (typeof res.text === 'function') {
					const rawText = await res.text()
					if (rawText.length > 0) {
						try {
							parsedBody = JSON.parse(rawText)
						} catch {
							parsedBody = res.ok ? null : rawText
						}
					}
				} else if (typeof res.json === 'function') {
					parsedBody = await res.json()
				}
			} else if (contentType.includes('text/')) {
				parsedBody = await res.text()
			} else {
				parsedBody = await res.blob()
			}
		} catch {
			parsedBody = null
		}
	}

	if (res.ok) {
		return {
			data: parsedBody as TData,
			error: null,
			status: res.status,
			ok: true,
			headers: res.headers,
			response: res,
		}
	}

	return {
		data: null,
		error: parsedBody as TError,
		status: res.status,
		ok: false,
		headers: res.headers,
		response: res,
	}
}

/**
 * Creates a recursive proxy that builds the typed route tree.
 */
function createRouteProxy(segments: string[], clientOptions: PieOptions, segmentError: string | null = null): any {
	const proxyTarget = (...args: any[]) => {
		// Calling segment as function: e.g. api.guilds('123') or api.guilds({ id: '123' })
		const newSegments = [...segments]
		let nextError = segmentError

		if (!nextError && args.length === 0) {
			nextError = '[dex-pie] Invalid path segment: dynamic path segment cannot be empty'
		}

		for (const arg of args) {
			if (nextError) break

			if (arg === undefined || arg === null) {
				nextError = '[dex-pie] Invalid path segment: dynamic path segment cannot be empty'
			} else if (typeof arg === 'object') {
				if (Array.isArray(arg)) {
					nextError = '[dex-pie] Invalid path segment: expected a scalar value or single-key object'
				} else {
					const vals = Object.values(arg)
					if (vals.length !== 1) {
						nextError = '[dex-pie] Invalid path segment: expected a single-key object'
					} else {
						const val = vals[0]
						if (val === undefined || val === null || typeof val === 'object' || typeof val === 'symbol') {
							nextError = '[dex-pie] Invalid path segment: dynamic path segment cannot be empty'
						} else {
							const str = String(val)
							if (!str.trim()) {
								nextError = '[dex-pie] Invalid path segment: dynamic path segment cannot be empty'
							} else {
								newSegments.push(str)
							}
						}
					}
				}
			} else if (typeof arg === 'symbol') {
				nextError = '[dex-pie] Invalid path segment: symbol cannot be used as a path segment'
			} else {
				const str = String(arg)
				if (!str.trim()) {
					nextError = '[dex-pie] Invalid path segment: dynamic path segment cannot be empty'
				} else {
					newSegments.push(str)
				}
			}
		}

		return createRouteProxy(newSegments, clientOptions, nextError)
	}

	return new Proxy(proxyTarget, {
		get(_target, prop: string | symbol) {
			if (typeof prop === 'symbol' || prop === 'then' || prop === 'catch' || prop === 'finally') {
				return undefined
			}

			const propStr = String(prop)

			// If prop is an HTTP verb, return a callable Proxy that also supports collided child segments
			if (HTTP_VERBS.has(propStr.toLowerCase())) {
				const verb = propStr.toLowerCase()
				const verbHandler = (requestOptions?: PieRequestOptions) => {
					return executeRequest(verb, segments, requestOptions, clientOptions, segmentError)
				}
				return new Proxy(verbHandler, {
					get(_verbTarget, childProp: string | symbol) {
						if (
							typeof childProp === 'symbol' ||
							childProp === 'then' ||
							childProp === 'catch' ||
							childProp === 'finally'
						) {
							return undefined
						}
						return (createRouteProxy([...segments, propStr], clientOptions, segmentError) as Record<string, unknown>)[
							String(childProp)
						]
					},
				})
			}

			// Otherwise, append property name as a static segment in the path tree
			return createRouteProxy([...segments, propStr], clientOptions, segmentError)
		},
	})
}

/**
 * Create a typed, framework-agnostic Pie API client.
 *
 * @example
 * ```ts
 * import { createPie } from '@dex/pie'
 * import type { ConcordApi } from './core/api/generated'
 *
 * export const api = createPie<ConcordApi>({
 *   baseUrl: 'http://localhost:4000',
 *   headers: () => ({ Authorization: `Bearer ${getToken()}` }),
 *   retry: { retries: 3 }
 * })
 *
 * const { data, error } = await api.v1.guilds('123').channels('456').messages.get({
 *   query: { limit: 50 }
 * })
 * ```
 */
export function createPie<Schema = any>(
	baseUrlOrOpts?: string | PieOptions,
	maybeOpts?: PieOptions
): PieClient<Schema> {
	const opts: PieOptions =
		typeof baseUrlOrOpts === 'string'
			? { ...(maybeOpts ?? {}), baseUrl: baseUrlOrOpts }
			: (baseUrlOrOpts ?? {})

	return createRouteProxy([], opts) as PieClient<Schema>
}
