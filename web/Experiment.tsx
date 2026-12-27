import type { Team } from '../server/repository.ts'
import type { online } from '../server/experiment.ts'
export type Split = ReturnType<typeof online>

export function Experiment({
  team,
  demo,
  live,
  busy,
  update,
}: {
  team: Team & { online?: Split }
  demo: boolean
  live: boolean
  busy: boolean
  update: () => void
}) {
  const active = team.experiment?.active
  const arms = team.online
  const n = arms?.reduce((sum, r) => sum + r.n, 0) ?? 0
  return (
    <section className="panel pad stack">
      <div className="heading">
        <h2>A/B routing</h2>
        <span className="tag">
          {live ? 'Provider traffic' : 'Simulation'} ·{' '}
          {active ? 'Active' : team.experiment ? 'Stopped' : 'Off'}
        </span>
      </div>
      <p>
        {demo
          ? 'Send 12 temporary requests. Each new visitor gets one route, with fallback if needed. No live calls.'
          : 'Opt in with model auto and a stable random UUID v4 in X-Tomato-Subject. Each subject keeps its assigned primary for this run. No duplicated traffic. Saving policy ends the run.'}
      </p>
      <button className="secondary" disabled={busy} onClick={update}>
        {demo ? 'Send 12 simulated requests' : active ? 'Stop A/B test' : 'Start 50/50 A/B test'}
      </button>
      {arms && (
        <>
          <div className="heading">
            <b>{n} assigned requests</b>
            <code>Run {team.experiment?.id.slice(0, 8)}</code>
          </div>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  {[
                    'Primary',
                    'Assigned',
                    'Primary OK',
                    'Recovered',
                    'Failed',
                    'p95',
                    'Reference INR',
                  ].map((k) => (
                    <th key={k}>{k}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {arms.map((r) => (
                  <tr key={r.arm}>
                    <td>
                      {r.arm} · {r.preferred === 'groq' ? 'Groq' : 'Cloudflare'}
                    </td>
                    <td>{r.n}</td>
                    <td>{r.primarySuccess}</td>
                    <td>{r.recovered}</td>
                    <td>{r.failures}</td>
                    <td>{r.p95 === null ? '—' : r.p95.toFixed(1) + ' ms'}</td>
                    <td>₹{r.inr.toFixed(6)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>
            From the latest {demo ? '100 demo' : '1,000 workspace'} traces. Recovered requests stay
            with their assigned group. Counts measure requests, not unique people or answer quality.
          </p>
          {arms.some((r) => r.unknown > 0) && (
            <p className="notice">Some usage is missing. Reference totals are incomplete.</p>
          )}
        </>
      )}
    </section>
  )
}
