import { candidate } from './prompts.ts'
import { randomBytes } from 'node:crypto'
import { hash, settings, type Settings } from './guard.ts'

export type Team = Settings & {
  id: string
  eval: boolean
  expiresAt?: number
  spent: number
  tokens: number
  epoch: number
  experiment?: { id: string; active: boolean }
}
export type Trace = {
  id: string
  team: string
  time: number
  status: number
  policy: string
  model: string
  provider: string
  assignment?: { experiment: string; arm: 'A' | 'B'; preferred: 'groq' | 'cloudflare' }
  attempts: { provider: string; status: string; ms: number }[]
  ms: number
  upstream: number
  started: number
  firstWait: number
  beforeProvider: number
  cache: string
  cacheReason?: string
  similarity?: number
  redacted: Record<string, number>
  repair: boolean
  input: number
  output: number
  inr: number
  fallback: boolean
  mode: string
  source: string
  reason: string
  unknown: boolean
}
export interface Database {
  exec(sql: string): unknown
  prepare(sql: string): {
    all(...args: any[]): any[]
    run(...args: any[]): { changes: number | bigint }
  }
}
export class Repository {
  db: Database
  pending: Trace[] = []
  dropped = 0
  sessions = new Map<string, { team: string; key: string }>()
  constructor(db: Database) {
    this.db = db
    this.db.exec(`
 CREATE TABLE IF NOT EXISTS rpm_events(digest TEXT,ts INTEGER);
 CREATE INDEX IF NOT EXISTS rpm_key ON rpm_events(digest,ts);
 CREATE INDEX IF NOT EXISTS rpm_expiry ON rpm_events(ts);
 CREATE TABLE IF NOT EXISTS holds(id TEXT PRIMARY KEY, team TEXT, tokens INTEGER, inr REAL, since INTEGER);
 CREATE INDEX IF NOT EXISTS holds_team ON holds(team);
 CREATE TABLE IF NOT EXISTS teams(id TEXT PRIMARY KEY,data TEXT);
 CREATE TABLE IF NOT EXISTS keys(digest TEXT PRIMARY KEY,team TEXT,hint TEXT);
 CREATE TABLE IF NOT EXISTS traces(id TEXT PRIMARY KEY,data TEXT);
 CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,item TEXT,amount INTEGER,reason TEXT,eligible INTEGER);
 CREATE TABLE IF NOT EXISTS refunds(team TEXT,order_id TEXT,reference TEXT,PRIMARY KEY(team,order_id));
 CREATE TABLE IF NOT EXISTS prompts(version INTEGER PRIMARY KEY,body TEXT UNIQUE,active INTEGER);
 CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,data TEXT);
 INSERT OR IGNORE INTO orders VALUES('TM-1042','Alphonso mangoes',649,'Damaged on delivery',1),('TM-1058','Cold brew box',320,'Outside 48-hour window',0),('TM-1061','Basil pesto',245,'Item missing',1);
 INSERT OR IGNORE INTO prompts VALUES(1,'Classify this case as review or decline. Only return the label. Case {{case}}',1),(2,'Classify refund eligibility. Return review only for broken, damaged or missing items. Decline late requests. Return only review or decline. Case {{case}}',0);
 `)
    this.run('INSERT OR IGNORE INTO prompts(body,active) VALUES(?,0)', candidate)
    if (!this.team('care'))
      this.create({ name: 'Customer Care', blocked_topics: ['phishing'] }, false, 'care', false)
    for (const job of this.jobs())
      if (job.status === 'running' || job.status === 'queued')
        this.job({ ...job, status: 'interrupted' })
  }
  all(sql: string, ...args: any[]): any[] {
    return this.db.prepare(sql).all(...args)
  }
  run(sql: string, ...args: any[]) {
    return this.db.prepare(sql).run(...args)
  }
  atomic<T>(task: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = task()
      this.db.exec('COMMIT')
      return result
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  admit(digest: string, rpm: number, now: number) {
    return this.atomic(() => {
      this.run('DELETE FROM rpm_events WHERE ts<=?', now - 60000)
      const { n, first } = this.all(
        'SELECT COUNT(*) n, MIN(ts) first FROM rpm_events WHERE digest=?',
        digest
      )[0]
      if (n >= rpm) return Math.ceil((first + 60000 - now) / 1000)
      this.run('INSERT INTO rpm_events VALUES(?,?)', digest, now)
      return 0
    })
  }
  pendingBudget(team: string) {
    return this.all(
      'SELECT count(*) AS n,coalesce(sum(tokens),0) AS tokens,coalesce(sum(inr),0) AS inr FROM holds WHERE team=?',
      team
    )[0]
  }
  reserve(id: string, team: string, tokens: number, inr: number) {
    return this.atomic(() => {
      const current = this.team(team)!,
        held = this.pendingBudget(team)
      if (current.tokens + held.tokens + tokens > current.token_budget)
        return 'team_token_budget_exceeded'
      if (current.spent + held.inr + inr > current.budget_inr) return 'team_inr_budget_exceeded'
      this.run('INSERT INTO holds VALUES(?,?,?,?,?)', id, team, tokens, inr, Date.now())
      return ''
    })
  }
  settle(id: string, tokens: number, inr: number) {
    this.atomic(() => {
      const hold = this.all('SELECT team FROM holds WHERE id=?', id)[0]
      if (!hold) return
      if (tokens || inr) {
        const current = this.team(hold.team)!
        current.tokens += tokens
        current.spent += inr
        this.save(current)
      }
      this.run('DELETE FROM holds WHERE id=?', id)
    })
  }
  team(id: string): Team | undefined {
    const row = this.all('SELECT data FROM teams WHERE id=?', id)[0]
    if (row) return JSON.parse(row.data)
  }
  save(team: Team) {
    this.run('INSERT OR REPLACE INTO teams VALUES(?,?)', team.id, JSON.stringify(team))
  }
  teams(): Team[] {
    return this.all('SELECT data FROM teams').map((r) => JSON.parse(r.data))
  }
  create(input: unknown, evaluation = false, id: string = crypto.randomUUID(), issue = true) {
    const team = { ...settings.parse(input), id, spent: 0, tokens: 0, eval: evaluation, epoch: 0 }
    this.save(team)
    return { team, api_key: issue ? this.issue(id) : '' }
  }
  issue(team: string) {
    const key = 'tm_' + randomBytes(24).toString('base64url')
    this.run('INSERT INTO keys VALUES(?,?,?)', hash(key), team, key.slice(-6))
    return key
  }
  internal(team: string) {
    if (!this.sessions.has(team))
      this.sessions.set(team, { team, key: randomBytes(32).toString('hex') })
    return this.sessions.get(team)!.key
  }
  auth(key: string) {
    for (const session of this.sessions.values())
      if (session.key === key) return this.team(session.team)
    const row = this.all('SELECT team FROM keys WHERE digest=?', hash(key))[0]
    const result = row ? this.team(row.team) : undefined
    if (result?.expiresAt && result.expiresAt <= Date.now()) return
    return result
  }
  defer(task: () => Promise<void>) {
    setImmediate(() => void task())
  }
  enqueue(t: Trace) {
    if (this.pending.length >= 4096) {
      this.dropped++
      return
    }
    this.pending.push(t)
    if (this.pending.length === 1) setImmediate(() => this.flush())
  }
  flush() {
    if (!this.pending.length) return
    const rows = this.pending.splice(0)
    try {
      this.db.exec('BEGIN')
      const insert = this.db.prepare('INSERT INTO traces VALUES(?,?)')
      for (const trace of rows) insert.run(trace.id, JSON.stringify(trace))
      this.db.exec(
        'DELETE FROM traces WHERE rowid <= (SELECT max(rowid) - 10000 FROM traces); COMMIT'
      )
    } catch {
      try {
        this.db.exec('ROLLBACK')
      } catch {}
      this.dropped += rows.length
    }
  }
  traces(): Trace[] {
    return this.all('SELECT data FROM traces ORDER BY rowid DESC LIMIT 1000').map((r) =>
      JSON.parse(r.data)
    )
  }
  jobs() {
    return this.all('SELECT data FROM jobs ORDER BY rowid DESC LIMIT 20').map((r) =>
      JSON.parse(r.data)
    )
  }
  job(j: any) {
    this.run('INSERT OR REPLACE INTO jobs VALUES(?,?)', j.id, JSON.stringify(j))
  }
}
