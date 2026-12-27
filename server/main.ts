import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { Store } from './store.ts'
import { Gateway } from './gateway.ts'
import { simulated } from './providers.ts'
import { freeTransport } from './free.ts'
import { hash } from './guard.ts'
import { installDemo } from './demo.ts'
import { api } from './api.ts'
mkdirSync('.local', { recursive: true })
const judge = process.argv[2] === '--judge'
const test = judge || process.env.TOMATO_TEST === '1'
const batch = judge ? undefined : process.argv[2]
const live = !!batch
if (live && (test || !/^[a-z0-9-]{5,36}$/.test(batch) || process.argv[3] !== '--confirmed-free'))
  throw Error('A named free batch and explicit confirmation are required.')
const file = '.local/owner.key'
if (!test && !existsSync(file))
  writeFileSync(file, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 })
const secret = test
  ? (process.env.TOMATO_FIXTURE_KEY ?? randomBytes(32).toString('hex'))
  : readFileSync(file, 'utf8').trim()
if (!/^[a-f0-9]{64}$/.test(secret)) throw Error('Invalid owner file')
const db = new Store(
  test ? ':memory:' : live ? '.local/lab-' + batch + '.sqlite' : '.local/tomato.sqlite'
)
const gateway = live
  ? new Gateway(db, freeTransport(db), 'real', 30000, 1)
  : new Gateway(db, simulated(38))
const app = api(
  gateway,
  !live && (judge || process.env.TOMATO_EVAL === '1'),
  process.env.TOMATO_MCP === '1',
  hash(secret),!live&&!judge?installDemo:undefined
)
app.get('*', serveStatic({ root: './dist' }))
serve(
  {
    hostname: '127.0.0.1',
    port: Number(process.env.PORT ?? (live ? 8788 : judge ? 8789 : 8787)),
    fetch: app.fetch,
  },
  (info) => console.log('Tomato • ' + gateway.mode + ' • http://127.0.0.1:' + info.port)
)
process.on('exit', () => db.flush())
