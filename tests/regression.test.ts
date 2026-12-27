import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../server/store.ts'
import { Gateway } from '../server/gateway.ts'
import { api } from '../server/api.ts'
import { refund } from '../server/apps.ts'
import { simulated, frame } from '../server/providers.ts'
import { protect } from '../server/guard.ts'

const chat = (content: string) => ({ model: 'auto', messages: [{ role: 'user', content }] })
test('summary has only trusted order facts and cannot issue another tool', async () => {
  const db = new Store()
  const g = new Gateway(db, async (p, b, s) => {
    if (!b.tools) {
      assert.deepEqual(
        b.messages.map((m) => m.role),
        ['system', 'user']
      )
      assert.equal(JSON.parse(b.messages[1].content!).decision, 'Approved')
      assert.equal(b.tool_choice, undefined)
      assert.equal(
        b.messages.some((m) => m.tool_calls),
        false
      )
    }
    return simulated(0)(p, b, s)
  })
  const r = await refund(g, 'care', 'TM-1042')
  assert.ok(
    !r.error &&
      'summary' in r &&
      r.summary.startsWith('The refund was approved.') &&
      r.currency === 'INR'
  )
  assert.equal(r.ids.length, 2)
})
test('summary failure keeps refund idempotent', async () => {
  const db = new Store()
  const g = new Gateway(db, (p, b, s) =>
    b.tools ? simulated(0)(p, b, s) : Promise.resolve(new Response('', { status: 400 }))
  )
  const a = await refund(g, 'care', 'TM-1042')
  const b = await refund(g, 'care', 'TM-1042')
  assert.equal(a.reference, b.reference)
  assert.equal(b.decision, 'Already refunded')
  assert.equal(db.all('SELECT * FROM refunds').length, 1)
})
test('stream failure after first event cannot mix another provider into the answer', async () => {
  const db = new Store()
  let calls = 0
  const g = new Gateway(db, async () => {
    calls++
    return new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(frame({ choices: [{ index: 0, delta: { content: 'First' } }] }))
          c.close()
        },
      })
    )
  })
  const r = await g.handle(db.internal('care'), { ...chat('Hello'), stream: true })
  const result = await r.text()
  assert.match(result, /First/)
  assert.match(result, /stream_interrupted/)
  assert.doesNotMatch(result, /DONE/)
  assert.equal(calls, 1)
  db.flush()
  assert.equal(db.traces()[0].status, 502)
  assert.equal(db.traces()[0].unknown, true)
})
test('strict cache threshold needs a match even inside approved intent', async () => {
  const db = new Store()
  const { api_key } = db.create({ threshold: 1 })
  const g = new Gateway(db, simulated(0))
  for (const [text, want] of [
    ['What is your refund policy?', 'miss'],
    ['Explain refund rules', 'miss'],
    ['Explain refund rules', 'hit'],
    ['Explain return rules', 'miss'],
    ['Do not refund', 'bypass'],
  ]) {
    assert.equal((await g.handle(api_key, chat(text))).headers.get('x-tomato-cache'), want)
  }
})
test('MCP scope, wrong-key and revoked key rejection, no write methods', async () => {
  const db = new Store()
  const g = new Gateway(db, simulated(0))
  const app = api(g, true, true)
  const { api_key, team } = db.create({})
  const run = (key: string, method: string, params = {}) =>
    app.request('/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + key },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
  await g.handle(api_key, chat('team A'))
  await g.handle(db.internal('care'), chat('team B'))
  db.flush()
  const answer: any = await (await run(api_key, 'tools/call', { name: 'team_metrics' })).json()
  assert.equal(JSON.parse(answer.result.content[0].text).n, 1)
  assert.equal((await run(db.create({}, true).api_key, 'tools/list')).status, 401)
  const mutation: any = await (await run(api_key, 'tools/call', { name: 'delete' })).json()
  assert.equal(mutation.error.code, -32601)
  db.run('DELETE FROM keys WHERE team=?', team.id)
  assert.equal((await run(api_key, 'tools/list')).status, 401)
})
test('PII input variants and disabled cache for private data', async () => {
  for (const input of [
    'मेरा फोन +९१ ९८७६५ ४३२१०',
    'aadhar १२३४ ५६७८ ९०१२',
    'email me at test+tag@example.test',
    'mera pan abcde1234f',
  ])
    assert.ok(Object.keys(protect(input).counts).length)
  const db = new Store(),
    g = new Gateway(db, simulated(0))
  const r = await g.handle(db.internal('care'), chat('Refund rules 9876543210'))
  assert.equal(r.headers.get('x-tomato-cache'), 'bypass')
})
