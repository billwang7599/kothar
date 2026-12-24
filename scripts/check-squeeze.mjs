// Squeeze check: UI text must never collapse into a narrow column or break mid-word.
//
// Runs the core with the fake engine and a garage full of very long names (spaces, subagents, reports, context items),
// opens the main views in headless Chromium at several widths, and fails when a visible text element is narrower than
// about six characters while spanning more than two lines, when a word is split across two lines, when text is cut to a
// few characters while a pill or label beside it keeps its full width, or when two pieces of text or icons overlap.
//
// Playwright isn't a dependency of the repo, so this runs where it's installed (kothar-ci):
//   (cd packages/ui && npx vite build --outDir /tmp/squeeze-ui)
//   NODE_PATH=~/pw/node_modules node scripts/check-squeeze.mjs /tmp/squeeze-ui [shots dir] [port]
// With a shots dir it saves one screenshot per view and width there.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { browserLock } from './ci-lock.mjs'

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

const CMD = 'kubectl --context=staging-us-east-1-payments-platform-cluster apply -f deploy/payments/overlays/staging/kustomization.yaml'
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
  // A step with a long command that Kothar allowed by itself: its pill mustn't squeeze the command to a few letters.
  { at: at(7), type: 'tool.started', toolId: 't1', name: 'Bash', kind: 'shell', summary: CMD, input: { command: CMD } },
  { at: at(7), type: 'permission.requested', requestId: 'p1', toolId: 't1', name: 'Bash', kind: 'shell', summary: CMD, command: CMD, input: { command: CMD } },
  { at: at(7), type: 'permission.resolved', requestId: 'p1', allow: true, auto: true },
  { at: at(7), type: 'tool.completed', toolId: 't1', output: 'applied' },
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
      // Part of a path or URL: that whole token may break where it must (DESIGN.md, overflow-wrap: break-word).
      const before = text.slice(0, m.index).match(/\S*$/)[0]
      const after = text.slice(m.index).match(/^\S*/)[0]
      if ((before + after).includes('/')) continue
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

// Runs in the page: text cut to a few characters beside a sibling that keeps its full width, and text or icons drawn on
// top of each other. Things under a popup or dialog are left out: the topmost element at their centre is unrelated.
function findOverlaps() {
  const problems = []
  const shown = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
  const name = (n) => `"${(n.textContent ?? '').trim().slice(0, 30) || (n.getAttribute?.('aria-label') ?? n.nodeName.toLowerCase())}"`
  // The part of a box really on screen: cut by every ancestor that clips or scrolls.
  const visible = (el, r) => {
    let [l, t, rt, b] = [r.left, r.top, r.right, r.bottom]
    for (let p = el; p && p !== document.documentElement; p = p.parentElement) {
      const s = getComputedStyle(p)
      if (s.overflowX === 'visible' && s.overflowY === 'visible') continue
      const c = p.getBoundingClientRect()
      if (s.overflowX !== 'visible') [l, rt] = [Math.max(l, c.left), Math.min(rt, c.right)]
      if (s.overflowY !== 'visible') [t, b] = [Math.max(t, c.top), Math.min(b, c.bottom)]
    }
    return { left: l, top: t, right: rt, bottom: b, width: rt - l, height: b - t }
  }
  const atoms = []
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement
    if (!node.textContent?.trim() || !el || el.closest('[aria-hidden="true"], [data-squeeze-ok]') || !shown(el)) continue
    const range = document.createRange()
    range.selectNodeContents(node)
    atoms.push({ node, el, v: visible(el, range.getBoundingClientRect()) })
  }
  for (const svg of document.querySelectorAll('svg')) {
    if (svg.closest('[data-squeeze-ok]') || !shown(svg)) continue
    atoms.push({ node: svg, el: svg, v: visible(svg.parentElement, svg.getBoundingClientRect()) })
  }
  const top = atoms.filter(({ el, v }) => {
    if (v.width < 2 || v.height < 2 || v.bottom < 0 || v.top > innerHeight || v.right < 0 || v.left > innerWidth) return false
    const hit = document.elementFromPoint(v.left + v.width / 2, v.top + v.height / 2)
    if (!hit) return false
    if (hit === el || el.contains(hit) || hit.contains(el)) return true
    const h = hit.getBoundingClientRect()
    return h.width * h.height < 6 * v.width * v.height
  })
  for (let i = 0; i < top.length; i++)
    for (let j = i + 1; j < top.length; j++) {
      const [a, b] = [top[i], top[j]]
      if (a.el === b.el || a.node.contains(b.node) || b.node.contains(a.node)) continue
      const w = Math.min(a.v.right, b.v.right) - Math.max(a.v.left, b.v.left)
      const h = Math.min(a.v.bottom, b.v.bottom) - Math.max(a.v.top, b.v.top)
      if (w > 2 && h > 2) problems.push(`overlap: ${name(a.node)} and ${name(b.node)}`)
    }
  // Cut under about 20 characters beside a wider sibling that won't shrink: the cut text is the main thing, the sibling
  // a pill or label that should give way first.
  for (const el of document.querySelectorAll('*')) {
    const style = getComputedStyle(el)
    if (style.textOverflow !== 'ellipsis' || el.scrollWidth <= el.clientWidth + 1 || !shown(el) || el.closest('[data-squeeze-ok]')) continue
    const box = el.getBoundingClientRect()
    if (box.bottom < 0 || box.top > innerHeight || box.width >= parseFloat(style.fontSize) * 0.55 * 20) continue
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
    const row = el.parentElement
    if (!hit || !row || !row.contains(hit) || !getComputedStyle(row).display.includes('flex')) continue
    const keeper = [...row.children].find(
      (sib) => sib !== el && getComputedStyle(sib).flexShrink === '0' && (sib.textContent ?? '').trim().length > 6 && sib.getBoundingClientRect().width > box.width,
    )
    if (keeper) problems.push(`cut to ${Math.round(box.width)}px beside ${name(keeper)}: ${name(el)}`)
  }
  return [...new Set(problems)]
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

