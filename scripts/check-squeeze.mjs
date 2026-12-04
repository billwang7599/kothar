// Squeeze check: UI text must never collapse into a narrow column or break mid-word.
//
// Runs the core with the fake engine and a garage full of very long names (spaces, subagents, reports, context items),
// opens the main views in headless Chromium at several widths, and fails when a visible text element is narrower than
// about six characters while spanning more than two lines, or when a word is split across two lines.
//
// Playwright isn't a dependency of the repo, so this runs where it's installed (kothar-ci):
//   (cd packages/ui && npx vite build --outDir /tmp/squeeze-ui)
//   NODE_PATH=~/pw/node_modules node scripts/check-squeeze.mjs /tmp/squeeze-ui [shots dir] [port]
// With a shots dir it saves one screenshot per view and width there.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [distArg, shotsArg, portArg = '4991'] = process.argv.slice(2)
if (!distArg) {
  console.error('usage: node scripts/check-squeeze.mjs <ui dist> [shots dir] [port]')
  process.exit(2)
}
const root = resolve(import.meta.dirname, '..')
const dist = resolve(distArg)
const shots = shotsArg ? resolve(shotsArg) : undefined
const port = Number(portArg)
if (shots) mkdirSync(shots, { recursive: true })
const { chromium } = createRequire(`${process.env.NODE_PATH ?? join(root, 'node_modules')}/`)('playwright')

// Long names, as people really write them: words, not one endless token.
const LONG = 'Design philosophy research for Kothar, a macOS desktop app for driving coding agents headlessly'
const PARA =
  `Research mx8kgl70: ${LONG}. It covers Apple's Human Interface Guidelines, Raycast and Spotlight, Linear, Things 3 ` +
  'and the Hermès website, with rules for disclosure, spacing, type and motion that a reviewer can check. ' +
  'Every finding names its source and how sure it is, and anything the sources do not back is written up as taste, ' +
  'so that a report like this one has a first paragraph far longer than any row it could be previewed in.'

const garage = `/tmp/squeeze-${port}`
rmSync(garage, { recursive: true, force: true })
const at = (i) => new Date(Date.UTC(2026, 10, 1) + i * 60_000).toISOString()
const space = 'a0000001'
const subagent = 'c0000002'
function chat(id, meta, log) {
  const dir = join(garage, 'chats', id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'chat.json'), JSON.stringify({ id, folders: [], files: [], engine: 'fake', archived: false, createdAt: at(0), ...meta }))
  writeFileSync(join(dir, 'log.jsonl'), log.map((l) => JSON.stringify(l)).join('\n') + (log.length ? '\n' : ''))
  return dir
}
const spaceDir = chat(space, { name: `${LONG} (space)` }, [
  { at: at(1), type: 'user.message', text: `Please look into this: ${LONG}.` },
  { at: at(2), type: 'turn.started' },
  { at: at(3), type: 'text.completed', text: `Started the research and a subagent. ${PARA}` },
  { at: at(4), type: 'turn.completed' },
  // A deep research report, as in Bill's screenshot: a long name and a long first line.
  { at: at(5), type: 'worker.report', chatId: 'd0000003', name: `Research: ${LONG}`, text: `${PARA}\n\n## Findings\n\n${PARA}`, from: 'deep-research' },
  // A subagent's report that ended early, with a long error beside its name.
  {
    at: at(6),
    type: 'worker.report',
    chatId: subagent,
    name: `SQUEEZE: ${LONG}`,
    text: PARA,
    error: 'Claude Code exited with code 143 while running a very long command in the background',
  },
  { at: at(7), type: 'turn.started' },
  { at: at(8), type: 'text.completed', text: 'Both reports are in.' },
  { at: at(9), type: 'turn.completed' },
])
writeFileSync(join(spaceDir, 'AGENTS.md'), `# ${LONG}\n\n${PARA}\n`)
chat(subagent, { name: `SQUEEZE: ${LONG}`, parentId: space }, [{ at: at(2), type: 'user.message', text: LONG }])
for (let i = 0; i < 3; i++) chat(`b000000${i + 4}`, { name: `${['Onboarding', 'Release', 'Website'][i]}: ${LONG}` }, [])

