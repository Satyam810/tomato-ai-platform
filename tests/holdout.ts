import assert from 'node:assert/strict'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { Gateway } from '../server/gateway.ts'
import { Store } from '../server/store.ts'
import { hash } from '../server/guard.ts'
import { startEval } from '../server/apps.ts'
import { simulated, sleep, catalog } from '../server/providers.ts'
import type { Provider } from '../server/providers.ts'

type Example = { id: string; language: string; category: string; input: string }
const h: { id: string; versions: number[]; labels: Record<string, string>; cases: Example[] } =
  JSON.parse(readFileSync('evidence/holdout.json', 'utf8'))
const digest = hash(JSON.stringify(h))
assert.equal(
  digest,
  'af2840f483bcfb9e0b0af5da404aa0719db8e11de4bab24b5372ecf2da55fd64',
  'H1 manifest changed'
)
const prior = JSON.parse(readFileSync('evidence/providers.json', 'utf8'))
const samples = h.cases.map((c) => ({ input: c.input, expected: h.labels[c.category] }))
assert.equal(new Set(samples.map((c) => c.input)).size, 24)
assert.ok(samples.every((c) => !prior.cases.some((d: Example) => d.input === c.input)))
const db = new Store()
const { team } = db.create({ rpm: 150 }, false, 'holdout', false)
const send = simulated(1)
let observed = 0
const g = new Gateway(
  db,
  async (p, b, s) => {
    const ix = observed++ % samples.length
    const version = h.versions[Math.floor((observed - 1) / 48)]
    const template = prior.prompts.find((v: { version: number }) => v.version === version).body
    assert.deepEqual(b.messages, [
      { role: 'system', content: template.replaceAll('{{case}}', samples[ix].input) },
      { role: 'user', content: samples[ix].input },
    ])
    assert.equal(b.temperature, 0)
    assert.equal(b.max_tokens, 128)
    return send(p, b, s)
  },
  'simulation',
  15000,
  1
)
const job = startEval(g, team.id, h.versions, samples)!
assert.deepEqual(
  job.prompts,
  prior.prompts.filter((v: { version: number }) => h.versions.includes(v.version))
)
const limit = Date.now() + 30000
while (['queued', 'running'].includes(job.status) && Date.now() < limit) await sleep(20)
db.flush()
assert.equal(job.status, 'complete')
assert.equal(job.results.length, 4)
assert.equal(observed, 96)
const traces = db.traces()
assert.equal(traces.length, 96)
const seen = new Set<string>()
const cells = job.results.map(
  (r: {
    version: number
    model: Provider
    ids: string[]
    answers: string[]
    correct: number
    inr: number
  }) => {
    const rows = h.cases.map((c, i) => {
      const id = r.ids[i]
      assert.ok(!seen.has(id))
      seen.add(id)
      const t = traces.find((t) => t.id === id)!
      assert.equal(t.source, 'Eval v' + r.version)
      assert.equal(t.mode, 'simulation')
      assert.equal(t.cache, 'bypass')
      assert.equal(t.fallback, false)
      assert.equal(t.attempts.length, 1)
      assert.equal(t.provider, r.model)
      assert.equal(t.model, catalog[r.model].model)
      const expected = samples[i].expected,
        answer = r.answers[i].trim().toLowerCase()
      const error = t.status !== 200
      const invalid = !error && !['review', 'decline'].includes(answer)
      const correct = !error && answer === expected
      return {
        ...c,
        expected,
        answer,
        correct,
        error,
        invalid,
        missedReview: !correct && expected === 'review',
        trace: id,
        ms: t.ms,
        inputTokens: t.input,
        outputTokens: t.output,
        referenceINR: t.inr,
      }
    })
    function metrics(items: typeof rows) {
      return {
        n: items.length,
        correct: items.filter((c) => c.correct).length,
        missedReview: items.filter((c) => c.missedReview).length,
        invalid: items.filter((c) => c.invalid).length,
        errors: items.filter((c) => c.error).length,
        meanMs: items.reduce((a, c) => a + c.ms, 0) / items.length,
        tokens: items.reduce((a, c) => a + c.inputTokens + c.outputTokens, 0),
        referenceINR: items.reduce((a, c) => a + c.referenceINR, 0),
      }
    }
    const slices = (field: 'language' | 'category') =>
      Object.fromEntries(
        [...new Set(rows.map((c) => c[field]))].map((k) => [
          k,
          metrics(rows.filter((c) => c[field] === k)),
        ])
      )
    const summary = metrics(rows)
    assert.equal(r.correct, summary.correct)
    assert.ok(Math.abs(r.inr - summary.referenceINR) < 1e-9)
    return {
      version: r.version,
      route: r.model,
      summary,
      language: slices('language'),
      category: slices('category'),
      rows,
    }
  }
)
assert.equal(seen.size, 96)
assert.equal(new Set(cells.map((c) => c.route + c.version)).size, 4)
assert.equal(
  db.team(team.id)!.tokens,
  cells.reduce((n, c) => n + c.summary.tokens, 0)
)
assert.equal(db.pendingBudget(team.id).n, 0)
mkdirSync('.local', { recursive: true })
writeFileSync(
  '.local/holdout.json',
  JSON.stringify(
    { manifest: digest, mode: 'simulation', prompts: job.prompts, cells, traces },
    null,
    2
  )
)
console.log('H1 SIMULATION ONLY — checks plumbing and scoring. No model quality inference.')
console.table(cells.map(({ version, route, summary }) => ({ version, route, ...summary })))
console.log('PASS 96 pinned simulations, .local/holdout.json. Live SKIPPED.')
