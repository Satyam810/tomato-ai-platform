import type { Hono } from 'hono'
import { z } from 'zod'
import type { Repository, Trace } from './repository.ts'
import { metrics } from './apps.ts'

const versions = ['2025-11-25', '2025-06-18', '2025-03-26']
const rpc = z.object({
  jsonrpc: z.literal('2.0'),
  method: z.string(),
  id: z.union([z.string(), z.number().int()]).optional(),
  params: z.record(z.string(), z.unknown()).optional(),
})
const tool = {
  name: 'team_metrics',
  description:
    'Read aggregate metrics for your own team only. Recent uses up to 1,000 retained requests. Yesterday uses the previous calendar day in India, subject to trace retention. INR is a reference estimate.',
  inputSchema: {
    type: 'object',
    properties: { window: { type: 'string', enum: ['recent', 'yesterday_ist'] } },
    additionalProperties: false,
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
}
export function previousDay(now: number) {
  const offset = 19800000,
    day = 86400000
  const end = Math.floor((now + offset) / day) * day - offset
  return { start: end - day, end }
}

// Stateless Streamable HTTP. No GET stream, sessions or cross-team lookups.
export function installMcp(app: Hono, db: Repository, mode: string) {
  app.get('/mcp', (c) => {
    c.header('Allow', 'POST')
    return c.body(null, 405)
  })
  app.post('/mcp', async (c) => {
    const team = db.auth(c.req.header('authorization')?.match(/^Bearer (\S+)$/i)?.[1] ?? '')
    if (!team || team.eval) {
      c.header('WWW-Authenticate', 'Bearer realm="Tomato"')
      return c.json({ error: 'team_key_required' }, 401)
    }
    const protocol = c.req.header('mcp-protocol-version')
    if (protocol && !versions.includes(protocol))
      return c.json({ error: 'unsupported_protocol' }, 400)
    const msg = rpc.safeParse(await c.req.json().catch(() => null))
    if (!msg.success)
      return c.json(
        { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } },
        400
      )
    const { method, id, params } = msg.data
    if (id === undefined)
      return method.startsWith('notifications/') ? c.body(null, 202) : c.body(null, 400)
    const result = (value: unknown) => c.json({ jsonrpc: '2.0', id, result: value })
    const error = (code: number, message: string) =>
      c.json({ jsonrpc: '2.0', id, error: { code, message } })
    if (method === 'initialize') {
      const requested = String(params?.protocolVersion)
      return result({
        protocolVersion: versions.includes(requested) ? requested : versions[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'tomato', version: '1.0.0' },
      })
    }
    if (method === 'ping') return result({})
    if (method === 'tools/list') return result({ tools: [tool] })
    if (method !== 'tools/call' || params?.name !== tool.name) return error(-32601, 'Not available')
    const args = z
      .object({ window: z.enum(['recent', 'yesterday_ist']).default('recent') })
      .strict()
      .safeParse(params.arguments === undefined ? {} : params.arguments)
    if (!args.success) return error(-32602, 'Expected only an optional window')
    const past = args.data.window === 'yesterday_ist'
    const { start, end } = previousDay(Date.now())
    const rows = db.all(
      "SELECT data FROM traces WHERE json_extract(data,'$.team')=?" +
        (past
          ? " AND json_extract(data,'$.time')>=? AND json_extract(data,'$.time')<?"
          : ' ORDER BY rowid DESC LIMIT 1000'),
      team.id,
      ...(past ? [start, end] : [])
    )
    const traces: Trace[] = rows.map((r) => JSON.parse(r.data))
    const data = {
      ...metrics(traces),
      mode,
      window: args.data.window,
      scope: 'own team · retained traces only',
      currency: 'INR reference',
      ...(past
        ? {
            startInclusive: new Date(start).toISOString(),
            endExclusive: new Date(end).toISOString(),
          }
        : {}),
    }
    return result({ content: [{ type: 'text', text: JSON.stringify(data) }] })
  })
}
