import { describe, expect, it } from 'bun:test'
import { Elysia } from 'elysia'
import { composeRoutes } from '../src/composeRoutes'

describe('composeRoutes', () => {
	it('chains real Elysia route functions in order onto an Elysia app instance', async () => {
		const healthRoute = (app: Elysia) => app.get('/api/health', () => ({ ok: true }))
		const usersRoute = (app: Elysia) => app.get('/api/users/:id', ({ params }) => ({ id: params.id }))
		const postsRoute = (app: Elysia) => app.post('/api/posts', () => ({ created: true }))

		const composed = composeRoutes(new Elysia(), [healthRoute, usersRoute, postsRoute])

		const healthRes = await composed.handle(new Request('http://localhost/api/health'))
		expect(healthRes.status).toBe(200)
		expect(await healthRes.json()).toEqual({ ok: true })

		const userRes = await composed.handle(new Request('http://localhost/api/users/42'))
		expect(userRes.status).toBe(200)
		expect(await userRes.json()).toEqual({ id: '42' })

		const postRes = await composed.handle(new Request('http://localhost/api/posts', { method: 'POST' }))
		expect(postRes.status).toBe(200)
		expect(await postRes.json()).toEqual({ created: true })
	})

	it('returns original Elysia app when route list is empty', async () => {
		const app = new Elysia().get('/ping', () => 'pong')
		const composed = composeRoutes(app, [])
		expect(composed).toBe(app)

		const res = await composed.handle(new Request('http://localhost/ping'))
		expect(res.status).toBe(200)
		expect(await res.text()).toBe('pong')
	})
})
