// Kothar's accessibility check: the window's main surfaces in headless Chromium, light and dark, each run through
// axe-core, plus the keyboard paths a screen reader or keyboard user depends on. Fails (exit 1) on any axe violation
// not listed in KNOWN, and on any keyboard check that fails. Runs the core in this process with the fake engine and a
// throwaway main folder; it never calls a real engine or model. axe is injected into the page here, never bundled.
//
//   npm run build -w @kothar/ui && cd bench && node a11y/check.ts
//   node a11y/check.ts --shots <folder>      also saves a screenshot of each surface
//   node a11y/check.ts --only light          one scheme
//   node a11y/check.ts --theme glass         a theme other than Default
import { mkdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { chromium, type Browser, type Page } from 'playwright'
import { next, SPACE, startKothar, type Running } from './kothar.ts'
import { plantCheck, readPage } from './contrast.ts'
import { schemeCheck } from './scheme.ts'
import { browserLock } from '../../scripts/ci-lock.mjs'

const require = createRequire(import.meta.url)
const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8')

const args = process.argv.slice(2)
const shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : undefined
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : undefined
const theme = args.includes('--theme') ? args[args.indexOf('--theme') + 1] : undefined
if (shots) mkdirSync(shots, { recursive: true })

// WCAG 2.2 A and AA, and axe's best practices but `region`: a popover or toast is portalled to the body, outside the
// landmarks, by design, and its dialog or status role already names it.
const RULES = { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] }, rules: { region: { enabled: false } } }

// Violations known and left for their own change: rule, a selector the node matches, and why. Remove a line once its
// fix lands; the check then holds it.
const KNOWN: { rule: string; selector: string; surface?: string; why: string }[] = [
  {
    rule: 'aria-required-children',
    selector: '[role="feed"]',
    why: 'Only messages are articles; a turn’s steps, thinking and extension cards sit between them in the feed. Needs the transcript’s rows regrouped (chat view).',
  },
  {
    rule: 'aria-required-children',
    selector: '[role="listbox"]',
    surface: 'Model picker',
    why: 'Thinking’s radio group sits inside the model list (chat/model-picker.tsx); needs moving out of the listbox (composer).',
  },
  // While a Radix Select's list is open it hides the rest of the page (aria-hidden) and keeps Tab inside the list, so
  // the hidden buttons can't take focus and the page's heading is out of reach for that moment only.
  { rule: 'aria-hidden-focus', selector: '[data-aria-hidden="true"], [data-aria-hidden="true"] *', surface: 'Model picker', why: 'Radix Select hides the page while open' },
  { rule: 'page-has-heading-one', selector: 'html', surface: 'Model picker', why: 'Radix Select hides the page while open' },
  ...[['aria-hidden-focus', '[data-aria-hidden="true"], [data-aria-hidden="true"] *'], ['page-has-heading-one', 'html'], ['landmark-one-main', 'html']].map(([rule, selector]) => ({
    rule: rule!,
    selector: selector!,
    surface: 'Home · where a message goes',
    why: 'Radix Select hides the page while open',
  })),
  {
    rule: 'aria-allowed-role',
    selector: 'form[role="dialog"]',
    why: 'New space is a <form> given role="dialog" by Radix asChild; minor (sidebar).',
  },
  {
    rule: 'color-contrast',
    selector: '[data-palette-index][aria-selected="true"] > .text-faint',
    surface: '⌘O search',
    why: 'When a chat last changed, on the picked row in the dark: 3.77:1 (search.tsx, PaletteRow). Fix: text-muted while the row is picked.',
  },
  {
    rule: 'color-contrast',
    selector: '[data-palette-index][aria-selected="true"] > .text-faint',
    surface: '⌘O search with matches',
    why: 'As above.',
  },
  {
    rule: 'label-content-name-mismatch',
    selector: '[data-market-item]',
    why: 'A Marketplace row is named by its item alone, which it starts with; its description and state are on the page beside it (market-item.tsx).',
  },
  {
    rule: 'label-content-name-mismatch',
    selector: '[data-account-pick]',
    why: 'Its name says both lines; axe reads them joined with no space (settings/accounts.tsx).',
  },
  {
    rule: 'label-content-name-mismatch',
    selector: '[data-nav-row="inbox"]',
    why: 'Its name says "Home, 1 waiting"; axe reads the row and its count joined, "Home1" (sidebar-nav.tsx).',
  },
]

