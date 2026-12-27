import type { Team, Trace } from './repository.ts'
import { metrics } from './apps.ts'

// Classify by initial assignment. A rescued B request must never turn into an A success.
export function online(team: Team, traces: Trace[], mode: string) {
  const run = team.experiment
  if (!run) return
  const eligible = traces.filter(
    (t) => t.team === team.id && t.mode === mode && t.assignment?.experiment === run.id
  )
  return (['A', 'B'] as const).map((arm) => {
    const group = eligible.filter((t) => t.assignment?.arm === arm)
    const recovered = group.filter(
      (t) => t.status === 200 && t.provider !== t.assignment!.preferred
    ).length
    return {
      arm,
      preferred: arm === 'A' ? 'groq' : 'cloudflare',
      ...metrics(group),
      recovered,
      primarySuccess: group.filter(
        (t) => t.status === 200 && t.provider === t.assignment!.preferred
      ).length,
      failures: group.filter((t) => t.status >= 400).length,
      unknown: group.filter((t) => t.unknown).length,
    }
  })
}
