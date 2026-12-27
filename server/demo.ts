import type { Hono, Context } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import { previewRoutes } from './preview.ts'
import { Gateway } from './gateway.ts'
import { reproduce } from './scenario.ts'
import { simulated } from './providers.ts'
import { Store } from './store.ts'

// The preview has its own temporary DB per browser. It never receives an owner
// repository, provider configuration, API key, or evaluator credentials.
export function installDemo(app: Hono) {
  const sessions = new Map<string, { gateway: Gateway; expires: number }>()
  const ttl = 30 * 60 * 1000
  const cookie = 'tomato_preview'
  function session(c: Context, create = false) {
    const now = Date.now()
    for (const [id, s] of sessions) if (s.expires <= now) sessions.delete(id)
    const old = sessions.get(getCookie(c, cookie) ?? '')
    if (old) return old.gateway
    if (!create) return
    if (sessions.size >= 16) sessions.delete(sessions.keys().next().value!)
    const id = crypto.randomUUID()
    const gateway = new Gateway(new Store(), simulated(38))
    sessions.set(id, { gateway, expires: now + ttl })
    setCookie(c, cookie, id, {
      httpOnly: true,
      sameSite: 'Strict',
      path: '/api/demo',
      maxAge: ttl / 1000,
    })
    return gateway
  }
  previewRoutes(app, session, reproduce)
}
