export async function isPortAvailable(port: number): Promise<boolean> {
	try {
		const probe = Bun.serve({
			port,
			reusePort: false,
			fetch: () => new Response('ok'),
		})
		probe.stop(true)
		return true
	} catch {
		return false
	}
}

export async function findAvailablePort(startPort: number, maxAttempts = 100): Promise<number> {
	let port = startPort
	for (let i = 0; i < maxAttempts; i++) {
		if (port > 65535) break
		if (await isPortAvailable(port)) return port
		port++
		if (i < maxAttempts - 1) await new Promise((r) => setTimeout(r, 10))
	}
	throw new Error(`Could not find an available port starting from ${startPort}`)
}

function isAddrInUseError(err: unknown): boolean {
	if (!err || typeof err !== 'object') return false
	const e = err as { code?: unknown; errno?: unknown; message?: unknown }
	if (e.code === 'EADDRINUSE' || e.errno === 'EADDRINUSE') return true
	if (typeof e.message === 'string' && /address already in use|EADDRINUSE|port .* in use/i.test(e.message)) {
		return true
	}
	return false
}

/**
 * Bind `app.listen()` directly starting at `basePort`, incrementing on `EADDRINUSE`
 * without a separate probe socket (eliminating TOCTOU races and sleep delays).
 */
export function listenOnAvailablePort<
	T extends {
		listen: (options: { port: number; reusePort?: boolean }) => unknown
		server?: { port?: number } | null
	},
>(app: T, basePort: number, maxAttempts = 100): number {
	if (!Number.isInteger(basePort) || basePort < 1 || basePort > 65535) {
		throw new RangeError(`Invalid basePort: ${basePort}. Must be an integer between 1 and 65535.`)
	}
	if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
		throw new RangeError(`Invalid maxAttempts: ${maxAttempts}. Must be a positive integer.`)
	}
	let port = basePort
	for (let i = 0; i < maxAttempts; i++) {
		if (port > 65535) break
		try {
			app.listen({ port, reusePort: false })
			return app.server?.port ?? port
		} catch (err) {
			if (!isAddrInUseError(err)) throw err
			port++
		}
	}
	throw new Error(`Could not find an available port starting from ${basePort}`)
}

export interface GracefulShutdownOptions {
	timeoutMs?: number
	exit?: boolean
}

/**
 * Register `SIGINT` and `SIGTERM` handlers that gracefully stop the Elysia app
 * (draining active requests with a timeout before forcing close) and detach themselves once stopped.
 */
export function registerGracefulShutdown(
	app: {
		stop: (closeActiveConnections?: boolean) => Promise<unknown>
		onStop?: (callback: () => unknown) => unknown
		server?: unknown
	},
	opts?: GracefulShutdownOptions
): () => void {
	const timeoutMs = opts?.timeoutMs ?? 5000
	const shouldExit = opts?.exit ?? true
	let stopping = false
	const cleanup = () => {
		process.off('SIGINT', onSignal)
		process.off('SIGTERM', onSignal)
	}
	const onSignal = async () => {
		if (stopping) return
		stopping = true
		cleanup()
		let timer: ReturnType<typeof setTimeout> | undefined
		let timedOut = false
		try {
			const stopPromise = Promise.resolve(app.stop(false))
			stopPromise.catch(() => {})
			const timeoutPromise = new Promise<'timeout'>((resolve) => {
				timer = setTimeout(() => {
					timedOut = true
					resolve('timeout')
				}, timeoutMs)
			})
			const winner = await Promise.race([
				stopPromise.then(() => 'stopped' as const),
				timeoutPromise,
			])
			if (timer !== undefined) clearTimeout(timer)
			if (winner === 'timeout' || timedOut) {
				await app.stop(true)
			}
		} catch (err) {
			if (timer !== undefined) clearTimeout(timer)
			console.error('[dex] Graceful shutdown error:', err)
			if (shouldExit) {
				process.exit(1)
			}
			return
		}
		if (shouldExit) {
			process.exit(0)
		}
	}
	process.on('SIGINT', onSignal)
	process.on('SIGTERM', onSignal)
	app.onStop?.(cleanup)
	return cleanup
}
