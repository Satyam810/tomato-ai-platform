import { Buffer } from 'node:buffer'
import {
  catalog,
  providers,
  type Provider,
  type Transport,
  cost,
  Failure,
  sleep,
  chunks,
  readUsage,
  frame,
} from './providers.ts'
import {
  completion,
  hash,
  validator,
  protect,
  blocked,
  embedding,
  bypassReason,
  cosine,
  type Chat,
} from './guard.ts'
import type { Repository as Store, Trace } from './repository.ts'

export const problem = (status: number, code: string) => ({
  error: {
    message: code.replaceAll('_', ' '),
    type: status === 429 ? 'rate_limit_error' : 'gateway_error',
    code,
  },
})
type Circuit = { errors: number; until: number; probe: boolean; latency: number }
type Entry = { expiry: number; vec: number[]; scope: string; answer: any; provider: Provider }
export class Gateway {
  db: Store
  send: Transport
  mode: string
  timeout: number
  maxAttempts: number
  circuits = new Map<string, Circuit>()
  cache: Entry[] = []
  constructor(db: Store, send: Transport, mode = 'simulation', timeout = 15000, maxAttempts = 2) {
    this.maxAttempts = maxAttempts
    this.db = db
    this.send = send
    this.mode = mode
    this.timeout = timeout
  }
  async handle(
    key: string,
    raw: unknown,
    chaos = '',
    source = 'API',
    pinned = false,
    subject?: string
  ) {
    const start = performance.now(),
      elapsed = () => performance.now() - start
    const db = this.db,
      team = db.auth(key)
    const t: Trace = {
      id: crypto.randomUUID(),
      time: Date.now(),
      started: start,
      team: team?.id ?? 'anonymous',
      status: 0,
      policy: team?.policy ?? '',
      model: '',
      provider: '',
      attempts: [],
      ms: 0,
      upstream: 0,
      firstWait: 0,
      beforeProvider: 0,
      cache: 'bypass',
      redacted: {},
      repair: false,
      input: 0,
      output: 0,
      inr: 0,
      fallback: false,
      mode: this.mode,
      source,
      reason: '',
      unknown: false,
    }
    const headers = new Headers({ 'X-Request-Id': t.id, 'Cache-Control': 'no-store' })
    let done = false,
      hold = ''
    const release = (tokens = 0, inr = 0) => {
      if (!hold) return
      db.settle(hold, tokens, inr)
      hold = ''
    }
    const finish = (status: number, reason = '') => {
      if (done) return
      done = true
      release()
      t.status = status
      t.reason = reason
      t.ms = elapsed()
      db.enqueue(t)
    }
    const fail = (status: number, code: string) => {
      finish(status, code)
      return Response.json(problem(status, code), { status, headers })
    }
    if (!team) return fail(401, 'invalid_api_key')
    const now = Date.now()
    const digest = key === db.internal(team.id) ? hash('internal/' + team.id) : hash(key)
    const retry = db.admit(digest, team.rpm, now)
    if (retry) {
      headers.set('retry-after', String(retry))
      return fail(429, 'key_rpm_exceeded')
    }
    const parsed = completion.safeParse(raw)
    if (!parsed.success) return fail(400, 'invalid_completion')
    const cleaned = protect(parsed.data)
    const b = cleaned.value
    if (b.temperature === undefined) b.temperature = 0
    t.redacted = cleaned.counts
    if (
      blocked(parsed.data.messages, team.blocked_topics) ||
      blocked(parsed.data.tools ?? [], team.blocked_topics)
    )
      return fail(403, 'topic_blocked')
    let check
    try {
      check = validator(b)
    } catch {
      return fail(400, 'unsupported_json_schema')
    }
    if (check && (b.tools || b.stream)) return fail(400, 'schema_requires_buffered_text')
    const matching = providers.find((p) => catalog[p].model === b.model || p === b.model)
    const circuit = (p: Provider) => {
      const k = (team.eval ? team.id : 'shared') + p
      if (!this.circuits.has(k))
        this.circuits.set(k, {
          errors: 0,
          until: 0,
          probe: false,
          latency: p === 'groq' ? 100 : 200,
        })
      return this.circuits.get(k)!
    }
    const score = (p: Provider) =>
      team.policy === 'quality'
        ? -catalog[p].quality
        : team.policy === 'fastest'
          ? circuit(p).latency
          : cost(p, 1, 1)
    // Only explicit opt-in auto traffic. The pseudonymous subject stays out of payloads and traces.
    let preferred = matching
    if (
      team.experiment?.active &&
      !team.eval &&
      subject !== undefined &&
      b.model === 'auto' &&
      !pinned &&
      !chaos
    ) {
      if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(subject))
        return fail(400, 'expected_opaque_subject_uuid')
      const bucket = hash(JSON.stringify([team.id, team.experiment.id, subject.toLowerCase()]))
      const arm = parseInt(bucket.slice(0, 2), 16) < 128 ? 'A' : 'B'
      preferred = arm === 'A' ? 'groq' : 'cloudflare'
      t.assignment = { experiment: team.experiment.id, arm, preferred }
      headers.set('x-tomato-variant', arm)
      headers.set('x-tomato-experiment', team.experiment.id)
    }
    const route = providers
      .slice()
      .sort((x, y) => (preferred === x ? -1 : preferred === y ? 1 : score(x) - score(y)))
    if (pinned) route.splice(1)
    const embed =
      !t.assignment && !chaos && !pinned && !Object.keys(t.redacted).length && team.ttl
        ? embedding(b)
        : undefined
    t.cacheReason = t.assignment
      ? 'A/B route comparison'
      : chaos
        ? 'Outage requires fresh routing'
        : pinned
          ? 'Pinned comparison'
          : Object.keys(t.redacted).length
            ? 'PII detected'
            : !team.ttl
              ? 'Disabled by team'
              : bypassReason(b)
    const scope = team.id + '|' + team.epoch + '|' + this.mode + '|' + embed?.scope
    const base = () => ({
      id: 'chatcmpl-' + t.id,
      created: Math.floor(t.time / 1000),
      model: t.model,
    })
    if (embed) {
      t.cache = 'miss'
      const expired = this.cache.some((e) => e.scope === scope && e.expiry <= now)
      this.cache = this.cache.filter((e) => e.expiry > now)
      const best = this.cache
        .filter((e) => e.scope === scope)
        .map((e) => ({ e, score: cosine(e.vec, embed.vec) }))
        .sort((a, b) => b.score - a.score)[0]
      t.similarity = best?.score
      const hit = best?.score >= team.threshold ? best.e : undefined
      t.cacheReason = hit
        ? 'Matching intent and similarity'
        : best
          ? 'Below similarity threshold'
          : expired
            ? 'Expired entry'
            : team.epoch
              ? 'No match under current policy'
              : 'No matching team entry'
      if (hit) {
        t.cache = 'hit'
        t.provider = hit.provider
        t.model = catalog[hit.provider].model
        headers.set('x-tomato-cache', 'hit')
        headers.set('x-tomato-provider', t.provider)
        finish(200)
        return Response.json(
          {
            ...hit.answer,
            ...base(),
            usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
          },
          { headers }
        )
      }
    }
    headers.set('x-tomato-cache', t.cache)
    const max = b.max_completion_tokens ?? b.max_tokens ?? 256
    const account = (p: Provider, u: ReturnType<typeof readUsage>) => {
      if (!u) {
        hold = '' // Keep the durable upper bound when final usage was lost.
        t.unknown = true
        return
      }
      const inr = cost(p, u.prompt_tokens, u.completion_tokens)
      t.input += u.prompt_tokens
      t.output += u.completion_tokens
      t.inr += inr
      release(u.total_tokens, inr)
    }
    const tries = this.maxAttempts
    outer: for (const p of route) {
      const state = circuit(p)
      t.fallback = p !== route[0]
      if (chaos === 'fail-provider=' + p) {
        t.attempts.push({ provider: p, status: 'chaos', ms: 0 })
        continue
      }
      if (state.until > Date.now() || state.probe) {
        t.attempts.push({ provider: p, status: 'circuit open', ms: 0 })
        continue
      }
      const probe = !!state.until
      let messages = b.messages
      for (let attempt = 0; attempt < tries; attempt++) {
        const body: Chat = {
          ...b,
          model: catalog[p].model,
          messages,
          max_completion_tokens: undefined,
          max_tokens: max,
          stream_options: b.stream ? { include_usage: true } : undefined,
        }
        if (check && b.response_format?.type === 'json_schema') {
          body.response_format = { type: 'json_object' }
          body.messages = [
            {
              role: 'system',
              content:
                'Respond with JSON conforming to ' +
                JSON.stringify(b.response_format.json_schema.schema),
            },
            ...messages,
          ]
        }
        const input = Buffer.byteLength(JSON.stringify(body)) + 32
        const reservation = t.id + '/' + t.attempts.length
        const denied = db.reserve(reservation, team.id, input + max, cost(p, input, max))
        if (denied) return fail(429, denied)
        hold = reservation
        if (probe) state.probe = true
        const previous = elapsed()
        t.beforeProvider = previous
        const signal = AbortSignal.timeout(this.timeout)
        const step = { provider: p, status: 'pending', ms: 0 }
        t.attempts.push(step)
        const end = (status: string) => {
          step.status = status
          step.ms = elapsed() - previous
          t.upstream += step.ms
          state.probe = false
          if (status === 'ok' || status === 'invalid JSON') {
            state.errors = state.until = 0
            state.latency = state.latency * 0.6 + step.ms * 0.4
          } else if (status === '429' || Number(status) >= 500 || status === 'stream error') {
            if (++state.errors >= 3 || probe) state.until = Date.now() + 30000
          }
        }
        try {
          const response = await this.send(p, body, signal, t.id)
          if (b.stream) t.firstWait += elapsed() - previous
          if (!response.ok) {
            await response.body?.cancel()
            throw new Failure(response.status)
          }
          t.model = catalog[p].model
          t.provider = p
          headers.set('x-tomato-provider', p)
          if (b.stream) {
            const iter = chunks(response, (ms) => (t.firstWait += ms))
            const first = await iter.next()
            if (first.done) throw new Failure(502)

            let usage: ReturnType<typeof readUsage>,
              cancelled = false
            const stream = new ReadableStream<Uint8Array>({
              async start(controller) {
                try {
                  let item = first
                  while (!item.done) {
                    const event = item.value
                    usage = readUsage(event.usage ?? event.x_groq?.usage) ?? usage
                    if (event.choices.length || b.stream_options?.include_usage)
                      controller.enqueue(
                        frame({
                          ...base(),
                          object: 'chat.completion.chunk',
                          choices: event.choices,
                          ...(b.stream_options?.include_usage && usage ? { usage } : {}),
                        })
                      )
                    const next = await iter.next()
                    if (next.done) break
                    item = next
                  }
                  if (cancelled) {
                    account(p, usage)
                    end('cancelled')
                    finish(499, 'client_cancelled')
                    return
                  }
                  account(p, usage)
                  end('ok')
                  finish(200)
                  controller.enqueue(frame('[DONE]'))
                  controller.close()
                } catch {
                  if (!done) {
                    account(p, usage)
                    end(cancelled ? 'cancelled' : 'stream error')
                    finish(cancelled ? 499 : 502, 'stream_interrupted')
                  }
                  if (!cancelled) {
                    controller.enqueue(frame(problem(502, 'stream_interrupted')))
                    controller.close()
                  }
                }
              },
              cancel() {
                cancelled = true
                void iter.return(undefined)
              },
            })
            headers.set('content-type', 'text/event-stream; charset=utf-8')
            return new Response(stream, { headers })
          }
          const data: any = await response.json()
          const choice = data.choices?.[0],
            msg = choice?.message
          const usage = readUsage(data.usage)
          if (!usage) {
            account(p, undefined)
            throw new Failure(502)
          }
          account(p, usage)
          if (!msg?.tool_calls && typeof msg?.content !== 'string') throw new Failure(502)
          if (check && !check(msg.content)) {
            end('invalid JSON')
            if (t.repair) return fail(422, 'schema_validation_failed')
            t.repair = true
            messages = [
              ...messages,
              { role: 'assistant', content: protect(String(msg.content).slice(0, 1500)).value },
              {
                role: 'user',
                content: 'Repair the JSON to match the specified schema. Return only JSON.',
              },
            ]
            attempt--
            continue
          }
          end('ok')
          const answer = {
            ...base(),
            object: 'chat.completion',
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: msg.content ?? null,
                  tool_calls: msg.tool_calls,
                },
                finish_reason: choice.finish_reason ?? 'stop',
              },
            ],
            usage: {
              prompt_tokens: t.input,
              completion_tokens: t.output,
              total_tokens: t.input + t.output,
            },
          }
          if (
            embed &&
            !t.fallback &&
            choice.finish_reason === 'stop' &&
            !msg.tool_calls &&
            !Object.keys(protect(msg.content).counts).length
          ) {
            if (this.cache.length >= 500) this.cache.shift()
            this.cache.push({
              expiry: Date.now() + team.ttl * 1000,
              vec: embed.vec,
              scope,
              answer,
              provider: p,
            })
          }
          finish(200)
          return Response.json(answer, { headers })
        } catch (error) {
          release()
          const status = signal.aborted ? 504 : error instanceof Failure ? error.status : 502
          end(String(status))
          if (t.repair) return fail(503, 'schema_repair_unavailable')
          if ((status !== 429 && status < 500) || probe || state.until) continue outer
          if (attempt + 1 < tries) await sleep(30 * 2 ** attempt + Math.random() * 12)
        }
      }
    }
    return fail(503, 'providers_unavailable')
  }
}