type Violation = { surface: string; scheme: string; rule: string; impact: string; help: string; nodes: { target: string; first: string; html: string; summary: string }[] }
const violations: Violation[] = []
const failures: string[] = []
let surfaces = 0
let measured = 0

const M = 'Control' // Linux and CI; on a Mac the app reads ⌘ as Mod instead.

/** Waits until nothing finite is animating, then for two frames, so axe never reads colours mid-fade. */
async function still(page: Page) {
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => {
      const t = a.effect?.getTiming()
      return a.playState !== 'running' || t?.iterations === Infinity || !!(a as CSSAnimation & { timeline?: unknown }).timeline?.constructor?.name?.includes('Scroll')
    }),
  )
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
}

async function axe(page: Page, scheme: string, surface: string) {
  await still(page)
  if (!(await page.evaluate(() => 'axe' in window))) await page.addScriptTag({ content: AXE })
  const read = await readPage(page, RULES)
  measured += read.measured
  surfaces++
  for (const v of read.violations) {
    const nodes = []
    for (const n of v.nodes) {
      // Known only where the node itself matches the known selector.
      const matches = await page
        .locator(n.first)
        .first()
        .evaluate(
          (el, selectors: string[]) => selectors.some((s) => el.matches(s)),
          KNOWN.filter((k) => k.rule === v.rule && (!k.surface || k.surface === surface)).map((k) => k.selector),
        )
        .catch(() => false)
      if (!matches) nodes.push(n)
    }
    if (nodes.length) violations.push({ ...v, nodes, surface, scheme })
  }
  if (shots) await page.screenshot({ path: join(shots, `${surface.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-${scheme}.png`) })
  console.log(`  ${surface} (contrast: ${read.measured} texts${read.covered ? `, ${read.covered} behind it left out` : ''})`)
}

function expectThat(ok: boolean, what: string) {
  if (!ok) failures.push(what)
}

const focusInfo = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    const layer = el?.closest('[role=dialog],[role=alertdialog],[role=menu],[role=listbox]')
    return { name: el?.getAttribute('aria-label') ?? el?.textContent?.trim().slice(0, 40) ?? '', inLayer: !!layer, layer: layer?.getAttribute('aria-label') ?? '' }
  })

async function open(browser: Browser, kothar: Running, scheme: 'light' | 'dark', chat = SPACE.id) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme, reducedMotion: 'reduce' })
  const page = await context.newPage()
  page.on('pageerror', (e) => failures.push(`page error: ${String(e).slice(0, 200)}`))
  await page.addInitScript(({ chat, theme }) => {
    // Only the window itself: an artifact's sandboxed frame has no storage, and reading it there throws.
    if (window !== window.top) return
    if (chat) sessionStorage.setItem('kothar.intro.played', 'true')
    if (chat) sessionStorage.setItem('kothar.inChat', 'true')
    if (chat) localStorage.setItem('kothar.selectedChat', chat)
    if (theme) localStorage.setItem('kothar.theme', theme)
  }, { chat, theme })
  await page.goto(`${kothar.url}/#token=${kothar.token}`)
  return { page, close: () => context.close() }
}

const composer = (page: Page) => page.locator('[data-composer] textarea')
async function send(page: Page, text: string, script: string) {
  next.script = script
  await composer(page).fill(text)
  await composer(page).press('Enter')
}
const idle = (page: Page) => page.waitForFunction(() => document.querySelector('[role=feed]')?.getAttribute('aria-busy') === 'false')

