import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import { Store } from '../server/store.ts'
import { refund } from '../server/apps.ts'
import { Gateway } from '../server/gateway.ts'
import { remote } from '../server/providers.ts'
import { freeConfig, limited } from '../server/free.ts'
import { strict as assert } from 'node:assert'
async function verify() {
  const base = JSON.parse(readFileSync('.local/live-report.json', 'utf8'))
  if (
    process.argv[2] !== '--confirmed-free' ||
    !base.refund?.verified ||
    base.candidate?.status !== 'complete' ||
    base.traces.length !== 26 ||
    !/^[a-z0-9-]+$/.test(base.batch)
  )
    throw Error()
  const db = new Store('.local/live-' + base.batch + '.sqlite')
  const previous = db.all("SELECT * FROM refunds WHERE team='care' AND order_id='TM-1042'")
  if (
    previous.length !== 1 ||
    previous[0].reference !== base.refund.reference ||
    db.all('SELECT * FROM dispatches WHERE status=200').length !== 18
  )
    throw Error()
  const journal = '.local/replay-' + base.batch + '.sqlite'
  writeFileSync(journal, '', { flag: 'wx' })
  const ledger = new Store(journal)
  const send = limited(ledger, remote(freeConfig(), ['cloudflare'], 3), { cloudflare: 3, groq: 0 })
  const gateway = new Gateway(db, send, 'real', 30000, 1)
  const replay = await refund(gateway, 'care', 'TM-1042', 'cloudflare')
  db.flush()
  const count = db.all("SELECT * FROM refunds WHERE team='care' AND order_id='TM-1042'").length
  const verified =
    count === 1 &&
    replay.reference === base.refund.reference &&
    replay.decision === 'Already refunded' &&
    replay.summaryVerified
  console.log('Replay', verified, 'refund rows', count)
  assert.ok(verified)
  const r = await gateway.handle(
    db.internal('care'),
    {
      model: 'groq',
      max_tokens: 96,
      messages: [
        {
          role: 'user',
          content:
            'My email is riya@example.test. Confirm receipt of a synthetic refund query without including personal details. Use one short sentence.',
        },
      ],
    },
    'fail-provider=groq',
    'Synthetic outage'
  )
  const data: any = await r.json()
  db.flush()
  const ids = [...replay.ids, r.headers.get('x-request-id')]
  const traces = db.traces().filter((t) => ids.includes(t.id))
  const t = traces.find((t) => t.source === 'Synthetic outage')
  const answer = String(data?.choices?.[0]?.message?.content ?? '')
  assert.ok(
    r.ok &&
      t?.redacted.EMAIL === 1 &&
      t.fallback &&
      t.provider === 'cloudflare' &&
      answer.length &&
      !answer.includes('@')
  )
  assert.equal(traces.filter((t) => t.status === 200 && t.input && t.output).length, 3)
  console.log(
    'Forced Groq outage → real Workers AI',
    t.status,
    'masked',
    t.redacted.EMAIL,
    'usage',
    t.input,
    t.output
  )
  const report = {
    ...base,
    at: Date.now(),
    traces: [...base.traces, ...traces],
    replay: { ...replay, verified, count },
    outage: { id: t.id, answer: answer.slice(0, 280) },
  }
  writeFileSync('.local/replay.tmp', JSON.stringify(report))
  renameSync('.local/replay.tmp', '.local/live-report.json')
}
verify().catch(() => {
  console.error('Replay check stopped. Inspect the local dispatch journal before any further call.')
  process.exitCode = 1
})
