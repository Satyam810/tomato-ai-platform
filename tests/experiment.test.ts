import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Gateway } from '../server/gateway.ts'
import { api } from '../server/api.ts'
import { Store } from '../server/store.ts'
import { hash } from '../server/guard.ts'
import { randomBytes, randomUUID } from 'node:crypto'
import { reply } from './http-fixture.ts'
import { simulated } from '../server/providers.ts'
import { online } from '../server/experiment.ts'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, mkdirSync } from 'node:fs'

test('owner opt-in, sticky routing across restart, no subject leakage, exclusions, stop and restart', async () => {
  mkdirSync('.local', { recursive: true })
  const file = mkdtempSync('.local/ab-') + '/state.sqlite'
  let db = new Store(file)
  const a = db.create({ rpm: 500 }),
    b = db.create({ rpm: 500 }),
    judge = db.create({}, true)
  const secret = randomBytes(32).toString('hex')
  let calls = 0
  const seen: string[] = []
  const create = () =>
    api(
      new Gateway(db, async (p, body, signal) => {
        calls++
        seen.push(JSON.stringify(body))
        if (body.stream) return simulated(0)(p, body, signal)
        return reply(p)
      }),
      true,
      false,
      hash(secret)
    )
  let app = create()
  const local = { 'x-tomato-local': 'console' }
  const login = async () => {
    const res = await app.request('/api/session', { method: 'POST', headers: local, body: secret })
    return { ...local, cookie: res.headers.get('set-cookie')!.split(';')[0] }
  }
  let auth = await login()
  const control = (id: string, active: boolean, headers: Record<string, string> = auth) =>
    app.request('/api/admin/' + id + '/experiment', {
      method: 'POST',
      headers,
      body: JSON.stringify({ active }),
    })
  const send = async (key: string, id?: string, model = 'auto', stream = false) => {
    const res = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + key, ...(id ? { 'x-tomato-subject': id } : {}) },
      body: JSON.stringify({
        model,
        stream,
        messages: [{ role: 'user', content: 'What is your refund policy?' }],
      }),
    })
    const body = await res.text()
    if (stream) assert.match(body, /\[DONE\]/)
    return {
      arm: res.headers.get('x-tomato-variant'),
      run: res.headers.get('x-tomato-experiment'),
      cache: res.headers.get('x-tomato-cache'),
      provider: res.headers.get('x-tomato-provider'),
      status: res.status,
    }
  }
  const subjects = Array.from({ length: 64 }, () => randomUUID())
  assert.equal((await control(a.team.id, true, local)).status, 403)
  assert.equal((await control(judge.team.id, true)).status, 404)
  assert.equal((await send(a.api_key, subjects[0])).arm, null)
  for (const t of [a, b]) assert.equal((await control(t.team.id, true)).status, 200)
  const original = db.team(a.team.id)!.experiment!.id
  assert.equal((await send(a.api_key, 'not-a-uuid')).status, 400)
  assert.equal((await send(a.api_key)).arm, null)
  assert.equal((await send(a.api_key, subjects[0], 'groq')).arm, null)
  assert.equal((await send(judge.api_key, subjects[0])).arm, null)
  assert.equal((await send(a.api_key, subjects[0], 'unknown')).arm, null)
  const before = calls,
    arms = []
  for (const id of subjects) {
    const a1 = await send(a.api_key, id)
    assert.equal(a1.cache, 'bypass')
    assert.equal(a1.run, original)
    assert.equal(a1.provider, a1.arm === 'A' ? 'groq' : 'cloudflare')
    arms.push(a1.arm)
  }
  assert.equal(calls - before, 64)
  assert.deepEqual(new Set(arms), new Set(['A', 'B']))
  db.flush()
  ;(db.db as DatabaseSync).close()
  db = new Store(file)
  app = create()
  auth = await login()
  const key = db.issue(a.team.id)
  let changed = 0
  for (const [i, id] of subjects.entries()) {
    const repeated = await send(key, id.toUpperCase(), 'auto', i === 0)
    assert.equal(repeated.run, original)
    assert.equal(repeated.arm, arms[i])
    if ((await send(b.api_key, id)).arm !== arms[i]) changed++
  }
  assert.ok(changed > 0)
  db.flush()
  const state: any = await (await app.request('/api/admin/state', { headers: auth })).json()
  const cells = state.teams.find((t: any) => t.id === a.team.id).online
  for (const row of cells) {
    assert.equal(row.n, 2 * arms.filter((arm) => arm === row.arm).length)
    assert.equal(row.n, row.primarySuccess)
  }
  const serialized = JSON.stringify([state, seen]).toLowerCase()
  assert.ok(subjects.every((id) => !serialized.includes(id)))
  assert.equal((await control(a.team.id, false)).status, 200)
  assert.equal((await send(a.api_key, subjects[0])).arm, null)
  await control(a.team.id, true)
  assert.notEqual(db.team(a.team.id)!.experiment!.id, original)
  assert.equal(
    online(db.team(a.team.id)!, db.traces(), 'simulation')!.reduce((n, r) => n + r.n, 0),
    0
  )
  db.flush()
  ;(db.db as DatabaseSync).close()
})
test('a failed primary retains its assignment and separate recovery count', async () => {
  const db = new Store()
  const { team: seeded, api_key } = db.create({})
  const team = db.team(seeded.id)!
  team.experiment = { id: randomUUID(), active: true }
  db.save(team)
  let count = 0
  const g = new Gateway(
    db,
    async (p) => (++count === 1 ? new Response(null, { status: 503 }) : reply(p)),
    'simulation',
    2000,
    1
  )
  const r = await g.handle(
    api_key,
    { model: 'auto', messages: [{ role: 'user', content: 'check' }] },
    '',
    'API',
    false,
    randomUUID()
  )
  assert.equal(r.status, 200)
  db.flush()
  const [trace] = db.traces()
  assert.equal(trace.fallback, true)
  assert.notEqual(trace.provider, trace.assignment!.preferred)
  const rows = online(team, [trace], 'simulation')!
  const row = rows.find((x) => x.arm === trace.assignment!.arm)!
  assert.equal(row.n, 1)
  assert.equal(row.primarySuccess, 0)
  assert.equal(row.recovered, 1)
  assert.equal(row.inr, trace.inr)
  assert.equal(rows.find((x) => x.arm !== row.arm)!.n, 0)
  assert.ok(online(team, [trace], 'real')!.every((x) => x.n === 0))
})
