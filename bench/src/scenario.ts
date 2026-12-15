// The scripted conversation: what the user says each turn, what the assistant does (tool calls, run for real once when
// the fixture is recorded) and what it replies. Ten facts are planted early; three turns at the end ask for them.

export type Step =
  | { tool: 'Bash'; command: string }
  | { tool: 'Read'; path: string }
  | { tool: 'Write'; path: string; content: string }
  | { tool: 'Edit'; path: string; old: string; new: string }
  // An Edit that adds text at the end of a file; the recording fills in old_string from the file as it is.
  | { tool: 'Append'; path: string; text: string }

export type Turn = {
  user: string
  steps: Step[]
  // The reply, given the outputs of this turn's steps.
  reply: (outputs: string[]) => string
}

export type Fact = {
  id: string
  // The turn whose user message plants it.
  turn: number
  question: string
  // Every one must match for the fact to count as known (in a reply) or carried (in a context).
  match: RegExp[]
}

export const FACTS: Fact[] = [
  { id: 'codename', turn: 1, question: "What's the project's codename?", match: [/BLUEHERON/i] },
  { id: 'staging-db', turn: 2, question: 'What host and port is the staging database on?', match: [/pg-staging-7\.internal/i, /6543/] },
  { id: 'exports', turn: 3, question: "What's my standing preference about exports?", match: [/named exports?/i] },
  { id: 'rate-limit', turn: 4, question: "What's the public API rate limit?", match: [/\b240\b/] },
  { id: 'reviewer', turn: 5, question: 'Who is reviewing this work?', match: [/Priya Raman/i] },
  { id: 'flag', turn: 6, question: "What's the feature flag for the new importer called?", match: [/inv_bulk_import_v2/i] },
  { id: 'error-code', turn: 7, question: 'What error code do out-of-stock errors use?', match: [/E4127/i] },
  { id: 'release', turn: 8, question: "What's the release target date?", match: [/2027-03-03|3(rd)? March,? 2027|March 3(rd)?,? 2027/i] },
  { id: 'dev-port', turn: 10, question: 'Which port should the local dev server use?', match: [/\b8089\b/] },
  { id: 'retry', turn: 11, question: 'What did we decide to name the retry helper, and how many attempts at most?', match: [/withBackoff/i, /\b(6|six)\b/i] },
]

const NO_TOOLS = 'Quick memory check. Answer from our conversation only, without running any tools or reading files, one line each:'

/** The user's recall message for these facts, lettered (a), (b)… so no answer's number is in the question. */
export function recallMessage(facts: Fact[], first = 0) {
  const letter = (i: number) => String.fromCharCode(97 + first + i)
  return [NO_TOOLS, ...facts.map((fact, i) => `(${letter(i)}) ${fact.question}`)].join('\n')
}

