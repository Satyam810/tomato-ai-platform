import { DurableObject } from 'cloudflare:workers'
import { api } from '../server/api.ts'
import { Gateway } from '../server/gateway.ts'
import { simulated } from '../server/providers.ts'
import { Repository, type Trace, type Database } from '../server/repository.ts'

interface Env {
  CONTROL: DurableObjectNamespace<Control>
  TRACE_QUEUE: Queue<Trace>
  TRACES: D1Database
  TOMATO_EVAL?: string
  TOMATO_MCP?: string
  TOMATO_OWNER_HASH?: string
}

export class EdgeRepository extends Repository {
  context: DurableObjectState
  queue: Queue<Trace>
  constructor(context: DurableObjectState, queue: Queue<Trace>) {
    const sql = context.storage.sql
    const db: Database = {
      exec(s) {
        sql.exec(s)
      },
      prepare(s) {
        return {
          all: (...args) => sql.exec(s, ...args).toArray(),
          run: (...args) => ({ changes: sql.exec(s, ...args).rowsWritten }),
        }
      },
    }
    super(db)
    this.context = context
    this.queue = queue
  }
  override atomic<T>(task: () => T): T {
    return this.context.storage.transactionSync(task)
  }
  override defer(task: () => Promise<void>) {
    this.context.waitUntil(task())
  }
  override enqueue(t: Trace) {
    this.context.waitUntil(
      this.queue.send(t).catch(() => {
        this.dropped++
      })
    )
  }
}

export class Control extends DurableObject<Env> {
  repo: EdgeRepository
  app: ReturnType<typeof api>
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.repo = new EdgeRepository(ctx, env.TRACE_QUEUE)
    this.app = api(
      new Gateway(this.repo, simulated(20)),
      env.TOMATO_EVAL === '1',
      env.TOMATO_MCP === '1',
      env.TOMATO_OWNER_HASH
    )
  }
  async fetch(request: Request) {
    return this.app.fetch(request)
  }
  async project(traces: Trace[]) {
    this.ctx.storage.transactionSync(() => {
      for (const t of traces)
        this.repo.run('INSERT OR IGNORE INTO traces VALUES(?,?)', t.id, JSON.stringify(t))
      this.repo.run('DELETE FROM traces WHERE rowid <= (SELECT max(rowid) - 1000 FROM traces)')
    })
  }
}
export default {
  async fetch(req: Request, env: Env) {
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(req.url).hostname))
      return new Response(null, { status: 403 })
    return env.CONTROL.getByName('sandbox').fetch(req)
  },
  async queue(batch: MessageBatch<Trace>, env: Env) {
    const rows = batch.messages.map((m) => m.body)
    await env.TRACES.batch(
      rows.map((t) =>
        env.TRACES.prepare('INSERT OR IGNORE INTO traces (id,team,ts,data) VALUES(?,?,?,?)').bind(
          t.id,
          t.team,
          t.time,
          JSON.stringify(t)
        )
      )
    )
    await env.CONTROL.getByName('sandbox').project(rows)
  },
} satisfies ExportedHandler<Env, Trace>
