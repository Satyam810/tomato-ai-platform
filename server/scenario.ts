import type { DatabaseSync } from 'node:sqlite'
import { Store } from './store.ts'
import { runScenario } from './scenario-core.ts'
export type { Proof } from './scenario-core.ts'
export function reproduce(file?: string) {
  return runScenario({
    open: () => new Store(file),
    close: (db) => (db.db as DatabaseSync).close(),
    reopen: !!file,
  })
}
