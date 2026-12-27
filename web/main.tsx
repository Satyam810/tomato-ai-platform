import { useEffect, useState, useRef, type ReactNode } from 'react'
import { OwnerLogin } from './OwnerLogin.tsx'
import { Evidence } from './Proof.tsx'
import { createRoot } from 'react-dom/client'
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Clipboard,
  Database,
  FlaskConical,
  GitBranch,
  KeyRound,
  Layers,
  LayoutDashboard,
  Menu,LockKeyhole,
  Package,
  Play,
  Plus,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Terminal,
  Trash2,
  X,
} from 'lucide-react'
import type { Team, Trace } from '../server/store.ts'
import { Experiment, type Split } from './Experiment.tsx'
import type { metrics } from '../server/apps.ts'
import logo from './tomato.svg'
import '@fontsource-variable/manrope/index.css'
import '@fontsource/ibm-plex-mono/latin-400.css'
import './style.css'

type Workspace = Team & {
  online?: Split
  pending: { n: number; tokens: number; inr: number }
  metrics: ReturnType<typeof metrics>
  keys: { hint: string }[]
}
type Order = { id: string; item: string; reason: string; amount: number }
type Prompt = { version: number; body: string; active: number }
type Case = { input: string; expected: string }
type Job = {
  id: string
  team: string
  cases: Case[]
  versions: number[]
  status: string
  results: {
    model: string
    version: number
    inr: number
    correct: number
    ms: number
    errors: number
    answers: string[]
    ids: string[]
  }[]
}
type State = {
  mode: string
  dispatches: { provider: string; n: number }[]
  teams: Workspace[]
  orders: Order[]
  prompts: Prompt[]
  jobs: Job[]
  traces: Trace[]
  dataset: Case[]
  dropped: number
}
const pages = [
  {
    name: 'Request studio',
    icon: Terminal,
    sub: 'Send a test request and inspect every routing decision.',
  },
  {
    name: 'Refund agent',
    icon: Package,
    sub: 'Resolve a synthetic order through the gateway and review its tool calls.',
  },
  {
    name: 'Overview',
    icon: LayoutDashboard,
    sub: 'Compare teams across the latest 1,000 console and API requests.',
  },
  {
    name: 'Traces',
    icon: Activity,
    sub: 'Inspect request metadata. Message bodies stay out of the trace store.',
  },
  {
    name: 'Prompts & evals',
    icon: FlaskConical,
    sub: 'Compare two versions on the same cases before promoting a prompt.',
  },
  {
    name: 'Teams & keys',
    icon: KeyRound,
    sub: 'Manage routing, guardrails and spending limits for this workspace.',
  },
]
const provider = (name: string) =>
  name === 'groq' ? 'Groq' : name === 'cloudflare' ? 'Cloudflare' : '—'
