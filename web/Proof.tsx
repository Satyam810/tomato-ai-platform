import { useState, type ComponentType } from 'react'
import { ArrowRight, ArrowLeft, ShieldCheck, Check, FlaskConical, ReceiptText } from 'lucide-react'
import report from '../evidence/providers.json'
import type { Trace } from '../server/repository.ts'
import { Reproduce, RefundProof } from './RefundProof.tsx'
import type { Proof } from '../server/scenario.ts'
import './proof.css'

type Slip = ComponentType<{ t?: Trace }>
const time = new Date(report.at).toLocaleString('en-IN', {
  dateStyle: 'medium',
  timeStyle: 'short',
})
const name = (s: string) => (s === 'groq' ? 'Groq' : 'Cloudflare')
const labels = ['Outage', 'Refund', 'Evaluations']
const trace = (id: string) => report.traces.find((t) => t.id === id)! as unknown as Trace
export function Evidence({
  Receipt,
  back,
  canRun,
}: {
  Receipt: Slip
  back: () => void
  canRun: boolean
}) {
  const [tab, select] = useState(0),
    [part, pick] = useState(0),
    [index, row] = useState(0),
    [sample, setCase] = useState(0)
  const [proof, setProof] = useState<Proof>()
  if (proof)
    return <RefundProof Receipt={Receipt} proof={proof} onClose={() => setProof(undefined)} />
  const run = report.results[index]
  const steps = [...report.refund.ids, ...report.replay.ids]
  const t = trace(tab === 0 ? report.outage.id : tab === 1 ? steps[part] : run.ids[sample])
  return (
    <div className="proof">
      <div className="proofnav">
        <button onClick={back}>
          <ArrowLeft />
          Back
        </button>
        <span className="tag green">Recorded provider calls</span>
      </div>
      <h1>Provider evidence</h1>
      <p>
        {time} · 29 requests with synthetic data · Viewing this record sends no requests to AI
        providers.
      </p>
      {canRun && <Reproduce onProof={setProof} />}
      <div className="tabs">
        {labels.map((v, i) => (
          <button key={v} aria-pressed={i === tab} onClick={() => select(i)}>
            {v}
          </button>
        ))}
      </div>
      <div className="columns">
        <div className="stack">
          {tab === 0 && (
            <>
              <section className="panel">
                <header>
                  <h2>
                    <ShieldCheck />
                    One request, two routes
                  </h2>
                </header>
                <ol className="flow">
                  <li>
                    <b>Privacy check</b>
                    <p>
                      Removed {t.redacted.EMAIL} synthetic email before the provider call. Only the
                      count appears in the trace.
                    </p>
                  </li>
                  <li>
                    <b>Groq failure · simulated</b>
                    <p>The gateway applied fail-provider=groq. No Groq call was attempted.</p>
                  </li>
                  <li>
                    <b>Cloudflare fallback · real</b>
                    <p>
                      Workers AI returned HTTP {t.status} in {t.ms.toFixed(0)} ms through the
                      gateway.
                    </p>
                  </li>
                  <li>
                    <b>Model reply</b>
                    <blockquote>{report.outage.answer}</blockquote>
                    <p>This test only acknowledged a query. No money moved.</p>
                  </li>
                </ol>
              </section>
              <button className="primary" onClick={() => select(1)}>
                Inspect the refund <ArrowRight />
              </button>
            </>
          )}
          {tab === 1 && (
            <>
              <section className="panel">
                <header>
                  <h2>
                    <ReceiptText />
                    TM-1042 · Damaged delivery
                  </h2>
                </header>
                <div className="pad stack">
                  <div className="moneyline">
                    <span>Mock refund approved</span>
                    <strong>₹{report.refund.amount}</strong>
                  </div>
                  <div className="ledger">
                    <div>
                      <small>First request</small>
                      <b>{report.refund.decision}</b>
                      <code>{report.refund.reference}</code>
                    </div>
                    <div>
                      <small>Replay</small>
                      <b>{report.replay.decision}</b>
                      <code>{report.replay.reference}</code>
                    </div>
                  </div>
                  <strong className="verified">
                    <Check />
                    {report.refundCount} ledger entry · ₹0 additional refund
                  </strong>
                  <p>
                    Cloudflare called the refund tool, then returned a summary. The policy engine
                    authorized the amount and prevented a duplicate.
                  </p>
                  <div className="chips">
                    {['Tool call', 'Summary', 'Replay tool', 'Replay summary'].map((title, i) => (
                      <button
                        className={part === i ? 'chosen' : ''}
                        key={title}
                        onClick={() => pick(i)}
                      >
                        {title}
                      </button>
                    ))}
                  </div>
                  {report.replayCurrencyMismatch && (
                    <p className="notice">
                      The replay summary used the wrong currency. The ledger retained INR. The
                      current app only displays amounts from the ledger.
                    </p>
                  )}
                </div>
              </section>
              <button className="primary" onClick={() => select(2)}>
                Compare real model results <ArrowRight />
              </button>
            </>
          )}
          {tab === 2 && (
            <>
              <section className="panel">
                <header>
                  <h2>
                    <FlaskConical />
                    Four labeled cases
                  </h2>
                </header>
                <div className="scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Model</th>
                        <th>Score</th>
                        <th>Mean</th>
                        <th>INR reference</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.results.map((r, i) => (
                        <tr key={i} className={index === i ? 'selected' : ''}>
                          <td>
                            <button
                              onClick={() => {
                                row(i)
                                setCase(0)
                              }}
                            >
                              v{r.version} · {name(r.model)}
                            </button>
                          </td>
                          <td>{r.correct}/4</td>
                          <td>{Math.round(r.ms)} ms</td>
                          <td>₹{r.inr.toFixed(6)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="pad">
                  Select a model to inspect each reply. Only exact labels count after trimming and
                  case folding. We tested v3 on the same four cases after seeing v1 and v2, so this
                  measures a regression set.
                </p>
              </section>
              <section className="panel pad stack">
                <h2>
                  v{run.version} · {name(run.model)}
                </h2>
                <details>
                  <summary>Prompt used</summary>
                  <p className="answer">
                    {report.prompts.find((p) => p.version === run.version)?.body}
                  </p>
                </details>
                {report.cases.map((c, i) => {
                  const ok = run.answers[i].toLowerCase() === c.expected
                  return (
                    <button
                      className={'case ' + (sample === i ? 'chosen' : '')}
                      key={i}
                      onClick={() => setCase(i)}
                    >
                      <b>{c.input}</b>
                      <span className={'tag ' + (ok ? 'green' : 'bad')}>
                        {ok ? 'Match' : 'Miss'}
                      </span>
                      <p>
                        Expected {c.expected} · {trace(run.ids[i]).ms.toFixed(0)} ms
                      </p>
                      <code>
                        {run.answers[i] || 'Empty response'}
                        {run.answers[i].length === 120 ? '…' : ''}
                      </code>
                    </button>
                  )
                })}
              </section>
            </>
          )}
        </div>
        <Receipt t={t} />
      </div>
    </div>
  )
}
