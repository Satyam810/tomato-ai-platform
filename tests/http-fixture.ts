import { serve } from '@hono/node-server'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { api } from '../server/api.ts'
import { Store } from '../server/store.ts'
import { hash } from '../server/guard.ts'
import { Gateway } from '../server/gateway.ts'
import type { Transport } from '../server/providers.ts'

export const reply = (content: string, usage = true) =>
  Response.json({
    choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: usage ? { prompt_tokens: 7, completion_tokens: 3 } : undefined,
  })
export function report(file: string, records: unknown) {
  mkdirSync('.local', { recursive: true })
  writeFileSync(
    '.local/' + file + '.json',
    JSON.stringify({ mode: 'controlled local HTTP', records }, null, 2)
  )
}
// Actual Hono router, session, bearer auth, gateway and SQLite. Only the upstream is scripted.
export async function harness(transport: Transport, timeout = 15000) {
  const db = new Store()
  const secret = randomBytes(32).toString('hex')
  const gateway = new Gateway(db, transport, 'simulation', timeout)
  const server = serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: api(gateway, true, false, hash(secret)).fetch,
  })
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  const url = 'http://127.0.0.1:' + addr.port
  const request = (path: string, body: string, headers: Record<string, string>) =>
    fetch(url + path, { method: 'POST', headers, body, signal: AbortSignal.timeout(15000) })
  const trace = (res: Response) => {
    db.flush()
    const t = db.traces().find((t) => t.id === res.headers.get('x-request-id'))
    assert.ok(t, 'Missing request trace')
    assert.equal(t.mode, 'simulation')
    return t
  }
  const chat = async (
    key: string,
    text: string,
    extra: Record<string, unknown> = {},
    chaos = ''
  ) => {
    const response = await request(
      '/v1/chat/completions',
      JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: text }], ...extra }),
      {
        'content-type': 'application/json',
        authorization: 'Bearer ' + key,
        ...(chaos ? { 'x-tomato-chaos': chaos } : {}),
      }
    )
    const body = await response.text()
    const t = trace(response)
    const data = body.startsWith('data:') ? undefined : JSON.parse(body)
    return { response, body, data, t }
  }
  const settings = async (id: string, patch: Record<string, unknown>) => {
    const local = { 'x-tomato-local': 'console' }
    const session = await request('/api/session', secret, local)
    assert.equal(session.status, 200)
    const cookie = session.headers.get('set-cookie')!.split(';')[0]
    await session.text()
    const result = await request(
      '/api/admin/' + id + '/settings',
      JSON.stringify({ ...db.team(id), ...patch }),
      { ...local, cookie, 'content-type': 'application/json' }
    )
    assert.equal(result.status, 200)
    await result.text()
  }
  const close = async () => {
    server.close()
    await once(server, 'close')
  }
  return { db, gateway, chat, request, settings, close }
}
