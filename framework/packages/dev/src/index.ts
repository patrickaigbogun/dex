export * from './tasks'
export * from './deploy'

/**
 * Spawned process metadata for a managed task.
 */
export type Spawned = { name: string; proc: ReturnType<typeof Bun.spawn> }

/**
 * Options for `spawnGroup`.
 */
export type SpawnGroupOptions = {
	/** Optional callback invoked instead of `process.exit(code)` when the group shuts down. */
	onShutdown?: (code: number) => void | Promise<void>
	/** Milliseconds to wait after `SIGTERM` before escalating to `SIGKILL` (default: 5000). */
	killTimeoutMs?: number
}

/**
 * Spawn a set of tasks and terminate the group if any exits non-zero.
 */
export function spawnGroup(
	tasks: Array<{ name: string; cmd: string[] }>,
	opts?: SpawnGroupOptions
) {
	const processes: Spawned[] = []
	const raw = process.env.DEX_DEV_RAW === '1' || process.env.DEX_DEV_RAW === 'true'
	const useColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR
	const killTimeoutMs =
		typeof opts?.killTimeoutMs === 'number' && Number.isFinite(opts.killTimeoutMs) && opts.killTimeoutMs >= 0
			? opts.killTimeoutMs
			: 5000

	const tagColors = ['\x1b[36m', '\x1b[35m', '\x1b[34m', '\x1b[32m', '\x1b[33m']
	const reset = '\x1b[0m'
	const dim = '\x1b[2m'

	function formatTag(name: string, colorIndex: number) {
		if (!useColor) return `[${name}]`
		const c = tagColors[colorIndex % tagColors.length]!
		return `${dim}[${c}${name}${reset}${dim}]${reset}`
	}

	async function pumpLines(
		readable: ReadableStream<Uint8Array>,
		onLine: (line: string) => void,
	) {
		const decoder = new TextDecoder()
		const reader = readable.getReader()
		let buf = ''
		while (true) {
			const { value, done } = await reader.read()
			if (done) break
			buf += decoder.decode(value, { stream: true })

			let nl = buf.indexOf('\n')
			while (nl !== -1) {
				const line = buf.slice(0, nl).replace(/\r$/, '')
				buf = buf.slice(nl + 1)
				onLine(line)
				nl = buf.indexOf('\n')
			}
		}
		buf += decoder.decode()
		if (buf.length) onLine(buf.replace(/\r$/, ''))
	}

	let listenersDetached = false
	const onSigint = () => {
		void shutdown(0)
	}
	const onSigterm = () => {
		void shutdown(0)
	}

	function detachListeners() {
		if (listenersDetached) return
		listenersDetached = true
		process.off('SIGINT', onSigint)
		process.off('SIGTERM', onSigterm)
	}

	let shutdownPromise: Promise<void> | null = null

	function shutdown(code = 0): Promise<void> {
		if (shutdownPromise) return shutdownPromise
		detachListeners()

		shutdownPromise = (async () => {
			for (const { proc } of processes) {
				if (proc.exitCode !== null || proc.signalCode !== null) continue
				try {
					proc.kill('SIGTERM')
				} catch {
					// ignore
				}
			}

			const allExited = Promise.allSettled(processes.map(({ proc }) => proc.exited))
			let timer: ReturnType<typeof setTimeout> | undefined
			let timedOut = false

			try {
				await Promise.race([
					allExited,
					new Promise<void>((resolve) => {
						timer = setTimeout(() => {
							timedOut = true
							resolve()
						}, killTimeoutMs)
						if (typeof timer.unref === 'function') timer.unref()
					}),
				])
			} finally {
				if (timer !== undefined) {
					clearTimeout(timer)
				}
			}

			if (timedOut) {
				for (const { proc } of processes) {
					if (proc.exitCode !== null || proc.signalCode !== null) continue
					try {
						proc.kill('SIGKILL')
					} catch {
						// ignore
					}
				}
				await allExited
			}

			if (opts?.onShutdown) {
				await opts.onShutdown(code)
			} else {
				process.exit(code)
			}
		})()

		return shutdownPromise
	}

	function spawn(name: string, cmd: string[]) {
		const proc = Bun.spawn(cmd, {
			stdout: raw ? 'inherit' : 'pipe',
			stderr: raw ? 'inherit' : 'pipe',
			stdin: 'inherit',
			env: { ...process.env },
		})

		processes.push({ name, proc })

		if (!raw) {
			const colorIndex = processes.length
			const tag = formatTag(name, colorIndex)
			if (proc.stdout) {
				pumpLines(proc.stdout, (line) => {
					process.stdout.write(`${tag} ${line}\n`)
				})
			}
			if (proc.stderr) {
				pumpLines(proc.stderr, (line) => {
					process.stderr.write(`${tag} ${line}\n`)
				})
			}
		}

		proc.exited.then((code) => {
			if (code !== 0 && !shutdownPromise) {
				console.error(`[dex-dev] ${name} exited with code ${code}`)
				void shutdown(code)
			}
		})

		return proc
	}

	process.on('SIGINT', onSigint)
	process.on('SIGTERM', onSigterm)

	for (const t of tasks) spawn(t.name, t.cmd)

	void Promise.allSettled(processes.map(({ proc }) => proc.exited)).then(() => {
		detachListeners()
	})

	return { shutdown, processes }
}
