// The small throwaway project the scripted conversation works in: an inventory module in plain JavaScript with
// node:test tests and a CSV of products. Written fresh for each recording or live run; nothing here calls a model.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const CATEGORIES = ['garden', 'kitchen', 'tools', 'office', 'outdoor', 'lighting']
const NOUNS = ['lamp', 'trowel', 'kettle', 'stapler', 'lantern', 'hose', 'whisk', 'drill', 'chair', 'tent', 'bulb', 'rake']
const ADJECTIVES = ['compact', 'heavy-duty', 'classic', 'folding', 'solar', 'cordless', 'deluxe', 'mini', 'pro']

// mulberry32, so the CSV is the same every time.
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

export function productsCsv(rows = 200, seed = 7) {
  const next = random(seed)
  const pick = <T>(list: T[]) => list[Math.floor(next() * list.length)]!
  const lines = ['sku,name,category,price,stock']
  for (let i = 1; i <= rows; i++) {
    const name = `${pick(ADJECTIVES)} ${pick(NOUNS)}`
    // Every ninth name has a comma, so a CSV parser has to handle quotes.
    const shown = i % 9 === 0 ? `"${name}, set of ${2 + (i % 4)}"` : name
    const stock = next() < 0.1 ? 0 : Math.floor(next() * 120)
    lines.push(`SKU-${String(i).padStart(4, '0')},${shown},${pick(CATEGORIES)},${199 + Math.floor(next() * 9800)},${stock}`)
  }
  return lines.join('\n') + '\n'
}

export const PROJECT_FILES: Record<string, string> = {
  'package.json': JSON.stringify({ name: 'shelfkeeper', private: true, type: 'module', scripts: { test: 'node --test test/' } }, null, 2) + '\n',
  'README.md': `# shelfkeeper

A small inventory service. Items are \`{ sku, name, category, price, stock }\`, prices in cents.

- \`src/inventory.js\`: finding and reserving items
- \`src/pricing.js\`: discounts and tax
- \`src/format.js\`: formatting for display
- \`data/products.csv\`: the product catalogue
- \`test/\`: node:test tests (\`npm test\`)
`,
  'src/inventory.js': `// Inventory: items are { sku, name, category, price, stock }.
export function findItem(items, sku) {
  return items.find((item) => item.sku === sku)
}

export function reserve(item, qty) {
  if (qty <= 0) throw new Error('qty must be positive')
  if (item.stock < qty) throw new Error(\`not enough stock for \${item.sku}\`)
  // TODO: emit an event when stock hits zero
  return { ...item, stock: item.stock - qty }
}
`,
  'src/pricing.js': `// Prices are in cents.
export function applyDiscount(price, percent) {
  if (percent < 0 || percent > 100) throw new Error('percent must be 0-100')
  return Math.round((price * percent) / 100)
}

export function addTax(price, rate) {
  // TODO: currency rounding rules per region
  return Math.round(price * (1 + rate))
}
`,
  'src/format.js': `export default function formatPrice(cents) {
  return \`$\${(cents / 100).toFixed(2)}\`
}
`,
  'test/inventory.test.js': `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findItem, reserve } from '../src/inventory.js'

const items = [{ sku: 'A', name: 'lamp', category: 'lighting', price: 1999, stock: 3 }]

test('findItem finds by sku', () => {
  assert.equal(findItem(items, 'A').name, 'lamp')
})

test('reserve takes stock', () => {
  assert.equal(reserve(items[0], 2).stock, 1)
})

test('reserve refuses more than is in stock', () => {
  assert.throws(() => reserve(items[0], 4))
})
`,
  'test/pricing.test.js': `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addTax } from '../src/pricing.js'

test('addTax adds the rate', () => {
  assert.equal(addTax(1000, 0.2), 1200)
})
`,
  'test/format.test.js': `import { test } from 'node:test'
import assert from 'node:assert/strict'
import formatPrice from '../src/format.js'

test('formatPrice shows dollars', () => {
  assert.equal(formatPrice(1999), '$19.99')
})
`,
  'data/products.csv': productsCsv(),
}

// Fixed author and dates, so a recording's commits read the same.
export const GIT_ENV = {
  GIT_AUTHOR_NAME: 'Bench',
  GIT_AUTHOR_EMAIL: 'bench@example.invalid',
  GIT_COMMITTER_NAME: 'Bench',
  GIT_COMMITTER_EMAIL: 'bench@example.invalid',
  GIT_AUTHOR_DATE: '2026-12-01T09:00:00Z',
  GIT_COMMITTER_DATE: '2026-12-01T09:00:00Z',
}

/** Writes the project into dir (which must not exist yet) and makes its first commit. */
export function writeProject(dir: string) {
  for (const [path, text] of Object.entries(PROJECT_FILES)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, env: { ...process.env, ...GIT_ENV }, stdio: 'ignore' })
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-q', '-m', 'Start shelfkeeper')
}
