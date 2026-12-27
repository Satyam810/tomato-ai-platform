import { online } from './experiment.ts'
import { installMcp } from './mcp.ts'
import { Hono } from 'hono'
import { installSessions } from './session.ts'
import { synthetic } from './prompts.ts'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { Gateway, problem } from './gateway.ts'
import { providers, catalog } from './providers.ts'
import { settings, protect } from './guard.ts'
import { dataset, samples, metrics, refund, startEval } from './apps.ts'

export function api(
  g: Gateway,
  enableEval = false,
  enableMcp = false,
  ownerHash = '',
  demo?: (app: Hono) => void,
  releaseOrigin?: string
) {
  const app = new Hono(),
    db = g.db
  app.onError((e, c) =>
    e instanceof SyntaxError || e instanceof z.ZodError
      ? c.json(problem(400, 'invalid_request'), 400)
      : c.json(problem(500, 'internal_error'), 500)
  )
  app.use(
    '*',
    bodyLimit({ maxSize: 32768, onError: (c) => c.json(problem(413, 'body_too_large'), 413) })
  )
  app.use('*', async (c, next) => {
    const url = new URL(c.req.url),
      origin = c.req.header('origin')
    if (
      (releaseOrigin
        ? url.protocol !== 'https:' || url.origin !== releaseOrigin
        : !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) ||
      (origin && origin !== url.origin) ||
      c.req.header('sec-fetch-site') === 'cross-site'
    )
      return c.json(problem(403, 'local_only'), 403)
    await next()
    c.header('X-Tomato-Mode', g.mode)
    c.header('Cache-Control', 'no-store')
    c.header('X-Content-Type-Options', 'nosniff')
    c.header(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"
    )
  })
  const preview = g.mode === 'simulation' && !!demo
  if (preview) demo!(app)
  const authenticated = installSessions(app, ownerHash, preview)
  const live = g.mode === 'real'
  const bearer = (v?: string) => v?.match(/^Bearer (\S+)$/i)?.[1] ?? ''
  if (enableEval && g.mode === 'simulation') {
    app.get('/api/eval/providers', (c) => c.json({ providers }))
    app.post('/api/eval/team', async (c) => {
      const now = Date.now()
      if (releaseOrigin) {
        db.atomic(() => {
          db.run(
            "DELETE FROM keys WHERE team IN (SELECT id FROM teams WHERE json_extract(data,'$.eval')=1 AND json_extract(data,'$.expiresAt')<=?)",
            now
          )
          db.run(
            "DELETE FROM teams WHERE json_extract(data,'$.eval')=1 AND json_extract(data,'$.expiresAt')<=?",
            now
          )
        })
      }
      if (db.teams().filter((t) => t.eval).length >= 100)
        return c.json(problem(429, 'sandbox_full'), 429)
      const input = settings
        .pick({ rpm: true, budget_inr: true, blocked_topics: true })
        .parse(JSON.parse((await c.req.text()) || '{}'))
      const { api_key, team } = db.create(
        { ...input, rpm: Math.min(input.rpm, 120), budget_inr: Math.min(input.budget_inr, 25) },
        true
      )
      if (releaseOrigin) db.save({ ...team, expiresAt: now + 3600000 })
      return c.json({ api_key })
    })
  }
  app.post('/v1/chat/completions', async (c) => {
    const key = bearer(c.req.header('authorization'))
    const chaos = enableEval && db.auth(key)?.eval ? c.req.header('x-tomato-chaos') : ''
    let raw
    try {
      raw = await c.req.json()
    } catch {
      raw = null
    }
    if (live) {
      const request = z
        .object({
          model: z.string(),
          messages: z
            .array(z.object({ role: z.literal('user'), content: z.enum(synthetic) }).strict())
            .length(1),
          temperature: z.literal(0).optional(),
          stream: z.boolean().optional(),
          stream_options: z.object({ include_usage: z.boolean() }).optional(),
          max_tokens: z.number().int().min(1).max(128).default(96),
        })
        .strict()
        .safeParse(raw)
      if (!request.success) return c.json(problem(400, 'synthetic_inputs_only'), 400)
      raw = request.data
    }
    return g.handle(key, raw, chaos, 'API', false, c.req.header('x-tomato-subject'))
  })
  if (enableMcp) installMcp(app, db, g.mode)
  app.use('/api/admin/*', async (c, next) => {
    if (c.req.header('x-tomato-local') !== 'console' || !authenticated(c))
      return c.json(problem(403, 'console_only'), 403)
    return next()
  })
  app.get('/api/admin/state', (c) => {
    const teams = db.teams().filter((t) => !t.eval)
    const traces = db.traces().filter((t) => teams.some((team) => team.id === t.team))
    return c.json({
      teams: teams.map((team) => ({
        ...team,
        pending: db.pendingBudget(team.id),
        online: online(team, traces, g.mode),
        metrics: metrics(traces.filter((t) => t.team === team.id)),
        keys: db.all('SELECT hint FROM keys WHERE team=?', team.id),
      })),
      traces,
      mode: g.mode,
      dispatches: live
        ? db.all('SELECT provider, count(*) AS n FROM dispatches GROUP BY provider')
        : [],
      catalog,
      dropped: db.dropped,
      orders: db.all('SELECT * FROM orders'),
      prompts: db.all('SELECT * FROM prompts ORDER BY version DESC'),
      jobs: db.jobs(),
      dataset,
    })
  })
  app.post('/api/admin/teams', async (c) => c.json(db.create(protect(await c.req.json()).value)))
  app.post('/api/admin/prompts', async (c) => {
    if (live) return c.json(problem(403, 'fixed_live_prompts'), 403)
    const { body } = z
      .object({ body: z.string().trim().min(1).max(1200).includes('{{case}}') })
      .parse(await c.req.json())
    const result = db.run(
      'INSERT OR IGNORE INTO prompts(body,active) VALUES(?,0)',
      protect(body).value
    )
    return c.json({ created: !!result.changes })
  })
  app.post('/api/admin/promote', async (c) => {
    const { version } = z.object({ version: z.number().int() }).parse(await c.req.json())
    if (!db.all('SELECT 1 FROM prompts WHERE version=?', version).length) return c.notFound()
    db.run('UPDATE prompts SET active=(version=?)', version)
    return c.json({ version })
  })
  app.post('/api/admin/:team/:action', async (c) => {
    const team = db.team(c.req.param('team'))
    if (!team || team.eval) return c.notFound()
    const input = z.record(z.string(), z.unknown()).parse(await c.req.json())
    switch (c.req.param('action')) {
      case 'experiment': {
        const { active } = z.object({ active: z.boolean() }).strict().parse(input)
        if (active && !team.experiment?.active)
          team.experiment = { id: crypto.randomUUID(), active: true }
        if (!active && team.experiment) team.experiment.active = false
        db.save(team)
        return c.json({ ok: true })
      }
      case 'settings':
        if (team.experiment) team.experiment.active = false
        db.save({ ...team, ...settings.parse(protect(input).value), epoch: team.epoch + 1 })
        return c.json({ ok: true })
      case 'issue':
        return c.json({ api_key: db.issue(team.id) })
      case 'revoke':
        db.run(
          'DELETE FROM keys WHERE team=? AND hint=?',
          team.id,
          z.string().length(6).parse(input.hint)
        )
        return c.json({ ok: true })
      case 'run': {
        const { text, fail, model, temperature } = z
          .object({
            text: z.string().trim().min(1).max(2000),
            fail: z.enum(['', 'groq', 'cloudflare']).default(''),
            model: z.string().default('auto'),
            temperature: z.number().min(0).max(2).default(0),
          })
          .parse(input)
        if (live && !synthetic.some((s) => s === text))
          return c.json(problem(400, 'synthetic_inputs_only'), 400)
        const r = await g.handle(
          db.internal(team.id),
          { model, temperature, max_tokens: 96, messages: [{ role: 'user', content: text }] },
          fail ? 'fail-provider=' + fail : '',
          'Studio'
        )
        return c.json({ id: r.headers.get('x-request-id'), data: await r.json() })
      }
      case 'refund':
        return c.json(await refund(g, team.id, z.string().parse(input.order)))
      case 'eval': {
        const { versions, cases } = z
          .object({ versions: z.array(z.number().int()).length(2), cases: samples })
          .parse(input)
        if (
          live &&
          (JSON.stringify(cases) !== JSON.stringify(dataset) ||
            versions.some((v) => ![1, 2, 3].includes(v)))
        )
          return c.json(problem(403, 'fixed_live_dataset'), 403)
        if (db.jobs().some((j) => ['queued', 'running'].includes(j.status)))
          return c.json(problem(409, 'eval_running'), 409)
        const j = startEval(g, team.id, versions, cases)
        return j ? c.json(j, 202) : c.json(problem(400, 'choose_two_versions'), 400)
      }
      default:
        return c.notFound()
    }
  })
  return app
}
