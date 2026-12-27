import { refund } from './apps.ts'
import { Gateway } from './gateway.ts'
import { simulated } from './providers.ts'
import type { Repository } from './repository.ts'
import { checkProof } from './check.ts'

type Exchange = {
  id: string
  provider: string
  model: string
  input: number
  output: number
  maskedRequest?: string
  tool?: { name: string; order: string }
  summaryInput?: { decision: string; reference: string; amount: number; currency: string }
}

// Construct a new sandbox per run. No caller-supplied order, prompt, provider or owner DB.
type Sandbox = { open: () => Repository; close: (db: Repository) => void; reopen: boolean }
export async function runScenario(sandbox: Sandbox) {
  const report = await collect(sandbox)
  checkProof(report)
  return report
}

async function collect({ open, close, reopen }: Sandbox) {
  const exchanges: Exchange[] = []
  const canary = crypto.randomUUID()
  const exercise = {
    syntheticEmail: 'proof-' + canary + '@example.test',
    chaos: 'fail-provider=groq' as const,
  }
  const transport = simulated(1)
  let db = open()
  const ledger = () =>
    db.all(
      'SELECT team,order_id,reference,amount FROM refunds JOIN orders ON order_id=id ORDER BY team,order_id'
    )
  const attempt = async () => {
    const gateway = new Gateway(db, async (provider, body, signal, id) => {
      if (!id || JSON.stringify(body).includes(exercise.syntheticEmail))
        throw Error('Privacy check failed')
      const res = await transport(provider, body, signal)
      const reply: any = await res.clone().json()
      const message = body.messages.at(-1)?.content ?? ''
      const tool = reply.choices[0].message.tool_calls?.[0]?.function
      const observation: Exchange = {
        id,
        provider,
        model: body.model,
        input: reply.usage.prompt_tokens,
        output: reply.usage.completion_tokens,
      }
      if (body.tools) {
        if (message !== 'Check refund for TM-1042. Contact [EMAIL]')
          throw Error('Unexpected masked request')
        observation.maskedRequest = message
        observation.tool = { name: tool.name, order: JSON.parse(tool.arguments).order_id }
      } else {
        const { decision, reference, amount, currency } = JSON.parse(message)
        observation.summaryInput = { decision, reference, amount, currency }
      }
      exchanges.push(observation)
      return res
    })
    const result = await refund(gateway, 'care', 'TM-1042', undefined, exercise)
    db.flush()
    if (!('amount' in result) || !result.reference || result.ids.length !== 2 || db.dropped)
      throw Error('Incomplete refund record')
    return {
      ids: result.ids,
      decision: result.decision,
      amount: result.amount,
      currency: result.currency,
      reference: result.reference,
      ledger: ledger(),
    }
  }
  try {
    const order = db.all("SELECT id,amount,eligible,reason FROM orders WHERE id='TM-1042'")[0]
    // Only in this disposable database. Observe commits independently of the agent's return value.
    db.db.exec(`
      CREATE TABLE refund_writes(action TEXT, team TEXT, order_id TEXT, reference TEXT);
      CREATE TRIGGER observe_insert AFTER INSERT ON refunds BEGIN
        INSERT INTO refund_writes VALUES('INSERT',NEW.team,NEW.order_id,NEW.reference);
      END;
      CREATE TRIGGER observe_update AFTER UPDATE ON refunds BEGIN
        INSERT INTO refund_writes VALUES('UPDATE',NEW.team,NEW.order_id,NEW.reference);
      END;
      CREATE TRIGGER observe_delete AFTER DELETE ON refunds BEGIN
        INSERT INTO refund_writes VALUES('DELETE',OLD.team,OLD.order_id,OLD.reference);
      END;
    `)
    const before = ledger()
    const first = await attempt()
    if (reopen) {
      close(db)
      db = open()
    }
    const replay = await attempt()
    const team = db.team('care')!
    const report = {
      format: 'tomato.refund.v1',
      mode: 'simulation',
      runId: first.ids[0],
      reopened: reopen,
      order,
      before,
      first,
      replay,
      writes: db.all('SELECT * FROM refund_writes ORDER BY rowid'),
      exchanges,
      traces: db.traces().reverse(),
      usage: { tokens: team.tokens, referenceINR: team.spent, holds: db.pendingBudget('care').n },
    }
    if (JSON.stringify(report).includes(exercise.syntheticEmail)) throw Error('Unsafe report')
    return report
  } finally {
    close(db)
  }
}
export type Proof = Awaited<ReturnType<typeof collect>>
