import { useState } from 'react'
import { ArrowLeft, Check, Download, RefreshCw } from 'lucide-react'
import { checkProof } from '../server/check.ts'
import type { Proof } from '../server/scenario.ts'
import type { ComponentType } from 'react'
import type { Trace } from '../server/repository.ts'

export function RefundProof({
  proof,
  Receipt,
  onClose,
}: {
  proof: Proof
  Receipt: ComponentType<{ t?: Trace }>
  onClose: () => void
}) {
  const [selected, pick] = useState(0)
  const total = checkProof(proof)
  const { first, replay } = proof
  const name = 'tomato-' + proof.runId.slice(0, 8) + '.json'
  function download() {
    const link = document.createElement('a')
    link.download = name
    link.href = URL.createObjectURL(
      new Blob([JSON.stringify(proof, null, 2) + '\n'], { type: 'application/json' })
    )
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 3000)
  }
  return (
    <div className="proof">
      <div className="proofnav">
        <button onClick={onClose}>
          <ArrowLeft />
          Provider evidence
        </button>
        <span className="tag">{location.protocol==='https:'?'Simulation':'Local simulation'}</span>
      </div>
      <h1>One refund, two requests</h1>
      <p>
        Fresh mock order · No provider calls or payments · Run{' '}
        <code>{proof.runId.slice(0, 8)}</code>
      </p>
      <div className="columns replayGrid">
        <div className="stack">
          <section className="panel">
            <header>
              <h2>
                <Check />
                Replay check passed
              </h2>
            </header>
            <ol className="flow">
              <li>
                <b>Privacy at the provider boundary</b>
                <p>Both tool requests arrived with the email masked.</p>
                <code className="observed">{proof.exchanges[0].maskedRequest}</code>
              </li>
              <li>
                <b>Groq failure → Cloudflare recovery</b>
                <p>
                  All four calls bypassed Groq under an injected outage. The simulated Cloudflare
                  adapter handled each tool call and summary.
                </p>
              </li>
              <li>
                <b>
                  {proof.order.id} · {proof.order.reason}
                </b>
                <p>
                  The model requested <code>resolve_refund</code>. The order was eligible and within
                  the ₹1,000 limit.
                </p>
              </li>
              <li>
                <b>One ledger entry after replay</b>
                <p>SQLite recorded one insert, no updates and no deletes.</p>
                <div className="ledger">
                  {[first, replay].map((item, i) => (
                    <div key={item.decision}>
                      <small>{i ? 'Replay · additional' : 'First · approved'}</small>
                      <strong>₹{i ? total.additionalINR : total.refundINR}</strong>
                      <code>{item.reference}</code>
                    </div>
                  ))}
                </div>
              </li>
            </ol>
          </section>
          <section className="panel pad stack">
            <h2>Inspect each receipt</h2>
            <div className="proofCalls">
              {['First tool', 'First summary', 'Replay tool', 'Replay summary'].map((label, i) => (
                <button
                  key={label}
                  aria-pressed={selected === i}
                  className={'case ' + (selected === i ? 'chosen' : '')}
                  onClick={() => {
                    pick(i)
                    if (window.matchMedia('(max-width: 800px)').matches)
                      document
                        .querySelector('.replayGrid .receipt')
                        ?.scrollIntoView({ block: 'start' })
                  }}
                >
                  <b>{label}</b>
                  <code>{proof.traces[i].id.slice(0, 12)}</code>
                </button>
              ))}
            </div>
            <p>
              {total.tokens} simulated tokens · ₹{total.referenceINR.toFixed(6)} reference · ₹0
              outlay
            </p>
          </section>
          <section className="panel pad stack">
            <h2>Verify it yourself</h2>
            <p>
              Download the four traces, masked observations and ledger snapshots. Check them from
              the project folder with Node 24.
            </p>
            <button className="secondary" onClick={download}>
              <Download />
              Download JSON
            </button>
            <code className="observed">npm run proof -- &quot;{name}&quot;</code>
            <p>
              Use the download’s full path if saved elsewhere. Run <code>npm run proof</code>{' '}
              without a file to repeat the test with a fresh SQLite database that closes and reopens
              before replay.
            </p>
          </section>
        </div>
        <Receipt t={proof.traces[selected]} />
      </div>
    </div>
  )
}

export function Reproduce({ onProof }: { onProof: (p: Proof) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  async function run() {
    setBusy(true)
    setError(false)
    try {
      const response = await fetch('/api/demo/proof', {
        method: 'POST',
        headers: { 'x-tomato-local': 'console' },
        signal: AbortSignal.timeout(12000),
      })
      if (!response.ok) throw Error()
      const result = await response.json()
      checkProof(result)
      onProof(result)
      window.scrollTo(0, 0)
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="reproduce">
      <div>
        <b>Try a fresh refund and replay</b>
        <p>Isolated simulation · No provider calls</p>
      </div>
      <button className="primary" disabled={busy} onClick={run}>
        <RefreshCw />
        {busy ? 'Checking…' : 'Run refund check'}
      </button>
      {error && (
        <p role="alert">
          Couldn’t verify the run. Try again or run <code>npm run proof</code> locally.
        </p>
      )}
    </div>
  )
}
