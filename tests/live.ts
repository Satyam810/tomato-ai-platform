import { writeFileSync, mkdirSync, existsSync, renameSync } from 'node:fs'
import { Store } from '../server/store.ts'
import { dataset, refund, startEval } from '../server/apps.ts'
import { Gateway } from '../server/gateway.ts'
import { catalog, sleep } from '../server/providers.ts'
import { freeTransport } from '../server/free.ts'

async function main() {
  const batch = process.argv[2]
  if (!/^[a-z0-9-]{5,36}$/.test(batch ?? '') || process.argv[3] !== '--confirmed-free')
    throw Error()
  mkdirSync('.local', { recursive: true })
  const file = '.local/live-' + batch + '.sqlite'
  if (existsSync(file)) throw Error()
  writeFileSync(file, '', { flag: 'wx' })
  const db = new Store(file)
  db.db.exec('PRAGMA synchronous=FULL')
  const g = new Gateway(db, freeTransport(db), 'real', 30000, 1)
  const team = 'care'
  const result = await refund(g, team, 'TM-1042', 'cloudflare')
  db.flush()
  const toolRows = db.traces().filter((t) => result.ids.includes(t.id))
  const ok =
    result.decision === 'Approved' &&
    result.amount === 649 &&
    result.summaryVerified &&
    toolRows.length === 2 &&
    toolRows.every((t) => t.status === 200 && t.provider === 'cloudflare' && t.input && t.output)
  const refundRecord = { ...result, verified: !!ok }
  console.log('Cloudflare refund', {
    ok: !!ok,
    steps: toolRows.reverse().map((t) => [t.status, t.input, t.output]),
    decision: result.decision,
    summary: 'summaryVerified' in result && result.summaryVerified,
    mentionsAmount: 'summary' in result && result.summary.includes('649'),
  })
  function save() {
    db.flush()
    const snapshot = {
      batch,
      at: Date.now(),
      catalog,
      refund: refundRecord,
      traces: db.traces(),
      job: db.jobs()[0] ?? null,
    }
    writeFileSync('.local/live-report.tmp', JSON.stringify(snapshot))
    renameSync('.local/live-report.tmp', '.local/live-report.json')
  }
  save()
  const job = startEval(g, team, [1, 2], dataset)!
  while (job.status === 'queued' || job.status === 'running') {
    await sleep(250)
    save()
  }
  save()
  const rows = db.all(
    'SELECT provider,status,count(*) AS calls FROM dispatches GROUP BY provider,status'
  )
  console.log(
    'Dispatches',
    rows.map((r) => [r.provider, r.status, r.calls])
  )
  const last = db.all(
    "SELECT tokens,requests FROM dispatches WHERE provider='groq' ORDER BY id DESC LIMIT 1"
  )[0]
  console.log('Groq quota after', last?.tokens, last?.requests)
  console.log('Comparison', job.status)
  for (const row of job.results)
    console.log(
      JSON.stringify({
        model: row.model,
        version: row.version,
        correct: row.correct,
        of: dataset.length,
        errors: row.errors,
        ms: row.ms,
        inr: row.inr,
        labels: row.answers.map((v: string) =>
          ['review', 'decline'].includes(v.toLowerCase()) ? v.toLowerCase() : 'other'
        ),
      })
    )
  if (!ok || job.status !== 'complete' || db.traces().length !== 18) process.exitCode = 1
}
main().catch(() => {
  console.error('Live run stopped. Check configuration, batch reservation and quota.')
  process.exitCode = 1
})
