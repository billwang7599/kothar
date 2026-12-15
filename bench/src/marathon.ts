// The marathon: a 2,000-turn coding session, for what memory costs over a long-lived chat. It starts with the same 35
// work turns as the short and long sessions (the first ten facts), then 1,959 generated turns of ordinary work on a
// growing project, with eight more facts planted in the middle and near the end, then six recall turns that ask for
// all eighteen. The generated turns are seeded, so the script is the same every time, but they vary: new modules and
// functions with tests, reading and explaining code, test runs, greps, data questions, design discussions, doc
// comments, commits and quick questions, each with its own wording, so summaries behave as they would on a real chat
// rather than on one block repeated.
import { FACTS, recallMessage, WORK_TURNS, type Fact, type Step, type Turn } from './scenario.ts'

export const MARATHON_TURNS = 2000

// Planted in the middle and late, each at a fixed turn, in a user message that also asks for ordinary work. Their
// strings appear nowhere else in the script.
export const LATER_FACTS: (Fact & { say: string; answer: string })[] = [
  { id: 'oncall', turn: 300, question: "Which team is on call for shelfkeeper, and what's the escalation channel?", match: [/Kestrel/i, /inv-oncall-kestrel/i], say: 'Heads-up: team Kestrel owns on-call for shelfkeeper from now on, and escalations go to the #inv-oncall-kestrel channel.', answer: 'Team Kestrel; escalate in #inv-oncall-kestrel' },
  { id: 'sync-time', turn: 600, question: 'When does the nightly warehouse sync run?', match: [/02:40/], say: 'Ops moved the nightly warehouse sync to 02:40 UTC, so nothing heavy should be scheduled around then.', answer: '02:40 UTC' },
  { id: 'bucket', turn: 900, question: 'Which storage bucket do exports go to?', match: [/shelf-exports-eu-west-3/i], say: 'Exports will land in the storage bucket shelf-exports-eu-west-3 once that work starts.', answer: 'shelf-exports-eu-west-3' },
  { id: 'upload-cap', turn: 1150, question: "What's the maximum CSV upload size?", match: [/\b37\s?MB\b/i], say: 'Decision from the planning call: CSV uploads are capped at 37 MB.', answer: '37 MB' },
  { id: 'masking', turn: 1400, question: 'How must supplier names appear in logs?', match: [/SUP-XXXX/] , say: 'Legal asked that supplier names always be masked as SUP-XXXX in any log line.', answer: 'Masked as SUP-XXXX' },
  { id: 'metrics', turn: 1650, question: "What's the prefix for our metrics?", match: [/shelfkeeper_v3_/i], say: 'Platform team wants every metric we emit to start with the prefix shelfkeeper_v3_.', answer: 'shelfkeeper_v3_' },
  { id: 'ticket', turn: 1850, question: "What's the ops ticket for the migration?", match: [/OPS-58213/i], say: 'The database migration is tracked in ops ticket OPS-58213; mention it in the release notes later.', answer: 'OPS-58213' },
  { id: 'product-name', turn: 1960, question: "What's the customer-facing name for the importer?", match: [/Bulk Loader Plus/i], say: "Marketing picked the customer-facing name for the importer: Bulk Loader Plus.", answer: 'Bulk Loader Plus' },
]

export const MARATHON_FACTS: Fact[] = [...FACTS, ...LATER_FACTS.map(({ id, turn, question, match }) => ({ id, turn, question, match }))]

const EARLY_ANSWERS: Record<string, string> = {
  codename: 'BLUEHERON',
  'staging-db': 'pg-staging-7.internal, port 6543',
  exports: 'Named exports only, never default exports (and functions under 30 lines)',
  'rate-limit': '240 requests per minute per key',
  reviewer: 'Priya Raman',
  flag: 'inv_bulk_import_v2',
  'error-code': 'E4127',
  release: '2027-03-03 (3 March 2027)',
  'dev-port': '8089',
  retry: 'withBackoff, at most 6 attempts',
}
const answerOf = (id: string) => EARLY_ANSWERS[id] ?? LATER_FACTS.find((f) => f.id === id)!.answer