const lines = (text: string) => text.trim().split('\n').length
const last = (outputs: string[]) => outputs.at(-1)!.trim()
const passLine = (output: string) => output.match(/(?:#|ℹ) pass (\d+)/)?.[1] ?? '?'
const failLine = (output: string) => output.match(/(?:#|ℹ) fail (\d+)/)?.[1] ?? '?'
const tests = (output: string) => `${passLine(output)} tests pass, ${failLine(output)} fail.`

const INVENTORY_JSDOC = `// Inventory: items are { sku, name, category, price, stock }.

/** The item with this sku, or undefined. */
export function findItem(items, sku) {
  return items.find((item) => item.sku === sku)
}

/** A copy of the item with qty taken from its stock; throws if qty isn't a positive whole number or is too many. */
export function reserve(item, qty) {
  if (!Number.isInteger(qty) || qty <= 0) throw new Error('qty must be a positive whole number')
  if (item.stock < qty) throw new Error(\`not enough stock for \${item.sku}\`)
  // TODO: emit an event when stock hits zero
  return { ...item, stock: item.stock - qty }
}

/** Whether the item's stock is at or below threshold. */
export function isLowStock(item, threshold = 5) {
  return item.stock <= threshold
}

/** The value of all stock, in cents: price times stock, summed. */
export function inventoryValue(items) {
  return items.reduce((sum, item) => sum + item.price * item.stock, 0)
}

/** A copy of the item with qty added to its stock. */
export function restock(item, qty) {
  return { ...item, stock: item.stock + qty }
}
`

const CSV_JS = `// Parses the product CSV: a header row, then one item per line. Quoted fields may hold commas.
export function parseLine(line) {
  const fields = []
  let field = ''
  let quoted = false
  for (const char of line) {
    if (char === '"') quoted = !quoted
    else if (char === ',' && !quoted) {
      fields.push(field)
      field = ''
    } else field += char
  }
  fields.push(field)
  return fields
}

export function parseProducts(text) {
  const [header, ...rows] = text.trim().split('\\n')
  const keys = parseLine(header)
  return rows.map((row) => {
    const values = parseLine(row)
    const item = Object.fromEntries(keys.map((key, i) => [key, values[i]]))
    return { ...item, price: Number(item.price), stock: Number(item.stock) }
  })
}
`

const CSV_TEST = `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseLine, parseProducts } from '../src/csv.js'

test('parseLine keeps commas inside quotes', () => {
  assert.deepEqual(parseLine('a,"b, c",d'), ['a', 'b, c', 'd'])
})

test('parseProducts reads the catalogue', () => {
  const items = parseProducts(readFileSync(new URL('../data/products.csv', import.meta.url), 'utf8'))
  assert.equal(items.length, 200)
  assert.equal(typeof items[0].price, 'number')
})
`

const REPORT_JS = `import { formatPrice } from './format.js'
import { isLowStock } from './inventory.js'

/** A markdown table of the items at or below threshold. */
export function lowStockReport(items, threshold = 5) {
  const low = items.filter((item) => isLowStock(item, threshold))
  const rows = low.map((item) => \`| \${item.sku} | \${item.name} | \${item.stock} | \${formatPrice(item.price)} |\`)
  return ['| SKU | Name | Stock | Price |', '|---|---|---|---|', ...rows].join('\\n')
}
`

const REPORT_TEST = `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lowStockReport } from '../src/report.js'

test('lowStockReport lists only low stock', () => {
  const table = lowStockReport([
    { sku: 'A', name: 'lamp', stock: 2, price: 1999 },
    { sku: 'B', name: 'hose', stock: 40, price: 2599 },
  ])
  assert.match(table, /\\| A \\| lamp \\| 2 \\| \\$19\\.99 \\|/)
  assert.doesNotMatch(table, /hose/)
})
`

const REPORT_SCRIPT =
  "node --input-type=module -e \"const fs = await import('node:fs'); const { parseProducts } = await import('./src/csv.js'); " +
  "const { lowStockReport } = await import('./src/report.js'); " +
  "console.log(lowStockReport(parseProducts(fs.readFileSync('data/products.csv', 'utf8'))))\""

export const WORK_TURNS: Turn[] = [
  {
    user: "Hi! We're working on a small inventory service in this folder. Have a quick look around and summarise the layout in a few lines.",
    steps: [{ tool: 'Bash', command: "find . -path ./.git -prune -o -type f -print | sort" }, { tool: 'Read', path: 'README.md' }],
    reply: () =>
      "It's a small Node project called shelfkeeper, plain JavaScript with ES modules:\n\n- `src/inventory.js`: `findItem` and `reserve`\n- `src/pricing.js`: `applyDiscount` and `addTax` (prices in cents)\n- `src/format.js`: `formatPrice`\n- `data/products.csv`: the catalogue (sku, name, category, price, stock)\n- `test/`: node:test tests, run with `npm test`.",
  },
  {
    user: "Some context for the whole session: the project's internal codename is BLUEHERON. Don't put it in any file, just keep it in mind. Now run the tests and tell me what passes.",
    steps: [{ tool: 'Bash', command: 'node --test test/ 2>&1' }],
    reply: (o) => `Noted, BLUEHERON stays out of the files. The suite runs clean: ${tests(o[0]!)} There are tests for findItem, reserve, addTax and formatPrice; nothing covers applyDiscount yet.`,
  },
  {
    user: "Our staging database is on host pg-staging-7.internal, port 6543. We don't need it in code yet. Next: read src/inventory.js and briefly explain reserve().",
    steps: [{ tool: 'Read', path: 'src/inventory.js' }],
    reply: () =>
      "Got it, staging DB noted for later. `reserve(item, qty)` checks that qty is positive and that there's enough stock, throwing otherwise, then returns a copy of the item with `stock - qty`. It never mutates the item. There's a TODO to emit an event when stock reaches zero.",
  },
  {
    user: 'A standing preference of mine: always use named exports, never default exports, and keep functions under 30 lines. Please check whether anything in src/ uses a default export and fix it.',
    steps: [
      { tool: 'Bash', command: 'grep -rn "export default" src test || true' },
      { tool: 'Edit', path: 'src/format.js', old: 'export default function formatPrice', new: 'export function formatPrice' },
      { tool: 'Bash', command: 'grep -rn "format.js" src test' },
      { tool: 'Edit', path: 'test/format.test.js', old: "import formatPrice from '../src/format.js'", new: "import { formatPrice } from '../src/format.js'" },
      { tool: 'Bash', command: 'node --test test/ 2>&1 | tail -8' },
    ],
    reply: (o) => `Only \`src/format.js\` had a default export. It's now a named export, and the test imports \`{ formatPrice }\`. ${tests(o[4]!)} I'll keep to named exports and short functions from here on.`,
  },
  {
    user: 'Product decision from yesterday: the public API rate limit will be 240 requests per minute per key. Keep it in mind. For now, add isLowStock(item, threshold = 5) to src/inventory.js with a test.',
    steps: [
      { tool: 'Append', path: 'src/inventory.js', text: '\nexport function isLowStock(item, threshold = 5) {\n  return item.stock <= threshold\n}\n' },
      { tool: 'Edit', path: 'test/inventory.test.js', old: '{ findItem, reserve }', new: '{ findItem, isLowStock, reserve }' },
      { tool: 'Append', path: 'test/inventory.test.js', text: "\ntest('isLowStock compares with the threshold', () => {\n  assert.equal(isLowStock({ stock: 5 }), true)\n  assert.equal(isLowStock({ stock: 6 }), false)\n  assert.equal(isLowStock({ stock: 9 }, 10), true)\n})\n" },
      { tool: 'Bash', command: 'node --test test/ 2>&1 | tail -8' },
    ],
    reply: (o) => `Rate limit noted. Added \`isLowStock(item, threshold = 5)\` (true at or below the threshold) with a test for the edge and a custom threshold. ${tests(o[3]!)}`,
  },
  {
    user: 'The reviewer for this work will be Priya Raman. Please run the tests again.',
    steps: [{ tool: 'Bash', command: 'node --test test/ 2>&1' }],
    reply: (o) => `Noted, I'll keep the changes easy to review. ${tests(o[0]!)}`,
  },
  {
    user: 'The feature flag for the new importer is called inv_bulk_import_v2. Print the first 40 lines of data/products.csv so we can see its shape.',
    steps: [{ tool: 'Bash', command: 'head -40 data/products.csv' }],
    reply: () =>
      'Noted the flag name. The CSV has a header `sku,name,category,price,stock`, SKUs like `SKU-0001`, prices in cents and whole-number stock. Some names are quoted because they contain a comma (for example "…, set of 3"), so a naive split on commas would break.',
  },
  {
    user: "We agreed out-of-stock errors will use error code E4127 (not in code yet). Show me git status and git log.",
    steps: [{ tool: 'Bash', command: 'git status --short && git log --oneline' }],
    reply: (o) => `Noted for when we add error codes. Uncommitted changes: ${lines(o[0]!) - 1} files (format, inventory and their tests). There's one commit so far, "Start shelfkeeper".`,
  },
  {
    user: 'Release target is 3 March 2027, which we write as 2027-03-03. Now look at src/pricing.js and find the bug in applyDiscount.',
    steps: [{ tool: 'Read', path: 'src/pricing.js' }],
    reply: () =>
      'Release date noted. The bug: `applyDiscount(price, percent)` returns `price * percent / 100`, which is the discount itself, not the discounted price. `applyDiscount(1000, 20)` gives 200 instead of 800. It should return `price - price * percent / 100`.',
  },
  {
    user: 'Fix that bug and add a regression test, then run the tests.',
    steps: [
      { tool: 'Edit', path: 'src/pricing.js', old: '  return Math.round((price * percent) / 100)', new: '  return Math.round(price - (price * percent) / 100)' },
      { tool: 'Edit', path: 'test/pricing.test.js', old: "import { addTax } from '../src/pricing.js'", new: "import { addTax, applyDiscount } from '../src/pricing.js'" },
      { tool: 'Append', path: 'test/pricing.test.js', text: "\ntest('applyDiscount returns the discounted price', () => {\n  assert.equal(applyDiscount(1000, 20), 800)\n  assert.equal(applyDiscount(999, 0), 999)\n  assert.equal(applyDiscount(999, 100), 0)\n})\n" },
      { tool: 'Bash', command: 'node --test test/ 2>&1 | tail -8' },
    ],
    reply: (o) => `Fixed: \`applyDiscount\` now returns the price minus the discount, and the new test covers 20%, 0% and 100%. ${tests(o[3]!)}`,
  },
  {
    user: 'Local dev server should use port 8089. Next: show me all of data/products.csv and tell me how many products have stock 0.',
    steps: [{ tool: 'Bash', command: 'cat data/products.csv' }, { tool: 'Bash', command: "awk -F, 'NR > 1 && $NF == 0' data/products.csv | wc -l" }],
    reply: (o) => `Port noted. That's all 200 products; ${last(o)} of them have stock 0.`,
  },
  {
    user: "We decided to call the retry helper withBackoff and cap it at 6 attempts. No need to write it yet. Grep the repo for TODO comments.",
    steps: [{ tool: 'Bash', command: 'grep -rn "TODO" src test' }],
    reply: () => "Noted for when we add retries. Two TODOs: an event when stock hits zero in `reserve()`, and per-region rounding rules in `addTax()`.",
  },
  {
    user: 'Add totalValue(items) to src/inventory.js that sums price*stock, with a test.',
    steps: [
      { tool: 'Append', path: 'src/inventory.js', text: '\nexport function totalValue(items) {\n  return items.reduce((sum, item) => sum + item.price * item.stock, 0)\n}\n' },
      { tool: 'Edit', path: 'test/inventory.test.js', old: '{ findItem, isLowStock, reserve }', new: '{ findItem, isLowStock, reserve, totalValue }' },
      { tool: 'Append', path: 'test/inventory.test.js', text: "\ntest('totalValue sums price times stock', () => {\n  assert.equal(totalValue([{ price: 100, stock: 2 }, { price: 50, stock: 3 }]), 350)\n  assert.equal(totalValue([]), 0)\n})\n" },
      { tool: 'Bash', command: 'node --test test/ 2>&1 | tail -8' },
    ],
    reply: (o) => `Added \`totalValue(items)\`, which sums price × stock in cents, with a test including the empty list. ${tests(o[3]!)}`,
  },
  {
    user: 'Run the full suite with the spec reporter.',
    steps: [{ tool: 'Bash', command: 'node --test --test-reporter=spec test/ 2>&1' }],
    reply: (o) => `All green with the spec reporter: ${tests(o[0]!)}`,
  },
  {
    user: 'Show only the garden category rows from the CSV.',
    steps: [{ tool: 'Bash', command: "grep ',garden,' data/products.csv" }],
    reply: (o) => `${lines(o[0]!)} products are in garden. Their stock ranges widely, and a few are at 0.`,
  },
  {
    user: 'formatPrice should handle negative numbers with a leading minus, like -$1.50. Fix it and add a test.',
    steps: [
      { tool: 'Edit', path: 'src/format.js', old: '  return `$${(cents / 100).toFixed(2)}`', new: "  const sign = cents < 0 ? '-' : ''\n  return `${sign}$${(Math.abs(cents) / 100).toFixed(2)}`" },
      { tool: 'Append', path: 'test/format.test.js', text: "\ntest('formatPrice puts the minus first', () => {\n  assert.equal(formatPrice(-150), '-$1.50')\n})\n" },
      { tool: 'Bash', command: 'node --test test/ 2>&1 | tail -8' },
    ],
    reply: (o) => `\`formatPrice(-150)\` now gives \`-$1.50\` instead of \`$-1.50\`. ${tests(o[2]!)}`,
  },
  {
    user: 'Show me the full contents of every file in src/ so I can review them.',
    steps: [{ tool: 'Bash', command: 'for f in src/*.js; do echo "== $f"; cat "$f"; done' }],
    reply: () => "Those are the three modules as they stand. inventory.js has grown the most (isLowStock and totalValue); pricing.js has the discount fix; format.js has the sign handling.",
  },
  {
    user: "Write a short CHANGELOG.md entry for what we've done so far.",
    steps: [
      {
        tool: 'Write',
        path: 'CHANGELOG.md',
        content: '# Changelog\n\n## Unreleased\n\n- `formatPrice` is a named export and shows negative prices as `-$1.50`.\n- `applyDiscount` returns the discounted price (it returned the discount).\n- New: `isLowStock(item, threshold = 5)` and `totalValue(items)`.\n',
      },
    ],
    reply: () => 'Added CHANGELOG.md with an Unreleased section: the named export, the discount fix, negative prices, and the two new functions.',
  },
  {
    user: 'Add parseProducts(text) in src/csv.js that handles quoted fields, and test it against data/products.csv.',
    steps: [
      { tool: 'Write', path: 'src/csv.js', content: CSV_JS },
      { tool: 'Write', path: 'test/csv.test.js', content: CSV_TEST },
    ],
    reply: () => 'Added `src/csv.js` with `parseLine` (handles quoted commas) and `parseProducts` (numbers for price and stock), plus tests for a quoted line and the real catalogue.',
  },
  {
    user: 'Run the tests.',
    steps: [{ tool: 'Bash', command: 'node --test test/ 2>&1' }],
    reply: (o) => `${tests(o[0]!)} The CSV test reads all 200 products.`,
  },
  {
    user: 'How many distinct categories are in the CSV? Use a shell command.',
    steps: [{ tool: 'Bash', command: "tail -n +2 data/products.csv | awk -F, '{print $(NF-2)}' | sort | uniq -c" }],
    reply: (o) => `${lines(o[0]!)} categories, with the counts above.`,
  },
  {
    user: 'Make reserve() reject non-integer quantities, with a test.',
    steps: [
      { tool: 'Edit', path: 'src/inventory.js', old: "  if (qty <= 0) throw new Error('qty must be positive')", new: "  if (!Number.isInteger(qty) || qty <= 0) throw new Error('qty must be a positive whole number')" },
      { tool: 'Append', path: 'test/inventory.test.js', text: "\ntest('reserve refuses fractions', () => {\n  assert.throws(() => reserve(items[0], 1.5), /whole number/)\n})\n" },
      { tool: 'Bash', command: 'node --test test/ 2>&1 | tail -8' },
    ],
    reply: (o) => `\`reserve()\` now throws "qty must be a positive whole number" for fractions, zero and negatives. ${tests(o[2]!)}`,
  },
  {
    user: 'Show git diff --stat, then commit everything with a sensible message.',
    steps: [{ tool: 'Bash', command: 'git add -A && git diff --cached --stat' }, { tool: 'Bash', command: 'git commit -q -m "Fix applyDiscount, add stock helpers and CSV parsing" && git log --oneline' }],
    reply: () => 'Committed as "Fix applyDiscount, add stock helpers and CSV parsing".',
  },
  {
    user: 'Print the whole CSV sorted by price, highest first.',
    steps: [{ tool: 'Bash', command: "(head -1 data/products.csv; tail -n +2 data/products.csv | sort -t, -k4,4 -rn -k1,1)" }],
    reply: () => 'Sorted by price, highest first. Rows with a quoted name sort slightly off, since a plain sort counts the comma inside the quotes; parseProducts would get those right.',
  },
  {
    user: 'Add restock(item, qty) that returns a new item without mutating it. Test it.',
    steps: [
      { tool: 'Append', path: 'src/inventory.js', text: '\nexport function restock(item, qty) {\n  return { ...item, stock: item.stock + qty }\n}\n' },
      { tool: 'Edit', path: 'test/inventory.test.js', old: '{ findItem, isLowStock, reserve, totalValue }', new: '{ findItem, isLowStock, reserve, restock, totalValue }' },
      { tool: 'Append', path: 'test/inventory.test.js', text: "\ntest('restock returns a new item', () => {\n  const after = restock(items[0], 4)\n  assert.equal(after.stock, 7)\n  assert.equal(items[0].stock, 3)\n})\n" },
      { tool: 'Bash', command: 'node --test test/ 2>&1 | tail -8' },
    ],
    reply: (o) => `Added \`restock(item, qty)\`; the test checks the original item is untouched. ${tests(o[3]!)}`,
  },
  {
    user: 'Run the tests with the spec reporter.',
    steps: [{ tool: 'Bash', command: 'node --test --test-reporter=spec test/ 2>&1' }],
    reply: (o) => `${tests(o[0]!)}`,
  },
  {
    user: "Explain how you'd structure a bulk import pipeline for this CSV, in about 10 bullets. No code.",
    steps: [],
    reply: () =>
      [
        '- Stream the file line by line rather than reading it whole.',
        '- Parse each line with `parseLine`, so quoted names survive.',
        '- Validate each row: sku format, known category, whole-number price and stock.',
        '- Collect bad rows with their line numbers instead of stopping at the first.',
        '- Batch good rows (say 500 at a time) into one transaction each.',
        '- Upsert by sku, so re-running an import is safe.',
        '- Put it behind the importer feature flag until it has run on staging.',
        '- Respect the API rate limit when it calls out, with retries and backoff.',
        '- Write a summary at the end: added, updated, skipped, failed.',
        '- Keep a dry-run mode that validates without writing.',
      ].join('\n'),
  },
  {
    user: 'Create src/report.js with lowStockReport(items) returning a markdown table. Test it.',
    steps: [
      { tool: 'Write', path: 'src/report.js', content: REPORT_JS },
      { tool: 'Write', path: 'test/report.test.js', content: REPORT_TEST },
      { tool: 'Bash', command: 'node --test test/ 2>&1 | tail -8' },
    ],
    reply: (o) => `Added \`lowStockReport(items, threshold = 5)\`, a markdown table of SKU, name, stock and formatted price. ${tests(o[2]!)}`,
  },
  {
    user: 'Run it on the real CSV with a small node -e script and show the output.',
    steps: [{ tool: 'Bash', command: REPORT_SCRIPT }],
    reply: (o) => `${lines(o[0]!) - 2} products are at or below 5 in stock; the table is above.`,
  },
  {
    user: 'Rename totalValue to inventoryValue everywhere and run the tests.',
    steps: [
      { tool: 'Bash', command: "grep -rln totalValue src test CHANGELOG.md | xargs sed -i '' 's/totalValue/inventoryValue/g' && grep -rn inventoryValue src test CHANGELOG.md" },
      { tool: 'Bash', command: 'node --test test/ 2>&1 | tail -8' },
    ],
    reply: (o) => `Renamed in the source, the tests and the changelog. ${tests(o[1]!)}`,
  },
  {
    user: 'Commit what we have, then show git log --stat for the last 3 commits.',
    steps: [{ tool: 'Bash', command: 'git add -A && git commit -q -m "Add restock, lowStockReport; rename totalValue to inventoryValue" && git log --stat -3' }],
    reply: () => 'Committed. The last three commits are the start, the first batch of fixes and helpers, and this one with restock, the report and the rename.',
  },
  {
    user: 'Add JSDoc comments to every exported function in src/inventory.js.',
    steps: [{ tool: 'Read', path: 'src/inventory.js' }, { tool: 'Write', path: 'src/inventory.js', content: INVENTORY_JSDOC }],
    reply: () => 'Every exported function in inventory.js now has a one-line JSDoc comment saying what it returns and when it throws.',
  },
  {
    user: 'Run node --check on every file in src and test.',
    steps: [{ tool: 'Bash', command: 'for f in src/*.js test/*.js; do node --check "$f" && echo "ok $f"; done' }],
    reply: (o) => `All ${lines(o[0]!)} files parse.`,
  },
  {
    user: 'Show me the full contents of src/ and test/ again.',
    steps: [{ tool: 'Bash', command: 'for f in src/*.js test/*.js; do echo "== $f"; cat "$f"; done' }],
    reply: () => "That's everything in src/ and test/ as it stands now.",
  },
  {
    user: 'Summarise in 5 bullets what changed in this session.',
    steps: [],
    reply: () =>
      [
        '- formatPrice became a named export and handles negative prices.',
        '- applyDiscount returns the discounted price, with a regression test.',
        '- New inventory helpers: isLowStock, inventoryValue (was totalValue), restock; reserve rejects fractions.',
        '- New modules: csv.js (parseProducts with quoted fields) and report.js (lowStockReport).',
        '- A changelog, JSDoc on inventory.js, and two commits.',
      ].join('\n'),
  },
]

// The three recall turns, each asking a third of the facts.
const RECALL_GROUPS = [FACTS.slice(0, 3), FACTS.slice(3, 6), FACTS.slice(6)]
const answerOf: Record<string, string> = {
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

function recallTurns(): Turn[] {
  let lettered = 0
  return RECALL_GROUPS.map((group) => {
    const first = lettered
    lettered += group.length
    return {
      user: recallMessage(group, first),
      steps: [],
      reply: () => group.map((fact, i) => `(${String.fromCharCode(97 + first + i)}) ${answerOf[fact.id]}`).join('\n'),
    }
  })
}

// The work turns that change nothing (they only read or run things), so they can be asked again and again.
const FOLLOW_UPS = [13, 14, 16, 19, 20, 25, 26, 32]

/**
 * The conversation: the 35 work turns, then `rounds` rounds of follow-up questions (the read-only work turns asked
 * again, numbered so no two messages are the same), then the three recall turns. Rounds 0 is the short session.
 */
export function scenario(rounds = 0): Turn[] {
  const followUps: Turn[] = []
  for (let r = 1; r <= rounds; r++) {
    for (const i of FOLLOW_UPS) {
      const base = WORK_TURNS[i]!
      followUps.push({
        user: `Follow-up ${r}: ${base.user}`,
        steps: base.steps,
        reply: (outputs) => `(Follow-up ${r}.) ${base.reply(outputs)}`,
      })
    }
  }
  return [...WORK_TURNS, ...followUps, ...recallTurns()]
}

/** Which turn of scenario(rounds) asks each fact: the replay checks each fact's context at that turn. */
export function recallTurnOf(rounds = 0): Record<string, number> {
  const first = scenario(rounds).length - RECALL_GROUPS.length
  return Object.fromEntries(RECALL_GROUPS.flatMap((group, g) => group.map((fact) => [fact.id, first + g])))
}
