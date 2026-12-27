import { parseEnv } from 'node:util'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { Store } from '../server/store.ts'
import { Gateway } from '../server/gateway.ts'
import { remote, providers, catalog, type Provider } from '../server/providers.ts'
import { refund } from '../server/apps.ts'
import { api } from '../server/api.ts'

async function smoke() {
  const provider = process.argv[2] as Provider
  if (!providers.includes(provider) || process.argv[3] !== '--confirmed-free') throw Error()
  execFileSync('git', ['check-ignore', '-q', '.dev.vars'], { stdio: 'ignore' })
  if (execFileSync('git', ['ls-files', '--', '.dev.vars']).length) throw Error()
  const config = parseEnv(readFileSync('.dev.vars', 'utf8'))
  if (provider === 'groq' && !config.GROQ_API_KEY?.startsWith('gsk_')) throw Error()
  if (provider === 'cloudflare' && (!config.CLOUDFLARE_ACCOUNT_ID || !config.CLOUDFLARE_API_TOKEN))
    throw Error()
  const db = new Store()
  const retry = process.argv[4] === '--stream-tool'
  const single = process.argv[4] === '--single'
  const send = remote(config, [provider], single ? 1 : retry ? 1 : 3)
  let tokens = 0,
    requests = 0,
    calls = 0
  const g = new Gateway(
    db,
    async (p, b, s) => {
      if (p !== provider) throw Error()
      const r = await send(provider, b, s)
      calls++
      tokens = Number(r.headers.get('x-ratelimit-remaining-tokens'))
      requests = Number(r.headers.get('x-ratelimit-remaining-requests'))
      console.log({
        provider,
        model: catalog[p].model,
        status: r.status,
        calls,
        remainingTokens: tokens || 'unknown or zero',
        remainingRequests: requests || 'unknown or zero',
      })
      return r
    },
    'real',
    25000,
    1
  )
  const { team, api_key } = db.create({ policy: provider === 'groq' ? 'cheapest' : 'quality' })
  const app = api(g)
  const tool = {
    type: 'function',
    function: {
      name: 'lookup_order',
      description: 'Look up a synthetic order',
      parameters: {
        type: 'object',
        properties: { order: { type: 'string' } },
        required: ['order'],
      },
    },
  }
  const res =
    provider === 'cloudflare' && !retry
      ? await g.handle(
          api_key,
          {
            model: 'groq',
            messages: [{ role: 'user', content: 'Reply with exactly the single word TOMATO.' }],
            stream: true,
            stream_options: { include_usage: true },
            max_tokens: 128,
          },
          'fail-provider=groq',
          'Synthetic fallback'
        )
      : await app.request('/v1/chat/completions', {
          method: 'POST',
          headers: { authorization: 'Bearer ' + api_key, 'content-type': 'application/json' },
          body: JSON.stringify({
            model: catalog[provider].model,
            messages: [
              {
                role: 'user',
                content: retry
                  ? 'Call lookup_order for order TM-1042.'
                  : 'Reply with exactly the single word TOMATO.',
              },
            ],
            ...(retry ? { tools: [tool], tool_choice: 'required' } : {}),
            stream: true,
            stream_options: { include_usage: true },
            max_tokens: 128,
          }),
        })
  const data = await res.text()
  db.flush()
  const trace = db.traces()[0]
  const parts = data
    .split('\n')
    .filter((line) => line.startsWith('data: {'))
    .map((line) => JSON.parse(line.slice(6)).choices?.[0]?.delta)
  const joined = parts.map((d) => d?.content ?? '').join('')
  const toolName = parts.map((d) => d?.tool_calls?.[0]?.function?.name ?? '').join('')
  const args = parts.map((d) => d?.tool_calls?.[0]?.function?.arguments ?? '').join('')
  const passed =
    res.ok &&
    data.includes('[DONE]') &&
    (retry
      ? toolName === 'lookup_order' && JSON.parse(args).order === 'TM-1042'
      : /TOMATO/i.test(joined)) &&
    !trace.unknown &&
    trace.status === 200
  console.log({
    fallback: trace.fallback,
    servedBy: trace.provider,
    stream: passed ? 'PASS' : 'FAIL',
    input: trace.input,
    output: trace.output,
    attempts: trace.attempts.map((a) => a.status),
  })
  if (!passed) {
    process.exitCode = 1
    return
  }
  if (retry || single) return
  if (
    (provider === 'groq' && tokens >= 2000 && requests >= 3) ||
    (provider === 'cloudflare' && process.argv[4] === '--quota-for-tools')
  ) {
    const result = await refund(g, team.id, 'TM-1042')
    db.flush()
    const rows = db.traces().filter((t) => result.ids.includes(t.id))
    const valid =
      result.decision === 'Approved' &&
      rows.length === 2 &&
      rows.every((t) => t.status === 200 && t.provider === provider && t.input && t.output)
    console.log({
      refund: valid ? 'PASS' : 'FAIL',
      usage: rows.map((t) => [t.input, t.output]),
      attempts: rows.map((t) => t.attempts.map((a) => a.status)),
    })
    if (!valid) process.exitCode = 1
  } else console.log('Tool loop skipped pending quota')
}
smoke().catch(() => {
  console.error(
    'Smoke stopped. Check plan confirmation, ignored configuration and connectivity locally.'
  )
  process.exitCode = 1
})
