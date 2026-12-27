import { test } from 'node:test'
import assert from 'node:assert/strict'
import { serve } from '@hono/node-server'
import { api } from '../server/api.ts'
import { Store } from '../server/store.ts'
import { Gateway } from '../server/gateway.ts'
import { simulated, sleep, providers, cost, type Transport } from '../server/providers.ts'
import { refund } from '../server/apps.ts'
import { protect } from '../server/guard.ts'
const body = {
  model: 'auto',
  messages: [{ role: 'user', content: 'What is your refund policy?' }],
  temperature: 0,
}
function setup(transport: Transport = simulated(0), options = {}, timeout = 15000) {
  const db = new Store()
  const g = new Gateway(db, transport, 'simulation', timeout)
  const { team, api_key: k } = db.create(options)
  return { g, db, k, team }
}
test('HTTP evaluator hooks, unknown model, SSE usage and tool deltas with chaos', async (t) => {
  const { g, db } = setup()
  const app = api(g, true)
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
  t.after(() => {
    server.close()
  })
  await new Promise<void>((resolve) => server.once('listening', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw Error()
  const base = 'http://127.0.0.1:' + address.port
  assert.deepEqual(await (await fetch(base + '/api/eval/providers')).json(), { providers })
  const { api_key }: any = await (
    await fetch(base + '/api/eval/team', { method: 'POST', body: '{"rpm":2}' })
  ).json()
  assert.ok(api_key)
  const chat = () =>
    fetch(base + '/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + api_key, 'X-Tomato-Chaos': 'fail-provider=groq' },
      body: JSON.stringify({
        ...body,
        model: 'future',
        stream: true,
        stream_options: { include_usage: true },
        tools: [{ type: 'function', function: { name: 'resolve_refund' } }],
      }),
    })
  const r = await chat()
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('x-tomato-provider'), 'cloudflare')
  const s = await r.text()
  assert.match(s, /tool_calls/)
  assert.match(s, /total_tokens/)
  assert.match(s, /\[DONE\]/)
  await (await chat()).text()
  assert.equal((await chat()).status, 429)
  db.flush()
  assert.ok(db.traces().some((t) => t.fallback && t.input > 0))
})
test('hooks off, credentials fail closed and origin restricted', async () => {
  const { g } = setup()
  const app = api(g)
  assert.equal((await app.request('/api/eval/providers')).status, 404)
  assert.equal(
    (await app.request('/v1/chat/completions', { method: 'POST', body: '{}' })).status,
    401
  )
  assert.equal((await app.request('/api/admin/state')).status, 403)
  assert.equal(
    (await app.request('/api/admin/state', { headers: { origin: 'http://evil.invalid' } })).status,
    403
  )
})
test('429, 5xx, circuit open, half-open recovery, policy pin', async () => {
  let n = 0
  const { g, k, db } = setup(async (p, b, s) =>
    p === 'groq' && n++ < 3
      ? new Response(null, { status: n === 1 ? 429 : 503 })
      : simulated(0)(p, b, s)
  )
  for (let i = 0; i < 3; i++)
    assert.equal(
      (await g.handle(k, { ...body, temperature: 1 })).headers.get('x-tomato-provider'),
      'cloudflare'
    )
  db.flush()
  assert.equal(db.traces()[0].attempts[0].status, 'circuit open')
  g.circuits.get('sharedgroq')!.until = 1
  assert.equal((await g.handle(k, body)).headers.get('x-tomato-provider'), 'groq')
  assert.equal(g.circuits.get('sharedgroq')?.errors, 0)
  const quality = db.create({ policy: 'quality' })
  assert.equal(
    (await g.handle(quality.api_key, body)).headers.get('x-tomato-provider'),
    'cloudflare'
  )
})
test('timeouts retry then fail over', async () => {
  const { g, k } = setup(
    async (p, b, s) => {
      if (p === 'groq') {
        await sleep(30)
        s.throwIfAborted()
      }
      return simulated(0)(p, b, s)
    },
    {},
    20
  )
  assert.equal((await g.handle(k, body)).headers.get('x-tomato-provider'), 'cloudflare')
})
test('team cache, TTL, unsafe prompts and negation', async () => {
  const { g, k, db } = setup()
  const request = async (content: string, key = k) =>
    (await g.handle(key, { ...body, messages: [{ role: 'user', content }] })).headers.get(
      'x-tomato-cache'
    )
  assert.equal(await request('Explain refund rules'), 'miss')
  assert.equal(await request('What is your refund policy?'), 'hit')
  assert.equal(await request('Explain refund rules', db.create({}).api_key), 'miss')
  for (const text of [
    'not refund rules',
    'refund for 123',
    'refund for me',
    'cancel refund',
    'refund policy for order A',
  ])
    assert.equal(await request(text), 'bypass')
  g.cache.forEach((x) => (x.expiry = 0))
  assert.equal(await request('Explain refund rules'), 'miss')
})
test('PII before provider and no payloads in traces, blocked topics', async () => {
  let sent = ''
  const { g, k, db } = setup(
    async (p, b, s) => {
      sent = JSON.stringify(b)
      return simulated(0)(p, b, s)
    },
    { blocked_topics: ['credit fraud'] }
  )
  const content = 'मेरा फोन ९८७६५४३२१० PAN ABCDE1234F Aadhaar 2345 6789 1234 email a@b.example'
  assert.deepEqual(protect(content).counts, { PHONE: 1, PAN: 1, AADHAAR: 1, EMAIL: 1 })
  await g.handle(k, { ...body, messages: [{ role: 'user', content }] })
  assert.match(sent, /\[PHONE\]/)
  db.flush()
  assert.doesNotMatch(sent + JSON.stringify(db.traces()), /९८७६|ABCDE|2345|a@b/)
  assert.equal(
    (await g.handle(k, { ...body, messages: [{ role: 'user', content: 'Credit-FRAUD' }] })).status,
    403
  )
})
test('schema repair once, bill both completions', async () => {
  let n = 0
  const { g, k, db, team } = setup(async () =>
    Response.json({
      choices: [{ message: { content: n++ === 1 ? '{"x":1}' : '{}' } }],
      usage: { prompt_tokens: 5, completion_tokens: 4 },
    })
  )
  const request = {
    ...body,
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'test',
        schema: { type: 'object', properties: { x: { type: 'integer' } }, required: ['x'] },
      },
    },
  }
  assert.equal((await g.handle(k, request)).status, 200)
  assert.equal(db.team(team.id)?.tokens, 18)
  assert.equal(db.team(team.id)?.spent, cost('groq', 10, 8))
  assert.equal((await g.handle(k, request)).status, 422)
  assert.equal(n, 4)
})
test('per-key RPM, per-team token and INR reservations', async () => {
  const { g, k, db, team } = setup(simulated(5), { rpm: 1 })
  assert.equal((await g.handle(k, body)).status, 200)
  assert.equal((await g.handle(k, body)).status, 429)
  assert.equal((await g.handle(db.issue(team.id), body)).status, 200)
  for (const policy of [{ budget_inr: 0 }, { token_budget: 1 }])
    assert.equal((await g.handle(db.create(policy).api_key, body)).status, 429)
  const hold = db.create({ token_budget: 600 })
  assert.deepEqual(
    (await Promise.all([g.handle(hold.api_key, body), g.handle(hold.api_key, body)])).map(
      (r) => r.status
    ),
    [200, 429]
  )
})
test('parallel refunds, denied order and malformed tool args', async () => {
  const { g, team, db } = setup()
  const results = await Promise.all([refund(g, team.id, 'TM-1042'), refund(g, team.id, 'TM-1042')])
  assert.equal(results[0].reference, results[1].reference)
  assert.deepEqual(results.map((x) => x.decision).sort(), ['Already refunded', 'Approved'])
  assert.equal((await refund(g, team.id, 'TM-1058')).decision, 'Declined')
  g.send = async () =>
    Response.json({
      choices: [
        {
          message: {
            tool_calls: [
              { function: { name: 'resolve_refund', arguments: '{"order_id":"TM-1042"}' } },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 1 },
    })
  assert.ok((await refund(g, team.id, 'TM-1061')).error)
  assert.equal(db.all('SELECT * FROM refunds').length, 1)
})
