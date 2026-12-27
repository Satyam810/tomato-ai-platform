import { vocabulary } from './vectors.ts'
import { z } from 'zod'
import { Validator, type Schema } from '@cfworker/json-schema'
import { createHash } from 'node:crypto'

export const hash = (s: string) => createHash('sha256').update(s).digest('hex')
export const policies = z.enum(['cheapest', 'fastest', 'quality'])
export const settings = z.object({
  name: z.string().trim().min(1).max(44).default('Evaluation'),
  rpm: z.number().int().min(1).max(1000).default(60),
  budget_inr: z.number().min(0).max(100000).default(10),
  token_budget: z.number().int().min(0).max(10000000).default(100000),
  policy: policies.default('cheapest'),
  blocked_topics: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
  threshold: z.number().min(0.9).max(1).default(0.97),
  ttl: z.number().int().min(0).max(86400).default(600),
})
export type Settings = z.output<typeof settings>
const fn = z.object({ name: z.string().regex(/^[\w-]{1,64}$/), arguments: z.string() })
const tool = z.object({
  type: z.literal('function'),
  function: fn.omit({ arguments: true }).extend({
    description: z.string().optional(),
    parameters: z.record(z.string(), z.unknown()).optional(),
    strict: z.boolean().optional(),
  }),
})
const limit = z.number().int().min(1).max(4096)
export const completion = z
  .object({
    model: z.string().min(1).max(128),
    messages: z
      .array(
        z.object({
          role: z.enum(['system', 'developer', 'user', 'tool', 'assistant']),
          content: z.string().nullable(),
          tool_call_id: z.string().optional(),
          name: z.string().optional(),
          tool_calls: z
            .array(z.object({ id: z.string(), type: z.literal('function'), function: fn }))
            .optional(),
        })
      )
      .min(1)
      .max(40),
    stream: z.boolean().default(false),
    stream_options: z.object({ include_usage: z.boolean().optional() }).optional(),
    temperature: z.number().min(0).max(2).optional(),
    max_tokens: limit.optional(),
    max_completion_tokens: limit.optional(),
    tools: z.array(tool).min(1).max(10).optional(),
    tool_choice: z
      .union([
        z.enum(['auto', 'none', 'required']),
        z.object({ type: z.literal('function'), function: fn.pick({ name: true }) }),
      ])
      .optional(),
    response_format: z
      .union([
        z.object({ type: z.enum(['json_object', 'text']) }),
        z.object({
          type: z.literal('json_schema'),
          json_schema: z.object({
            name: z.string(),
            strict: z.boolean().optional(),
            schema: z.record(z.string(), z.unknown()),
          }),
        }),
      ])
      .optional(),
  })
  .strict()
export type Chat = z.output<typeof completion>
export const digits = (s: string) =>
  s
    .normalize('NFKC')
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 2406))
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
// Dictated Indian identifiers. Match explicit labels and complete digit runs only.
// This checks shapes, never the identity of the number holder.
const numberWords = new Set(
  'शून्य जीरो ज़ीरो एक दो तीन चार पाँच पांच छह छः छे सात आठ नौ zero shunya ek do teen tin chaar char paanch panch chhe che chhah saat sat aath ath nau nine eight seven six five four three two one'
    .normalize('NFKC')
    .split(' ')
)
const cue =
  /(?<![\p{L}\p{N}\p{M}])(?:फ़ोन|फोन|मोबाइल|व्हाट्सऐप|phone|mobile|whatsapp|आधार|aadhaar|aadhar)(?:\s+(?:number|nambar|no|नंबर|नम्बर))?(?:\s+(?:है|hai|is))?[\s:=-]+/giu
function dictated(text: string, mask: (label: string) => string) {
  let result = '',
    offset = 0
  for (const match of text.matchAll(cue)) {
    const start = match.index + match[0].length
    const aadhaar = /^(आधार|aadhar|aadhaar)/i.test(match[0])
    const tokens = /([\p{L}\p{M}]+|\d+)(?:[ ,.-]+|(?=[^\p{L}\p{M}\d])|$)/uy
    const tail = text.slice(start, start + 180)
    let count = 0,
      end = 0,
      words = 0
    for (let i = 0; i < 13; i++) {
      const next = tokens.exec(tail)
      if (!next) break
      const word = next[1].toLowerCase()
      if (numberWords.has(word)) {
        count++
        words++
      } else if (/^\d+$/.test(word)) count += word.length
      else break
      end = next.index + next[1].length
    }
    if (words && count === (aadhaar ? 12 : 10)) {
      result += text.slice(offset, start) + mask(aadhaar ? 'AADHAAR' : 'PHONE')
      offset = start + end
    }
  }
  return result + text.slice(offset)
}

