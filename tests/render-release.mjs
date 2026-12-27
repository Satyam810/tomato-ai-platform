import { writeFileSync } from 'node:fs'
import { renderRelease } from '../edge/config.mjs'
const config = renderRelease(...process.argv.slice(2))
writeFileSync('edge/wrangler.release.jsonc', JSON.stringify(config, null, 2) + '\n', { flag: 'wx' })
console.log(
  'Prepared ignored release config for',
  config.vars.PUBLIC_ORIGIN,
  'without credentials or deployment.'
)
