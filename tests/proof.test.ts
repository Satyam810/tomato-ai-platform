import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkProof, checkRecording } from '../server/check.ts'
import { reproduce } from '../server/scenario.ts'
import { api } from '../server/api.ts'
import { installDemo } from '../server/demo.ts'
import { Gateway } from '../server/gateway.ts'
import { Store } from '../server/store.ts'
import { readFileSync } from 'node:fs'

test('four linked receipts prove a masked refund and replay without using the owner store', async () => {
  const db = new Store()
  const gateway = new Gateway(db, async () => {
    throw Error('must not call the owner transport')
  })
  const app = api(gateway, false, false, '', installDemo)
  const post = (headers: Record<string, string>, body?: string) =>
    app.request('/api/demo/proof', { method: 'POST', headers, body })
  const headers = { 'x-tomato-local': 'console' }
  assert.equal((await post({})).status, 403)
  assert.equal((await post(headers, '{"order":"TM-1061"}')).status, 400)
  const res = await post(headers)
  assert.equal(res.status, 200)
  const p = (await res.json()) as Awaited<ReturnType<typeof reproduce>>
  assert.equal(checkProof(p).additionalINR, 0)
  assert.equal(p.reopened, false)
  assert.ok(!JSON.stringify(p).includes('@example.test'))
  assert.ok(!JSON.stringify(p).includes('api_key'))
  assert.equal(db.team('care')!.tokens, 0)
  assert.equal(db.traces().length, 0)
  assert.equal(db.all('SELECT * FROM refunds').length, 0)
  for (const mode of ['real', 'simulation']) {
    const isolated = api(
      new Gateway(db, gateway.send, mode),
      true,
      false,
      '',
      mode === 'real' ? installDemo : undefined
    )
    assert.equal(
      (await isolated.request('/api/demo/proof', { method: 'POST', headers })).status,
      404
    )
  }
})
test('independent verifier rejects altered observations, decisions, usage and ledger rows', async () => {
  const [p, q] = await Promise.all([reproduce(), reproduce()])
  assert.notEqual(p.runId, q.runId)
  assert.notEqual(p.first.ids[0], q.first.ids[0])
  const changes: ((r: typeof p) => void)[] = [
    (r) => {
      r.writes.push({ ...r.writes[0], action: 'DELETE' }, r.writes[0])
    },
    (r) => {
      r.writes[0].action = 'UPDATE'
    },
    (r) => {
      r.runId = q.runId
    },
    (r) => {
      r.first.ids[0] = r.first.ids[1]
    },
    (r) => {
      r.exchanges[0].maskedRequest = 'not masked'
    },
    (r) => {
      r.traces[0].reason = 'example@example.test'
    },
    (r) => {
      r.traces[0].attempts[0].status = 'ok'
    },
    (r) => {
      r.traces[0].mode = 'real'
    },
    (r) => {
      r.exchanges[2].tool!.order = 'TM-1058'
    },
    (r) => {
      r.order.eligible = 0
    },
    (r) => {
      r.replay.decision = 'Approved'
    },
    (r) => {
      r.replay.ledger.push(r.first.ledger[0])
    },
    (r) => {
      r.replay.reference = 'WRONG'
    },
    (r) => {
      r.exchanges[3].summaryInput!.currency = 'USD'
    },
    (r) => {
      r.traces[1].input++
    },
    (r) => {
      r.traces[3].inr = 0
    },
    (r) => {
      r.usage.holds = 1
    },
    (r) => {
      r.usage.tokens++
    },
    (r) => {
      r.first = q.first
    },
  ]
  for (const change of changes) {
    const copy = structuredClone(p)
    change(copy)
    assert.throws(() => checkProof(copy), /Evidence mismatch/)
  }
})
test('historical verifier checks trace coverage, labels, cost and replay caveats', () => {
  const r = JSON.parse(readFileSync('evidence/providers.json', 'utf8'))
  assert.equal(checkRecording(r).requests, 29)
  for (const mutate of [
    (a: any) => a.traces.pop(),
    (a: any) => a.results[0].correct++,
    (a: any) => a.results[1].inr++,
    (a: any) => (a.replayCurrencyMismatch = false),
  ]) {
    const copy = structuredClone(r)
    mutate(copy)
    assert.throws(() => checkRecording(copy))
  }
})
