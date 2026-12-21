// Kothar's Browser against other agent browser tools, on the same local pages and the same headless Chrome, no model:
//   node bench/browser/run.ts [--rounds 7] [--tools kothar,kothar-direct,playwright,devtools,agent-browser]
//                             [--pages synthetic|real|all] [--out file.json]
// CHROME names the browser (any Chrome or Chromium); the reference tools come from bench/browser/node_modules
// (npm ci there); the real pages from bench/browser/real/ (node fetch-real.ts). Each round starts a fresh Chrome per tool
// on a throwaway profile, with a byte counter in front of its DevTools port, and the tools take turns in a rotating
// order so a busy machine slows them alike. Prints Markdown tables; --out also keeps every sample as JSON.
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { cpus, hostname, totalmem } from 'node:os'
import { join } from 'node:path'
import { CHROME, countingProxy, startChrome } from './chrome.ts'
import { agentBrowser, type Answer, devtoolsMcp, type Driver, kothar, type McpTimes, playwrightMcp } from './drivers.ts'
import { REAL_PAGES, realAvailable, servePages } from './pages.ts'

const arg = (name: string, fallback: string) => {
  const at = process.argv.indexOf(`--${name}`)
  return at >= 0 ? process.argv[at + 1]! : fallback
}
const ROUNDS = Number(arg('rounds', '7'))
const TOOLS = arg('tools', 'kothar,kothar-direct,playwright,devtools,agent-browser').split(',')
const WHICH = arg('pages', 'all')
const OUT = arg('out', '')
const BIN = join(import.meta.dirname, 'node_modules', '.bin')

// Per page: text that's on it once it has really loaded (an app's data rendered), what find looks for, and the click
// and typing done on it with what should show after.
type Step = { kind: 'click' | 'type'; label: string; text?: string; expect?: (snapshot: string) => boolean }
type PageSpec = { marker: string; find: string; steps?: Step[] }
const SYNTHETIC: Record<string, PageSpec> = {
  '/article': { marker: 'Further reading', find: '4,812' },
  '/docs': { marker: 'Reference', find: 'rate limit' },
  '/form': {
    marker: 'Create account',
    find: 'Password',
    steps: [
      { kind: 'type', label: 'textbox "Full name"', text: 'Ada Lovelace' },
      { kind: 'click', label: 'button "Create account"', expect: (s) => s.includes('Thanks, Ada Lovelace') },
    ],
  },
  '/spa': {
    marker: '600 items',
    find: 'Trail Hat 2',
    steps: [
      { kind: 'click', label: 'button "Hats"', expect: (s) => s.includes('120 items') },
      { kind: 'type', label: 'textbox "Filter"', text: 'Trail', expect: (s) => s.includes('60 items') },
    ],
  },
  '/cookie': { marker: 'Accept all', find: 'cookies', steps: [{ kind: 'click', label: 'button "Accept all"', expect: (s) => !s.includes('Accept all') }] },
}
const REAL: Record<string, PageSpec> = Object.fromEntries(
  realAvailable().map((path) => {
    const real = REAL_PAGES[path]!
    return [path, { marker: real.marker, find: real.find, ...(real.type && { steps: [{ kind: 'type', label: real.type, text: 'shoes' } as Step] }) }]
  }),
)
const SPECS: Record<string, PageSpec> = { ...(WHICH !== 'real' && SYNTHETIC), ...(WHICH !== 'synthetic' && REAL) }
const PAGES = Object.keys(SPECS)
// How long to keep reading a page that hasn't shown its content yet, as an agent would (snapshot again, or wait_for).
const CONTENT_WAIT_MS = 5000

type Sample = { tool: string; round: number; action: string; page?: string; ms: number; chars?: number; imageBytes?: number; toChrome?: number; fromChrome?: number; reads?: number }
const samples: Sample[] = []
const failures: { tool: string; round: number; action: string; page?: string; error: string }[] = []
const checks: { tool: string; page: string; label: string; ok: boolean }[] = []

const makers: Record<string, (round: number, times: McpTimes) => Driver> = {
  kothar: () => kothar('plain'),
  'kothar-direct': () => kothar('direct'),
  playwright: (_r, t) => playwrightMcp(join(BIN, 'playwright-mcp'), t),
  devtools: (_r, t) => devtoolsMcp(join(BIN, 'chrome-devtools-mcp'), t),
  'agent-browser': (r) => agentBrowser(join(BIN, 'agent-browser'), r),
}

const { base, close } = await servePages()

