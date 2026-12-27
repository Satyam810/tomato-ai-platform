// Project-local extraction of the GloVe vocabulary needed by the privacy-safe query grammar.
import { readFileSync, writeFileSync, copyFileSync } from 'node:fs'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const corpus = readFileSync(require.resolve('wink-embeddings-sg-100d'), 'utf8')
const words = new Set(
  'refund refunds reimbursement repayment return returns exchange replacement shipping delivery courier support contact customer help cancellation cancel subscription membership payment payments methods options accepted cash cards card invoice tax rates rate fee fees charge charges cost price pricing policy allowed rules guidelines procedure process duration time long timeline timing length window days hours schedule available availability eligibility eligible qualify requirements tracking track order package parcel wallet rewards points redemption discount coupon vouchers gift warranty coverage privacy data security protection password reset change account close deletion delete meaning define definition machine learning artificial intelligence semantic cache caching language model gateway token tokens API prompt budget routing streaming vector database server cloud computer software internet network address email phone method purchase cancellation password recovery money back how what when explain tell about describe please are is do does take can get you me your the a an for on to of with'
    .toLowerCase()
    .split(' ')
)
const result = {}
const section = corpus.indexOf('],"vectors":{')
for (const w of words) {
  const start = corpus.indexOf('"' + w + '":[', section)
  if (start < 0) continue
  const a = JSON.parse(corpus.slice(start + w.length + 3, corpus.indexOf(']', start) + 1)).slice(
    0,
    100
  )
  if (a.length !== 100) throw Error('Unexpected model dimension')
  const norm = Math.sqrt(a.reduce((s, n) => s + n * n, 0))
  result[w] = a.map((x) => Math.round((127 * x) / norm))
}
writeFileSync(
  'server/vectors.ts',
  '// Quantized GloVe subset. Rebuild with node tests/vectors.mjs. See THIRD_PARTY_LICENSE.txt\nexport const vocabulary:Record<string,number[]>=' +
    JSON.stringify(result) +
    '\n'
)
copyFileSync('node_modules/wink-embeddings-sg-100d/LICENSE', 'THIRD_PARTY_LICENSE.txt')
console.log(
  'Local 100-dimensional vectors',
  Object.keys(result).length,
  'missing',
  [...words].filter((w) => !result[w])
)
