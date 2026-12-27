import { DurableObject } from 'cloudflare:workers'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { getCookie, setCookie } from 'hono/cookie'
import { Buffer } from 'node:buffer'
import { timingSafeEqual } from 'node:crypto'
import { api } from '../server/api.ts'
import { refund } from '../server/apps.ts'
import { Gateway, problem } from '../server/gateway.ts'
import { hash } from '../server/guard.ts'
import { simulated, remote, Failure } from '../server/providers.ts'
import { limited } from '../server/limited.ts'
import { previewRoutes } from '../server/preview.ts'
import { runScenario } from '../server/scenario-core.ts'
import type { Trace } from '../server/repository.ts'
import { EdgeRepository } from './worker.ts'

interface Env {
  ASSETS: Fetcher
  CONTROL: DurableObjectNamespace<ReleaseControl>
  PREVIEW: DurableObjectNamespace<Preview>
  TRACE_QUEUE: Queue<Trace>
  TRACES: D1Database
  PUBLIC_ORIGIN: string
  TOMATO_OWNER_HASH?: string
  TOMATO_EVAL?: string
  TOMATO_MCP?: string
  TOMATO_LIVE_UNTIL?: string
  TOMATO_LIVE_HASH?: string
  GROQ_API_KEY?: string
  CLOUDFLARE_ACCOUNT_ID?: string
  CLOUDFLARE_API_TOKEN?: string
}

function accepted(req: Request, env: Env) {
  const url = new URL(req.url)
  const origin = req.headers.get('origin')
  return (
    url.protocol === 'https:' &&
    url.origin === env.PUBLIC_ORIGIN &&
    (!origin || origin === url.origin) &&
    (req.headers.get('sec-fetch-site') !== 'cross-site' ||
      (req.method === 'GET' &&
        req.headers.get('sec-fetch-mode') === 'navigate' &&
        ['/', '/index.html'].includes(url.pathname)))
  )
}
const denied = (status = 403) => Response.json(problem(status, 'access_denied'), { status })
const full = () =>
  Response.json(problem(429, 'sandbox_capacity'), { status: 429, headers: { 'Retry-After': '60' } })
const fresh = 30 * 60 * 1000

// Guests have their own SQLite objects. Their simulated traces never enter the operator queue.
class PreviewStore extends EdgeRepository {
  override enqueue(t: Trace) {
    this.pending.push(t)
  }
  override flush() {
    const rows = this.pending.splice(0)
    if (!rows.length) return
    this.atomic(() => {
      for (const row of rows)
        this.run('INSERT INTO traces VALUES(?,?)', row.id, JSON.stringify(row))
      this.run('DELETE FROM traces WHERE rowid<=(SELECT max(rowid)-100 FROM traces)')
    })
  }
}

export class Preview extends DurableObject<Env> {
  app = new Hono()
  db: PreviewStore
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.db = new PreviewStore(ctx, env.TRACE_QUEUE)
    const gateway = new Gateway(this.db, simulated(5))
    this.app.onError((_, c) => c.json(problem(400, 'invalid_demo_request'), 400))
    this.app.use(
      '*',
      bodyLimit({ maxSize: 4096, onError: (c) => c.json(problem(413, 'too_large'), 413) })
    )
    previewRoutes(
      this.app,
      () => gateway,
      () => runScenario({ open: () => this.db, close: () => {}, reopen: false })
    )
  }
  async fetch(req: Request) {
    if (!accepted(req, this.env)) return denied()
    const proof = new URL(req.url).pathname === '/api/demo/proof'
    const expiry = await this.ctx.storage.getAlarm()
    if (expiry !== null && expiry <= Date.now()) return denied(409)
    if (expiry === null) await this.ctx.storage.setAlarm(Date.now() + (proof ? 60000 : fresh))
    const response = await this.app.fetch(req)
    this.db.flush()
    return response
  }
  async alarm() {
    await this.ctx.storage.deleteAll()
  }
}