async function runTool(key: string, round: number) {
  const times: McpTimes = { spawnMs: 0 }
  const driver = makers[key]!(round, times)
  const tool = driver.name
  const chrome = await startChrome()
  const proxy = await countingProxy(chrome.port)
  const timed = async (action: string, page: string | undefined, work: () => Promise<Answer>) => {
    const { toChrome, fromChrome } = proxy.counts
    const start = performance.now()
    try {
      const answer = await work()
      const ms = performance.now() - start
      const sample: Sample = { tool, round, action, ...(page && { page }), ms, chars: answer.text.length, ...(answer.imageBytes && { imageBytes: answer.imageBytes }), toChrome: proxy.counts.toChrome - toChrome, fromChrome: proxy.counts.fromChrome - fromChrome }
      samples.push(sample)
      if (process.env.VERBOSE) console.error(`${tool} ${action} ${page ?? ''}: ${ms.toFixed(1)} ms, ${answer.text.length} chars, ${((sample.toChrome! + sample.fromChrome!) / 1024).toFixed(0)} KB`)
      return { answer, sample }
    } catch (error) {
      failures.push({ tool, round, action, ...(page && { page }), error: String((error as Error).message ?? error).slice(0, 300) })
      if (process.env.VERBOSE) console.error(`${tool} ${action} ${page ?? ''}: FAILED ${String((error as Error).message).slice(0, 200)}`)
      return undefined
    }
  }
  try {
    const ok = await timed('connect', undefined, async () => (await driver.connect(proxy.endpoint, chrome.path), { text: '' }))
    if (times.spawnMs) samples.push({ tool, round, action: 'server start (spawn + handshake)', ms: times.spawnMs })
    if (!ok) return
    for (const path of PAGES) {
      const spec = SPECS[path]!
      const nav = await timed('navigate', path, () => driver.navigate(`${base}${path}`))
      if (!nav) continue
      const snap = await timed('snapshot', path, () => driver.snapshot())
      if (!snap) continue
      // Open → the page's loaded content in hand: navigate's answer if it is a read of the page and holds the content,
      // else the reads after it until one does (an app whose data comes after the document's ready, read too early,
      // shows "Loading…"; an agent would have to read again, a model turn each time).
      let inHand = nav.sample.ms
      let reads = 0
      let current = snap.answer.text
      if (!driver.navigateReads || !nav.answer.text.includes(spec.marker)) {
        inHand += snap.sample.ms
        reads = 1
        const started = performance.now()
        while (!current.includes(spec.marker) && performance.now() - started < CONTENT_WAIT_MS) {
          const t0 = performance.now()
          current = (await driver.snapshot().catch(() => ({ text: '' }))).text
          inHand += performance.now() - t0
          reads++
        }
        if (!current.includes(spec.marker)) failures.push({ tool, round, action: 'content never showed', page: path, error: `no "${spec.marker}" after ${CONTENT_WAIT_MS} ms` })
      }
      samples.push({ tool, round, action: 'open → loaded page text in hand', page: path, ms: inHand, reads })
      if (driver.find) await timed('find text', path, () => driver.find!(spec.find))
      await timed('screenshot', path, () => driver.screenshot())
      for (const step of spec.steps ?? []) {
        let ref: string
        try {
          ref = driver.refOf(current, step.label)
        } catch (error) {
          failures.push({ tool, round, action: step.kind, page: path, error: String((error as Error).message).slice(0, 300) })
          break
        }
        const done = await timed(step.kind, path, () => (step.kind === 'click' ? driver.click(ref, step.label) : driver.type(ref, step.label, step.text!)))
        if (!done) break
        // Untimed: was the action's effect on the page when the tool answered? An answer before the page caught up is
        // quick but leaves the agent looking at the old page.
        current = (await driver.snapshot().catch(() => ({ text: '' }))).text
        if (step.expect) checks.push({ tool, page: path, label: `${step.kind} ${step.label}`, ok: step.expect(current) })
      }
    }
    await timed('new tab', '/article', () => driver.newTab(`${base}/article`))
  } finally {
    await driver.close().catch(() => {})
    proxy.close()
    await chrome.stop()
  }
}

for (let round = 0; round < ROUNDS; round++) {
  const order = TOOLS.map((_, i) => TOOLS[(i + round) % TOOLS.length]!)
  for (const key of order) await runTool(key, round)
  console.error(`round ${round + 1}/${ROUNDS} done`)
}
close()

