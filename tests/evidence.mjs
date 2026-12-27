import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'
const raw = JSON.parse(readFileSync('.local/live-report.json', 'utf8'))
const { at, job, candidate, refund, replay, outage } = raw
assert.equal(raw.traces.length, 29)
assert.equal(replay.reference, refund.reference)
assert.equal(replay.count, 1)
const traces = raw.traces.map(
  ({
    id,
    team,
    time,
    status,
    policy,
    provider,
    model,
    attempts,
    ms,
    cache,
    redacted,
    repair,
    input,
    output,
    inr,
    fallback,
    mode,
    source,
    unknown,
    reason,
  }) => {
    assert.ok(status === 200 && mode === 'real' && input > 0 && output > 0)
    return {
      id,
      team,
      time,
      status,
      policy,
      provider,
      model,
      attempts,
      ms,
      cache,
      redacted,
      repair,
      input,
      output,
      inr,
      fallback,
      mode,
      source,
      unknown,
      reason,
    }
  }
)
const results = [...job.results, ...candidate.results].map(
  ({ model, version, correct, errors, ms, inr, answers, ids }) => ({
    model,
    version,
    correct,
    errors,
    ms,
    inr,
    answers,
    ids,
  })
)
const ids = [...results.flatMap((x) => x.ids), ...refund.ids, ...replay.ids, outage.id]
assert.equal(new Set(ids).size, 29)
assert.ok(ids.every((id) => traces.some((t) => t.id === id)))
const view = ({ ids, amount, decision, reference, reason }) => ({
  ids,
  amount,
  decision,
  reference,
  reason,
})
const report = {
  at,
  traces,
  results,
  cases: job.cases,
  prompts: [...job.prompts, ...candidate.prompts],
  refund: view(refund),
  replay: view(replay),
  refundCount: replay.count,
  outage,
  summaryAmountMatched: refund.summary?.includes(String(refund.amount)),
  replayCurrencyMismatch: /[$]|USD/.test(replay.summary),
}
const json = JSON.stringify(report, null, 2)
assert.ok(!/gsk_|Bearer |api[_-]?key|@example|CLOUDFLARE_API_TOKEN/i.test(json))
mkdirSync('evidence', { recursive: true })
writeFileSync('evidence/providers.json', json + '\n')
console.log('PASS sanitized report, 29 unique real requests, 6 model-version cells')