/** ⌘K, once the popup before it is gone and has given focus back: focus landing later closes the list again. */
async function openActions(page: Page) {
  await page.waitForFunction(() => !document.querySelector('[role=dialog],[role=alertdialog]') && !!document.activeElement?.matches('[data-composer] textarea'))
  await still(page)
  await page.keyboard.press(`${M}+k`)
  await page.getByRole('listbox', { name: /^Actions for/ }).waitFor()
}

/** Setup, as a new user sees it: the intro, then Pick your AI. */
async function setupSurfaces(browser: Browser, scheme: 'light' | 'dark') {
  const kothar = await startKothar({ setUp: false })
  const { page, close } = await open(browser, kothar, scheme, '')
  try {
    await page.getByText('Press any key to continue').waitFor()
    await axe(page, scheme, 'Setup · intro')
    // A key before the intro has settled only finishes it; the next goes on.
    const pick = page.getByRole('dialog', { name: 'Pick your AI' })
    for (let i = 0; i < 3 && !(await pick.isVisible()); i++) {
      await page.keyboard.press('Enter')
      await pick.waitFor({ timeout: 3000 }).catch(() => {})
    }
    await pick.waitFor()
    await axe(page, scheme, 'Setup · Pick your AI')
    // A new install's Home: General unused, with questions to start with.
    await page.keyboard.press('Escape')
    await page.locator('[data-inbox-welcome] [data-starter]').first().waitFor()
    await axe(page, scheme, 'Home · first time')
  } finally {
    await close()
    await kothar.close()
  }
}