// ---- Report ----
const pct = (list: number[], p: number) => {
  const sorted = [...list].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!
}
const fmt = (ms: number | undefined) => (ms === undefined ? '–' : ms < 10 ? ms.toFixed(1) : Math.round(ms).toString())
const kb = (bytes: number) => (bytes < 10 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${Math.round(bytes / 1024).toLocaleString('en')} KB`)
const toolNames = [...new Set(samples.map((s) => s.tool))]
const of = (tool: string, action: string, page?: string) => samples.filter((s) => s.tool === tool && s.action === action && (page === undefined || s.page === page))
const table = (head: string, rows: [string, string[]][]) => [`| ${head} | ${toolNames.join(' | ')} |`, `|---|${toolNames.map(() => '---:').join('|')}|`, ...rows.map(([label, cells]) => `| ${label} | ${cells.join(' | ')} |`), '']
const msCell = (list: Sample[]) => (list.length ? `${fmt(pct(list.map((s) => s.ms), 50))} / ${fmt(pct(list.map((s) => s.ms), 95))}` : '–')

const chromeVersion = (() => {
  try {
    return execFileSync(CHROME, ['--version'], { encoding: 'utf8' }).trim()
  } catch {
    return CHROME
  }
})()
const synthetic = PAGES.filter((p) => !p.startsWith('/real/'))
const real = PAGES.filter((p) => p.startsWith('/real/'))
const lines: string[] = []
lines.push(`Host: ${hostname()}, ${cpus()[0]?.model} × ${cpus().length}, ${Math.round(totalmem() / 2 ** 30)} GB, ${process.platform}; ${chromeVersion}, headless; Node ${process.version}; ${ROUNDS} rounds; ${new Date().toISOString()}`)
lines.push('')
for (const [title, pages] of [['Local test pages', synthetic], ['Saved real pages', real]] as const) {
  if (!pages.length) continue
  lines.push(`## ${title}`, '')
  lines.push('### Per action (ms, median / p95)', '')
  const actions = ['connect', 'server start (spawn + handshake)', 'navigate', 'snapshot', 'open → loaded page text in hand', 'find text', 'click', 'type', 'screenshot', 'new tab']
  const inPages = (list: Sample[]) => list.filter((s) => s.page === undefined || pages.includes(s.page) || (s.action === 'new tab' && title === 'Local test pages'))
  lines.push(
    ...table(
      'Action',
      actions
        .filter((a) => title === 'Local test pages' || !['connect', 'server start (spawn + handshake)', 'click', 'type', 'new tab'].includes(a))
        .map((a) => [a, toolNames.map((t) => msCell(inPages(of(t, a))).replace(/^–$/, 'n/a'))]),
    ),
  )
  for (const action of ['open → loaded page text in hand', 'navigate', 'snapshot', 'find text', 'click', 'type']) {
    const rows = pages.map((page) => [page, toolNames.map((t) => msCell(of(t, action, page)))] as [string, string[]]).filter(([, cells]) => cells.some((c) => c !== '–'))
    if (!rows.length) continue
    lines.push(`### ${action}, per page (ms, median / p95)`, '', ...table('Page', rows))
  }
  lines.push('### Extra reads before the loaded content showed (median)', '')
  lines.push(...table('Page', pages.map((page) => [page, toolNames.map((t) => { const r = of(t, 'open → loaded page text in hand', page).map((s) => s.reads ?? 0); return r.length ? String(pct(r, 50)) : '–' })])))
  lines.push('### What the agent reads: characters, ≈ tokens at chars/4 (navigate answer / snapshot answer)', '')
  const sizeOf = (list: Sample[]) => (list.length ? pct(list.map((s) => s.chars ?? 0), 50) : undefined)
  const size = (n: number | undefined) => (n === undefined ? '–' : `${n.toLocaleString('en')} (${Math.round(n / 4).toLocaleString('en')})`)
  lines.push(...table('Page', pages.map((page) => [page, toolNames.map((t) => `${size(sizeOf(of(t, 'navigate', page)))} / ${size(sizeOf(of(t, 'snapshot', page)))}`)])))
  lines.push('### Bytes over the DevTools connection, both ways (median): navigate / snapshot / find', '')
  const bytesOf = (list: Sample[]) => (list.length ? kb(pct(list.map((s) => (s.toChrome ?? 0) + (s.fromChrome ?? 0)), 50)) : '–')
  lines.push(...table('Page', pages.map((page) => [page, toolNames.map((t) => `${bytesOf(of(t, 'navigate', page))} / ${bytesOf(of(t, 'snapshot', page))} / ${bytesOf(of(t, 'find text', page))}`)])))
}
lines.push('## Other', '')
lines.push('### Screenshot size (bytes, median over all pages)', '')
lines.push(`| ${toolNames.join(' | ')} |`, `|${toolNames.map(() => '---:').join('|')}|`)
lines.push(`| ${toolNames.map((t) => { const b = of(t, 'screenshot').map((s) => s.imageBytes ?? 0); return b.length ? pct(b, 50).toLocaleString('en') : '–' }).join(' | ')} |`, '')
lines.push('### Was the action done when the tool answered? (untimed snapshot right after; passes / runs)', '')
const checkLabels = [...new Set(checks.map((c) => `${c.page} ${c.label}`))]
lines.push(...table('Check', checkLabels.map((label) => [label, toolNames.map((t) => { const c = checks.filter((x) => x.tool === t && `${x.page} ${x.label}` === label); return c.length ? `${c.filter((x) => x.ok).length}/${c.length}` : '–' })])))
if (failures.length) {
  lines.push('### Failures', '')
  const grouped = new Map<string, number>()
  for (const f of failures) {
    const key = `${f.tool} · ${f.action}${f.page ? ` ${f.page}` : ''} · ${f.error.split('\n')[0]!.slice(0, 160)}`
    grouped.set(key, (grouped.get(key) ?? 0) + 1)
  }
  for (const [what, n] of grouped) lines.push(`- ${n}× ${what}`)
  lines.push('')
}
console.log(lines.join('\n'))
if (OUT) writeFileSync(OUT, JSON.stringify({ host: hostname(), chrome: chromeVersion, rounds: ROUNDS, tools: TOOLS, pages: PAGES, samples, failures, checks }, null, 1))