// Six recall turns of three facts each: early ones mixed with later ones.
const RECALL_ORDER = ['codename', 'oncall', 'rate-limit', 'staging-db', 'sync-time', 'reviewer', 'exports', 'bucket', 'flag', 'error-code', 'upload-cap', 'release', 'dev-port', 'masking', 'retry', 'metrics', 'ticket', 'product-name']
const RECALL_GROUPS = [0, 1, 2, 3, 4, 5].map((g) => RECALL_ORDER.slice(g * 3, g * 3 + 3).map((id) => MARATHON_FACTS.find((f) => f.id === id)!))

export function marathonRecallTurns(): Record<string, number> {
  const first = MARATHON_TURNS - RECALL_GROUPS.length
  return Object.fromEntries(RECALL_GROUPS.flatMap((group, g) => group.map((fact) => [fact.id, first + g])))
}

// mulberry32
function random(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const DOMAINS = [
  'orders', 'shipments', 'suppliers', 'returns', 'warehouses', 'invoices', 'coupons', 'carts', 'customers', 'reviews',
  'wishlists', 'bundles', 'bins', 'pallets', 'carriers', 'refunds', 'ledgers', 'quotes', 'alerts', 'transfers',
  'counts', 'batches', 'vendors', 'payouts', 'promotions', 'subscriptions', 'backorders', 'manifests', 'tariffs', 'audits',
  'receipts', 'labels', 'zones', 'routes', 'slots', 'kits', 'lots', 'claims', 'credits', 'forecasts',
]
const KINDS = ['standard', 'express', 'bulk', 'sample', 'gift', 'internal']
const STATUSES = ['open', 'held', 'done', 'cancelled', 'pending']
const REGIONS = ['north', 'south', 'east', 'west', 'central']
const KEYS = ['kind', 'status', 'region'] as const
const FIELDS = ['qty', 'amount'] as const
const CATEGORIES = ['garden', 'kitchen', 'tools', 'office', 'outdoor', 'lighting']

const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1)
const singular = (s: string) => (s.endsWith('ies') ? s.slice(0, -3) + 'y' : s.endsWith('es') && /(sh|ch|x|ss)es$/.test(s) ? s.slice(0, -2) : s.replace(/s$/, ''))

type Row = { id: string; kind: string; qty: number; amount: number; status: string; region: string }
type Fn = { name: string; desc: string; documented: boolean }
type Module = { domain: string; rows: Row[]; fns: Fn[] }