/** Everything a set-up user meets, in one window. */
async function appSurfaces(browser: Browser, scheme: 'light' | 'dark') {
  const kothar = await startKothar()
  const { page, close } = await open(browser, kothar, scheme)
  try {
    await composer(page).waitFor()
    await page.locator('[data-feed-article]').first().waitFor()
    await axe(page, scheme, 'Space with history')
    failures.push(...(await plantCheck(page, RULES)))

    await page.locator('button[data-chat-id="main"]').click()
    await composer(page).waitFor()
    await axe(page, scheme, 'Empty space')
    await page.getByRole('button', { name: SPACE.name, exact: true }).click()
    await page.locator('[data-feed-article]').first().waitFor()

    // A reply streaming, and once it's done.
    await send(page, 'Tell me about the garden', 'slow')
    await page.waitForFunction(() => document.querySelector('[role=feed]')?.getAttribute('aria-busy') === 'true')
    await page.getByText('Streaming slowly').first().waitFor()
    await axe(page, scheme, 'Reply streaming')
    await idle(page)
    await axe(page, scheme, 'Reply streamed')
    if (scheme === 'light') {
      const said = await page.locator('[data-ask-announcement]').textContent()
      expectThat(said === 'Reply finished', `the live region says a finished reply (said "${said}")`)
    }

    // The + menu with its modes, then a plan to approve.
    await page.getByRole('button', { name: 'Attach files or pick a mode' }).click()
    await page.getByRole('menu').waitFor()
    await axe(page, scheme, 'Plus menu')
    await page.getByRole('menuitemcheckbox', { name: /Plan first/ }).click()
    if (await page.getByRole('menu').isVisible()) await page.keyboard.press('Escape')
    await page.locator('[data-mode-chip]').waitFor()
    await axe(page, scheme, 'Mode picked')
    await send(page, 'Plan a watering schedule', 'plan')
    await page.getByRole('button', { name: 'Approve' }).waitFor()
    await axe(page, scheme, 'Plan card')
    await page.getByRole('button', { name: 'Cancel', exact: true }).last().click()
    const confirm = page.getByRole('alertdialog')
    if (await confirm.isVisible().catch(() => false)) {
      await axe(page, scheme, 'Confirm dialog')
      await page.keyboard.press('Escape')
      await confirm.waitFor({ state: 'hidden' })
    }
    await page.getByRole('button', { name: 'Approve' }).click()
    await idle(page)

    // A subagent that reports back.
    await send(page, 'Check the soil with a subagent', 'subagent')
    await page.getByRole('button', { name: 'More for this report' }).first().waitFor()
    await idle(page)
    await axe(page, scheme, 'Subagent report')

    // The composer's pickers.
    await page.getByRole('combobox', { name: 'Model' }).click()
    await page.getByRole('listbox').first().waitFor()
    await axe(page, scheme, 'Model picker')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: /^Permissions/ }).click()
    await page.getByRole('menu').waitFor()
    await axe(page, scheme, 'Permissions menu')
    await page.keyboard.press('Escape')
    await page.getByRole('menu').waitFor({ state: 'hidden' })

    // A tooltip.
    await page.getByRole('button', { name: 'Attach files or pick a mode' }).hover()
    await page.getByRole('tooltip').waitFor()
    await axe(page, scheme, 'Tooltip')
    await page.mouse.move(2, 600)
    await page.getByRole('tooltip').waitFor({ state: 'hidden' })

    // ⌘O, ⌘P, ⌘K, from the message box, so that's where each gives focus back.
    await composer(page).focus()
    await page.keyboard.press(`${M}+o`)
    await page.getByRole('combobox', { name: 'Search' }).waitFor()
    await axe(page, scheme, '⌘O search')
    await page.keyboard.type('fern')
    await page.getByRole('option').first().waitFor()
    await axe(page, scheme, '⌘O search with matches')
    await page.keyboard.press('Escape')
    await page.keyboard.press(`${M}+p`)
    await page.getByRole('combobox', { name: 'Commands' }).waitFor()
    await axe(page, scheme, '⌘P commands')
    await page.keyboard.press('Escape')
    await openActions(page)
    await axe(page, scheme, '⌘K actions')
    await page.keyboard.type('Delete')
    await page.keyboard.press('Enter')
    await page.getByRole('alertdialog').waitFor()
    await axe(page, scheme, 'Delete confirm')
    await page.keyboard.press('Escape')
    await page.getByRole('alertdialog').waitFor({ state: 'hidden' })

    // Settings, every page.
    await page.keyboard.press(`${M}+,`)
    const tabs = page.getByRole('dialog', { name: 'Settings' }).getByRole('tab')
    await tabs.first().waitFor()
    // The pages under More, shut at first.
    await page.locator('[data-settings-nav] button[aria-expanded="false"]').click()
    const names = await tabs.allInnerTexts()
    for (const name of names) {
      await page.getByRole('dialog', { name: 'Settings' }).getByRole('tab', { name: name.trim(), exact: true }).click()
      await page.getByRole('tabpanel', { name: name.trim() }).waitFor()
      await axe(page, scheme, `Settings · ${name.trim()}`)
    }
    await page.keyboard.press('Escape')
    await page.getByRole('dialog', { name: 'Settings' }).waitFor({ state: 'hidden' })

    // The Marketplace, each category, and the install confirmation.
    await page.keyboard.press('Alt+Shift+X')
    const market = page.getByRole('dialog', { name: 'Marketplace' })
    await market.getByRole('listbox', { name: 'Marketplace' }).waitFor()
    for (const category of ['Extensions', 'MCP servers', 'Themes', 'Skills']) {
      await market.getByRole('button', { name: category, exact: true }).click()
      await still(page)
      await axe(page, scheme, `Marketplace · ${category}`)
    }
    await market.getByRole('button', { name: 'Extensions', exact: true }).click()
    // The catalog comes from GitHub as the Marketplace opens; pick the first extension that isn't installed. Only an
    // enabled Install counts: one whose latest release couldn't be read (GitHub's hourly limit on a shared runner, say)
    // shows Install disabled, and clicking that would wait out the timeout.
    const install = market.getByRole('button', { name: 'Install', exact: true, disabled: false })
    await market.getByRole('option').first().waitFor()
    const items = await market.getByRole('option').count()
    for (let i = 0; i < items && !(await install.isVisible()); i++) await market.getByRole('option').nth(i).click()
    if (await install.isVisible()) {
      await install.first().click()
      await page.getByRole('alertdialog').waitFor()
      await axe(page, scheme, 'Install confirm')
      await page.keyboard.press('Escape')
      await page.getByRole('alertdialog').waitFor({ state: 'hidden' })
    } else console.log('  (skipped Install confirm: the catalog listed nothing installable)')
    await page.keyboard.press('Escape')
    await market.waitFor({ state: 'hidden' })

    // Memory's popup and Home.
    await page.keyboard.press(`${M}+p`)
    await page.keyboard.type('Open Memory')
    await page.getByRole('option', { name: /Open Memory/ }).first().waitFor()
    await page.keyboard.press('Enter')
    await page.getByRole('dialog', { name: /Memory/ }).waitFor()
    await axe(page, scheme, 'Memory popup')
    await page.keyboard.press('Escape')
    await page.getByRole('dialog', { name: /Memory/ }).waitFor({ state: 'hidden' })
    await page.keyboard.press(`${M}+Shift+e`)
    await page.getByRole('main', { name: 'Home' }).locator('[data-inbox]').waitFor()
    await axe(page, scheme, 'Home')
    // Its message box's list of spaces.
    await page.locator('[data-inbox-compose]').getByRole('combobox').click()
    await page.getByRole('option', { name: 'New space…' }).waitFor()
    await axe(page, scheme, 'Home · where a message goes')
    await page.keyboard.press('Escape')
    await page.getByRole('option', { name: 'New space…' }).waitFor({ state: 'detached' })
    await page.waitForFunction(() => document.activeElement?.matches('[data-inbox-compose] [role=combobox]'))
    await page.keyboard.press(`${M}+Shift+e`) // back to the chat

    // New space, and a toast with Undo.
    await page.getByRole('main', { name: 'Home' }).waitFor({ state: 'detached' })
    await composer(page).focus()
    await page.keyboard.press('Alt+Shift+N') // New space in a browser tab (⌘N is the browser's)
    await page.getByRole('dialog').waitFor()
    await axe(page, scheme, 'New space')
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    await openActions(page)
    await page.keyboard.type('Archive')
    await page.keyboard.press('Enter')
    await page.getByRole('button', { name: 'Undo' }).waitFor()
    await axe(page, scheme, 'Toast')
    await page.getByRole('button', { name: 'Undo' }).click()

  } finally {
    await close()
  }
  // The keyboard paths in a window of their own, opened fresh on the space.
  if (scheme === 'light') {
    const fresh = await open(browser, kothar, scheme)
    try {
      await keyboard(fresh.page)
    } finally {
      await fresh.close()
    }
  }
  await kothar.close()
}

