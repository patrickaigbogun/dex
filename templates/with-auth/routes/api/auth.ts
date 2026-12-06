import { Elysia, t } from 'elysia'
import crypto from 'node:crypto'

const SESSION_COOKIE = 'dex_session'
const SESSION_TTL_MS = 24 * 60 * 60 * 1000

const SECRET = process.env.AUTH_SECRET?.trim() || (() => {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('AUTH_SECRET is required in production')
  }
  console.warn('⚠️ AUTH_SECRET not set; using an ephemeral per-process secret for development')
  return crypto.randomBytes(32).toString('hex')
})()

function safeEqual(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a).digest()
  const digestB = crypto.createHash('sha256').update(b).digest()
  return crypto.timingSafeEqual(digestA, digestB)
}

function verifyCredentials(username: string, password: string): boolean {
  const configuredUser = process.env.AUTH_DEMO_USER?.trim()
  const configuredPass = process.env.AUTH_DEMO_PASSWORD
  if (!configuredUser || !configuredPass) {
    if (process.env.NODE_ENV !== 'production') {
      console.warn('⚠️ AUTH_DEMO_USER / AUTH_DEMO_PASSWORD not set; login disabled until configured')
    }
    return false
  }
  return safeEqual(username, configuredUser) && safeEqual(password, configuredPass)
}

function isSecureRequest(request: Request, headers: Record<string, string | undefined>): boolean {
  return request.url.startsWith('https://') || headers['x-forwarded-proto'] === 'https'
}

function buildSessionCookie(value: string, maxAgeSeconds: number, secure: boolean): string {
  const parts = [
    `${SESSION_COOKIE}=${value}`,
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
    'HttpOnly',
    'SameSite=Lax',
  ]
  if (secure) {
    parts.push('Secure')
  }
  return parts.join('; ')
}

function parseCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=')
    if (eqIdx === -1) continue
    const key = part.slice(0, eqIdx).trim()
    if (key === name) {
      return part.slice(eqIdx + 1).trim()
    }
  }
  return null
}

async function signToken(username: string, ttlMs = SESSION_TTL_MS): Promise<string> {
  const payload = Buffer.from(JSON.stringify({ sub: username, exp: Date.now() + ttlMs })).toString('base64url')
  const sig = crypto.createHmac('sha256', SECRET).update(payload).digest('hex')
  return `${payload}.${sig}`
}

async function verifyToken(token: string): Promise<string | null> {
  try {
    const parts = token.split('.')
    if (parts.length !== 2) return null
    const [payload, sig] = parts
    const expected = crypto.createHmac('sha256', SECRET).update(payload).digest('hex')
    const sigBuf = Buffer.from(sig, 'hex')
    const expectedBuf = Buffer.from(expected, 'hex')
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return null
    }
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    if (typeof decoded.sub !== 'string' || typeof decoded.exp !== 'number' || Date.now() >= decoded.exp) {
      return null
    }
    return decoded.sub
  } catch {
    return null
  }
}

export const api = new Elysia()
  .post('/auth/login', async ({ body, headers, request, set }) => {
    const { username, password } = body as { username: string; password: string }
    if (verifyCredentials(username, password)) {
      const token = await signToken(username)
      set.headers['set-cookie'] = buildSessionCookie(
        token,
        Math.floor(SESSION_TTL_MS / 1000),
        isSecureRequest(request, headers),
      )
      return { authenticated: true, user: { username } }
    }
    set.status = 401
    return { error: 'Invalid credentials' }
  }, {
    body: t.Object({
      username: t.String({ minLength: 1 }),
      password: t.String({ minLength: 1 }),
    }),
  })
  .post('/auth/logout', ({ headers, request, set }) => {
    set.headers['set-cookie'] = buildSessionCookie('', 0, isSecureRequest(request, headers))
    return { authenticated: false }
  })
  .get('/auth/me', async ({ headers, set }) => {
    const cookieToken = parseCookie(headers['cookie'], SESSION_COOKIE)
    const authHeader = headers['authorization']
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null
    const token = cookieToken ?? bearerToken
    if (!token) {
      set.status = 401
      return { error: 'Unauthorized' }
    }
    const username = await verifyToken(token)
    if (!username) {
      set.status = 401
      return { error: 'Unauthorized' }
    }
    return { authenticated: true, user: { username } }
  })

export type Api = typeof api
