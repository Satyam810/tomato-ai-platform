import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { readFileSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { checkProof } from '../server/check.ts'

import { renderRelease } from '../edge/config.mjs'
import { gzipSync } from 'node:zlib'
const sample = '12345678-abcd-4abc-8abc-123456789abc'
assert.throws(() => renderRelease('bad.host', sample))
assert.throws(() => renderRelease('good', 'not-an-id'))
const rendered = renderRelease('judge', sample)
assert.equal(rendered.vars.PUBLIC_ORIGIN, 'https://tomato-gateway.judge.workers.dev')
assert.equal(rendered.d1_databases[0].database_id, sample)
const config = JSON.parse(readFileSync('edge/release.template.json', 'utf8'))
const origin = config.vars.PUBLIC_ORIGIN
const random = () => randomBytes(32).toString('hex')
const hash = (t) => createHash('sha256').update(t).digest('hex')
const owner = random(),
  lab = random(),
  groq = 'gsk_' + random(),
  cf = random()
const bundle = await build({
  entryPoints: ['edge/' + config.main],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
  target: 'es2023',
  external: ['cloudflare:*', 'node:*'],
})
const attempts = []
const bytes = gzipSync(bundle.outputFiles[0].contents).length
assert.ok(bytes < 3000000)
console.log('PASS release config validation and esbuild gzip estimate', bytes, 'bytes')
const options = {
  modules: true,
  script: bundle.outputFiles[0].text,
  compatibilityDate: config.compatibility_date,
  compatibilityFlags: config.compatibility_flags,
  host: '127.0.0.1',
  durableObjects: Object.fromEntries(
    config.durable_objects.bindings.map((b) => [
      b.name,
      { className: b.class_name, useSQLite: true },
    ])
  ),
  d1Databases: { TRACES: 'emulated' },
  queueProducers: { TRACE_QUEUE: 'events' },
  queueConsumers: { events: { maxBatchSize: 1, maxBatchTimeout: 1 } },
  bindings: {
    ...config.vars,
    TOMATO_OWNER_HASH: hash(owner),
    TOMATO_LIVE_HASH: hash(lab),
    TOMATO_LIVE_UNTIL: String(Date.now() + 900000),
    GROQ_API_KEY: groq,
    CLOUDFLARE_ACCOUNT_ID: random().slice(0, 32),
    CLOUDFLARE_API_TOKEN: cf,
  },
  serviceBindings: {
    ASSETS: async (req) => {
      const path = new URL(req.url).pathname
      if (path !== '/' && !/^\/assets\/[a-zA-Z0-9_.-]+$/.test(path))
        return new Response(null, { status: 404 })
      const file = path === '/' ? 'dist/index.html' : 'dist' + path
      const mime = {
        html: 'text/html',
        js: 'application/javascript',
        css: 'text/css',
        svg: 'image/svg+xml',
        woff2: 'font/woff2',
      }[file.split('.').at(-1)]
      return new Response(readFileSync(file), { headers: { 'content-type': mime } })
    },
  },
  // Intercept every outbound request locally. Never call the Internet or load .dev.vars.
  outboundService: async (req) => {
    const host = new URL(req.url).hostname
    const body = await req.json()
    const expected = host === 'api.groq.com' ? groq : host === 'api.cloudflare.com' ? cf : undefined
    const authenticated = !!expected && req.headers.get('authorization') === 'Bearer ' + expected
    attempts.push({
      host,
      authenticated,
      model: body.model,
      masked: body.messages.at(-1).content.includes('[EMAIL]'),
    })
    if (!authenticated) return new Response(null, { status: 403 })
    const tool = body.tools
      ? [
          {
            id: 'synthetic',
            type: 'function',
            function: {
              name: 'resolve_refund',
              arguments: JSON.stringify({ order_id: 'TM-1042' }),
            },
          },
        ]
      : undefined
    return Response.json(
      {
        choices: [
          {
            message: {
              role: 'assistant',
              content: tool ? null : 'The refund was approved.',
              tool_calls: tool,
            },
            finish_reason: tool ? 'tool_calls' : 'stop',
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 4 },
      },
      {
        headers: { 'x-ratelimit-remaining-tokens': '8000', 'x-ratelimit-remaining-requests': '99' },
      }
    )
  },
}
const mf = new Miniflare(convertV4MiniflareOptions(options))
const call = (path, options = {}) => mf.dispatchFetch(origin + path, options)
const headers = { 'x-tomato-local': 'console' }
const post = (path, data, h = headers) =>
  call(path, {
    method: 'POST',
    headers: h,
    body: typeof data === 'string' ? data : JSON.stringify(data),
  })
const completion = '/v1/chat/completions'
const question = {
  model: 'auto',
  messages: [
    { role: 'user', content: 'What is your refund policy? My email is riya@example.test.' },
  ],
}
const bearer = (k) => ({ authorization: 'Bearer ' + k, 'content-type': 'application/json' })
const live = { ...bearer(lab), 'x-tomato-transport': 'live' }
const run = async () => {
  const db = await mf.getD1Database('TRACES')
  await db.exec(readFileSync('edge/schema.sql', 'utf8').trim())
  assert.equal((await mf.dispatchFetch('https://wrong.invalid/api/session')).status, 403)
  assert.equal(
    (await mf.dispatchFetch(origin.replace('https:', 'http:') + '/api/session')).status,
    403
  )
  assert.equal(
    (await call('/api/session', { headers: { origin: 'https://wrong.invalid' } })).status,
    403
  )
  assert.equal((await call('/api/admin/state', { headers })).status, 403)
  assert.equal((await call('/api/session')).status, 200)
  assert.equal((await call('/')).status, 200)
  const auth = await post('/api/session', owner)
  assert.equal(auth.status, 200)
  const cookie = auth.headers.get('set-cookie')
  for (const attr of ['HttpOnly', 'Secure', 'SameSite=Strict']) assert.ok(cookie.includes(attr))
  const admin = { ...headers, cookie: cookie.split(';')[0] }
  assert.equal((await call('/api/admin/state', { headers: admin })).status, 200)
  console.log('PASS release host, origin, secure owner and admin boundary')
  const getGuest = async () => {
    const state = await call('/api/demo/state', { headers })
    assert.equal(state.status, 200)
    const c = state.headers.get('set-cookie')
    assert.match(c, /__Host-tomato-preview=.*Secure/)
    assert.equal((await state.json()).traces.length, 0)
    return { ...headers, cookie: c.split(';')[0] }
  }
  const a = await getGuest(),
    b = await getGuest()
  const refund = async (h) => (await post('/api/demo/care/refund', { order: 'TM-1042' }, h)).json()
  assert.equal((await refund(a)).decision, 'Approved')
  assert.equal((await refund(a)).decision, 'Already refunded')
  assert.equal((await refund(b)).decision, 'Approved')
  assert.equal((await call('/api/admin/state', { headers: a })).status, 403)
  const proof = await post('/api/demo/proof', undefined, a)
  assert.equal(proof.status, 200)
  assert.equal(checkProof(await proof.json()).additionalINR, 0)
  console.log('PASS release guest cookies, isolated ledgers and fresh SQLite proof')
  const judge = (await (await post('/api/eval/team', {}, {})).json()).api_key
  assert.ok(judge)
  const providers = await (await call('/api/eval/providers')).json()
  assert.deepEqual(providers.providers, ['groq', 'cloudflare'])
  const streamed = await post(
    completion,
    { ...question, stream: true, stream_options: { include_usage: true } },
    { ...bearer(judge), 'x-tomato-chaos': 'fail-provider=groq' }
  )
  assert.equal(streamed.headers.get('x-tomato-mode'), 'simulation')
  assert.equal(streamed.headers.get('x-tomato-provider'), 'cloudflare')
  assert.match(await streamed.text(), /\[DONE\]/)
  assert.equal(
    (await post(completion, question, { ...bearer(judge), 'x-tomato-transport': 'live' })).status,
    403
  )
  assert.equal(
    (await post(completion, question, { ...bearer(owner), 'x-tomato-transport': 'live' })).status,
    403
  )
  assert.equal(
    (
      await post(
        completion,
        { ...question, messages: [{ role: 'user', content: 'arbitrary' }] },
        live
      )
    ).status,
    400
  )
  assert.equal((await post('/api/operator/refund', {}, live)).status, 400)
  assert.equal(attempts.length, 0)
  console.log('PASS synthetic evaluator SSE chaos, owner and judge denied provider access')
  for (const name of ['groq', 'cloudflare']) {
    const res = await post(completion, { ...question, model: name }, live)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('x-tomato-mode'), 'real')
    assert.equal(res.headers.get('x-tomato-provider'), name)
  }
  assert.equal(attempts.length, 2)
  assert.ok(attempts.every((a) => a.masked && a.authenticated))
  assert.deepEqual(
    attempts.map((a) => a.host),
    ['api.groq.com', 'api.cloudflare.com']
  )
  const issue = async () => post('/api/operator/refund', undefined, live)
  const first = await (await issue()).json(),
    again = await (await issue()).json()
  assert.equal(first.decision, 'Approved')
  assert.equal(again.decision, 'Already refunded')
  assert.equal(first.reference, again.reference)
  for (let i = 0; i < 25; i++) await post(completion, question, live)
  assert.equal(attempts.filter((a) => a.host === 'api.groq.com').length, 8)
  assert.equal(attempts.filter((a) => a.host === 'api.cloudflare.com').length, 10)
  assert.equal((await post(completion, question, live)).status, 503)
  assert.equal(attempts.length, 18)
  console.log(
    'PASS private provider URLs, synthetic tool and summary, replay, 8/10 caps using intercepted responses only'
  )
  for (let i = 0; i < 50; i++) {
    const count = await db.prepare('SELECT count(*) AS n FROM traces').first('n')
    if (count >= 7) break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  const { results } = await db.prepare('SELECT data FROM traces').all()
  assert.ok(results.some((t) => JSON.parse(t.data).mode === 'real'))
  assert.ok(results.some((t) => JSON.parse(t.data).mode === 'simulation'))
  assert.ok(
    results.every(
      (t) => !t.data.includes('example.test') && !t.data.includes(lab) && !t.data.includes(owner)
    )
  )
  console.log('PASS Queue to D1 and trace privacy under emulation')
}
async function browserFlow() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    for (const width of [1440, 390]) {
      const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 950 } })
      const failures = []
      page.setDefaultTimeout(10000)
      page.on('pageerror', (e) => failures.push(e.name))
      await page.route('**/*', async (route) => {
        const req = route.request()
        if (!req.url().startsWith(origin + '/')) return route.abort()
        const headers = await req.allHeaders()
        delete headers['content-length']
        delete headers['accept-encoding']
        const res = await mf.dispatchFetch(req.url(), {
          method: req.method(),
          headers,
          body: req.postDataBuffer() ?? undefined,
          redirect: 'manual',
        })
        const safe = Object.fromEntries(res.headers.entries())
        delete safe['content-length']
        delete safe['content-encoding']
        delete safe['transfer-encoding']
        if (res.status >= 400) failures.push(new URL(req.url()).pathname + ' ' + res.status)
        await route.fulfill({
          status: res.status,
          headers: safe,
          body: Buffer.from(await res.arrayBuffer()),
        })
      })
      const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
      const see = (t) => page.getByText(t, { exact: true }).first().waitFor()
      const nav = async (name) => {
        if (width === 390) await click('Menu')
        await click(name)
      }
      try {
        await page.goto(origin)
        await see('Ready to trace')
        await click('Send request')
        await see('Recovered')
        await see('1 email')
        await click('View evidence')
        await click('Run refund check')
        await see('Replay check passed')
        await click('Provider evidence')
        await click('Back')
        await click('Hinglish PII')
        await click('Send request')
        await see('1 phone')
        await nav('Overview')
        await click('Send 12 simulated requests')
        await see('12 assigned requests')
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
        await nav('Refund agent')
        await click('Resolve refund')
        await see('Approved · ₹649')
        await click('Resolve refund')
        await see('Already refunded · ₹649')
        await nav('Teams & keys')
        await click('Try demo controls')
        await see('Save policy')
        assert.equal(await page.getByText('Issue key', { exact: true }).count(), 0)
        const field = page.getByLabel('Team name', { exact: true })
        assert.equal(await field.inputValue(), 'Customer Care')
        await field.fill('Review ' + width)
        await page.getByLabel('Routing policy').selectOption({ index: 1 })
        await click('Save policy')
        await see('Saved')
        await nav('Prompts & evals')
        await page.getByRole('button', { name: 'Edit as new version' }).first().click()
        assert.ok((await page.locator('#new-version').inputValue()).includes('{{case}}'))
        await click('New version')
        await page
          .locator('#new-version')
          .fill('Classify {{case}}. Decline late requests. Test ' + width)
        await click('Save version')
        await see('v4')
        await page.getByLabel('Candidate', { exact: true }).selectOption('4')
        await click('Run comparison')
        await see('complete')
        await page
          .locator('.prompt')
          .filter({ hasText: 'v4' })
          .getByRole('button', { name: 'Promote' })
          .click()
        await page.locator('.prompt').filter({ hasText: 'v4' }).getByText('Active').waitFor()
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
        await nav('Teams & keys')
        assert.equal(await field.inputValue(), 'Review ' + width)
        console.log('PASS demo policy, version comparison, promotion and persistence', width)
        await click('Owner sign in')
        await page.getByLabel('Choose owner file').setInputFiles({
          name: 'release.key',
          mimeType: 'text/plain',
          buffer: Buffer.from(owner),
        })
        await see('New team')
        await click('Lock')
        await see('Ready to trace')
        assert.deepEqual(failures, [])
        console.log(
          'PASS release Studio, proof, privacy, A/B, ledger replay, hosted owner and lock',
          width
        )
      } catch (e) {
        console.log('browser response failures', failures)
        throw e
      }
      await page.close()
    }
  } finally {
    await browser.close()
  }
}
try {
  await run()
  await browserFlow()
} finally {
  await mf.dispose()
}

const locked = new Miniflare(convertV4MiniflareOptions({ ...options, bindings: config.vars }))
try {
  const before = attempts.length
  for (const [path, h, data] of [
    ['/api/session', headers, owner],
    [completion, live, JSON.stringify(question)],
    ['/api/operator/refund', live, undefined],
  ]) {
    const res = await locked.dispatchFetch(origin + path, {
      method: 'POST',
      headers: h,
      body: data,
    })
    assert.equal(res.status, 403)
  }
  assert.equal(attempts.length, before)
  console.log('PASS template with no secrets denies owner and live entry points')
} finally {
  await locked.dispose()
}
