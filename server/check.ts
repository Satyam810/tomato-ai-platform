// Pure verifier. No runtime import of the gateway, its tariffs, refund logic or storage.
import type { Proof } from './scenario.ts'

function requireFact(value: unknown, label: string): asserts value {
  if (!value) throw Error('Evidence mismatch — ' + label)
}
function money(actual: number, expected: number) {
  return Number.isFinite(actual) && Math.abs(actual - expected) < 1e-10
}
function metered(t: {
  provider: string
  model: string
  input: number
  output: number
  inr: number
  status: number
  unknown: boolean
}) {
  const groq = t.provider === 'groq'
  requireFact(
    (groq || t.provider === 'cloudflare') &&
      t.model === (groq ? 'openai/gpt-oss-20b' : '@cf/meta/llama-3.3-70b-instruct-fp8-fast'),
    'model'
  )
  requireFact(
    t.status === 200 &&
      t.unknown === false &&
      [t.input, t.output].every((n) => Number.isSafeInteger(n) && n > 0),
    'usage'
  )
  const inr = (85 * ((groq ? 0.17 : 0.293) * t.input + (groq ? 0.36 : 2.253) * t.output)) / 1e6
  requireFact(money(t.inr, inr), 'reference INR')
  return inr
}
type Route = {
  provider: string
  fallback: boolean
  attempts: { provider: string; status: string }[]
}
function fallback(t: Route) {
  const [a, b] = t.attempts
  requireFact(
    t.fallback === true &&
      t.provider === 'cloudflare' &&
      t.attempts.length === 2 &&
      a.provider === 'groq' &&
      a.status === 'chaos' &&
      b.provider === 'cloudflare' &&
      b.status === 'ok',
    'injected Groq failure and Cloudflare recovery'
  )
}
export function checkProof(p: Proof) {
  requireFact(
    p.format === 'tomato.refund.v1' &&
      p.mode === 'simulation' &&
      p.runId === p.first.ids[0] &&
      typeof p.reopened === 'boolean' &&
      /^[a-f0-9-]{36}$/.test(p.runId),
    'simulation identity'
  )
  requireFact(!/[\w.+%-]+@[\w.-]+\.[a-z]{2,}/i.test(JSON.stringify(p)), 'email in export')
  requireFact(
    p.order.id === 'TM-1042' &&
      p.order.amount === 649 &&
      p.order.eligible === 1 &&
      p.order.reason === 'Damaged on delivery',
    'order authorization'
  )
  const { first, replay } = p
  requireFact(
    p.before.length === 0 &&
      first.decision === 'Approved' &&
      replay.decision === 'Already refunded',
    'approval and replay'
  )
  requireFact(
    first.ids.length === 2 &&
      replay.ids.length === 2 &&
      p.exchanges.length === 4 &&
      p.traces.length === 4,
    'four calls'
  )
  const [write] = p.writes
  requireFact(
    p.writes.length === 1 &&
      write.action === 'INSERT' &&
      write.team === 'care' &&
      write.order_id === p.order.id &&
      write.reference === first.reference,
    'exactly one committed ledger insert and no changes'
  )
  const ids = [...first.ids, ...replay.ids]
  requireFact(
    ids.every((id) => /^[a-f0-9-]{36}$/.test(id)) && new Set(ids).size === 4,
    'distinct trace IDs'
  )
  for (const result of [first, replay]) {
    requireFact(
      result.currency === 'INR' &&
        result.amount === p.order.amount &&
        result.reference === first.reference &&
        /^RF-[a-f0-9]{8}$/.test(result.reference),
      'refund reference and currency'
    )
    const [row] = result.ledger
    requireFact(
      result.ledger.length === 1 &&
        row.team === 'care' &&
        row.order_id === p.order.id &&
        row.reference === result.reference &&
        row.amount === result.amount,
      'one matching ledger entry'
    )
  }
  let tokens = 0,
    inr = 0
  for (const [i, id] of ids.entries()) {
    const t = p.traces[i],
      x = p.exchanges[i],
      outcome = i < 2 ? first : replay
    requireFact(
      t.id === id &&
        x.id === id &&
        t.team === 'care' &&
        t.mode === 'simulation' &&
        t.source === 'Refund v1' &&
        t.cache === 'bypass' &&
        t.policy === 'cheapest',
      'trace correlation'
    )
    fallback(t)
    requireFact(
      x.provider === t.provider &&
        x.model === t.model &&
        x.input === t.input &&
        x.output === t.output,
      'transport and trace agreement'
    )
    if (i % 2 === 0) {
      requireFact(
        t.redacted.EMAIL === 1 &&
          x.maskedRequest === 'Check refund for TM-1042. Contact [EMAIL]' &&
          !x.summaryInput,
        'provider masking'
      )
      requireFact(
        x.tool?.name === 'resolve_refund' && x.tool.order === p.order.id,
        'authorized tool'
      )
    } else {
      const s = x.summaryInput
      requireFact(
        !x.tool &&
          !x.maskedRequest &&
          Object.keys(t.redacted).length === 0 &&
          s &&
          s.decision === outcome.decision &&
          s.reference === outcome.reference &&
          s.currency === 'INR' &&
          s.amount === outcome.amount,
        'summary received ledger facts'
      )
    }
    inr += metered(t)
    tokens += t.input + t.output
  }
  requireFact(
    p.usage.holds === 0 && p.usage.tokens === tokens && money(p.usage.referenceINR, inr),
    'settled usage'
  )
  return {
    tokens,
    referenceINR: inr,
    refundINR: first.ledger[0].amount,
    additionalINR: replay.ledger[0].amount - first.ledger[0].amount,
  }
}

