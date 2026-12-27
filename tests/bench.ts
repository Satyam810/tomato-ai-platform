import { serve } from '@hono/node-server'
import { once } from 'node:events'
import { strict as assert } from 'node:assert'
import { Store } from '../server/store.ts'
import { Gateway } from '../server/gateway.ts'
import { api } from '../server/api.ts'
import { simulated } from '../server/providers.ts'

const db = new Store()
const key = db.create({ rpm: 300, token_budget: 500000 }).api_key
const upstream = simulated(60)
let active = 0,
  peak = 0
const g = new Gateway(db, async (p, b, s) => {
  active++
  peak = Math.max(peak, active)
  try {
    return await upstream(p, b, s)
  } finally {
    active--
  }
})
const app = api(g)
const elapsed = new Map<string, number>()
const server = serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch: async (request) => {
    const start = performance.now()
    const result = await app.fetch(request)
    const id = result.headers.get('x-request-id')!
    elapsed.set(id, start)
    return result
  },
})
try {
  await once(server, 'listening')
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw Error()
  const url = 'http://127.0.0.1:' + addr.port + '/v1/chat/completions'
  const send = async () => {
    const start = performance.now()
    const r = await fetch(url, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'auto',
        stream: true,
        stream_options: { include_usage: true },
        messages: [{ role: 'user', content: 'Simulated load test' }],
      }),
    })
    const id = r.headers.get('x-request-id')!
    const data = await r.text()
    assert.equal(r.status, 200)
    assert.match(data, /total_tokens/)
    assert.match(data, /\[DONE\]/)
    return { id, ms: performance.now() - start }
  }
  await Promise.all(Array.from({ length: 10 }, send))
  peak = 0
  const results = await Promise.all(Array.from({ length: 50 }, send))
  db.flush()
  const traces = db.traces()
  const stats = (v: number[]) => {
    v.sort((a, b) => a - b)
    return { p50: v[24].toFixed(2), p95: v[47].toFixed(2), max: v.at(-1)!.toFixed(2) }
  }
  const overhead = results.map(({ id }) => {
    const t = traces.find((t) => t.id === id)!
    assert.ok(t.output > 0 && t.status === 200 && t.attempts.length === 1)
    return t.ms - t.firstWait + t.started - elapsed.get(id)!
  })
  console.log(
    JSON.stringify({
      node: process.version,
      streams: results.length,
      peakWaiting: peak,
      overhead: stats(overhead),
      clientFull: stats(results.map((r) => r.ms)),
    })
  )
} finally {
  server.close()
}
