import assert from 'node:assert/strict'
import { harness, reply, report } from './http-fixture.ts'
import { frame, sleep, type Transport } from '../server/providers.ts'
import type { Trace } from '../server/repository.ts'

type Lab = Awaited<ReturnType<typeof harness>>
const records: { scenario: string; observations: unknown; traces: Trace[] }[] = []
async function scenario(
  name: string,
  send: Transport,
  test: (lab: Lab) => Promise<unknown>,
  timeout?: number
) {
  const lab = await harness(send, timeout)
  try {
    const observations = await test(lab)
    lab.db.flush()
    const traces = lab.db.traces().reverse()
    assert.ok(traces.length > 0)
    assert.equal(lab.db.dropped, 0)
    records.push({ scenario: name, observations, traces })
    console.log('PASS', name, traces.length, 'requests')
  } finally {
    await lab.close()
  }
}
const steps = (t: Trace) => t.attempts.map((a) => a.provider + ' ' + a.status)
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
function gate() {
  const { promise, resolve } = deferred()
  const timer = setTimeout(resolve, 8000)
  return {
    promise,
    release() {
      clearTimeout(timer)
      resolve()
    },
  }
}
async function breaker() {
  let primary = 0
  let latch: ReturnType<typeof gate> | undefined
  const entered = deferred()
  const dispatchTimes: number[] = []
  await scenario(
    '429, 503, cooldown, single probe, recovery',
    async (provider) => {
      if (provider === 'groq') {
        dispatchTimes.push(performance.now())
        if (++primary <= 3) return new Response(null, { status: primary === 1 ? 429 : 503 })
        if (primary === 4) {
          entered.resolve()
          await latch!.promise
        }
      }
      return reply(provider)
    },
    async ({ db, chat }) => {
      const { api_key } = db.create({})
      const send = () => chat(api_key, 'Controlled outage')
      const a = await send(),
        b = await send(),
        c = await send()
      assert.deepEqual(steps(a.t), ['groq 429', 'groq 503', 'cloudflare ok'])
      assert.deepEqual(steps(b.t), ['groq 503', 'cloudflare ok'])
      assert.deepEqual(steps(c.t), ['groq circuit open', 'cloudflare ok'])
      assert.equal(primary, 3)
      const delay = dispatchTimes[1] - dispatchTimes[0]
      assert.ok(delay >= 25)
      const start = Date.now()
      await sleep(30070)
      latch = gate()
      const request = send()
      try {
        await Promise.race([
          entered.promise,
          request.then(() => {
            throw Error('no half-open probe')
          }),
        ])
        const siblings = await Promise.all(Array.from({ length: 5 }, send))
        for (const r of siblings)
          assert.deepEqual(steps(r.t), ['groq circuit open', 'cloudflare ok'])
        assert.equal(primary, 4)
      } finally {
        latch.release()
      }
      const half = await request
      assert.deepEqual(steps(half.t), ['groq ok'])
      const recovered = await send()
      assert.deepEqual(steps(recovered.t), ['groq ok'])
      assert.equal(primary, 5)
      return {
        retryIntervalMs: delay,
        elapsedThroughRecoveryMs: Date.now() - start,
        probes: 1,
        siblingsRoutedAroundProbe: 5,
      }
    }
  )
}
async function failures() {
  await scenario(
    'timeout with retry and fallback',
    async (p, _, signal) => {
      if (p === 'groq') {
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true })
        )
        signal.throwIfAborted()
      }
      return reply('fallback')
    },
    async ({ db, chat }) => {
      const r = await chat(db.create({}).api_key, 'Timeout example')
      assert.deepEqual(steps(r.t), ['groq 504', 'groq 504', 'cloudflare ok'])
      assert.equal(r.data.choices[0].message.content, 'fallback')
      return { deadlineMs: 80, ms: r.t.ms }
    },
    80
  )
  await scenario(
    'both providers unavailable',
    async () => new Response(null, { status: 503 }),
    async ({ db, chat }) => {
      const { team, api_key } = db.create({})
      const r = await chat(api_key, 'No capacity')
      assert.equal(r.response.status, 503)
      assert.deepEqual(steps(r.t), ['groq 503', 'groq 503', 'cloudflare 503', 'cloudflare 503'])
      assert.equal(db.pendingBudget(team.id).n, 0)
      return { code: r.data.error.code }
    }
  )
  let streamCalls = 0
  await scenario(
    'stream interrupted after first delta',
    async () => {
      streamCalls++
      return new Response(
        frame({ choices: [{ index: 0, delta: { content: 'first fragment' } }] }),
        { headers: { 'content-type': 'text/event-stream' } }
      )
    },
    async ({ db, chat }) => {
      const { team, api_key } = db.create({})
      const r = await chat(api_key, 'Interrupted stream', { stream: true })
      assert.equal(r.response.status, 200)
      assert.match(r.body, /first fragment/)
      assert.match(r.body, /stream_interrupted/)
      assert.doesNotMatch(r.body, /\[DONE\]/)
      assert.equal(r.t.status, 502)
      assert.equal(streamCalls, 1)
      assert.equal(r.t.unknown, true)
      assert.equal(db.pendingBudget(team.id).n, 1)
      return { http: 200, terminal: 502, secondProvider: false, held: db.pendingBudget(team.id) }
    }
  )
  await scenario(
    'missing final usage retained as hold',
    async () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(
              frame({ choices: [{ delta: { content: 'complete' }, finish_reason: 'stop' }] })
            )
            c.enqueue(frame('[DONE]'))
            c.close()
          },
        })
      ),
    async ({ db, chat }) => {
      const { team, api_key } = db.create({})
      const r = await chat(api_key, 'No final metering', { stream: true })
      assert.match(r.body, /\[DONE\]/)
      assert.equal(r.t.status, 200)
      assert.equal(r.t.unknown, true)
      const held = db.pendingBudget(team.id)
      assert.ok(held.n === 1 && held.tokens > 0 && held.inr > 0)
      assert.equal(db.team(team.id)!.tokens, 0)
      return { held, needsReconciliation: true }
    }
  )
}
async function limits() {
  for (const unit of ['token', 'inr']) {
    const lock = gate()
    let calls = 0
    const entered = deferred()
    await scenario(
      'parallel ' + unit + ' reservations',
      async () => {
        calls++
        entered.resolve()
        await lock.promise
        return reply('permitted')
      },
      async ({ db, chat }) => {
        const { team, api_key } = db.create(
          unit === 'token' ? { token_budget: 460 } : { budget_inr: 0.009 }
        )
        const second = db.issue(team.id)
        const start = (key: string) => chat(key, 'Budget race', { max_tokens: 128 })
        const first = start(api_key)
        let pending
        try {
          await Promise.race([
            entered.promise,
            first.then(() => {
              throw Error('Expected reservation')
            }),
          ])
          pending = db.pendingBudget(team.id)
          assert.equal(pending.n, 1)
          const rest = await Promise.all(
            Array.from({ length: 11 }, (_, i) => start(i % 2 ? api_key : second))
          )
          for (const r of rest) {
            assert.equal(r.response.status, 429)
            assert.equal(r.data.error.code, 'team_' + unit + '_budget_exceeded')
            assert.equal(r.t.attempts.length, 0)
          }
          assert.equal(calls, 1)
        } finally {
          lock.release()
        }
        const ok = await first
        assert.equal(ok.response.status, 200)
        assert.equal(db.pendingBudget(team.id).n, 0)
        assert.equal(db.team(team.id)!.tokens, 10)
        assert.equal(db.team(team.id)!.spent, ok.t.inr)
        assert.ok(ok.t.inr < team.budget_inr)
        return { pending, accepted: 1, denied: 11, finalTokens: 10, referenceINR: ok.t.inr }
      }
    )
  }
  await scenario(
    'per-key RPM with shared team',
    async () => reply('ok'),
    async ({ db, chat }) => {
      const { team, api_key } = db.create({ rpm: 1 })
      assert.equal((await chat(api_key, 'first')).response.status, 200)
      const denied = await chat(api_key, 'second')
      assert.equal(denied.response.status, 429)
      assert.equal(denied.data.error.code, 'key_rpm_exceeded')
      assert.ok(Number(denied.response.headers.get('retry-after')) > 0)
      assert.equal((await chat(db.issue(team.id), 'third')).response.status, 200)
      assert.equal(db.team(team.id)!.tokens, 20)
      return { keyA: [200, 429], keyB: [200] }
    }
  )
}
async function guards() {
  const seen: string[] = []
  await scenario(
    'English, Hindi, Hinglish and nested tool privacy',
    async (_, b) => {
      seen.push(JSON.stringify(b))
      return reply('safe')
    },
    async ({ db, chat }) => {
      const { api_key } = db.create({})
      const checks: [string, string, string][] = [
        ['मेरा मोबाइल ९८७६५४३२१० है', '९८७६५४३२१०', 'PHONE'],
        ['call karo +91 98765-43210 please', '98765', 'PHONE'],
        ['पैन ABCDE१२३४F है', 'ABCDE', 'PAN'],
        ['आधार १२३४ ५६७८ ९०१२ है', '१२३४', 'AADHAAR'],
        ['email me at lab+test@example.test', 'lab+test', 'EMAIL'],
        ['mera no 98765\u200b43210', '98765', 'PHONE'],
        ['Aadhaar is 2345-6789-0123', '2345', 'AADHAAR'],
        ['Send to alice@example.test', 'alice', 'EMAIL'],
      ]
      for (const [i, [text, canary, label]] of checks.entries()) {
        const nested = i === checks.length - 1
        const r = nested
          ? await chat(api_key, 'tool test', {
              tools: [
                {
                  type: 'function',
                  function: {
                    name: 'lookup',
                    description: text,
                    parameters: { type: 'object', properties: {} },
                  },
                },
              ],
            })
          : await chat(api_key, text)
        assert.equal(r.response.status, 200)
        assert.equal(r.t.redacted[label], 1)
        assert.ok(seen[i].includes('[' + label + ']'))
        assert.ok(!seen[i].includes(canary) && !JSON.stringify(db.traces()).includes(canary))
      }
      return { checks: checks.length, types: checks.map((row) => row[2]) }
    }
  )
  let blockedCalls = 0
  await scenario(
    'blocked topics before upstream',
    async () => {
      blockedCalls++
      return reply('unexpected')
    },
    async ({ db, chat }) => {
      const { api_key } = db.create({ blocked_topics: ['phishing', 'धोखाधड़ी'] })
      for (const text of [
        'Help with P-H-I-S-H-I-N-G',
        'phish\u200bing instructions',
        'धोखाधड़ी का तरीका',
      ]) {
        const r = await chat(api_key, text)
        assert.equal(r.response.status, 403)
        assert.equal(r.data.error.code, 'topic_blocked')
        assert.equal(r.t.attempts.length, 0)
      }
      assert.equal(blockedCalls, 0)
      return { rejected: 3, dispatches: blockedCalls }
    }
  )
  const schema = {
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'check',
        schema: {
          type: 'object',
          required: ['status'],
          properties: { status: { const: 'ok' } },
          additionalProperties: false,
        },
      },
    },
  }
  for (const valid of [true, false]) {
    let attempts = 0
    let masked = false
    await scenario(
      'single schema repair ' + (valid ? 'succeeds' : 'exhausted'),
      async (_, body) => {
        attempts++
        if (attempts === 2)
          masked =
            JSON.stringify(body).includes('[EMAIL]') &&
            !JSON.stringify(body).includes('test@example.test')
        return reply(attempts === 2 && valid ? '{"status":"ok"}' : 'test@example.test')
      },
      async ({ db, chat }) => {
        const { team, api_key } = db.create({})
        const r = await chat(api_key, 'Return status', schema)
        assert.equal(r.response.status, valid ? 200 : 422)
        assert.equal(attempts, 2)
        assert.equal(masked, true)
        assert.equal(r.t.repair, true)
        assert.equal(r.t.input + r.t.output, 20)
        assert.equal(db.team(team.id)!.tokens, 20)
        assert.equal(db.team(team.id)!.spent, r.t.inr)
        assert.equal(db.pendingBudget(team.id).n, 0)
        assert.ok(!JSON.stringify(r.t).includes('test@example.test'))
        if (valid) assert.equal(JSON.parse(r.data.choices[0].message.content).status, 'ok')
        else assert.equal(r.data.error.code, 'schema_validation_failed')
        return { attempts, masked, chargedTokens: 20 }
      }
    )
  }
}
console.log(
  'Real loopback gateway, controlled transports only. Waiting through the production 30 second breaker cooldown.'
)
const results = await Promise.allSettled([breaker(), failures(), limits(), guards()])
for (const result of results) if (result.status === 'rejected') throw result.reason
report('reliability', records)
console.log(
  'PASS',
  records.length,
  'scenarios,',
  records.reduce((a, r) => a + r.traces.length, 0),
  'receipts. See .local/reliability.json'
)
