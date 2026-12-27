import { z } from 'zod'
import type { Gateway } from './gateway.ts'
import { cost, providers, type Provider } from './providers.ts'
import { protect } from './guard.ts'
import type { Trace } from './store.ts'
export function metrics(traces: Trace[]) {
  const n = traces.length
  const latency = traces.map((t) => t.ms).sort((a, b) => a - b)
  const percentile = (p: number) => latency[Math.ceil(p * n) - 1] ?? null
  const eligible = traces.filter((t) => t.cache !== 'bypass')
  return {
    n,
    p50: percentile(0.5),
    p95: percentile(0.95),
    errors: n ? traces.filter((t) => t.status >= 400).length / n : null,
    hit: eligible.length
      ? eligible.filter((t) => t.cache === 'hit').length / eligible.length
      : null,
    inr: traces.reduce((a, t) => a + t.inr, 0),
  }
}
export const samples = z
  .array(z.object({ input: z.string().min(1).max(200), expected: z.string().min(1).max(50) }))
  .min(1)
  .max(12)
export const dataset = [
  { input: 'Missing item', expected: 'review' },
  { input: 'Request filed late', expected: 'decline' },
  { input: 'Damaged packaging', expected: 'review' },
  { input: 'Changed my mind', expected: 'decline' },
]
export function startEval(
  g: Gateway,
  team: string,
  versions: number[],
  cases: z.infer<typeof samples>
) {
  const db = g.db
  const prompts = versions.map((i) => db.all('SELECT * FROM prompts WHERE version=?', i)[0])
  if (
    prompts.some((p) => !p) ||
    ![1, 2].includes(versions.length) ||
    new Set(versions).size !== versions.length
  )
    return
  const job = {
    id: crypto.randomUUID(),
    team,
    status: 'queued',
    cases: protect(cases).value,
    versions,
    mode: g.mode,
    started: Date.now(),
    prompts: prompts.map(({ version, body }) => ({ version, body })),
    results: [] as any[],
  }
  db.job(job)
  db.defer(async () => {
    try {
      job.status = 'running'
      db.job(job)
      for (const prompt of prompts)
        for (const model of providers) {
          const result = {
            version: prompt.version,
            model,
            correct: 0,
            errors: 0,
            invalid: 0,
            ms: 0,
            inr: 0,
            ids: [] as string[],
            answers: [] as string[],
          }
          for (const row of job.cases) {
            const start = performance.now()
            const res = await g.handle(
              db.internal(team),
              {
                model,
                temperature: 0,
                max_tokens: 128,
                messages: [
                  { role: 'system', content: prompt.body.replaceAll('{{case}}', () => row.input) },
                  { role: 'user', content: row.input },
                ],
              },
              '',
              'Eval v' + prompt.version,
              true
            )
            result.ms += performance.now() - start
            result.ids.push(res.headers.get('x-request-id')!)

            const data: any = await res.json()
            if (data.usage)
              result.inr += cost(model, data.usage.prompt_tokens, data.usage.completion_tokens)
            const answer = String(data.choices?.[0]?.message?.content ?? '').trim()
            result.answers.push(protect(answer).value.slice(0, 120))
            if (!job.cases.some((c) => c.expected.trim().toLowerCase() === answer.toLowerCase()))
              result.invalid++
            if (!res.ok) result.errors++
            else if (answer.toLowerCase() === row.expected.trim().toLowerCase()) result.correct++
          }
          result.ms /= job.cases.length
          job.results.push(result)
          db.job(job)
        }
      job.status = job.results.some((r) => r.errors) ? 'partial' : 'complete'
    } catch {
      job.status = 'failed'
    }
    db.job(job)
  })
  return job
}
export async function refund(
  g: Gateway,
  team: string,
  orderId: string,
  provider?: Provider,
  exercise?: { syntheticEmail: string; chaos: 'fail-provider=groq' }
) {
  if (exercise && (g.mode !== 'simulation' || provider)) throw Error('Simulation only')
  const db = g.db,
    ids: string[] = []
  const prompt = db.all('SELECT * FROM prompts WHERE active=1')[0]
  const order = db.all('SELECT * FROM orders WHERE id=?', orderId)[0]
  if (!order) return { decision: undefined, reference: undefined, error: 'Unknown order', ids }
  const messages: any[] = [
    {
      role: 'system',
      content:
        'Use resolve_refund once for the requested order. Summarize its outcome without making new promises. Triage guidance: ' +
        prompt.body.replaceAll('{{case}}', () => order.reason),
    },
    {
      role: 'user',
      content:
        'Check refund for ' + order.id + (exercise ? '. Contact ' + exercise.syntheticEmail : ''),
    },
  ]
  const call = async (tools?: any[]) => {
    const res = await g.handle(
      db.internal(team),
      {
        model: provider ?? 'auto',
        messages,
        tools,
        tool_choice: tools ? 'required' : undefined,
        max_tokens: 128,
      },
      exercise?.chaos ?? '',
      'Refund v' + prompt.version,
      !!provider
    )
    ids.push(res.headers.get('x-request-id')!)
    const data: any = await res.json()
    return data.choices?.[0]?.message
  }
  const first = await call([
    {
      type: 'function',
      function: {
        name: 'resolve_refund',
        description: 'Check an order and execute only its authorized synthetic refund',
        parameters: {
          type: 'object',
          properties: { order_id: { type: 'string', enum: [order.id] } },
          required: ['order_id'],
          additionalProperties: false,
        },
      },
    },
  ])
  const tool = first?.tool_calls?.[0]
  let args
  try {
    args = JSON.parse(tool?.function?.arguments)
  } catch {}
  if (
    first?.tool_calls?.length !== 1 ||
    tool?.function?.name !== 'resolve_refund' ||
    !z
      .object({ order_id: z.literal(order.id) })
      .strict()
      .safeParse(args).success
  )
    return {
      decision: undefined,
      reference: undefined,
      error: 'Tool request invalid or gateway unavailable. No refund issued.',
      ids,
    }
  let decision = 'Declined',
    reference = null
  if (order.eligible === 1 && order.amount > 0 && order.amount <= 1000) {
    const inserted = db.run(
      'INSERT OR IGNORE INTO refunds VALUES(?,?,?)',
      team,
      order.id,
      'RF-' + crypto.randomUUID().slice(0, 8)
    )
    reference = db.all(
      'SELECT reference FROM refunds WHERE team=? AND order_id=?',
      team,
      order.id
    )[0].reference
    decision = inserted.changes ? 'Approved' : 'Already refunded'
  }
  const outcome = {
    decision,
    reference,
    amount: reference ? order.amount : 0,
    currency: 'INR',
    reason: order.reason,
  }
  const line =
    decision === 'Approved'
      ? 'The refund was approved.'
      : decision === 'Already refunded'
        ? 'The original refund is still recorded. No new refund was issued.'
        : 'The order does not qualify for a refund.'
  // Keep the summarizer text-only. The decision is immutable and no second tool can be invoked.
  messages.splice(
    0,
    messages.length,
    {
      role: 'system',
      content:
        'Summarize the recorded decision using exactly the matching sentence. Approved: The refund was approved. Declined: The order does not qualify for a refund. Already refunded: The original refund is still recorded. No new refund was issued. Return no amounts, currency or additional text.',
    },
    { role: 'user', content: JSON.stringify(outcome) }
  )
  const summary = await call()
  return {
    ...outcome,
    ids,
    version: prompt.version,
    summaryVerified: !!summary?.content,
    summaryAccepted: typeof summary?.content === 'string' && summary.content.trim() === line,
    summary: line + ' ' + order.reason + '.',
  }
}
