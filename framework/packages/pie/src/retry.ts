import type { PieRetryOptions } from './types'

export const DEFAULT_RETRY_METHODS = ['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE']

export type NormalizedRetryOptions = Required<PieRetryOptions> & {
	hasCustomRetryOn: boolean
}

export function createAbortError(reason?: unknown): Error {
	if (reason instanceof Error) return reason
	const err = new Error(typeof reason === 'string' && reason ? reason : 'The operation was aborted')
	err.name = 'AbortError'
	return err
}

export function sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
	if (signal?.aborted) {
		return Promise.reject(createAbortError(signal.reason))
	}

	return new Promise<void>((resolve, reject) => {
		const onAbort = () => {
			clearTimeout(timer)
			signal?.removeEventListener('abort', onAbort)
			reject(createAbortError(signal?.reason))
		}

		const timer = setTimeout(() => {
			signal?.removeEventListener('abort', onAbort)
			resolve()
		}, Math.max(0, ms))

		signal?.addEventListener('abort', onAbort, { once: true })
	})
}

function clamp(n: number, min: number, max: number) {
	return Math.max(min, Math.min(max, n))
}

export function computeDelayMs(opts: NormalizedRetryOptions, attempt: number) {
	const maxDelay = Math.max(0, Number.isFinite(opts.maxDelayMs) ? opts.maxDelayMs : 0)
	const minDelay = Math.min(Math.max(0, Number.isFinite(opts.minDelayMs) ? opts.minDelayMs : 0), maxDelay)
	const factor = Math.max(0, Number.isFinite(opts.factor) ? opts.factor : 1)
	const jitterFactor = Math.max(0, Number.isFinite(opts.jitter) ? opts.jitter : 0)
	const base = minDelay * Math.pow(factor, Math.max(0, attempt - 1))
	const capped = clamp(base, minDelay, maxDelay)
	const jitter = capped * jitterFactor * Math.random()
	return Math.min(maxDelay, Math.round(capped + jitter))
}

function defaultRetryOnStatuses() {
	return [408, 425, 429, 500, 502, 503, 504]
}

export function normalizeRetryOptions(input?: PieRetryOptions): NormalizedRetryOptions {
	const statuses = input?.retryOnStatuses ?? defaultRetryOnStatuses()
	const methods = (input?.methods ?? DEFAULT_RETRY_METHODS).map((m) => m.toUpperCase())
	const hasCustomRetryOn = typeof input?.retryOn === 'function'
	const rawRetries = input?.retries ?? 2
	const retries = Math.max(0, Number.isFinite(rawRetries) ? Math.floor(rawRetries) : 0)
	const maxDelayMs = Math.max(0, Number.isFinite(input?.maxDelayMs) ? input!.maxDelayMs! : 1500)
	const rawMinDelayMs = Math.max(0, Number.isFinite(input?.minDelayMs) ? input!.minDelayMs! : 150)
	const minDelayMs = Math.min(rawMinDelayMs, maxDelayMs)
	const factor = Math.max(0, Number.isFinite(input?.factor) ? input!.factor! : 2)
	const jitter = Math.max(0, Number.isFinite(input?.jitter) ? input!.jitter! : 0.2)

	return {
		retries,
		minDelayMs,
		maxDelayMs,
		factor,
		jitter,
		methods,
		retryOnStatuses: statuses,
		retryOnTimeout: Boolean(input?.retryOnTimeout),
		bypassMethodAllowlist: Boolean(input?.bypassMethodAllowlist),
		hasCustomRetryOn,
		retryOn:
			input?.retryOn ??
			(({ response, error }) => {
				if (error) return true
				if (response) return statuses.includes(response.status)
				return false
			}),
	}
}

export function shouldRetryAttempt(
	retry: NormalizedRetryOptions,
	ctx: {
		attempt: number
		method: string
		response: Response | null
		error: unknown | null
		signal?: AbortSignal | null
	}
): boolean {
	if (ctx.attempt > retry.retries) {
		return false
	}
	const err = ctx.error as { name?: unknown } | null | undefined
	if (ctx.signal?.aborted || err?.name === 'AbortError') {
		return false
	}
	if (err?.name === 'TimeoutError' && !retry.retryOnTimeout) {
		return false
	}
	const bypassMethods = retry.bypassMethodAllowlist || retry.methods.includes('*')
	if (!bypassMethods && !retry.methods.includes(ctx.method.toUpperCase())) {
		return false
	}
	return retry.retryOn(ctx)
}