/**
 * '' when the focused element shows its focus: an outline, a field's accent border, or, for a list that keeps its pick
 * in aria-activedescendant, an outline on that pick. Otherwise what it is.
 */
const unseenFocus = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    if (!el || el === document.body) return ''
    const ringed = (e: Element) => {
      const cs = getComputedStyle(e)
      return cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 1
    }
    const active = el.getAttribute('aria-activedescendant')
    const pick = active && !el.matches('textarea, input') ? document.getElementById(active) : null
    // A field's focus is its border turning accent (or the composer's box doing so round it).
    const probe = document.body.appendChild(document.createElement('i'))
    probe.style.color = 'var(--accent)'
    const accent = getComputedStyle(probe).color
    probe.remove()
    const cs = getComputedStyle(el)
    const field = el.matches('textarea, input') && (cs.borderColor === accent || cs.boxShadow !== 'none' || !!el.closest('[data-composer]'))
    return ringed(el) || field || (pick && ringed(pick)) ? '' : `${el.tagName.toLowerCase()} "${el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 30)}"`
  })

/** Keyboard paths: every popup takes focus, keeps Tab inside, closes on Esc and gives focus back; focus shows. */
async function keyboard(page: Page) {
  await composer(page).waitFor()
  await page.locator('[data-feed-article]').first().waitFor()
  const openers: [string, () => Promise<void>][] = [
    ['⌘O search', () => page.keyboard.press(`${M}+o`)],
    ['⌘P commands', () => page.keyboard.press(`${M}+p`)],
    ['⌘K actions', () => page.keyboard.press(`${M}+k`)],
    ['Settings', () => page.keyboard.press(`${M}+,`)],
    ['Marketplace', () => page.keyboard.press('Alt+Shift+X')],
  ]
  for (const [name, openIt] of openers) {
    await composer(page).focus()
    await openIt()
    await page.waitForFunction(() => !!document.activeElement?.closest('[role=dialog],[role=alertdialog]'))
    let outside = 0
    const hidden = new Set<string>()
    for (let i = 0; i < 20; i++) {
      await page.keyboard.press('Tab')
      if (!(await focusInfo(page)).inLayer) outside++
      const seen = await unseenFocus(page)
      if (seen) hidden.add(seen)
    }
    expectThat(outside === 0, `${name}: Tab stays inside the popup (left it ${outside} of 20 times)`)
    expectThat(hidden.size === 0, `${name}: focus shows on every Tab stop (none on ${[...hidden].join(', ')})`)
    await page.keyboard.press('Escape')
    // A tooltip shown by keyboard focus must not eat the Esc.
    const closed = await page
      .waitForFunction(() => !document.querySelector('[role=dialog],[role=alertdialog]'), undefined, { timeout: 3000 })
      .then(() => true)
      .catch(() => false)
    expectThat(closed, `${name}: Esc closes it, from wherever Tab left focus`)
    if (!closed) {
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => !document.querySelector('[role=dialog],[role=alertdialog]'))
    }
    // Focus goes back as the popup unmounts, a frame or so after it leaves the page; wait for it, up to 2 s.
    await page
      .waitForFunction(() => document.activeElement?.matches('[data-composer] textarea'), undefined, { timeout: 2000 })
      .catch(() => {})
    const back = await page.evaluate(() => {
      const el = document.activeElement
      return el?.matches('[data-composer] textarea') ? '' : `${el?.tagName.toLowerCase()} "${el?.getAttribute('aria-label') ?? el?.textContent?.trim().slice(0, 30)}"`
    })
    expectThat(!back, `${name}: focus goes back to the message box (went to ${back})`)
  }
  // Every Tab stop in the window shows focus: an outline, or a field's accent border.
  await composer(page).focus()
  const unseen = new Set<string>()
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press('Tab')
    const seen = await unseenFocus(page)
    if (seen) unseen.add(seen)
  }
  expectThat(unseen.size === 0, `focus shows on every Tab stop (none on ${[...unseen].join(', ')})`)
  console.log('  keyboard paths')
}

