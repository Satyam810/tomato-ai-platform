import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { build } from 'esbuild'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
const owner = randomBytes(32).toString('hex')
const { outputFiles } = await build({
  entryPoints: ['edge/worker.ts'],
  write: false,
  format: 'esm',
  platform: 'browser',
  bundle: true,
  external: ['cloudflare:*', 'node:*'],
  target: 'es2023',
})
const mf = new Miniflare(
  convertV4MiniflareOptions({
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: '2026-09-01',
    compatibilityFlags: ['nodejs_compat'],
    host: '127.0.0.1',
    durableObjects: { CONTROL: { className: 'Control', useSQLite: true } },
    d1Databases: ['TRACES'],
    queueProducers: { TRACE_QUEUE: 'test' },
    queueConsumers: { test: { maxBatchSize: 1, maxBatchTimeout: 1 } },
    bindings: {
      TOMATO_EVAL: '1',
      TOMATO_MCP: '1',
      TOMATO_OWNER_HASH: createHash('sha256').update(owner).digest('hex'),
    },
    outboundService: () => new Response(null, { status: 403 }),
  })
)
try {
  const db = await mf.getD1Database('TRACES')
  await db.exec(readFileSync('edge/schema.sql', 'utf8').trim())
  const request = (path, options = {}) => mf.dispatchFetch('http://localhost' + path, options)
  const headers = { 'x-tomato-local': 'console' }
  assert.equal((await request('/api/admin/state', { headers })).status, 403)
  const auth = await request('/api/session', { method: 'POST', headers, body: owner })
  assert.equal(auth.status, 200)
  const ownerHeaders = { ...headers, cookie: auth.headers.get('set-cookie').split(';')[0] }
  assert.equal((await request('/api/admin/state', { headers: ownerHeaders })).status, 200)
  console.log('PASS Worker owner authorization')
  const res = await request('/api/eval/team', { method: 'POST', body: '{}' })
  assert.equal(res.status, 200)
  const { api_key } = await res.json()
  const chat = async (extra) =>
    request('/v1/chat/completions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + api_key,
        'x-tomato-chaos': 'fail-provider=groq',
      },
      body: JSON.stringify({
        model: 'auto',
        messages: [{ role: 'user', content: 'Hello' }],
        ...extra,
      }),
    })
  const r = await chat({ stream: true, stream_options: { include_usage: true } })
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('x-tomato-provider'), 'cloudflare')
  assert.match(await r.text(), /\[DONE\]/)
  console.log('PASS workerd + SQLite Durable Object + simulated SSE fallback')
  for (let i = 0; i < 40; i++) {
    const found = await db.prepare('SELECT COUNT(*) AS n FROM traces').first('n')
    if (found > 0) break
    await new Promise((r) => setTimeout(r, 200))
  }
  const t = await db.prepare('SELECT data FROM traces').first('data')
  assert.ok(t && JSON.parse(t).fallback)
  console.log('PASS Queue → D1 trace pipeline')
  const json = await chat({
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'status',
        schema: {
          type: 'object',
          properties: { status: { type: 'string' } },
          required: ['status'],
        },
      },
    },
  })
  assert.equal(json.status, 200)
  const validated = await json.json()
  assert.equal(JSON.parse(validated.choices[0].message.content).status, 'ok')
  console.log('PASS Workers JSON validation and repair')
  const refund = async () =>
    await (
      await request('/api/admin/care/refund', {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({ order: 'TM-1042' }),
      })
    ).json()
  const first = await refund(),
    second = await refund()
  assert.equal(first.decision, 'Approved')
  assert.equal(second.decision, 'Already refunded')
  assert.equal(first.reference, second.reference)
  for (let i = 0; i < 50; i++) {
    const current = await (await request('/api/admin/state', { headers: ownerHeaders })).json()
    if (current.traces.length >= 4) break
    await new Promise((r) => setTimeout(r, 100))
  }
  const state = await (await request('/api/admin/state', { headers: ownerHeaders })).json()
  assert.equal(state.traces.length, 4)
  assert.ok(state.traces.every((t) => t.team === 'care'))
  console.log('PASS Workers ledger replay and queue projection isolated from judge')
  assert.equal((await mf.dispatchFetch('https://external.invalid/api/session')).status, 403)
  const activate = await request('/api/admin/care/experiment', {
    method: 'POST',
    headers: ownerHeaders,
    body: '{"active":true}',
  })
  assert.equal(activate.status, 200)
  const key = (
    await (
      await request('/api/admin/care/issue', { method: 'POST', headers: ownerHeaders, body: '{}' })
    ).json()
  ).api_key
  const ordinary = { authorization: 'Bearer ' + key, 'content-type': 'application/json' }
  const subject = crypto.randomUUID()
  const sendSubject = async () =>
    request('/v1/chat/completions', {
      method: 'POST',
      headers: { ...ordinary, 'x-tomato-subject': subject },
      body: JSON.stringify({
        model: 'auto',
        messages: [
          {
            role: 'user',
            content: 'mobile number nau aath saat chhe paanch chaar teen do ek zero',
          },
        ],
      }),
    })
  const firstAB = await sendSubject(),
    secondAB = await sendSubject()
  assert.equal(firstAB.status, 200)
  assert.equal(secondAB.status, 200)
  const arm = firstAB.headers.get('x-tomato-variant')
  assert.ok(['A', 'B'].includes(arm))
  assert.equal(arm, secondAB.headers.get('x-tomato-variant'))
  const mcp = async (key) =>
    request('/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'team_metrics', arguments: {} },
      }),
    })
  assert.equal((await mcp(api_key)).status, 401)
  let projected
  for (let i = 0; i < 60; i++) {
    projected = await (await request('/api/admin/state', { headers: ownerHeaders })).json()
    if (projected.traces.length === 6) break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  const assigned = projected.traces.filter((t) => t.assignment)
  assert.equal(assigned.length, 2)
  assert.ok(assigned.every((t) => t.redacted.PHONE === 1 && t.assignment.arm === arm))
  assert.equal(projected.teams.find((t) => t.id === 'care').online.find((t) => t.arm === arm).n, 2)
  const scoped = await (await mcp(key)).json()
  assert.equal(JSON.parse(scoped.result.content[0].text).n, 6)
  console.log(
    'PASS Worker A/B, masked Hinglish and projected MCP metrics, public origin and judge key denied'
  )
} finally {
  await mf.dispose()
}
