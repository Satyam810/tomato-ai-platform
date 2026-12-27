import { readFileSync } from 'node:fs'
export function renderRelease(subdomain, id, ...extra) {
  if (
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(subdomain ?? '') ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id ?? '') ||
    extra.length
  )
    throw Error('Expected the workers.dev account subdomain label and D1 UUID. Do not pass tokens.')
  const config = JSON.parse(readFileSync('edge/release.template.json', 'utf8'))
  config.vars.PUBLIC_ORIGIN = 'https://' + config.name + '.' + subdomain + '.workers.dev'
  config.d1_databases[0].database_id = id
  return config
}
