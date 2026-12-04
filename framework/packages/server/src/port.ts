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

/**
 * Register `SIGINT` and `SIGTERM` handlers that gracefully stop the Elysia app
 * and detach themselves once the app stops.
 */
export function registerGracefulShutdown(app: {
	stop: (closeActiveConnections?: boolean) => Promise<unknown>
	onStop?: (callback: () => unknown) => unknown
	server?: unknown
}): () => void {
	let stopping = false
	const cleanup = () => {
		process.off('SIGINT', onSignal)
		process.off('SIGTERM', onSignal)
	}
	const onSignal = async () => {
		if (stopping) return
		stopping = true
		cleanup()
		try {
			await app.stop(true)
		} catch (err) {
			console.error('[dex] Graceful shutdown error:', err)
		}
	}
	process.on('SIGINT', onSignal)
	process.on('SIGTERM', onSignal)
	app.onStop?.(cleanup)
	return cleanup
}
