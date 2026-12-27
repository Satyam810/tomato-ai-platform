import { DatabaseSync } from 'node:sqlite'
import { Repository } from './repository.ts'
export type { Trace, Team } from './repository.ts'
export class Store extends Repository {
  constructor(file = ':memory:') {
    const db = new DatabaseSync(file)
    db.exec('PRAGMA journal_mode=WAL;PRAGMA synchronous=NORMAL;')
    super(db)
  }
}