// Shared browser lock on kothar-ci: waits while a timed perf run has the machine (scripts/ci-lock.mjs).
await browserLock()
const browser = await chromium.launch()
const failures = []
const WIDTHS = [1280, 900, 650, 375]
// Each view: how to get there from a freshly loaded space. Missing controls are skipped (a view an extension hides).
const VIEWS = [
  { name: 'transcript', open: async (page) => foldReports(page) },
  { name: 'transcript-sidebar', open: async (page) => (await foldReports(page), await rightSidebar(page)) },
  { name: 'memory', open: async (page) => panelTab(page, /^Memory/) },
  { name: 'settings', open: async (page) => openSettings(page) },
  { name: 'settings-browser', open: async (page) => settingsPage(page, 'Browser') },
  { name: 'marketplace', open: async (page) => (await page.keyboard.press('Alt+Shift+X'), await page.getByRole('dialog').first().waitFor({ timeout: 3000 })) },
  { name: 'new-space', open: async (page) => newSpace(page) },
]
async function openSettings(page) {
  await leftSidebar(page)
  await page.getByRole('button', { name: 'Settings' }).last().click({ timeout: 3000 })
}
// A page by its name: from the side list, or from the select that takes its place in a narrow window.
async function settingsPage(page, name) {
  await openSettings(page)
  const dialog = page.getByRole('dialog')
  const tab = dialog.getByRole('tab', { name, exact: true })
  if (await tab.isVisible()) return tab.click({ timeout: 3000 })
  await dialog.getByRole('combobox').first().click({ timeout: 3000 })
  await page.getByRole('option', { name, exact: true }).click({ timeout: 3000 })
}
async function leftSidebar(page) {
  if ((await page.getByRole('button', { name: 'New space', exact: true }).count()) === 0)
    await page.getByRole('button', { name: 'Left sidebar' }).first().click({ timeout: 3000 })
}
async function newSpace(page) {
  await leftSidebar(page)
  await page.getByRole('button', { name: 'New space', exact: true }).click({ timeout: 3000 })
  await page.keyboard.type(LONG)
}
try {
  for (const width of WIDTHS) {
    for (const view of VIEWS) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: 'dark' })
      await page.addInitScript(() => {
        localStorage.setItem('kothar.getStarted.dismissed', 'true')
        // The intro plays once per launch; this page counts as already past it.
        sessionStorage.setItem('kothar.intro.played', 'true')
      })
      await page.goto(`http://127.0.0.1:${port}/#token=sq`)
      await page.getByRole('textbox').first().waitFor({ timeout: 20000 })
      // A narrow window hides the sidebar until it's opened; picking a space closes it again.
      await leftSidebar(page).catch(() => {})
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
      const problems = [...(await page.evaluate(findSqueezed)), ...(await page.evaluate(findOverlaps))]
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
  console.error(`\n${failures.length} squeezed, split, cut or overlapping element(s):\n` + failures.map((f) => `  ${f}`).join('\n'))
  process.exit(1)
}
console.log('\nNo squeezed, split, cut or overlapping text.')
process.exit(0)
