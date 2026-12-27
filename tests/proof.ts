import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { checkProof, checkRecording } from '../server/check.ts'
import type { Proof } from '../server/scenario.ts'

const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'))
function show(p: Proof) {
  const totals = checkProof(p)
  console.log('PASS simulation', p.runId)
  console.log('  Masked tool input:', p.exchanges[0].maskedRequest)
  for (const [i, t] of p.traces.entries()) {
    console.log(
      ' ',
      i < 2 ? 'First ' : 'Replay',
      i % 2 ? 'summary' : 'tool   ',
      t.id,
      t.attempts.map((a) => a.provider + ' ' + a.status).join(' -> '),
      t.input + ' in / ' + t.output + ' out'
    )
  }
  console.log(
    '  TM-1042',
    p.first.reference,
    'approved INR',
    totals.refundINR,
    '| replay',
    p.replay.reference,
    'additional INR',
    totals.additionalINR,
    '| one mock ledger row'
  )
  console.log(
    '  Settled',
    totals.tokens,
    'simulated tokens, reference INR',
    totals.referenceINR.toFixed(9),
    '| no provider spend'
  )
}
const file = process.argv[2]
if (file) {
  show(read(file))
  console.log(
    'PASS exported JSON consistency only. Run npm run proof without a path for an independent execution.'
  )
} else {
  const { reproduce } = await import('../server/scenario.ts')
  mkdirSync('.local', { recursive: true })
  const dir = mkdtempSync(join('.local', 'proof-'))
  const database = join(dir, 'run.sqlite'),
    report = join(dir, 'proof.json')
  const proof = await reproduce(database)
  writeFileSync(report, JSON.stringify(proof, null, 2) + '\n', { flag: 'wx' })
  const saved: Proof = read(report)
  show(saved)
  assert.equal(saved.reopened, true)
  // Inspect persisted tables directly, bypassing the app's repository and UI.
  const db = new DatabaseSync(database, { readOnly: true })
  try {
    const rows = (sql: string) =>
      db
        .prepare(sql)
        .all()
        .map((row) => ({ ...row }))
    assert.deepEqual(
      rows('SELECT team,order_id,reference,amount FROM refunds JOIN orders ON order_id=id'),
      saved.replay.ledger
    )
    assert.deepEqual(
      rows('SELECT data FROM traces ORDER BY rowid').map((row) => JSON.parse(String(row.data))),
      saved.traces
    )
    assert.deepEqual(rows('SELECT * FROM refund_writes ORDER BY rowid'), [
      { action: 'INSERT', team: 'care', order_id: 'TM-1042', reference: saved.first.reference },
    ])
    assert.deepEqual(rows('SELECT COUNT(*) AS n FROM holds'), [{ n: 0 }])
    assert.deepEqual(
      rows(
        "SELECT json_extract(data,'$.tokens') AS tokens,json_extract(data,'$.spent') AS referenceINR FROM teams WHERE id='care'"
      ),
      [{ tokens: saved.usage.tokens, referenceINR: saved.usage.referenceINR }]
    )
  } finally {
    db.close()
  }
  console.log(
    'PASS reopened SQLite, one INSERT, no UPDATE or DELETE, direct ledger, trace and usage queries:',
    dir
  )
}
const r = checkRecording(read('evidence/providers.json'))
console.log(
  'PASS separate historical record:',
  r.requests,
  'receipts, reference INR',
  r.referenceINR.toFixed(9)
)
console.log(
  'Recorded replay had a currency error. No network calls or provider provenance verification.'
)