// Historical runs had separate outage and refund requests. Check their internal
// consistency without suggesting that a JSON file proves network provenance.
export function checkRecording(r: typeof import('../evidence/providers.json')) {
  const ids = [r.outage.id, ...r.refund.ids, ...r.replay.ids, ...r.results.flatMap((v) => v.ids)]
  requireFact(
    ids.length === 29 && new Set(ids).size === 29 && r.traces.length === 29,
    'recorded coverage'
  )
  const rows = ids.map((id) => r.traces.find((t) => t.id === id)!)
  let total = 0
  for (const t of rows) {
    requireFact(t?.mode === 'real' && t.team === 'care', 'recorded trace')
    total += metered(t)
  }
  fallback(rows[0])
  requireFact(
    rows[0].redacted.EMAIL === 1 &&
      r.refund.ids.length === 2 &&
      r.replay.ids.length === 2 &&
      rows.slice(1, 5).every((t) => t.provider === 'cloudflare' && !t.fallback),
    'separate recorded runs'
  )
  requireFact(
    r.refundCount === 1 &&
      r.refund.decision === 'Approved' &&
      r.replay.decision === 'Already refunded' &&
      r.refund.reference === r.replay.reference &&
      r.refund.amount === 649 &&
      r.replay.amount === 649 &&
      r.replayCurrencyMismatch === true,
    'recorded refund and currency caveat'
  )
  requireFact(
    r.cases.length === 4 &&
      r.results.length === 6 &&
      new Set(r.results.map((v) => v.model + v.version)).size === 6,
    'evaluation matrix'
  )
  for (const v of r.results) {
    const receipts = v.ids.map((id) => rows.find((t) => t.id === id)!)
    requireFact(
      [1, 2, 3].includes(v.version) &&
        receipts.length === 4 &&
        receipts.every(
          (t) => t.provider === v.model && !t.fallback && t.source === 'Eval v' + v.version
        ) &&
        money(
          v.inr,
          receipts.reduce((a, t) => a + t.inr, 0)
        ),
      'recorded comparison'
    )
    requireFact(
      v.answers.length === 4 &&
        v.correct ===
          r.cases.filter((c, i) => v.answers[i].trim().toLowerCase() === c.expected).length,
      'exact labels'
    )
  }
  return { requests: rows.length, referenceINR: total }
}
