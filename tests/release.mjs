// Local inventory only. No login, network request, deployment or provider calls.
import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync, readdirSync, lstatSync } from 'node:fs'
const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const read = (path) => readFileSync(path, 'utf8')
const issues = []
function check(ok, label) {
  console.log(ok ? 'PASS' : 'BLOCK', label)
  if (!ok) issues.push(label)
}
const history = git('log', '--all', '--name-only', '--format=').split(/\r?\n/)
const paths = [...history, ...git('ls-files').split(/\r?\n/)]
const privatePath =
  /(^|\/)(\.local\/|\.dev\.vars($|\.)|\.env($|\.)|\.wrangler\/|wrangler\.release\.jsonc|\.cache\/|node_modules\/|dist\/|\.npmrc$)|\.(pem|key|sqlite.*|log|zip|pfx|db|crt)$/i
check(
  !paths.some((p) => p !== '.dev.vars.example' && privatePath.test(p)),
  'no private paths in the index or reachable history'
)
check(
  [
    '.dev.vars',
    '.local/owner.key',
    '.local/tomato.sqlite',
    '.local/release.key',
    'edge/wrangler.release.jsonc',
  ].every((p) => git('check-ignore', p) === p),
  'private files and generated release config ignored'
)
check(git('status', '--porcelain') === '', 'clean working tree')
check(
  existsSync('dist/index.html') &&
    [...read('dist/index.html').matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].every((m) =>
      existsSync('dist' + m[1])
    ),
  'local production HTML and referenced assets present'
)
check(
  JSON.parse(read('evidence/providers.json')).traces.length === 29,
  'archived provider evidence present'
)
const local = read('edge/wrangler.jsonc')
check(
  local.includes('"workers_dev": false') && local.includes('"preview_urls": false'),
  'local-only configuration still private'
)

// Check only publishable files. Never read local secrets into this process.
// No source lines, raw matches, credentials or author details in the output.
const tracked = git('ls-files', '-z').split('\0').filter(Boolean)
const assets = readdirSync('dist', { recursive: true })
  .map((f) => 'dist/' + f.replaceAll('\\', '/'))
  .filter((f) => !lstatSync(f).isDirectory())
const rules = [
  ['private key', /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/],
  [
    'credential',
    /\b(?:gsk_|github_pat_|gh[opsur]_|sk-(?:proj-)?|xox[baprs]-|cfat_|AKIA|AIza)[\w-]{16,}/,
  ],
  ['access token', /\bBearer\s+[a-zA-Z0-9_.=-]{24,}/i],
  [
    'key assignment',
    /(?:GROQ_API_KEY|CLOUDFLARE_(?:API_TOKEN|ACCOUNT_ID)|TOMATO_(?:LIVE|OWNER)_HASH|api_key)["']?\s*[:=]\s*["']?[a-zA-Z0-9_-]{24,}/i,
  ],
  ['contact', /[\w.+%-]+@(?!(?:example\.test|b\.example)\b)[a-z0-9.-]+\.[a-z]{2,}/i],
  ['personal path', /[a-z]:[\\/]+Users[\\/]+[\w.-]+|\/(?:home|Users)\/[\w.-]+\//i],
  ['private URL', /https?:\/\/[^\/\s:@]+:[^\/\s@]+@/i],
  ['file token', /^\s*[a-f0-9]{64}\s*$/i],
]
const findings = []
for (const f of [...tracked, ...assets]) {
  if (!lstatSync(f).isFile()) {
    findings.push([f, 'unexpected file type'])
    continue
  }
  if (
    f.startsWith('dist/') &&
    !/^dist\/(?:index\.html|assets\/[\w.-]+\.(?:js|css|svg|woff2?))$/.test(f)
  )
    findings.push([f, 'unexpected asset'])
  if (/\.woff2?$/.test(f)) continue
  const content = read(f)
  if (content.includes('\0')) findings.push([f, 'unexpected binary'])
  for (const [label, regex] of rules) if (regex.test(content)) findings.push([f, label])
}
for (const [file, label] of findings) console.log('REVIEW', file, label)
check(
  !findings.length,
  tracked.length +
    ' tracked files and ' +
    assets.length +
    ' assets checked for publishable paths, credentials and private contacts (font binaries by path only)'
)
check(
  read('.dev.vars.example')
    .split(/\r?\n/)
    .every((line) => !line || /^[A-Z_]+=$/.test(line)),
  'example values empty'
)
const release = JSON.parse(read('edge/release.template.json'))
check(
  release.main === 'release.ts' &&
    release.vars.PUBLIC_ORIGIN.endsWith('.invalid') &&
    release.d1_databases[0].database_id === 'REPLACE_WITH_D1_ID' &&
    release.preview_urls === false &&
    release.assets.run_worker_first &&
    release.assets.directory === '../dist' &&
    Object.keys(release.vars).sort().join(',') === 'PUBLIC_ORIGIN,TOMATO_EVAL,TOMATO_MCP' &&
    release.queues.producers[0].queue === release.queues.consumers[0].queue &&
    release.durable_objects.bindings.every((b) =>
      release.migrations[0].new_sqlite_classes.includes(b.class_name)
    ),
  'separate HTTPS template, SQLite classes, trace queue and offline placeholders'
)
console.log('Local checkpoint', git('rev-parse', '--short', 'HEAD'))
console.log('Local inventory', issues.length ? 'FAIL' : 'PASS')
console.log(
  'HOLD external actions. Use only a reviewed source snapshot without private Git history. See RELEASE.md.'
)
process.exitCode = issues.length ? 1 : 0
