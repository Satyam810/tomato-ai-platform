import type { Context, Hono } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { hash } from './guard.ts'

export function installSessions(app: Hono, ownerHash: string, demo=false) {
  const sessions = new Map<string, number>()
  const name = 'tomato_owner'
  const token = (c: Context) => hash(getCookie(c, name) ?? '')
  const authenticated = (c: Context) => (sessions.get(token(c)) ?? 0) > Date.now()
  let failures: number[] = []
  app.get('/api/session', (c) => c.json({ authenticated: authenticated(c),demo }))
  app.post('/api/session', async (c) => {
    const now = Date.now()
    failures = failures.filter((t) => now - t < 60000)
    if (failures.length >= 8) return c.json({ error: 'try_later' }, 429)
    if (c.req.header('x-tomato-local') !== 'console' || !ownerHash.match(/^[a-f0-9]{64}$/))
      return c.json({ error: 'disabled' }, 403)
    const key = (await c.req.text()).trim()
    if (
      !/^[a-f0-9]{64}$/.test(key) ||
      !timingSafeEqual(Buffer.from(ownerHash), Buffer.from(hash(key)))
    ) {
      failures.push(now)
      return c.json({ error: 'invalid_key' }, 401)
    }
    for (const [k, expires] of sessions) if (expires <= now) sessions.delete(k)
    sessions.delete(token(c))
    if (sessions.size >= 16) sessions.delete(sessions.keys().next().value!)
    const id = randomBytes(32).toString('hex')
    sessions.set(hash(id), now + 3600000)
    setCookie(c, name, id, {
      httpOnly: true,
      sameSite: 'Strict',
      secure: c.req.url.startsWith('https:'),
      path: '/api',
      maxAge: 3600,
    })
    return c.json({ authenticated: true })
  })
  app.delete('/api/session', (c) => {
    sessions.delete(token(c))
    deleteCookie(c, name, { path: '/api' })
    return c.json({ authenticated: false })
  })
  return authenticated
}