// The private live path requires separate secrets and a short, explicit Free window.
// No browser session, evaluator key or untrusted URL can select a live transport.
function liveAllowed(req: Request, env: Env) {
  const deadline = Number(env.TOMATO_LIVE_UNTIL),
    now = Date.now()
  const key = req.headers.get('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1]
  const digest = env.TOMATO_LIVE_HASH
  return (
    Number.isSafeInteger(deadline) &&
    deadline > now &&
    deadline - now <= 3600000 &&
    !!key &&
    !!digest &&
    digest !== env.TOMATO_OWNER_HASH &&
    /^[a-f0-9]{64}$/.test(digest) &&
    timingSafeEqual(Buffer.from(hash(key)), Buffer.from(digest)) &&
    !!env.GROQ_API_KEY?.startsWith('gsk_') &&
    !!env.CLOUDFLARE_API_TOKEN &&
    /^[a-f0-9]{32}$/i.test(env.CLOUDFLARE_ACCOUNT_ID ?? '')
  )
}
export class ReleaseControl extends DurableObject<Env> {
  repo: EdgeRepository
  app: ReturnType<typeof api>
  privateLab: boolean
  gateway: Gateway
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    const db = (this.repo = new EdgeRepository(ctx, env.TRACE_QUEUE))
    this.privateLab = ctx.id.equals(env.CONTROL.idFromName('lab'))
    db.db.exec(
      'CREATE TABLE IF NOT EXISTS limits_v1(bucket TEXT PRIMARY KEY,period INTEGER,n INTEGER)'
    )
    const mount = (app: Hono) => {
      app.all('/api/demo/*', async (c) => {
        if (c.req.header('x-tomato-local') !== 'console') return denied()
        const proof = c.req.path === '/api/demo/proof'
        const state = c.req.method === 'GET' && c.req.path === '/api/demo/state'
        const cookie = '__Host-tomato-preview'
        let id: DurableObjectId | undefined
        const prior = getCookie(c, cookie)
        if (!proof && prior && /^[a-f0-9]{64}$/.test(prior)) {
          try {
            id = env.PREVIEW.idFromString(prior)
          } catch {}
        }
        if (!id) {
          if (!proof && !state) return c.json(problem(409, 'refresh_demo'), 409)
          if (!this.permit('new-preview', 250, 86400000)) return full()
          id = env.PREVIEW.newUniqueId()
          if (!proof)
            setCookie(c, cookie, id.toString(), {
              httpOnly: true,
              secure: true,
              sameSite: 'Strict',
              path: '/',
              maxAge: fresh / 1000,
            })
        }
        const cost =
          c.req.path === '/api/demo/controls/eval'
            ? 16
            : c.req.path.endsWith('/experiment')
              ? 12
              : proof
                ? 4
                : c.req.path.endsWith('/refund')
                  ? 2
                  : 1
        if (!state && !this.permit('demo-writes', 850, 86400000, cost)) return full()
        const r = new Request(c.req.raw)
        r.headers.delete('cookie')
        r.headers.delete('authorization')
        const result = await env.PREVIEW.get(id).fetch(r)
        return c.body(result.body ?? '', result.status as 200, {
          'Content-Type': 'application/json',
        })
      })
    }
    if (this.privateLab) {
      const transport = limited(
        db,
        remote(
          {
            GROQ_API_KEY: env.GROQ_API_KEY,
            CLOUDFLARE_API_TOKEN: env.CLOUDFLARE_API_TOKEN,
            CLOUDFLARE_ACCOUNT_ID: env.CLOUDFLARE_ACCOUNT_ID,
          },
          ['groq', 'cloudflare'],
          10
        ),
        { groq: 8, cloudflare: 10 }
      )
      this.gateway = new Gateway(
        db,
        async (...args) => {
          if (!(Date.now() < Number(env.TOMATO_LIVE_UNTIL))) throw new Failure(403)
          return transport(...args)
        },
        'real',
        30000,
        1
      )
    } else this.gateway = new Gateway(db, simulated(12))
    this.app = api(
      this.gateway,
      !this.privateLab && env.TOMATO_EVAL === '1',
      !this.privateLab && env.TOMATO_MCP === '1',
      this.privateLab ? '' : env.TOMATO_OWNER_HASH,
      this.privateLab ? undefined : mount,
      env.PUBLIC_ORIGIN
    )
  }
  permit(bucket: string, max: number, periodMs: number, weight = 1) {
    return this.repo.atomic(() => {
      const period = Math.floor(Date.now() / periodMs)
      const row = this.repo.all(
        'SELECT n FROM limits_v1 WHERE bucket=? AND period=?',
        bucket,
        period
      )[0]
      const next = (row?.n ?? 0) + weight
      if (next > max) return false
      this.repo.run('INSERT OR REPLACE INTO limits_v1 VALUES(?,?,?)', bucket, period, next)
      return true
    })
  }
  async fetch(req: Request) {
    if (!accepted(req, this.env)) return denied()
    const path = new URL(req.url).pathname
    if (this.privateLab) {
      if (!liveAllowed(req, this.env) || req.method !== 'POST') return denied()
      if (path === '/api/operator/refund') {
        if (req.body && !(await req.body.getReader().read()).done) return denied(400)
        const result = await refund(this.gateway, 'care', 'TM-1042', 'cloudflare')
        return Response.json(
          { ...result, mode: 'real' },
          {
            status: result.reference ? 200 : 503,
            headers: { 'cache-control': 'no-store', 'X-Tomato-Mode': 'real' },
          }
        )
      }
      if (path !== '/v1/chat/completions') return denied()
      const mapped = new Request(req)
      mapped.headers.set('authorization', 'Bearer ' + this.repo.internal('care'))
      return this.app.fetch(mapped)
    }
    if (req.method === 'POST' && path === '/api/eval/team' && !this.permit('create', 24, 60000))
      return full()
    if (path === '/v1/chat/completions' && !this.permit('gateway', 1200, 86400000)) return full()
    if (path === '/mcp' && !this.permit('metrics', 60, 60000)) return full()
    return this.app.fetch(req)
  }
  async project(rows: Trace[]) {
    this.repo.atomic(() => {
      for (const t of rows)
        this.repo.run('INSERT OR IGNORE INTO traces VALUES(?,?)', t.id, JSON.stringify(t))
      this.repo.run('DELETE FROM traces WHERE rowid<=(SELECT max(rowid)-1000 FROM traces)')
    })
  }
}

