import type { Chat } from './guard.ts'
export const catalog = {
  groq: { model: 'openai/gpt-oss-20b', input: 0.17, output: 0.36, quality: 1 },
  cloudflare: {
    model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    input: 0.293,
    output: 2.253,
    quality: 2,
  },
}
export type Provider = keyof typeof catalog
export const providers = Object.keys(catalog) as Provider[]
export type Transport = (
  p: Provider,
  body: Chat,
  signal: AbortSignal,
  requestId?: string
) => Promise<Response>
export function remote(
  config: Record<string, string | undefined>,
  allowed: Provider[],
  cap = 3
): Transport {
  const calls = { groq: 0, cloudflare: 0 }
  return async (p, b, signal) => {
    const id = config.CLOUDFLARE_ACCOUNT_ID ?? ''
    const key = p === 'groq' ? config.GROQ_API_KEY : config.CLOUDFLARE_API_TOKEN
    if (
      !allowed.includes(p) ||
      !key ||
      (p === 'cloudflare' && !/^[a-f0-9]{32}$/i.test(id)) ||
      ++calls[p] > cap ||
      JSON.stringify(b).length > 2000 ||
      (b.max_tokens ?? Infinity) > 128
    )
      throw new Failure(403)
    const url =
      p === 'groq'
        ? 'https://api.groq.com/openai/v1/chat/completions'
        : 'https://api.cloudflare.com/client/v4/accounts/' + id + '/ai/v1/chat/completions'
    return fetch(url, {
      signal,
      redirect: 'error',
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...b,
        ...(p === 'groq' ? { reasoning_effort: 'low', include_reasoning: false } : {}),
      }),
    })
  }
}
export class Failure extends Error {
  status: number
  constructor(status: number) {
    super('provider_error')
    this.status = status
  }
}
export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
export const cost = (p: Provider, input: number, output: number) =>
  (85 * (catalog[p].input * input + catalog[p].output * output)) / 1e6
export function readUsage(u: any) {
  if (
    !Number.isSafeInteger(u?.prompt_tokens) ||
    !Number.isSafeInteger(u?.completion_tokens) ||
    u.prompt_tokens < 0 ||
    u.completion_tokens < 0
  )
    return
  return {
    prompt_tokens: u.prompt_tokens as number,
    completion_tokens: u.completion_tokens as number,
    total_tokens: Number(u.prompt_tokens) + Number(u.completion_tokens),
  }
}
export async function* chunks(r: Response, onWait?: (ms: number) => void) {
  if (!r.body) throw new Failure(502)
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = '',
    ended = false
  try {
    while (true) {
      const start = performance.now()
      const { value, done } = await reader.read()
      onWait?.(performance.now() - start)
      if (done) break
      buffer += value
      if (buffer.length > 512000) throw new Failure(502)
      let pos
      while ((pos = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, pos).trim()
        buffer = buffer.slice(pos + 1)
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (data === '[DONE]') return
        if (!data) continue
        const event = JSON.parse(data)
        if (!Array.isArray(event.choices) || event.error) throw new Failure(502)
        if (event.choices[0]?.finish_reason) ended = true
        yield event
      }
    }
    if (!ended) throw new Failure(502)
  } finally {
    await reader.cancel().catch(() => {})
  }
}
export const frame = (event: any) =>
  new TextEncoder().encode(
    'data: ' + (typeof event === 'string' ? event : JSON.stringify(event)) + '\n\n'
  )
export function simulated(delay = 10): Transport {
  return async (p, b, signal) => {
    await sleep(delay)
    signal.throwIfAborted()
    const messages = b.messages
    const content = messages.at(-1)?.content ?? ''
    let answer = 'This is a simulated gateway response. No external model was contacted.'
    if (/refund|reimbursement/i.test(content))
      answer = 'Eligible refunds return to the original payment method in 5–7 business days.'
    if (messages[0].content?.startsWith('Classify'))
      answer = (messages[0].content.includes('Decline late')
        ? /damaged|missing|broken/i
        : /damaged|missing|late|broken/i
      ).test(content)
        ? 'review'
        : 'decline'
    if (b.response_format?.type === 'json_object') answer = '{}'
    if (
      b.response_format?.type === 'json_schema' ||
      (b.response_format?.type === 'json_object' && content.startsWith('Repair the JSON'))
    )
      answer = JSON.stringify({ status: 'ok' })
    let calls: any
    if (b.tools && b.tool_choice !== 'none' && messages.at(-1)?.role !== 'tool') {
      const order_id = content.match(/TM-\d+/)?.[0]
      calls = [
        {
          id: 'call_demo',
          type: 'function',
          function: { name: b.tools[0].function.name, arguments: JSON.stringify({ order_id }) },
        },
      ]
    }
    if (
      messages.at(-1)?.role === 'tool' ||
      messages[0]?.content?.startsWith('Summarize the recorded')
    ) {
      let decision = ''
      try {
        decision = JSON.parse(content).decision
      } catch {}
      answer =
        decision === 'Approved'
          ? 'The refund was approved.'
          : decision === 'Already refunded'
            ? 'The original refund is still recorded. No new refund was issued.'
            : 'The order does not qualify for a refund.'
    }
    const usage = {
      prompt_tokens: Math.ceil(JSON.stringify(messages).length / 4),
      completion_tokens: Math.ceil((calls ? JSON.stringify(calls) : answer).length / 4),
    }
    const base = {
      id: 'chatcmpl-' + crypto.randomUUID(),
      created: Math.floor(Date.now() / 1000),
      model: b.model,
    }
    const finish_reason = calls ? 'tool_calls' : 'stop'
    if (!b.stream)
      return Response.json({
        ...base,
        object: 'chat.completion',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: calls ? null : answer, tool_calls: calls },
            finish_reason,
          },
        ],
        usage,
      })
    return new Response(
      new ReadableStream({
        async start(c) {
          const send = (delta: any, finish: string | null = null) =>
            c.enqueue(
              frame({
                ...base,
                object: 'chat.completion.chunk',
                choices: [{ index: 0, delta, finish_reason: finish }],
              })
            )
          send({ role: 'assistant' })
          for (const delta of calls
            ? [{ tool_calls: [{ ...calls[0], index: 0 }] }]
            : answer.split(/(?<= )/).map((content) => ({ content }))) {
            if (signal.aborted) break
            await sleep(delay ? 3 : 0)
            try {
              send(delta)
            } catch {
              return
            }
          }
          try {
            send({}, finish_reason)
            c.enqueue(frame({ ...base, object: 'chat.completion.chunk', choices: [], usage }))
            c.enqueue(frame('[DONE]'))
            c.close()
          } catch {}
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } }
    )
  }
}
