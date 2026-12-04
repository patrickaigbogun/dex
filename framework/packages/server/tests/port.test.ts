import { describe, expect, it } from 'bun:test'
import { findAvailablePort, isPortAvailable } from '../src/port'

describe('Port utility functions', () => {
	it('detects occupied ports via isPortAvailable and skips them in findAvailablePort', async () => {
		const blocker = Bun.serve({
			port: 0,
			reusePort: false,
			fetch: () => new Response('x'),
		})
		const blockedPort = blocker.port!
		let stopped = false

		try {
			expect(await isPortAvailable(blockedPort)).toBe(false)

			const nextAvailable = await findAvailablePort(blockedPort, 5)
			expect(nextAvailable).toBeGreaterThan(blockedPort)

			await expect(findAvailablePort(blockedPort, 1)).rejects.toThrow(
				`Could not find an available port starting from ${blockedPort}`
			)

			blocker.stop(true)
			stopped = true

			expect(await isPortAvailable(blockedPort)).toBe(true)
		} finally {
			if (!stopped) {
				blocker.stop(true)
			}
		}
	})

	it('finds an available port starting from a given base port', async () => {
		const basePort = 41200 + Math.floor(Math.random() * 500)
		const port = await findAvailablePort(basePort)
		expect(port).toBeGreaterThanOrEqual(basePort)
		expect(port).toBeLessThan(basePort + 100)
	})
})
