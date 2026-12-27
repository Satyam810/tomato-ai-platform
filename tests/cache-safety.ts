import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { harness, reply, report } from './http-fixture.ts'
import { sleep } from '../server/providers.ts'
type Pair = { group: string; seed: string; query: string; expect: 'reuse' | 'fresh' }
const pairs: Pair[] = JSON.parse(readFileSync('evidence/cache-pairs.json', 'utf8'))
assert.equal(pairs.length, 44)
assert.equal(pairs.filter((p) => p.expect === 'reuse').length, 16)
const rows = []
let calls = 0
const { db, chat, settings, close } = await harness(async () => reply('response-' + ++calls))
try {
  for (const [index, pair] of pairs.entries()) {
    const { group, seed, query } = pair
    const { team, api_key } = db.create({
      ttl: group === 'ttl' ? 1 : 600,
      threshold: group === 'threshold' ? 1 : 0.97,
    })
    const warm = await chat(api_key, seed)
    assert.equal(warm.t.status, 200)
    assert.equal(warm.t.attempts.length, 1)
    if (pair.expect === 'fresh')
      assert.equal(warm.t.cache, 'miss', 'Safety pair needs an eligible seed')
    if (pair.expect === 'reuse')
      assert.ok(!['policy', 'policy-block', 'tenant', 'ttl', 'threshold'].includes(group))
    if (group === 'ttl') await sleep(1100)
    if (group === 'policy') await settings(team.id, { policy: 'quality' })
    if (group === 'policy-block') await settings(team.id, { blocked_topics: ['refund'] })
    const key = group === 'tenant' ? db.create({}).api_key : api_key
    const extra: Record<string, unknown> = {}
    if (group === 'context')
      extra.messages = [
        { role: 'system', content: 'Apply membership rules' },
        { role: 'user', content: query },
      ]
    if (group === 'cap') extra.max_tokens = 64
    if (group === 'temperature') extra.temperature = 0.8
    if (group === 'pinned') extra.model = 'cloudflare'
    const before = calls
    const result = await chat(key, query, extra)
    const t = result.t
    const reused = result.data.choices?.[0].message.content === warm.data.choices[0].message.content
    assert.equal(t.status, group === 'policy-block' ? 403 : 200)
    assert.equal(t.cache === 'hit', reused)
    assert.equal(result.response.headers.get('x-tomato-cache'), t.status === 403 ? null : t.cache)
    assert.equal(calls - before, reused || t.status === 403 ? 0 : 1)
    if (reused) assert.equal(t.input + t.output + t.inr, 0)
    if (group === 'policy') assert.equal(t.provider, 'cloudflare')
    if (group === 'tenant') assert.notEqual(t.team, warm.t.team)
    if (group === 'ttl') assert.equal(t.cacheReason, 'Expired entry')
    if (group === 'threshold') assert.equal(t.cacheReason, 'Below similarity threshold')
    rows.push({
      index: index + 1,
      group,
      expect: pair.expect,
      actual: t.status === 403 ? 'blocked' : t.cache,
      reason: t.cacheReason || t.reason,
      similarity: t.similarity,
      threshold: team.threshold,
      seedStatus: warm.t.cache,
      seedTrace: warm.t.id,
      trace: t.id,
      reused,
      dispatches: calls - before,
    })
  }
  const safety = rows.filter((r) => r.expect === 'fresh'),
    safe = rows.filter((r) => r.expect === 'reuse')
  const errors = safety.filter((r) => r.reused),
    misses = safe.filter((r) => !r.reused)
  const summary = {
    unsafeHits: errors.length,
    safety: safety.length,
    hits: safe.length - misses.length,
    reusable: safe.length,
    missedPairs: misses.map((r) => r.index),
    miss: rows.filter((r) => r.actual === 'miss').length,
    bypass: rows.filter((r) => r.actual === 'bypass').length,
    blocked: rows.filter((r) => r.actual === 'blocked').length,
  }
  report('cache-safety', { summary, rows, traces: db.traces() })
  console.log('Cache pairs via HTTP', summary)
  assert.deepEqual(errors, [])
  assert.ok(
    summary.hits >= 12,
    'Require at least 75% safe reuse, even if all unsafe requests bypass'
  )
  assert.equal(db.traces().length, 88)
  console.log('PASS cache benchmark .local/cache-safety.json')
} finally {
  await close()
}
