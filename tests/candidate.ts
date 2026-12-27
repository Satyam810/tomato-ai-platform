import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import { Store } from '../server/store.ts'
import { dataset, startEval } from '../server/apps.ts'
import { Gateway } from '../server/gateway.ts'
import { sleep, remote } from '../server/providers.ts'
import { freeConfig, limited } from '../server/free.ts'
import { candidate } from '../server/prompts.ts'
async function compare() {
  const base = JSON.parse(readFileSync('.local/live-report.json', 'utf8'))
  if (
    process.argv[2] !== '--confirmed-free' ||
    !base.refund?.verified ||
    base.job?.status !== 'complete' ||
    base.traces?.length !== 18 ||
    JSON.stringify(base.job.cases) !== JSON.stringify(dataset)
  )
    throw Error()
  const source = new Store('.local/live-' + base.batch + '.sqlite')
  const previous = source.all(
    "SELECT * FROM dispatches WHERE provider='groq' ORDER BY id DESC LIMIT 1"
  )[0]
  if (
    !previous ||
    previous.status !== 200 ||
    previous.requests < 4 ||
    previous.tokens < 4000 ||
    Date.now() - previous.sent < 61000
  )
    throw Error()
  const file = '.local/candidate-' + base.batch + '.sqlite'
  writeFileSync(file, '', { flag: 'wx' })
  const db = new Store(file)
  db.db.exec('PRAGMA synchronous=FULL')
  db.run('INSERT OR IGNORE INTO prompts VALUES(3,?,0)', candidate)
  const send = limited(db, remote(freeConfig(), ['groq', 'cloudflare'], 4), {
    groq: 4,
    cloudflare: 4,
  })
  const gateway = new Gateway(db, send, 'real', 30000, 1)
  const job = startEval(gateway, 'care', [3], dataset)!
  while (['running', 'queued'].includes(job.status)) await sleep(250)
  db.flush()
  console.log('Candidate', job.status)
  for (const r of job.results)
    console.log({
      model: r.model,
      correct: r.correct,
      invalid: r.invalid,
      errors: r.errors,
      ms: r.ms,
      inr: r.inr,
    })
  const report = {
    ...base,
    candidate: db.jobs()[0],
    traces: [...base.traces, ...db.traces()],
    at: Date.now(),
  }
  writeFileSync('.local/candidate.tmp', JSON.stringify(report))
  renameSync('.local/candidate.tmp', '.local/live-report.json')
  if (job.status !== 'complete' || db.traces().length !== 8) process.exitCode = 1
}
compare().catch(() => {
  console.error('Candidate stopped. Verify quota, rate window, report and reserved batch.')
  process.exitCode = 1
})