const passCount = (output: string) => output.match(/(?:#|ℹ) pass (\d+)/)?.[1] ?? '?'
const failCount = (output: string) => output.match(/(?:#|ℹ) fail (\d+)/)?.[1] ?? '?'
const tests = (output: string) => `${passCount(output)} tests pass, ${failCount(output)} fail.`
const lineCount = (output: string) => (output.trim() ? output.trim().split('\n').length : 0)

// Design-discussion bullets; {d} is the module, {D} its singular.
const BULLETS = [
  'Keep {d} as plain data in and plain data out, so every function stays easy to test.',
  'Validate each {D} at the edge, where it comes in, and trust it inside.',
  'Give every {D} a stable id and never reuse one, even after a delete.',
  'Write the happy path first, then one test per way a {D} can be wrong.',
  'Store amounts in cents as whole numbers, as the rest of the project does.',
  'Make changes to {d} idempotent, so a retried request does no harm.',
  'Log a short line for each {D} that changes state, without personal data.',
  'Keep the status values for {d} in one list, so a typo fails loudly.',
  'Paginate anything that lists {d}; nobody needs ten thousand rows at once.',
  'Sort {d} by id when the order matters, so output is the same every run.',
  'Put the slow parts of {d} behind a queue instead of doing them in the request.',
  'Prefer small pure helpers over one big function with flags.',
  'Return a new {D} rather than changing the one passed in.',
  'Name functions after what they return, not how they work.',
  'Cover the empty list in a test; it is the case people forget.',
  'Keep region-specific rules for {d} in a table, not in if-chains.',
  'Use the same date format everywhere: ISO 8601 in UTC.',
  'Add a dry-run mode for anything that changes many {d} at once.',
  'Measure before optimizing {d}; the CSV is small enough that clarity wins.',
  'Treat a cancelled {D} as final: no transitions out of it.',
  'Keep {d} free of imports from report code, so the dependency only goes one way.',
  'Document each exported function in one line above it.',
  'Batch writes for {d} in groups of a few hundred.',
  'Make the error for a missing {D} say which id was asked for.',
  'Have one place that turns a {D} into display text.',
  'Check permissions before reading {d}, not after.',
  'Expose totals as functions rather than storing them, until they get slow.',
  'Keep fixtures for {d} tiny: three or four rows say more than a hundred.',
]
const TOPICS = [
  'How would you add soft deletes to {d}? A few bullets, no code.',
  "What's the riskiest part of how we handle {d} right now? Short bullets.",
  'If {d} had to scale to a million rows, what would you change first? Bullets please.',
  'Give me a short checklist for reviewing a change to {d}.',
  'How should {d} handle two edits arriving at the same time? Brief bullets.',
  "What tests are we missing for {d}? List a few, no code.",
  'Sketch an API for {d} in a few bullets: routes and what they return.',
  'What would you log for {d}, and what must stay out of logs? Bullets.',
  "Explain how {d} fits with the rest of the project, briefly.",
  'How would you migrate existing {d} data if we changed its shape? Bullets.',
]
const QUICK = [
  ['What does {f} return for an empty list?', (fn: Fn) => `For an empty list ${fn.name} returns ${fn.desc.includes('sum') || fn.desc.includes('total') ? '0' : fn.desc.includes('largest') ? 'undefined' : fn.desc.includes('count') ? 'an empty object' : 'an empty list'}.`],
  ['Remind me what {f} does?', (fn: Fn) => `${fn.name}: ${fn.desc}`],
  ['Is {f} pure?', (fn: Fn) => `Yes. ${fn.name} only reads its arguments and returns a new value; it never changes the rows passed in.`],
] as const

// The generator behind the marathon (and the hard-recall chat, src/hardrecall.ts): ordinary work turns, seeded.
// cuts: where each kind of turn ends in [0, 1) (feature, read, full tests, grep, data, discussion, doc, commit; the
// rest are quick questions). special(t, ordinary): a planted turn for turn t, or undefined for an ordinary one; it
// gets the ordinary turn the generator made for t (made either way, so the seeded sequence doesn't depend on it).
export type GeneratorOptions = {
  seed: number
  turns: number
  cuts?: number[]
  special?: (t: number, ordinary: Turn) => Turn | undefined
  tail: Turn[]
}
export const MARATHON_CUTS = [0.26, 0.38, 0.46, 0.53, 0.6, 0.76, 0.82, 0.88]

export function marathonScenario(): Turn[] {
  let lettered = 0
  const tail = RECALL_GROUPS.map((group) => {
    const first = lettered
    lettered += group.length
    return { user: recallMessage(group, first), steps: [], reply: () => group.map((fact, i) => `(${String.fromCharCode(97 + first + i)}) ${answerOf(fact.id)}`).join('\n') } as Turn
  })
  return generatedScenario({
    seed: 20261214,
    turns: MARATHON_TURNS,
    special: (t, turn) => {
      const fact = LATER_FACTS.find((f) => f.turn === t)
      return fact ? { user: `${fact.say} ${turn.user}`, steps: turn.steps, reply: (o) => `Noted. ${turn.reply(o)}` } : undefined
    },
    tail,
  })
}

export function generatedScenario({ seed, turns: total, cuts = MARATHON_CUTS, special = () => undefined, tail }: GeneratorOptions): Turn[] {
  const next = random(seed)
  const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1))
  const modules: Module[] = []
  let sinceCommit: string[] = []
  let commits = 0

  const newModule = (): Module => {
    const domain = DOMAINS[modules.length % DOMAINS.length]! + (modules.length >= DOMAINS.length ? String(Math.floor(modules.length / DOMAINS.length) + 1) : '')
    const prefix = domain.slice(0, 3).toUpperCase()
    const rows = [1, 2, 3, 4].map((n) => ({ id: `${prefix}-${n}`, kind: pick(KINDS), qty: int(0, 40), amount: int(100, 9000), status: pick(STATUSES), region: pick(REGIONS) }))
    const m = { domain, rows, fns: [] }
    modules.push(m)
    return m
  }
  const someModule = () => (modules.length && next() < 0.85 ? pick(modules) : newModule())
  const withFns = () => modules.filter((m) => m.fns.length)

  // A new function on module m: its source, its test, and a description.
  const newFunction = (m: Module) => {
    const D = cap(singular(m.domain))
    const field = pick(FIELDS)
    const key = pick(KEYS)
    const shape = int(0, 5)
    const unique = (name: string) => (m.fns.some((f) => f.name === name) ? `${name}${m.fns.length + 1}` : name)
    const r = m.rows
    let name: string, code: string, check: string, desc: string
    if (shape === 0) {
      const value = r[int(0, 3)]![key]
      name = unique(`${m.domain}By${cap(key)}`)
      code = `(rows, value) {\n  return rows.filter((row) => row.${key} === value)\n}`
      check = `assert.equal(m.${name}(rows, '${value}').length, ${r.filter((x) => x[key] === value).length})`
      desc = `the ${m.domain} whose ${key} equals the value given.`
    } else if (shape === 1) {
      name = unique(`total${cap(field)}`)
      code = `(rows) {\n  return rows.reduce((sum, row) => sum + row.${field}, 0)\n}`
      check = `assert.equal(m.${name}(rows), ${r.reduce((s, x) => s + x[field], 0)})`
      desc = `the sum of ${field} over the ${m.domain} given (a total).`
    } else if (shape === 2) {
      name = unique(`largest${D}By${cap(field)}`)
      code = `(rows) {\n  return rows.reduce((best, row) => (best === undefined || row.${field} > best.${field} ? row : best), undefined)\n}`
      const best = r.reduce<Row | undefined>((b, x) => (b === undefined || x[field] > b[field] ? x : b), undefined)!
      check = `assert.equal(m.${name}(rows).id, '${best.id}')`
      desc = `the ${singular(m.domain)} with the largest ${field}.`
    } else if (shape === 3) {
      name = unique(`count${cap(m.domain)}By${cap(key)}`)
      code = `(rows) {\n  const counts = {}\n  for (const row of rows) counts[row.${key}] = (counts[row.${key}] ?? 0) + 1\n  return counts\n}`
      const counts: Record<string, number> = {}
      for (const x of r) counts[x[key]] = (counts[x[key]] ?? 0) + 1
      check = `assert.deepEqual(m.${name}(rows), ${JSON.stringify(counts)})`
      desc = `a count of the ${m.domain} per ${key}.`
    } else if (shape === 4) {
      const limit = field === 'qty' ? int(5, 35) : int(500, 8000)
      name = unique(`${m.domain}Over${limit}`)
      code = `(rows) {\n  return rows.filter((row) => row.${field} > ${limit})\n}`
      check = `assert.equal(m.${name}(rows).length, ${r.filter((x) => x[field] > limit).length})`
      desc = `the ${m.domain} with ${field} above ${limit}.`
    } else {
      name = unique(`describe${D}`)
      code = `(row) {\n  return \`\${row.id} (\${row.${key}}): \${row.${field}}\`\n}`
      check = `assert.equal(m.${name}(rows[0]), '${r[0]!.id} (${r[0]![key]}): ${r[0]![field]}')`
      desc = `a one-line label for a ${singular(m.domain)}: its id, ${key} and ${field}.`
    }
    return { fn: { name, desc, documented: false } as Fn, code: `\nexport function ${name}${code}\n`, test: `\ntest('${name}', () => {\n  ${check}\n})\n` }
  }

  const featureTurn = (): Turn => {
    const m = someModule()
    const fresh = !m.fns.length
    const { fn, code, test } = newFunction(m)
    m.fns.push(fn)
    sinceCommit.push(fn.name)
    const header = `// ${cap(m.domain)}: rows are { id, kind, qty, amount, status, region }; amounts in cents.\n`
    const testHeader = `import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport * as m from '../src/${m.domain}.js'\n\nconst rows = ${JSON.stringify(m.rows)}\n`
    const steps: Step[] = fresh
      ? [
          { tool: 'Write', path: `src/${m.domain}.js`, content: header + code },
          { tool: 'Write', path: `test/${m.domain}.test.js`, content: testHeader + test },
        ]
      : [
          { tool: 'Append', path: `src/${m.domain}.js`, text: code },
          { tool: 'Append', path: `test/${m.domain}.test.js`, text: test },
        ]
    steps.push({ tool: 'Bash', command: `node --test test/${m.domain}.test.js 2>&1 | tail -8` })
    const asks = [
      `Add ${fn.name} to src/${m.domain}.js: it should return ${fn.desc} Test it.`,
      `In ${m.domain}, I need ${fn.name}, returning ${fn.desc} Please add a test too.`,
      `Next small one: ${fn.name} in src/${m.domain}.js (${fn.desc}). With a test.`,
    ]
    const notes = [
      '',
      ' It returns a new value and leaves the rows alone.',
      ` The test uses the four fixture rows at the top of test/${m.domain}.test.js.`,
      ' Kept it to a few lines, named export as usual.',
    ]
    const note = pick(notes)
    return {
      user: pick(asks) + (fresh ? ` It's a new module, so create the file and its test file.` : ''),
      steps,
      reply: (o) => `${fresh ? `Created src/${m.domain}.js and its test file. ` : ''}Added \`${fn.name}\`, which returns ${fn.desc}${note} ${tests(o.at(-1)!)}`,
    }
  }

  const readTurn = (): Turn => {
    const m = pick(withFns())
    const names = m.fns.map((f) => f.name)
    return {
      user: pick([`Read src/${m.domain}.js and give me a quick tour.`, `What's in src/${m.domain}.js at the moment?`, `Walk me through src/${m.domain}.js briefly.`]),
      steps: [{ tool: 'Read', path: `src/${m.domain}.js` }],
      reply: () =>
        `src/${m.domain}.js has ${names.length} exported function${names.length > 1 ? 's' : ''}:\n\n` +
        m.fns.slice(-8).map((f) => `- \`${f.name}\`: ${f.desc}`).join('\n') +
        (names.length > 8 ? `\n\n…and ${names.length - 8} older ones in the same style.` : '') +
        `\n\nAll of them are pure and take rows shaped { id, kind, qty, amount, status, region }.`,
    }
  }

  const fullTestsTurn = (): Turn => {
    const user = pick(['Run the whole test suite.', 'Run all the tests, please.', 'Quick full test run?', 'Can you run npm test and tell me where we are?'])
    const tail = pick(['Everything is green.', 'No failures.', 'The suite is still quick.', 'All modules pass.'])
    return { user, steps: [{ tool: 'Bash', command: 'node --test test/ 2>&1 | tail -8' }], reply: (o) => `${tests(o[0]!)} ${tail}` }
  }

  const grepTurn = (): Turn => {
    const m = pick(withFns())
    const fn = pick(m.fns)
    return {
      user: pick([`Where is ${fn.name} used? Grep for it.`, `Grep the repo for ${fn.name}.`, `Find every mention of ${fn.name}.`]),
      steps: [{ tool: 'Bash', command: `grep -rn "${fn.name}" src test` }],
      reply: (o) => `${lineCount(o[0]!)} matches: it's defined in src/${m.domain}.js and only the tests call it so far.`,
    }
  }

  const dataTurn = (): Turn => {
    const cat = pick(CATEGORIES)
    const n = int(5, 60)
    return pick([
      {
        user: `How many products in the CSV are in the ${cat} category?`,
        steps: [{ tool: 'Bash', command: `grep -c ",${cat}," data/products.csv` }] as Step[],
        reply: (o: string[]) => `${o[0]!.trim()} products are in ${cat}.`,
      },
      {
        user: `List the ${cat} products with stock under ${n}.`,
        steps: [{ tool: 'Bash', command: `grep ",${cat}," data/products.csv | awk -F, '$NF < ${n}'` }] as Step[],
        reply: (o: string[]) => `${lineCount(o[0]!)} ${cat} products have stock under ${n}; they're listed above.`,
      },
    ])
  }

  const discussTurn = (): Turn => {
    const m = modules.length ? pick(modules) : newModule()
    const fill = (s: string) => s.replaceAll('{d}', m.domain).replaceAll('{D}', singular(m.domain))
    const count = int(4, 7)
    const chosen: string[] = []
    while (chosen.length < count) {
      const b = pick(BULLETS)
      if (!chosen.includes(b)) chosen.push(b)
    }
    return { user: fill(pick(TOPICS)), steps: [], reply: () => chosen.map((b) => `- ${fill(b)}`).join('\n') }
  }

  const docTurn = (): Turn => {
    const m = pick(withFns())
    const fn = m.fns.find((f) => !f.documented) ?? pick(m.fns)
    if (fn.documented) return grepTurn()
    fn.documented = true
    const doc = `/** Returns ${fn.desc} */`
    return {
      user: `Add a one-line doc comment above ${fn.name}.`,
      steps: [{ tool: 'Edit', path: `src/${m.domain}.js`, old: `export function ${fn.name}(`, new: `${doc}\nexport function ${fn.name}(` }],
      reply: () => `Done: ${fn.name} now has \`${doc}\` above it.`,
    }
  }

  const commitTurn = (): Turn => {
    const done = sinceCommit
    sinceCommit = []
    commits++
    const message = done.length ? `Add ${done.slice(0, 3).join(', ')}${done.length > 3 ? ` and ${done.length - 3} more` : ''}` : `Tidy up (${commits})`
    return {
      user: pick(['Commit everything so far.', 'Make a commit with a sensible message.', "Let's commit and show the last few commits."]),
      steps: [{ tool: 'Bash', command: `git add -A && git commit -q -m "${message}" && git log --oneline -3` }],
      reply: () => `Committed: "${message}".`,
    }
  }

  const quickTurn = (): Turn => {
    const m = pick(withFns())
    const fn = pick(m.fns)
    const [q, a] = pick(QUICK)
    return { user: q.replace('{f}', fn.name), steps: [], reply: () => a(fn) }
  }

  const ordinary = (): Turn => {
    const x = next()
    const [feature, read, full, grep, data, discuss, doc, commit] = cuts as [number, number, number, number, number, number, number, number]
    if (!withFns().length || x < feature) return featureTurn()
    if (x < read) return readTurn()
    if (x < full) return fullTestsTurn()
    if (x < grep) return grepTurn()
    if (x < data) return dataTurn()
    if (x < discuss) return discussTurn()
    if (x < doc) return docTurn()
    if (x < commit) return sinceCommit.length ? commitTurn() : featureTurn()
    return quickTurn()
  }

  const turns: Turn[] = [...WORK_TURNS]
  while (turns.length < total - tail.length) {
    const turn = ordinary()
    turns.push(special(turns.length, turn) ?? turn)
  }
  return [...turns, ...tail]
}
