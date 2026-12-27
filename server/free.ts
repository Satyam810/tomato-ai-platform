import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import type { Repository } from './repository.ts'
import { limited } from './limited.ts'
export { limited } from './limited.ts'
import { remote } from './providers.ts'

export function freeConfig() {
  execFileSync('git', ['check-ignore', '-q', '.dev.vars'], { stdio: 'ignore' })
  if (execFileSync('git', ['ls-files', '--', '.dev.vars']).length) throw Error('tracked')
  const config = parseEnv(readFileSync('.dev.vars', 'utf8'))
  if (
    !config.GROQ_API_KEY?.startsWith('gsk_') ||
    !config.CLOUDFLARE_API_TOKEN ||
    !/^[a-f0-9]{32}$/i.test(config.CLOUDFLARE_ACCOUNT_ID ?? '')
  )
    throw Error('configuration')
  return config
}

export function freeTransport(db: Repository) {
  return limited(db, remote(freeConfig(), ['groq', 'cloudflare'], 10), { groq: 8, cloudflare: 10 })
}