export function protect<T>(input: T) {
  const counts: Record<string, number> = {}
  function mask(v: any): any {
    if (Array.isArray(v)) return v.map(mask)
    if (typeof v === 'object' && v)
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [mask(k), mask(x)]))
    if (typeof v !== 'string') return v
    const replace = (label: string) => {
      counts[label] = (counts[label] ?? 0) + 1
      return '[' + label + ']'
    }
    const normalized = digits(v)
    const result = dictated(normalized, replace)
      .replace(/[\w.+%-]+@[\w.-]+\.[a-z]{2,}/gi, () => replace('EMAIL'))
      .replace(/\b[A-Z]{5}\d{4}[A-Z]\b/gi, () => replace('PAN'))
      .replace(/(?<!\d)\d{4}[ -]\d{4}[ -]\d{4}(?!\d)/g, () => replace('AADHAAR'))
      .replace(/(?<!\d)(?:\+?91[ .-]?)?[6-9](?:[ .-]?\d){9}(?!\d)/g, () => replace('PHONE'))
      .replace(/(?<!\d)\d{4}[ -]?\d{4}[ -]?\d{4}(?!\d)/g, () => replace('AADHAAR'))
      .replace(/(?<!\d)(?:\+\d{1,3}[ .-]?)?\(?\d{3}\)?[ .-]?\d{3}[ .-]?\d{4}(?!\d)/g, () =>
        replace('PHONE')
      )
    return result === normalized ? v : result
  }
  return { value: mask(input) as T, counts }
}
export function blocked(input: unknown, topics: string[]) {
  const clean = (s: string) =>
    digits(s)
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\d]/gu, '')
  const body = clean(JSON.stringify(input))
  return topics.some((t) => clean(t) && body.includes(clean(t)))
}
export function validator(b: Chat) {
  const format = b.response_format
  if (!format || format.type === 'text') return
  const schema = format.type === 'json_schema' ? format.json_schema.schema : { type: 'object' }
  const s = JSON.stringify(schema)
  if (s.length > 3000 || /"\$|"(?:pattern|patternProperties|format|uniqueItems)"\s*:/.test(s))
    throw Error('schema')
  const supported = new Set([
    'title',
    'description',
    'type',
    'enum',
    'const',
    'required',
    'properties',
    'additionalProperties',
    'items',
    'minimum',
    'maximum',
    'minLength',
    'maxLength',
    'minItems',
    'maxItems',
    'anyOf',
    'oneOf',
    'allOf',
    'not',
  ])
  function inspect(value: unknown, depth = 0) {
    if (depth > 8 || !value || typeof value !== 'object' || Array.isArray(value))
      throw Error('schema')
    for (const [key, item] of Object.entries(value)) {
      if (!supported.has(key)) throw Error('schema')
      if (
        key === 'type' &&
        !['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'].includes(item)
      )
        throw Error('schema')
      if (key === 'properties') Object.values(item as object).forEach((s) => inspect(s, depth + 1))
      if (
        key === 'items' ||
        key === 'not' ||
        (key === 'additionalProperties' && typeof item !== 'boolean')
      )
        inspect(item, depth + 1)
      if (['anyOf', 'allOf', 'oneOf'].includes(key))
        (item as unknown[]).forEach((s) => inspect(s, depth + 1))
    }
  }
  inspect(schema)
  const check = new Validator(schema as Schema)
  return (text: string) => {
    try {
      return check.validate(JSON.parse(text)).valid
    } catch {
      return false
    }
  }
}

// Intent boundaries are hard constraints. Similarity never overrides a changed subject or action.
const aliases: Record<string, string> = {
  refunds: 'refund',
  reimbursement: 'refund',
  repayment: 'refund',
  returns: 'return',
  guidelines: 'policy',
  rules: 'policy',
  requirements: 'eligibility',
  eligible: 'eligibility',
  qualify: 'eligibility',
  long: 'duration',
  time: 'duration',
  timing: 'duration',
  timeline: 'duration',
  length: 'duration',
  delivery: 'shipping',
  fees: 'cost',
  fee: 'cost',
  price: 'cost',
  pricing: 'cost',
  charges: 'cost',
  charge: 'cost',
  payments: 'payment',
  methods: 'method',
  options: 'method',
  accepted: 'method',
  cancel: 'cancellation',
  working: 'hours',
  procedure: 'process',
  help: 'support',
  tokens: 'token',
  caching: 'cache',
  deletion: 'close',
  delete: 'close',
}
const frames = new Set([
  ...[
    'refund',
    'return',
    'exchange',
    'replacement',
    'shipping',
    'cancellation',
    'subscription',
    'warranty',
  ].flatMap((subject) =>
    ['policy', 'duration', 'cost', 'eligibility', 'window', 'process'].map((intent) =>
      [subject, intent].sort().join(' ')
    )
  ),
  'contact support',
  'hours support',
  'method payment',
  'password reset',
  'account close',
  'policy privacy',
  'data protection',
  'points redemption',
  'rate tax',
  'coverage warranty',
])
const definitions = new Set([
  'machine learning',
  'artificial intelligence',
  'semantic cache',
  'language model',
  'gateway',
  'token',
  'api',
  'prompt',
  'budget',
  'routing',
  'streaming',
  'vector',
  'database',
  'server',
  'cloud',
  'network',
  'software',
])
const filler = new Set(
  'what are is the does a an your how please tell me about explain describe do you can for on of to take'.split(
    ' '
  )
)
export function bypassReason(b: Chat) {
  if (b.stream) return 'Streaming response'
  if (b.tools || b.response_format) return 'Tools or structured output'
  if (b.temperature) return 'Sampling enabled'
  if (b.messages.length !== 1 || b.messages[0].role !== 'user') return 'Conversation context'
  const text = b.messages[0]?.content ?? ''
  if (/\b(?:no|never|not|without|except|unless|exclude|cannot)\b|n['’]t\b/i.test(text))
    return 'Negated or conditional request'
  if (/\d|\b(?:my|mine|order|account number|today|yesterday|current|now)\b/i.test(text))
    return 'Personal or time-sensitive context'
  return 'Outside approved public topics'
}
export function embedding(b: Chat) {
  const why = bypassReason(b)
  const m = b.messages[0]
  if (
    why !== 'Outside approved public topics' ||
    !m?.content ||
    m.name ||
    m.tool_calls ||
    m.tool_call_id
  )
    return
  const text = m.content.trim().toLowerCase()
  if (!/^[a-z ]+[?.]?$/.test(text) || text.length > 130) return
  const raw: string[] = text.match(/[a-z]+/g) ?? []
  if (raw.length > 14 || (raw.includes('me') && !text.includes('tell me'))) return
  const terms = raw.filter((w) => !filler.has(w)).map((w) => aliases[w] ?? w)
  const content = terms.filter((x) => !['define', 'meaning', 'definition'].includes(x))
  const phrase = content.join(' ')
  const definition = definitions.has(phrase)
  if (!definition && (terms.length !== 2 || !frames.has([...terms].sort().join(' ')))) return
  if (!content.length || content.some((w) => !Object.hasOwn(vocabulary, w))) return
  const vec = Array<number>(100).fill(0)
  function add(word: string, weight: number) {
    const vector = vocabulary[word]
    if (vector) vector.forEach((value, i) => (vec[i] += value * weight))
  }
  for (const word of content) add(word, 1 / content.length)
  for (const word of raw) add(word, 0.22 / raw.length)
  const intent = definition ? 'definition ' + phrase : [...terms].sort().join(' ')
  return {
    vec,
    scope: hash(JSON.stringify({ ...b, messages: [], intent, encoder: 'glove100-v1' })),
  }
}
export function cosine(a: number[], b: number[]) {
  const dot = (x: number[], y: number[]) => x.reduce((t, v, i) => t + v * y[i], 0)
  return Math.min(1, dot(a, b) / Math.sqrt(dot(a, a) * dot(b, b)))
}
