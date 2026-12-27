import type { Hono, Context } from 'hono'
import { z } from 'zod'
import { protect, settings } from './guard.ts'
import { metrics, refund, dataset, samples, startEval } from './apps.ts'
import { online } from './experiment.ts'
import { type Gateway, problem } from './gateway.ts'

export function previewRoutes(
  app: Hono,
  session: (c: Context, create?: boolean) => Gateway | undefined,
  reproduce: () => Promise<unknown>
) {
  app.use('/api/demo/*', async (c, next) => {
    if (c.req.header('x-tomato-local') !== 'console')
      return c.json(problem(403, 'console_only'), 403)
    return next()
  })
  app.get('/api/demo/state', (c) => {
    const { db } = session(c, true)!
    db.flush()
    const traces = db.traces().slice(0, 100)
    const team = db.team('care')!
    return c.json({
      mode: 'simulation',
      dispatches: [],
      traces,
      dropped: db.dropped,
      teams: [
        {
          ...team,
          online: online(team, traces, 'simulation'),
          pending: db.pendingBudget(team.id),
          keys: [],
          metrics: metrics(traces),
        },
      ],
      orders: db.all('SELECT * FROM orders'),
      prompts: db.all('SELECT version, body, active FROM prompts ORDER BY version DESC'),
      jobs: db.jobs(),
      dataset,
    })
  })
  // Each action targets only the disposable Customer Care gateway for this cookie.
  app.post('/api/demo/controls/:action', async (c) => {
    const g = session(c)
    if (!g || g.mode !== 'simulation')
      return c.json(problem(409, 'demo_expired_refresh_and_retry'), 409)
    const input = await c.req.json()
    const db = g.db
    const team = db.team('care')!
    switch (c.req.param('action')) {
      case 'settings': {
        const config = settings.strict().parse(protect(input).value)
        db.save({ ...team, ...config, epoch: team.epoch + 1, experiment: undefined })
        return c.json({ ok: true })
      }
      case 'prompts': {
        const { body } = z
          .object({ body: z.string().trim().min(1).max(1200).includes('{{case}}') })
          .strict()
          .parse(input)
        if (db.all('SELECT version FROM prompts').length >= 10)
          return c.json(problem(429, 'demo_version_limit'), 429)
        const result = db.run(
          'INSERT OR IGNORE INTO prompts(body,active) VALUES(?,0)',
          protect(body).value
        )
        return c.json({ created: !!result.changes })
      }
      case 'promote': {
        const { version } = z.object({ version: z.number().int() }).strict().parse(input)
        if (!db.all('SELECT version FROM prompts WHERE version=?', version).length)
          return c.notFound()
        db.run('UPDATE prompts SET active=(version=?)', version)
        return c.json({ ok: true })
      }
      case 'eval': {
        const { versions, cases } = z
          .object({ versions: z.array(z.number().int()).length(2), cases: samples.max(4) })
          .strict()
          .parse(input)
        const jobs = db.jobs()
        if (jobs.some((j) => ['queued', 'running'].includes(j.status)))
          return c.json(problem(409, 'eval_running'), 409)
        if (jobs.length >= 3) return c.json(problem(429, 'demo_comparison_limit'), 429)
        const job = startEval(g, 'care', versions, cases)
        return job ? c.json(job, 202) : c.json(problem(400, 'choose_two_versions'), 400)
      }
      default:
        return c.notFound()
    }
  })
  app.post('/api/demo/care/experiment', async (c) => {
    const g = session(c)
    if (!g) return c.json(problem(409, 'demo_expired_refresh_and_retry'), 409)
    z.object({ sample: z.literal(true) })
      .strict()
      .parse(await c.req.json())
    const team = g.db.team('care')!
    if (!team.experiment) {
      team.experiment = { id: crypto.randomUUID(), active: true }
      g.db.save(team)
    }
    // Sample only inside the disposable simulated database, never the operator lab.
    for (let i = 0; i < 12; i++) {
      const response = await g.handle(
        g.db.internal('care'),
        {
          model: 'auto',
          messages: [{ role: 'user', content: 'Explain refund rules' }],
          max_tokens: 96,
        },
        '',
        'Demo A/B',
        false,
        crypto.randomUUID()
      )
      await response.text()
      if (!response.ok) return c.json(problem(429, 'demo_limit_reached'), 429)
    }
    return c.json({ ok: true })
  })
  let activeChecks = 0
  app.post('/api/demo/proof', async (c) => {
    if (await c.req.text()) return c.json(problem(400, 'fixed_scenario_only'), 400)
    if (activeChecks >= 2) return c.json(problem(429, 'check_in_progress'), 429)
    activeChecks++
    try {
      return c.json(await reproduce())
    } finally {
      activeChecks--
    }
  })
  app.post('/api/demo/care/run', async (c) => {
    const g = session(c)
    if (!g) return c.json(problem(409, 'demo_expired_refresh_and_retry'), 409)
    const { text, model, fail } = z
      .object({
        text: z.string().trim().min(1).max(2000),
        model: z.enum(['auto', 'groq', 'cloudflare']).default('auto'),
        fail: z.enum(['', 'groq', 'cloudflare']).default(''),
      })
      .strict()
      .parse(await c.req.json())
    const r = await g.handle(
      g.db.internal('care'),
      { model, temperature: 0, max_tokens: 96, messages: [{ role: 'user', content: text }] },
      fail ? 'fail-provider=' + fail : '',
      'Studio'
    )
    return c.json({ id: r.headers.get('x-request-id'), data: await r.json() })
  })
  app.post('/api/demo/care/refund', async (c) => {
    const g = session(c)
    if (!g) return c.json(problem(409, 'demo_expired_refresh_and_retry'), 409)
    const { order } = z
      .object({ order: z.enum(['TM-1042', 'TM-1058', 'TM-1061']) })
      .strict()
      .parse(await c.req.json())
    return c.json(await refund(g, 'care', order))
  })
}
