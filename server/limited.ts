import { Buffer } from 'node:buffer'
import type { Repository } from './repository.ts'
import { Failure, type Transport, type Provider } from './providers.ts'
// Reserve before dispatch. A transport failure consumes its slot. No automatic replenishment.
export function limited(
  db: Repository,
  send: Transport,
  limits: Record<Provider, number>
): Transport {
  db.db.exec(
    'CREATE TABLE IF NOT EXISTS dispatches(id INTEGER PRIMARY KEY, provider TEXT, sent INTEGER, status INTEGER, tokens INTEGER, requests INTEGER)'
  )
  return async (p, b, signal) => {
    const id = db.atomic(() => {
      const rows = db.all('SELECT * FROM dispatches WHERE provider=? ORDER BY id DESC', p)
      const last = rows[0]
      const size = Buffer.byteLength(JSON.stringify(b))
      if (
        rows.length >= limits[p] ||
        size > 1600 ||
        (b.max_tokens ?? Infinity) > 128 ||
        rows.some((r) => r.status !== 200) ||
        (last &&
          p === 'groq' &&
          (last.tokens < size + 256 ||
            last.requests < 1 ||
            rows.filter((r) => r.sent > Date.now() - 60000).length >= 8))
      )
        throw new Failure(403)
      db.run('INSERT INTO dispatches(provider,sent) VALUES(?,?)', p, Date.now())
      return db.all('SELECT last_insert_rowid() AS id')[0].id
    })
    const r = await send(p, b, signal)
    const number = (key: string) => Number(r.headers.get(key)) || 0
    const tokens = number('x-ratelimit-remaining-tokens'),
      requests = number('x-ratelimit-remaining-requests')
    db.run(
      'UPDATE dispatches SET status=?,tokens=?,requests=? WHERE id=?',
      r.status,
      tokens,
      requests,
      id
    )
    return r
  }
}