// Shared browser lock on kothar-ci: waits while a timed perf run has the machine (scripts/ci-lock.mjs).
await browserLock()
const browser = await chromium.launch()
try {
  for (const scheme of ['light', 'dark'] as const) {
    if (only && only !== scheme) continue
    console.log(`${scheme}:`)
    await setupSurfaces(browser, scheme)
    await appSurfaces(browser, scheme)
  }
  // Kothar's light or dark pick holds when the computer's setting disagrees (a11y/scheme.ts).
  if (!only) {
    const kothar = await startKothar()
    try {
      failures.push(...(await schemeCheck(browser, kothar, shots)))
      console.log('  scheme follows Kothar, not the computer')
    } finally {
      await kothar.close()
    }
  }
} catch (e) {
  failures.push(`the check itself stopped: ${String((e as Error).stack ?? e).slice(0, 600)}`)
} finally {
  await browser.close()
}

for (const v of violations) {
  console.log(`\n✗ ${v.surface} (${v.scheme}): [${v.impact}] ${v.rule}: ${v.help}`)
  for (const n of v.nodes.slice(0, 5)) console.log(`    ${n.target}\n      ${n.html}\n      ${n.summary}`)
}
for (const f of failures) console.log(`\n✗ ${f}`)
console.log(`\n${surfaces} surfaces checked, ${measured} texts measured; ${violations.length} axe violations; ${failures.length} keyboard or run failures.`)
process.exit(violations.length || failures.length ? 1 : 0)
