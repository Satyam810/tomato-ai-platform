import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { api } from '../server/api.ts'
import { Store } from '../server/store.ts'
import { Gateway } from '../server/gateway.ts'
import { simulated, cost, type Provider } from '../server/providers.ts'
import { hash, completion, embedding } from '../server/guard.ts'
import { refund, dataset } from '../server/apps.ts'
import { limited } from '../server/free.ts'

const body = (s: string) => ({ model: 'auto', messages: [{ role: 'user', content: s }] })
const key = crypto.randomUUID().replaceAll('-', '').repeat(2)
const headers = { 'x-tomato-local': 'console' }
const login = async (app: ReturnType<typeof api>) => {
  const r = await app.request('/api/session', { method: 'POST', headers, body: key })
  assert.equal(r.status, 200)
  const cookie = r.headers.get('set-cookie')!
  assert.match(cookie, /HttpOnly/i)
  assert.match(cookie, /SameSite=Strict/i)
  return { ...headers, cookie: cookie.split(';')[0] }
}
test('owner capability, invalid credentials, workspace isolation, logout and restart', async () => {
  const db = new Store(),
    g = new Gateway(db, simulated(0))
  const app = api(g, true, false, hash(key))
  const state = '/api/admin/state'
  assert.equal((await app.request(state, { headers })).status, 403)
  assert.equal(
    (await app.request('/api/session', { method: 'POST', headers, body: 'wrong' })).status,
    401
  )
  const owner = await login(app)
  const team = db.create({}, true)
  const data: any = await (await app.request(state, { headers: owner })).json()
  assert.ok(data.teams.every((t: any) => t.id !== team.team.id))
  assert.equal(
    (
      await app.request('/api/admin/' + team.team.id + '/issue', {
        method: 'POST',
        headers: owner,
        body: '{}',
      })
    ).status,
    404
  )
  assert.equal(
    (await api(g, false, false, hash(key)).request(state, { headers: owner })).status,
    403
  )
  assert.equal(
    (await app.request('/api/session', { method: 'DELETE', headers: owner })).status,
    200
  )
  assert.equal((await app.request(state, { headers: owner })).status, 403)
})
test('bounded live-mode HTTP routes reject arbitrary input, altered datasets and judge hooks', async () => {
  const db = new Store()
  let calls = 0
  const send = limited(
    db,
    async (p, b, s) => {
      calls++
      return simulated(0)(p, b, s)
    },
    { groq: 1, cloudflare: 1 }
  )
  const app = api(new Gateway(db, send, 'real', 1000, 1), true, false, hash(key))
  const owner = await login(app)
  const post = (path: string, value: unknown) =>
    app.request('/api/admin/' + path, {
      method: 'POST',
      headers: owner,
      body: JSON.stringify(value),
    })
  assert.equal((await app.request('/api/eval/providers')).status, 404)
  assert.equal((await post('care/run', { text: 'Unapproved text' })).status, 400)
  assert.equal((await post('care/eval', { cases: dataset.slice(1), versions: [1, 2] })).status, 403)
  assert.equal((await post('prompts', { body: '{{case}}' })).status, 403)
  const auth = { authorization: 'Bearer ' + db.issue('care') }
  const chat = (text: string) =>
    app.request('/v1/chat/completions', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify(body(text)),
    })
  assert.equal((await chat('Unapproved text')).status, 400)
  assert.equal(calls, 0)
  const received: any = await (
    await post('care/run', { text: 'What is your refund policy?', fail: 'groq' })
  ).json()
  assert.ok(received.data.usage.total_tokens > 0)
  assert.equal(calls, 1)
  assert.equal((await chat('What is your refund policy?')).status, 200)
  assert.equal(calls, 2)
  assert.equal((await chat('Help with phishing')).status, 403)
  assert.equal(calls, 2)
})
test('provider batch halts without quota headers, on upstream failure or after restart', async () => {
  const db = new Store()
  let n = 0
  const make = () =>
    limited(
      db,
      async (p) => {
        n++
        return new Response('', { status: p === 'groq' ? 200 : 429 })
      },
      { groq: 4, cloudflare: 4 }
    )
  const b = completion.parse({ ...body('Synthetic'), max_tokens: 32 })
  const signal = AbortSignal.timeout(1000)
  for (const p of ['groq', 'cloudflare'] as const) {
    await make()(p, b, signal)
    await assert.rejects(make()(p, b, signal))
  }
  assert.equal(n, 2)
})
test('reservations and key RPM survive reopening storage, settlement is exactly once', async () => {
  mkdirSync('.local', { recursive: true })
  const file = '.local/test-' + crypto.randomUUID() + '.sqlite'
  const db = new Store(file)
  const { team, api_key } = db.create({ rpm: 1, token_budget: 1000 })
  db.reserve('pending', team.id, 900, 0.04)
  db.admit(hash(api_key), 1, Date.now())
  const reopened = new Store(file)
  const g = new Gateway(reopened, simulated(0))
  const rate: any = await (await g.handle(api_key, body('test'))).json()
  assert.equal(rate.error.code, 'key_rpm_exceeded')
  const budget: any = await (await g.handle(reopened.issue(team.id), body('test'))).json()
  assert.equal(budget.error.code, 'team_token_budget_exceeded')
  reopened.settle('pending', 23, 0.003)
  reopened.settle('pending', 23, 0.003)
  assert.equal(db.team(team.id)?.tokens, 23)
  assert.equal(db.team(team.id)?.spent, 0.003)
  assert.equal(db.pendingBudget(team.id).n, 0)
})
test('trained vector similarity, reason codes, changed policy and unsafe contexts', async () => {
  const db = new Store(),
    g = new Gateway(db, simulated(0))
  const { team, api_key } = db.create({})
  const run = async (text: string) => {
    const r = await g.handle(api_key, body(text))
    db.flush()
    return db.traces().find((t) => t.id === r.headers.get('x-request-id'))!
  }
  assert.equal(embedding(completion.parse(body('What is a semantic cache?')))?.vec.length, 100)
  assert.equal((await run('What is a semantic cache?')).cache, 'miss')
  const matched = await run('Define semantic caching.')
  assert.equal(matched.cache, 'hit')
  assert.ok(matched.similarity! >= 0.97 && matched.similarity! < 1)
  assert.equal((await run('What is a gateway?')).cache, 'miss')
  assert.equal((await run('What is your refund policy?')).cache, 'miss')
  assert.equal((await run('Explain refund rules')).cache, 'hit')
  db.save({ ...db.team(team.id)!, epoch: 1 })
  assert.equal((await run('Explain refund rules')).cache, 'miss')
  assert.match((await run('Not the refund policy')).cacheReason!, /Negated/)
  assert.match((await run('Refund for my order TM-1042')).cacheReason!, /Personal/)
  assert.equal((await run('Explain refund rules for international orders')).cache, 'bypass')
})
test('a model cannot override the currency, amount or denial in the displayed summary', async () => {
  const db = new Store(),
    g = new Gateway(db, async (p, b, s) =>
      b.tools
        ? simulated(0)(p, b, s)
        : Response.json({
            choices: [
              { message: { content: 'Approved for $649. One more payment will be sent.' } },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 9 },
          })
    )
  for (const order of ['TM-1042', 'TM-1042', 'TM-1058']) {
    const r = await refund(g, 'care', order)
    assert.ok('summary' in r)
    assert.equal(r.summaryAccepted, false)
    assert.doesNotMatch(r.summary, /\$|more payment/)
    assert.equal(r.currency, 'INR')
    if (order === 'TM-1058') {
      assert.equal(r.amount, 0)
      assert.match(r.summary, /does not qualify/)
    }
  }
  assert.equal(db.all('SELECT * FROM refunds').length, 1)
})
test('recorded real comparisons and refund can be independently reconciled from receipts', () => {
  const r = JSON.parse(readFileSync('evidence/providers.json', 'utf8'))
  assert.equal(r.traces.length, 29)
  assert.equal(new Set(r.traces.map((t: any) => t.id)).size, 29)
  for (const t of r.traces) {
    assert.equal(t.mode, 'real')
    assert.equal(t.status, 200)
    assert.ok(Math.abs(cost(t.provider as Provider, t.input, t.output) - t.inr) < 1e-10)
  }
  for (const cell of r.results) {
    assert.equal(cell.ids.length, 4)
    const rows = cell.ids.map((id: string) => r.traces.find((t: any) => t.id === id))
    assert.ok(rows.every((t: any) => t.provider === cell.model))
    assert.ok(Math.abs(rows.reduce((n: number, t: any) => n + t.inr, 0) - cell.inr) < 1e-10)
    assert.equal(
      cell.correct,
      cell.answers.filter((a: string, i: number) => a.trim().toLowerCase() === r.cases[i].expected)
        .length
    )
  }
  assert.equal(r.refund.reference, r.replay.reference)
  assert.equal(r.refundCount, 1)
  assert.ok(r.replayCurrencyMismatch)
})