export default {
  async fetch(req: Request, env: Env) {
    const path = new URL(req.url).pathname
    if (!accepted(req, env)) return denied()
    if (path === '/' || path === '/index.html' || path.startsWith('/assets/')) {
      if (!['GET', 'HEAD'].includes(req.method)) return denied(405)
      const asset = await env.ASSETS.fetch(req)
      const headers = new Headers(asset.headers)
      headers.set(
        'Content-Security-Policy',
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'"
      )
      headers.set('X-Content-Type-Options', 'nosniff')
      headers.set('Referrer-Policy', 'no-referrer')
      return new Response(asset.body, { status: asset.status, headers })
    }
    const requested = req.headers.get('x-tomato-transport')
    const lab = requested === 'live' || path === '/api/operator/refund'
    if (requested && requested !== 'live') return denied(400)
    if (lab && !liveAllowed(req, env)) return denied()
    return env.CONTROL.getByName(lab ? 'lab' : 'sandbox').fetch(req)
  },
  async queue(batch: MessageBatch<Trace>, env: Env) {
    const rows = batch.messages.map((m) => m.body)
    await env.TRACES.batch(
      rows.map((t) =>
        env.TRACES.prepare('INSERT OR IGNORE INTO traces (id,team,ts,data) VALUES(?,?,?,?)').bind(
          t.id,
          t.team,
          t.time,
          JSON.stringify(t)
        )
      )
    )
    for (const mode of ['real', 'simulation']) {
      const subset = rows.filter((t) => t.mode === mode)
      if (subset.length)
        await env.CONTROL.getByName(mode === 'real' ? 'lab' : 'sandbox').project(subset)
    }
  },
} satisfies ExportedHandler<Env, Trace>
