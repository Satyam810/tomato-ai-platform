import assert from 'node:assert/strict'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { previousDay } from '../server/mcp.ts'

const secret = randomBytes(32).toString('hex')
const child = spawn(process.execPath, ['server/main.ts'], {
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'inherit'],
  env: {
    ...process.env,
    TOMATO_TEST: '1',
    TOMATO_MCP: '1',
    TOMATO_EVAL: '1',
    PORT: '0',
    TOMATO_FIXTURE_KEY: secret,
  },
})
const clients: Client[] = []
try {
  const [line] = await once(child.stdout, 'data')
  const url = String(line).trim().split(' ').at(-1)!
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/)
  const local = { 'x-tomato-local': 'console' }
  const login = await fetch(url + '/api/session', { method: 'POST', headers: local, body: secret })
  assert.equal(login.status, 200)
  const owner = { ...local, cookie: login.headers.get('set-cookie')!.split(';')[0] }
  const post = async (path: string, body: unknown, headers: Record<string, string> = owner) => {
    const res = await fetch(url + path, { method: 'POST', headers, body: JSON.stringify(body) })
    assert.equal(res.status, 200)
    return (await res.json()) as any
  }
  const auth = (key: string) => ({ authorization: 'Bearer ' + key })
  const a = await post('/api/admin/teams', { name: 'one' }),
    b = await post('/api/admin/teams', { name: 'two' })
  const request = (key: string) =>
    post(
      '/v1/chat/completions',
      { model: 'auto', messages: [{ role: 'user', content: 'Synthetic check' }] },
      auth(key)
    )
  await request(a.api_key)
  await request(b.api_key)
  await request(b.api_key)
  async function connect(key: string) {
    const client = new Client({ name: 'independent-tomato-check', version: '1.0.0' })
    clients.push(client)
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url + '/mcp'), {
        requestInit: { headers: auth(key) },
      })
    )
    await client.ping()
    const { tools } = await client.listTools()
    assert.deepEqual(
      tools.map((t) => t.name),
      ['team_metrics']
    )
    assert.equal(tools[0].annotations?.readOnlyHint, true)
    return client
  }
  const one = await connect(a.api_key),
    two = await connect(b.api_key)
  const query = async (client: Client, args = {}) => {
    const result = await client.callTool({ name: 'team_metrics', arguments: args })
    const [entry] = result.content as { type: string; text: string }[]
    assert.equal(entry.type, 'text')
    return JSON.parse(entry.text)
  }
  const first = await query(one),
    second = await query(two)
  assert.equal(first.n, 1)
  assert.equal(second.n, 2)
  assert.equal(second.inr, 2 * first.inr)
  assert.equal(first.mode, 'simulation')
  assert.ok(!JSON.stringify(first).includes(b.team.id))
  assert.equal((await query(one, { window: 'yesterday_ist' })).n, 0)
  assert.equal(
    new Date(previousDay(Date.parse('2026-12-27T18:30:00Z')).start).toISOString(),
    '2026-12-26T18:30:00.000Z'
  )
  await assert.rejects(query(one, { team: b.team.id }), /32602|optional window/)
  await assert.rejects(one.callTool({ name: 'delete', arguments: {} }), /32601|Not available/)
  const judge = await post('/api/eval/team', {}, {})
  const status = async (key: string) =>
    (await fetch(url + '/mcp', { method: 'POST', headers: auth(key), body: '{}' })).status
  assert.equal(await status(judge.api_key), 401)
  assert.equal(await status('wrong'), 401)
  await post('/api/admin/' + a.team.id + '/revoke', { hint: a.api_key.slice(-6) })
  assert.equal(await status(a.api_key), 401)
  await assert.rejects(query(one))
  assert.equal((await query(two)).n, 2)
  console.log(
    'PASS external MCP SDK over Streamable HTTP, initialize, ping, discovery, own counts 1/2, yesterday IST, team override and writes rejected, revoked and judge keys denied'
  )
} finally {
  await Promise.allSettled(clients.map((c) => c.close()))
  child.kill()
}