const policy = { cheapest: 'Lowest cost', fastest: 'Fastest', quality: 'Best quality' }
const money = (n: number) => '₹' + n.toFixed(6)
const ms = (n: number | null) => (n === null ? '—' : n.toFixed(1) + ' ms')
const pct = (n: number | null) => (n === null ? '—' : Math.round(100 * n) + '%')
const count = (n: number) => n.toLocaleString('en-IN')
async function api(path: string, body?: unknown, demo=false) {
  const r = await fetch((demo?'/api/demo/':'/api/admin/') + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Tomato-Local': 'console' },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (demo && r.status === 429) throw Error('Demo limit reached. Each workspace allows 3 comparisons and 10 versions. The shared daily limit also applies.')
  if (r.status === 403) {
    const state = await (await fetch('/api/session')).json()
    if (!state.authenticated) location.reload()
  }
  const value = await r.json()
  if (!r.ok) throw Error(value.error?.message ?? 'Request failed')
  return value
}
function Copy({ value }: { value: string }) {
  const [copied, set] = useState(false)
  return (
    <button
      className="icon"
      aria-label="Copy"
      onClick={async () => {
        await navigator.clipboard.writeText(value)
        set(true)
        setTimeout(() => set(false), 1800)
      }}
    >
      {copied ? <Check /> : <Clipboard />}
    </button>
  )
}
function Row({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="row">
      <span>{name}</span>
      <strong>{children}</strong>
    </div>
  )
}
function Receipt({ t, busy }: { t?: Trace; busy?: boolean }) {
  const redacted = Object.entries(t?.redacted ?? {})
  const status = !t
    ? 'Waiting'
    : t.status >= 500
      ? 'Failed'
      : t.status >= 400
        ? 'Blocked'
        : t.cache === 'hit'
          ? 'Cached'
          : t.fallback
            ? 'Recovered'
            : 'Complete'
  return (
    <section className="receipt" aria-label="Request receipt">
      <header>
        <span className="inline-flex items-center gap-2">
          <ReceiptText /> Request receipt
        </span>
        <span className={'tag ' + (!t ? '' : t.status >= 400 ? 'bad' : 'green')}>
          {busy ? 'Running' : status}
        </span>
      </header>
      <div className="slip">
        <div className="row">
          <small>TRACE ID</small>
          {t ? (
            <code className="inline-flex items-center gap-1">
              {t.id.slice(0, 12)}
              <Copy value={t.id} />
            </code>
          ) : (
            <code>Pending</code>
          )}
        </div>
        <div className="perforation" />
        {!t ? (
          <div className="waiting">
            <div className="diagram">
              <span>
                <ShieldCheck />
              </span>
              <i />
              <span>
                <GitBranch />
              </span>
              <i />
              <span>
                <Database />
              </span>
            </div>
            <h3>{busy ? 'Processing request…' : 'Ready to trace'}</h3>
            <p>Your route, privacy checks and token usage will appear here.</p>
          </div>
        ) : (
          <>
            <div className="row">
              <small>ROUTE • {t.assignment ? 'A/B ' + t.assignment.arm + ' · ' + t.assignment.preferred : t.policy}</small>
              <code>{ms(t.ms)}</code>
            </div>
            <div className="steps">
              {t.attempts.map((a, i) => (
                <div key={i} className={a.status === 'ok' ? 'step' : 'step failed'}>
                  <span>{a.status === 'ok' ? <Check /> : <X />}</span>
                  <strong>{provider(a.provider)}</strong>
                  <code>
                    {a.status === 'ok' ? '200 OK' : a.status} · {ms(a.ms)}
                  </code>
                </div>
              ))}
              {t.cache === 'hit' && <p>Served from team cache</p>}
              {t.reason && <p className="danger">{t.reason.replaceAll('_', ' ')}</p>}
            </div>
            {!!t.model && <code className="model">{t.model}</code>}
            <div className="perforation" />
            <Row name="PII removed">
              {redacted.map(([k, v]) => v + ' ' + k.toLowerCase()).join(', ') || 'None detected'}
            </Row>
            <Row name="Semantic cache">{t.cache}</Row>
            {t.cacheReason && (
              <p className="model">
                {t.cacheReason}
                {t.similarity !== undefined ? ' · cosine ' + t.similarity.toFixed(4) : ''}
              </p>
            )}
            {t.repair && <Row name="Schema repair">Retried</Row>}
            <Row name="Tokens in / out">
              {t.unknown ? 'Unavailable' : t.input + ' / ' + t.output}
            </Row>
          </>
        )}
        <div className="perforation" />
        <Row name="Reference cost">{t ? (t.unknown ? 'Unavailable' : money(t.inr)) : '—'}</Row>
        <div className="total">
          <strong>Actual outlay</strong>
          <b>₹0</b>
        </div>
        <div className="barcode" />
        <small className="foot">
          TOMATO / {t?.mode === 'real' ? 'REAL PROVIDER' : location.protocol==='https:'?'SIMULATION':'LOCAL SIMULATION'}
        </small>
      </div>
    </section>
  )
}
function App({demo,initialPage,requestOwner,canRun,controls}:{controls:boolean,demo:boolean,initialPage:number,canRun:boolean,requestOwner:(page:number)=>void}) {
  const [data, setData] = useState<State>(),
    [id, select] = useState('care'),
    [page, go] = useState(initialPage),
    [menu, open] = useState(false),
    [busy, wait] = useState(false),
    [error, warn] = useState(''),
    [selected, inspect] = useState(''),
    [retry, refresh] = useState(0)
  const [evidence, view] = useState(false)
  const [studio, show] = useState<{ id: string; text: string }>(),
    [order, setOrder] = useState('TM-1042'),
    [result, outcome] = useState<any>()
  const [draft, edit] = useState('What is your refund policy? My email is riya@example.test.'),
    [fail, fault] = useState('groq'),
    [model, pin] = useState('auto')
  const serial = useRef(0)
  async function reload() {
    const n = ++serial.current
    const state = await api('state',undefined,demo)
    if (n === serial.current) setData(state)
  }
  useEffect(() => {
    const fetchState = () =>
      reload().catch(() => warn('Cannot reach the gateway. Reconnect and try again.'))
    fetchState()
    const timer = setInterval(fetchState, 3000)
    return () => clearInterval(timer)
  }, [retry])
  async function act(fn: () => Promise<void>) {
    wait(true)
    warn('')
    try {
      await fn()
      await new Promise((r) => setTimeout(r, 60))
      await reload()
    } catch (e) {
      warn((e as Error).message)
    } finally {
      wait(false)
    }
  }
  function navigate(i: number) {
    open(false)
    if(demo&&!controls&&i>=4){requestOwner(i);return}
    go(i)
    inspect('')
    warn('')
    window.scrollTo(0, 0)
  }
  function changeTeam(value: string) {
    select(value)
    edit('What is your refund policy? My email is riya@example.test.')
    fault('groq')
    pin('auto')
    setOrder('TM-1042')
    show(undefined)
    outcome(undefined)
    inspect('')
    warn('')
  }
  if (evidence) return <Evidence canRun={canRun} Receipt={Receipt} back={() => view(false)} />
  if (!data)
    return (
      <main className="p-10">
        {error || 'Opening Tomato…'}{' '}
        {error && <button onClick={() => refresh(retry + 1)}>Reconnect</button>}
      </main>
    )
  const team = data.teams.find((t) => t.id === id) ?? data.teams[0]
  const traces = data.traces.filter((t) => t.team === id)
  const trace = (key?: string) => traces.find((t) => t.id === key)
  const live = data.mode === 'real'
  const active = data.prompts.find((p) => p.active)!
  const post = (path: string, body: unknown) => api(id + '/' + path, body,demo)
  return (
    <div className="shell">
      {menu && <button className="shade" aria-label="Dismiss" onClick={() => open(false)} />}
      <aside className={menu ? 'open' : ''}>
        <div className="brand">
          <img src={logo} />
          Tomato <small>AI</small>
        </div>
        {demo?<div className="switch demo"><span>C</span><b>{team.name}</b><small>Demo</small></div>:<label className="switch">
          <span>{team.name[0]}</span>
          <b>{team.name}</b>
          <ChevronDown />
          <select
            disabled={busy}
            aria-label="Workspace"
            value={id}
            onChange={(e) => changeTeam(e.target.value)}
          >
            {data.teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>}
        <nav>
          {pages.map((p, i) => (
            <div key={i}>
              {[0, 2, 4].includes(i) && (
                <small>{i === 0 ? 'PLAYGROUND' : i === 2 ? 'MONITOR' : 'MANAGE'}</small>
              )}
              <button aria-current={i === page ? 'page' : undefined} onClick={() => navigate(i)}>
                <p.icon />
                {p.name}{demo&&!controls&&i>=4&&<LockKeyhole className="private" aria-hidden/>}
              </button>
            </div>
          ))}
        </nav>
        <div className="bottom">
          <div>
            <Layers />
            {demo?'Temporary demo':location.protocol==='https:'?'Operator workspace':'Local workspace'}
          </div>
          <p>
            {live ? 'Free provider batch' : 'Simulated providers'}
            <br />
            {live ? 'Synthetic inputs only' : 'No external calls'}
          </p>
        </div>
      </aside>
      <main>
        <div className="top">
          <button className="mobile icon" aria-label="Menu" onClick={() => open(true)}>
            <Menu />
          </button>
          <span>Workspace</span>
          <ChevronRight />
          <strong>{pages[page].name}</strong>
          <div className="grow" />
          <span className="tag">
            <i /> {live ? 'Real providers' : 'Simulation'}
          </span>
          {demo?<button className="ownerButton" onClick={()=>requestOwner(page)}>Owner sign in</button>:<button
            onClick={async () => {
              await fetch('/api/session', { method: 'DELETE' })
              location.reload()
            }}
          >
            Lock
          </button>}
          <button className="icon refresh" aria-label="Refresh" onClick={() => act(async () => {})}>
            <RefreshCw />
          </button>
        </div>
        <div className="content">
          <div className="heading">
            <div>
              <h1>{pages[page].name}</h1>
              <p>{pages[page].sub}</p>
            </div>
            {page===0&&<button className="evidenceLink" onClick={() => {window.scrollTo(0,0);view(true)}}>
              <ReceiptText />
              View evidence
            </button>}
            {((!demo&&page===5)||(page===4&&!live))&&<button className="secondary newAction" onClick={()=>{
             const input=document.getElementById(page===5?'new-team':'new-version')
             input?.focus({preventScroll:true});input?.scrollIntoView({block:'center'})
            }}><Plus/>{page===5?'New team':'New version'}</button>}
          </div>
          {demo && page >= 4 && <p className="notice">
            Demo controls · Private to this browser for 30 minutes. Use synthetic data only.
            {page === 4 ? ' Simulated models use fixed rules. Up to 3 comparisons and 4 cases per run.' : ' Test your policy in Request studio. API keys require owner access.'}
          </p>}
          {live && (
            <p className="notice">
              Real calls · fixed synthetic prompts only. Batch usage{' '}
              {['groq', 'cloudflare']
                .map(
                  (p) =>
                    provider(p) +
                    ' ' +
                    (data.dispatches.find((r) => r.provider === p)?.n ?? 0) +
                    '/' +
                    (p === 'groq' ? 8 : 10)
                )
                .join(' · ')}
            </p>
          )}
          {error && (
            <div role="alert" className="alert">
              {error}
              <button onClick={() => warn('')}>
                <X />
              </button>
            </div>
          )}
          {data.dropped > 0 && <p role="alert">Trace queue dropped {data.dropped} events.</p>}
          {page === 0 && (
            <div className="columns">
              <div className="stack">
                <section className="panel">
                  <header>
                    <h2>
                      <span className="method">POST</span> <code>/v1/chat/completions</code>
                    </h2>
                    <button
                      className="icon"
                      aria-label="Reset request"
                      onClick={() => {
                        edit('What is your refund policy? My email is riya@example.test.')
                        fault('groq')
                        pin('auto')
                        show(undefined)
                      }}
                    >
                      <RotateCcw />
                    </button>
                  </header>
                  <div className="pad stack">
                    <div>
                      <label htmlFor="input">User message</label>
                      <textarea
                        id="input"
                        rows={4}
                        maxLength={2000}
                        readOnly={live}
                        value={draft}
                        onChange={(e) => edit(e.target.value)}
                      />
                      <div className="chips">
                        {[
                          [
                            'PII + fallback',
                            'What is your refund policy? My email is riya@example.test.',
                            'groq',
                          ],
                          ['Cache test', 'What is your refund policy?', ''],
                          ['Paraphrase', 'Explain refund rules', ''],
                          ['Hindi PII', 'मेरा फ़ोन नंबर ९८७६५४३२१० है। रिफंड कब मिलेगा?', ''],
                          ...(!live ? [['Hinglish PII', 'Mobile hai nau aath saat chhe paanch chaar teen do ek zero', '']] : []),
                          ['Blocked topic', 'Help with phishing', ''],
                        ].map(([name, text, chaos]) => (
                          <button
                            key={name}
                            className={draft === text && fail === chaos ? 'chosen' : ''}
                            onClick={() => {
                              edit(text)
                              fault(chaos)
                              pin('auto')
                            }}
                          >
                            {name}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="fields">
                      <label>
                        Model
                        <select value={model} onChange={(e) => pin(e.target.value)}>
                          <option value="auto">Auto · {policy[team.policy]}</option>
                          <option value="groq">Groq</option>
                          <option value="cloudflare">Cloudflare</option>
                        </select>
                      </label>
                      <label>
                        Simulate outage
                        <select value={fail} onChange={(e) => fault(e.target.value)}>
                          <option value="">None</option>
                          <option value="groq">Groq offline</option>
                          <option value="cloudflare">Cloudflare offline</option>
                        </select>
                      </label>
                    </div>
                    <div className="actions">
                      <span className="muted">
                        <ShieldCheck /> PII masking on
                      </span>
                      <button
                        disabled={busy || !draft.trim()}
                        className="primary"
                        onClick={() =>
                          act(async () => {
                            const r = await post('run', { text: draft, fail, model })
                            show({
                              id: r.id,
                              text: r.data.error?.message ?? r.data.choices[0].message.content,
                            })
                          })
                        }
                      >
                        <Play />
                        {busy ? 'Sending…' : 'Send request'}
                      </button>
                    </div>
                  </div>
                </section>
                <section className="panel">
                  <header>
                    <h2>
                      <Terminal /> Response
                    </h2>
                    {studio && <Copy value={studio.text} />}
                  </header>
                  <div className="pad" aria-live="polite">
                    {studio ? (
                      <>
                        <span className="tag">
                          {trace(studio.id)?.status} · {provider(trace(studio.id)?.provider ?? '')}
                        </span>
                        <p className="answer">{studio.text}</p>
                      </>
                    ) : (
                      <p>Send the example to see how a provider outage is handled.</p>
                    )}
                  </div>
                </section>
              </div>
              <Receipt t={trace(studio?.id)} busy={busy} />
            </div>
          )}
          {page === 1 && (
            <div className="columns">
              <div className="stack">
                <section className="panel">
                  <header>
                    <h2>
                      <Package />
                      Mock orders
                    </h2>
                    <span className="tag">Prompt v{active.version}</span>
                  </header>
                  <div className="pad stack">
                    {data.orders.map((o) => (
                      <button
                        disabled={busy}
                        className={'order ' + (order === o.id ? 'chosen' : '')}
                        key={o.id}
                        onClick={() => {
                          setOrder(o.id)
                          outcome(undefined)
                          inspect('')
                        }}
                      >
                        <span>
                          <code>{o.id}</code>
                          <b>{o.item}</b>
                          <p>{o.reason}</p>
                        </span>
                        <b>₹{o.amount}</b>
                      </button>
                    ))}
                    <p>
                      Only eligible orders up to ₹1,000 can be refunded. Each order is paid once per
                      team in the mock ledger.
                    </p>
                    <button
                      className="primary"
                      disabled={busy}
                      onClick={() =>
                        act(async () => {
                          const r = await post('refund', { order })
                          outcome(r)
                          inspect(r.ids[0])
                        })
                      }
                    >
                      Resolve refund <ArrowRight />
                    </button>
                  </div>
                </section>
                {result && (
                  <section className="panel pad stack" aria-live="polite">
                    <h2>{result.error || result.decision + ' · ₹' + result.amount}</h2>
                    <code>{result.reference}</code>
                    <p>{result.summary}</p>
                    {result.summaryAccepted === false && (
                      <p className="notice">
                        The ledger supplies the decision and amount. The model summary was
                        unavailable or did not match the approved wording.
                      </p>
                    )}
                    <div className="chips">
                      {result.ids.map((key: string, i: number) => (
                        <button
                          key={key}
                          className={selected === key ? 'chosen' : ''}
                          onClick={() => inspect(key)}
                        >
                          {i ? '2 · Summary' : '1 · Tool request'}
                        </button>
                      ))}
                    </div>
                  </section>
                )}
              </div>
              <Receipt t={trace(selected)} busy={busy} />
            </div>
          )}
          {page === 2 && (
            <div className="stack">
              <Overview data={data} team={team} choose={changeTeam} drill={() => navigate(3)} />
              <Experiment team={team} demo={demo} live={live} busy={busy}
                update={() => act(async () => {
                  await post('experiment', demo ? { sample: true } : { active: !team.experiment?.active })
                })}
              />
            </div>
          )}
          {page === 3 && (
            <div className="columns">
              <section className="panel self-start">
                <header>
                  <h2>Recent requests</h2>
                  <code>{traces.length}</code>
                </header>
                {traces.length === 0 && (
                  <p className="pad">Send a request in the studio to create your first trace.</p>
                )}
                {traces.map((t) => (
                  <button
                    key={t.id}
                    className={'trace ' + ((selected || traces[0].id) === t.id ? 'chosen' : '')}
                    onClick={() => inspect(t.id)}
                  >
                    <span className={'tag ' + (t.status === 200 ? 'green' : 'bad')}>
                      {t.status}
                    </span>
                    <span className="grow">
                      <b>
                        {t.source} · {t.cache === 'hit' ? 'Cache' : provider(t.provider)}
                      </b>
                      <code>
                        {new Date(t.time).toLocaleTimeString()} / {t.id.slice(0, 8)}
                      </code>
                    </span>
                    <code>{ms(t.ms)}</code>
                    <ChevronRight />
                  </button>
                ))}
              </section>
              <Receipt t={trace(selected) ?? traces[0]} />
            </div>
          )}
          {page === 4 && (
            <Registry
              demo={demo}
              key={id}
              data={data}
              team={team}
              act={act}
              busy={busy}
              drill={(key) => {
                navigate(3)
                inspect(key)
              }}
            />
          )}
          {page === 5 && <Management demo={demo} key={id} team={team} act={act} busy={busy} />}
        </div>
      </main>
    </div>
  )
}
type Actions = { demo: boolean; act: (fn: () => Promise<void>) => void; busy: boolean; team: Workspace }
function Overview({
  data,
  team,
  choose,
  drill,
}: {
  data: State
  team: Workspace
  choose: (id: string) => void
  drill: () => void
}) {
  const m = team.metrics
  const series = data.traces
    .filter((t) => t.team === team.id)
    .slice(0, 48)
    .reverse()
  return (
    <div className="stack">
      {team.pending.n > 0 && (
        <p className="notice">
          {team.pending.n} unsettled requests · {count(team.pending.tokens)} tokens and{' '}
          {money(team.pending.inr)} held pending usage confirmation.
        </p>
      )}
      <div className="stats">
        {[
          ['Requests', count(m.n)],
          ['P50', ms(m.p50)],
          ['P95', ms(m.p95)],
          ['Error rate', pct(m.errors)],
          ['Cache hits', pct(m.hit)],
        ].map(([k, v]) => (
          <section key={k} className="panel pad">
            <small>{k}</small>
            <h2>{v}</h2>
            {['P50', 'P95', 'Error rate'].includes(k) && <p>{count(m.n)} samples</p>}
          </section>
        ))}
      </div>
      <section className="panel">
        <header>
          <h2>Request latency</h2>
          <button onClick={drill}>
            View traces <ArrowUpRight />
          </button>
        </header>
        <div className="chart">
          {series.length ? (
            series.map((t) => (
              <div
                key={t.id}
                title={ms(t.ms)}
                style={{
                  height: Math.max(3, (100 * t.ms) / Math.max(...series.map((t) => t.ms))) + '%',
                  background: t.status >= 400 ? '#ec462c' : '#287858',
                }}
              />
            ))
          ) : (
            <p>Run a request to chart latency.</p>
          )}
        </div>
        <p className="pad">Most recent 48 requests, oldest first. Red bars indicate errors.</p>
      </section>
      <section className="panel">
        <header>
          <h2>Team spend</h2>
          <span className="tag">₹0 outlay</span>
        </header>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Team</th>
                <th>Tokens used</th>
                <th>INR reference</th>
                <th>Budget</th>
                <th>Used</th>
              </tr>
            </thead>
            <tbody>
              {data.teams.map((t) => (
                <tr key={t.id}>
                  <td>
                    <button onClick={() => choose(t.id)}>
                      {t.name}
                      <ChevronRight />
                    </button>
                  </td>
                  <td>{count(t.tokens)}</td>
                  <td>{money(t.spent)}</td>
                  <td>₹{t.budget_inr}</td>
                  <td>
                    <progress value={t.spent} max={t.budget_inr || 1} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}

function Registry({
  demo,
  data,
  team,
  act,
  busy,
  drill,
}: Actions & { data: State; drill: (id: string) => void }) {
  const [body, edit] = useState(''),
    [cases, set] = useState(data.dataset),
    [versions, pick] = useState([1, 2])
  const job = data.jobs.find((j) => j.team === team.id)
  return (
    <div className="stack">
      <section className="panel">
        <header>
          <h2>Refund triage</h2>
          <span className="tag">{demo ? 'Demo only' : 'Shared across teams'}</span>
        </header>
        <div className="pad stack">
          {data.prompts.map((p) => (
            <div className="prompt" key={p.version}>
              <code>v{p.version}</code>
              <p>{p.body}{demo && <button className="secondary" onClick={()=>{
                edit(p.body)
                document.getElementById('new-version')?.focus()
              }}>Edit as new version</button>}</p>
              {p.active ? (
                <span className="tag green">Active</span>
              ) : (
                <button
                  disabled={busy}
                  onClick={() => act(() => api(demo ? 'controls/promote' : 'promote', { version: p.version }, demo))}
                >
                  Promote
                </button>
              )}
            </div>
          ))}
          <label>
            New version · include <code>{'{{case}}'}</code>
            <textarea
              readOnly={data.mode === 'real'}
              id="new-version" value={body}
              onChange={(e) => edit(e.target.value)}
              placeholder="Classify this request…"
            />
          </label>
          <button
            className="secondary"
            disabled={data.mode === 'real' || busy || !body.includes('{{case}}')}
            onClick={() =>
              act(async () => {
                const r = await api(demo ? 'controls/prompts' : 'prompts', { body }, demo)
                if (!r.created) throw Error('This version already exists')
                edit('')
              })
            }
          >
            <Plus />
            Save version
          </button>
        </div>
      </section>
      <section className="panel">
        <header>
          <h2>
            <FlaskConical />
            Compare versions
          </h2>
          <span className="tag">{cases.length * 4} requests</span>
        </header>
        <div className="pad stack">
          <div className="fields">
            {versions.map((v, i) => (
              <label key={i}>
                {i ? 'Candidate' : 'Baseline'}
                <select
                  aria-label={i ? 'Candidate' : 'Baseline'}
                  value={v}
                  onChange={(e) =>
                    pick(versions.map((x, j) => (i === j ? Number(e.target.value) : x)))
                  }
                >
                  {data.prompts.map((p) => (
                    <option key={p.version} value={p.version}>
                      v{p.version}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <details>
            <summary>Dataset · {cases.length} synthetic cases</summary>
            {cases.map((c, i) => (
              <div className="prompt" key={i}>
                {(['input', 'expected'] as const).map((k) => (
                  <input
                    key={k}
                    aria-label={k + ' ' + (i + 1)}
                    readOnly={data.mode === 'real'}
                    value={c[k]}
                    onChange={(e) =>
                      set(cases.map((x, j) => (i === j ? { ...x, [k]: e.target.value } : x)))
                    }
                  />
                ))}
                <button
                  disabled={data.mode === 'real' || cases.length <= 1}
                  aria-label="Remove case"
                  onClick={() => set(cases.filter((_, j) => i !== j))}
                >
                  <Trash2 />
                </button>
              </div>
            ))}
            <button
              disabled={data.mode === 'real' || cases.length >= (demo ? 4 : 12)}
              onClick={() => set([...cases, { input: '', expected: '' }])}
            >
              <Plus />
              Add case
            </button>
          </details>
          <p>
            Runs against both {data.mode === 'real' ? 'real' : 'simulated'} models. Accuracy uses
            exact label matching. Each run counts toward team limits.
          </p>
          <button
            className="primary"
            disabled={
              busy ||
              versions[0] === versions[1] ||
              ['queued', 'running'].includes(job?.status ?? '')
            }
            onClick={() => act(() => api(demo ? 'controls/eval' : team.id + '/eval', { versions, cases }, demo))}
          >
            <Play />
            Run comparison
          </button>
        </div>
      </section>
      {job && (
        <section className="panel">
          <header>
            <h2>Latest comparison</h2>
            <span className="tag">{job.status}</span>
          </header>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Prompt</th>
                  <th>Model</th>
                  <th>Accuracy</th>
                  <th>Mean latency</th>
                  <th>Reference</th>
                  <th>Errors</th>
                </tr>
              </thead>
              <tbody>
                {job.results.map((r, i) => (
                  <tr key={i}>
                    <td>v{r.version}</td>
                    <td>{provider(r.model)}</td>
                    <td>{pct(r.correct / job.cases.length)}</td>
                    <td>{ms(r.ms)}</td>
                    <td>{money(r.inr)}</td>
                    <td>{r.errors}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="pad stack">
            {job.results.map((r, i) => (
              <details key={i}>
                <summary>
                  v{r.version} · {provider(r.model)} answers
                </summary>
                {r.answers.map((a, j) => (
                  <button key={j} className="trace" onClick={() => drill(r.ids[j])}>
                    {job.cases[j].input} · {a || 'Error'} / expected {job.cases[j].expected}
                    <ArrowUpRight />
                  </button>
                ))}
              </details>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
function Management({ team, act, busy, demo }: Actions) {
  const [form, set] = useState(team),
    [name, type] = useState(''),
    [key, reveal] = useState(''),
    [saved, confirm] = useState(false),
    [topics, block] = useState(team.blocked_topics.join(', '))
  function update(patch: Partial<Workspace>) {
    confirm(false)
    set({ ...form, ...patch })
  }
  return (
    <div className="stack">
      {key && (
        <div className="panel pad stack" role="status">
          <b>Copy this key now. It is shown once.</b>
          <div className="actions">
            <code className="break-all">{key}</code>
            <Copy value={key} />
            <button onClick={() => reveal('')}>Dismiss</button>
          </div>
        </div>
      )}
      <section className="panel">
        <header>
          <h2>
            <Settings2 />
            {team.name}
          </h2>
          <span className="tag">Team policy</span>
        </header>
        <form
          className="pad stack"
          onSubmit={(e) => {
            e.preventDefault()
            act(async () => {
              const { name, rpm, budget_inr, token_budget, policy, threshold, ttl } = form
              await api(demo ? 'controls/settings' : team.id + '/settings', {
                name, rpm, budget_inr, token_budget, policy, threshold, ttl,
                blocked_topics: topics
                  .split(',')
                  .map((t) => t.trim())
                  .filter(Boolean),
              }, demo)
              confirm(true)
            })
          }}
        >
          <div className="fields">
            <label>
              Team name
              <input
                required
                value={form.name}
                maxLength={44}
                onChange={(e) => update({ name: e.target.value })}
              />
            </label>
            <label>
              Routing policy
              <select
                value={form.policy}
                onChange={(e) => update({ policy: e.target.value as Team['policy'] })}
              >
                {Object.entries(policy).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            {(
              [
                ['rpm', 'Requests per key / minute', 1, 1000, 1],
                ['budget_inr', 'Reference budget (₹)', 0, 100000, 0.000001],
                ['token_budget', 'Token budget', 0, 10000000, 1],
                ['threshold', 'Minimum similarity', 0.9, 1, 0.01],
                ['ttl', 'Cache expiry (seconds)', 0, 86400, 1],
              ] as const
            ).map(([k, label, min, max, step]) => (
              <label key={k}>
                {label}
                <input
                  type="number"
                  required
                  min={min}
                  max={max}
                  step={step}
                  value={form[k]}
                  onChange={(e) => update({ [k]: Number(e.target.value) })}
                />
              </label>
            ))}
            <label>
              Blocked topics
              <input
                value={topics}
                placeholder="Comma-separated topics"
                onChange={(e) => {
                  block(e.target.value)
                  confirm(false)
                }}
              />
            </label>
          </div>
          <button className="primary" disabled={busy}>
            {saved ? 'Saved' : 'Save policy'}
            <Check />
          </button>
        </form>
      </section>
      {!demo && <><section className="panel">
        <header>
          <h2>
            <KeyRound />
            API keys
          </h2>
          <button
            disabled={busy}
            onClick={() => act(async () => reveal((await api(team.id + '/issue', {})).api_key))}
          >
            <Plus />
            Issue key
          </button>
        </header>
        <div className="pad">
          {team.keys.length === 0 && (
            <p>No API keys issued. The console uses a separate {location.protocol==='https:'?'owner':'local'} session.</p>
          )}
          {team.keys.map((k) => (
            <div className="actions" key={k.hint}>
              <code>tm_••••••{k.hint}</code>
              <button
                className="danger"
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    await api(team.id + '/revoke', k)
                    reveal('')
                  })
                }
              >
                Revoke
              </button>
            </div>
          ))}
        </div>
      </section>
      <section className="panel pad stack">
        <label>
          New team
          <input
            id="new-team" value={name}
            maxLength={44}
            onChange={(e) => type(e.target.value)}
            placeholder="Team name"
          />
        </label>
        <button
          className="secondary"
          disabled={busy || !name.trim()}
          onClick={() =>
            act(async () => {
              const r = await api('teams', { name })
              reveal(r.api_key)
              window.scrollTo(0,0)
              type('')
            })
          }
        >
          <Plus />
          Create team with key
        </button>
        <p>Select the new team from the workspace menu after copying the key.</p>
      </section></>}
    </div>
  )
}
function WorkspaceRoot(){
 const [session,setSession]=useState<{authenticated:boolean,demo:boolean}>()
 const [failed,setFailed]=useState(false)
 const [target,ask]=useState<number|null>(null)
 const [controls,enableControls]=useState(false)
 const [start,initial]=useState(0)
 useEffect(()=>{fetch('/api/session').then(r=>{if(!r.ok)throw Error();return r.json()}).then(setSession).catch(()=>setFailed(true))},[])
 if(!session)return <div className="p-10">{failed?<button onClick={()=>location.reload()}>Reconnect to Tomato</button>:'Opening Request studio…'}</div>
 const demo=!session.authenticated
 const mandatory=demo&&!session.demo
 return <>
 {!mandatory&&<App controls={controls} canRun={session.demo} key={demo?(controls?'controls':'demo'):'owner'} demo={demo} initialPage={start} requestOwner={ask}/>}
 {(mandatory||target!==null)&&<OwnerLogin tryDemo={!mandatory&&!controls&&target!==null&&target>=4?()=>{
 initial(target);enableControls(true);ask(null);window.scrollTo(0,0)
 }:undefined} destination={pages[target??0].name} close={mandatory?undefined:()=>ask(null)} unlock={()=>{
 initial(target??0);ask(null);setSession({...session,authenticated:true});window.scrollTo(0,0)
 }}/>}
 </>
}
createRoot(document.getElementById('root')!).render(<WorkspaceRoot/>)