const env = { ...process.env, KOTHAR_TOKEN: 'sq', KOTHAR_PORT: String(port), KOTHAR_ENGINE: 'fake', KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work') }
const { createFakeAdapter } = await import(pathToFileURL(join(root, 'packages/core/src/adapters/fake.ts')).href)
const { startCore } = await import(pathToFileURL(join(root, 'packages/core/src/main.ts')).href)
const kothar = await startCore({ env, uiDir: dist, adapters: [createFakeAdapter([{ type: 'text.completed', text: 'ok' }], 1)], startProfile: 'allow-all' })

// Runs in the page: every visible element with text of its own that is squeezed or splits a word.
function findSqueezed() {
  const problems = []
  const lineTops = (rects) => new Set([...rects].filter((r) => r.width > 0 && r.height > 0).map((r) => Math.round(r.top))).size
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  const seen = new Set()
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent ?? ''
    if (!text.trim()) continue
    const el = node.parentElement
    if (!el || el.closest('pre, code, textarea, input, svg, [aria-hidden="true"], [data-squeeze-ok]')) continue
    const style = getComputedStyle(el)
    if (style.visibility === 'hidden' || style.fontFamily.includes('mono')) continue
    const box = el.getBoundingClientRect()
    if (box.width === 0 || box.height === 0 || box.bottom < 0 || box.top > innerHeight) continue
    const range = document.createRange()
    range.selectNodeContents(node)
    const lines = lineTops(range.getClientRects())
    const ch = parseFloat(style.fontSize) * 0.55
    const label = text.trim().slice(0, 60)
    if (box.width < 6 * ch && lines > 2 && !seen.has(el)) {
      seen.add(el)
      problems.push(`squeezed: ${Math.round(box.width)}px wide, ${lines} lines: "${label}"`)
      continue
    }
    // Squeezed by a sibling: wrapped onto 3+ lines while a one-line, cut-off sibling in the same flex row takes more
    // room than it does. The secondary text should give way first.
    // The text's flex item may be an ancestor a few levels up (a name inside a heading span).
    const flexRow = (n) => !!n && getComputedStyle(n).display.includes('flex') && getComputedStyle(n).flexDirection.startsWith('row')
    let item = el
    for (let up = 0; up < 3 && item.parentElement && !flexRow(item.parentElement); up++) item = item.parentElement
    const row = item.parentElement
    if (lines > 2 && row && !seen.has(el) && flexRow(row)) {
      const width = item.getBoundingClientRect().width
      const bully = [...row.children].find((sib) => {
        if (sib === item) return false
        const sibStyle = getComputedStyle(sib)
        return sibStyle.whiteSpace === 'nowrap' && sibStyle.textOverflow === 'ellipsis' && sib.getBoundingClientRect().width > width
      })
      if (bully) {
        seen.add(el)
        problems.push(`squeezed beside "${(bully.textContent ?? '').trim().slice(0, 30)}": ${Math.round(width)}px wide, ${lines} lines: "${label}"`)
        continue
      }
    }
    // A word split across lines: its own rects sit on more than one line. Paths, URLs and ids are one token by design.
    for (const m of text.matchAll(/[\p{L}][\p{L}'’-]{3,}/gu)) {
      const word = m[0]
      range.setStart(node, m.index)
      range.setEnd(node, m.index + word.length)
      if (lineTops(range.getClientRects()) > 1) {
        problems.push(`split word "${word}" in "${label}"`)
        break
      }
    }
  }
  return problems
}

// Reports start unfolded; folded, each shows its one-line preview beside its name, where the squeeze happened.
async function foldReports(page) {
  for (const button of await page.getByRole('button', { name: 'Fold report' }).all()) await button.click()
}
async function rightSidebar(page) {
  const toggle = page.getByRole('button', { name: 'Right sidebar' }).first()
  if ((await page.locator('aside [role="tab"]').count()) === 0) await toggle.click({ timeout: 3000 })
}
async function panelTab(page, name) {
  await rightSidebar(page)
  await page.locator('aside').getByRole('tab', { name }).first().click({ timeout: 3000 })
}

const browser = await chromium.launch()
const failures = []
const WIDTHS = [1280, 900, 650]
// Each view: how to get there from a freshly loaded space. Missing controls are skipped (a view an extension hides).
const VIEWS = [
  { name: 'transcript', open: async (page) => foldReports(page) },
  { name: 'transcript-sidebar', open: async (page) => (await foldReports(page), await rightSidebar(page)) },
  { name: 'context', open: async (page) => panelTab(page, /^Context/) },
  { name: 'changes', open: async (page) => panelTab(page, /^Changes/) },
  { name: 'memory', open: async (page) => panelTab(page, /^Memory/) },
  { name: 'settings', open: async (page) => page.getByRole('button', { name: 'Settings' }).last().click({ timeout: 3000 }) },
  { name: 'research-popup', open: async (page) => page.getByRole('button', { name: /^Research/ }).first().click({ timeout: 3000 }) },
]
try {
  for (const width of WIDTHS) {
    for (const view of VIEWS) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: 'dark' })
      await page.addInitScript(() => localStorage.setItem('kothar.getStarted.dismissed', 'true'))
      await page.goto(`http://127.0.0.1:${port}/#token=sq`)
      await page.getByRole('textbox').first().waitFor({ timeout: 20000 })
      const row = page.getByText(`${LONG} (space)`).first()
      await row.click({ timeout: 5000 }).catch(() => {})
      await page.waitForTimeout(800)
      let opened = true
      await view.open(page).catch(() => (opened = false))
      if (!opened) {
        console.log(`skip ${view.name} @${width}: not found`)
        await page.close()
        continue
      }
      await page.waitForTimeout(700)
      if (shots) await page.screenshot({ path: join(shots, `${view.name}-${width}.png`) })
      const problems = await page.evaluate(findSqueezed)
      for (const p of problems) failures.push(`${view.name} @${width}px: ${p}`)
      console.log(`${problems.length ? 'FAIL' : 'ok  '} ${view.name} @${width}px${problems.length ? `: ${problems.length} problem(s)` : ''}`)
      await page.close()
    }
  }
} finally {
  await browser.close()
  await kothar.close?.()
}
if (failures.length) {
  console.error(`\n${failures.length} squeezed or split text element(s):\n` + failures.map((f) => `  ${f}`).join('\n'))
  process.exit(1)
}
console.log('\nNo squeezed text and no split words.')
process.exit(0)
