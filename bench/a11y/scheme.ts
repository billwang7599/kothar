// Kothar's light or dark pick holds when the computer's own setting disagrees. Settings → Appearance can pick Light
// or Dark; the window must then paint that scheme, whatever prefers-color-scheme says. A colour written as
// light-dark() in the window's CSS once broke this: the build rewrites light-dark() into a pair of variables switched
// by @media (prefers-color-scheme), which follows the computer, not Kothar's pick (DESIGN.md → Light and dark).
//
// For each pick, the window opens twice: once with the computer agreeing and once disagreeing. Every scheme-dependent
// colour (syntax highlighting in a code block and on a diff line, lifted surfaces, the warning tint, the pane shade,
// switches) must compute the same both times. A custom page's frame gets the scheme through its tokens (page-style.ts,
// page-style.test.tsx). Run by a11y/check.ts; on its own:
//
//   npm run build -w @kothar/ui && cd bench && node a11y/scheme.ts [--shots <folder>]
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium, type Browser, type Page } from 'playwright'
import { next, startKothar, type Running } from './kothar.ts'

type Scheme = 'light' | 'dark'

// Tokens read through a probe's colour, and classes read off real elements built with the window's own class names.
const TOKENS = ['--elevated', '--pane-shade', '--switch-well', '--switch-knob-shade', '--switch-knob-edge', '--syntax-keyword', '--syntax-definition', '--syntax-type', '--syntax-string', '--syntax-number', '--syntax-comment', '--syntax-punctuation']
const WORDS = ['tok-keyword', 'tok-variableName tok-definition', 'tok-typeName', 'tok-string', 'tok-number', 'tok-comment', 'tok-punctuation']

/** A small card of code, a changed diff line and the tinted surfaces, pinned over the window where a screenshot sees it. */
const PROBE = `
  <div class="bg-elevated" style="padding:10px;border-radius:4px">
    <pre class="markdown" style="margin:0"><code>${WORDS.map((w, i) => `<span data-w="${i}" class="${w}">${w.split(' ').at(-1)!.slice(4)}</span>`).join(' ')}</code></pre>
    <div class="diff-tinted" style="font-family:var(--mono);margin-top:6px">${WORDS.map((w, i) => `<span data-d="${i}" class="${w}">${w.split(' ').at(-1)!.slice(4)}</span>`).join(' ')}</div>
    <div class="bg-warning-bg text-amber" style="margin-top:6px;padding:2px 6px">Needs you</div>
  </div>`

async function colours(page: Page) {
  return page.evaluate(
    ({ probe, tokens }) => {
      const card = document.body.appendChild(document.createElement('div'))
      card.id = 'scheme-probe'
      card.style.cssText = 'position:fixed;right:16px;bottom:96px;z-index:2147483647;width:520px'
      card.innerHTML = probe
      const out: Record<string, string> = {}
      const swatch = card.appendChild(document.createElement('i'))
      for (const token of tokens) {
        swatch.style.color = `var(${token})`
        out[token] = getComputedStyle(swatch).color
      }
      swatch.remove()
      for (const el of card.querySelectorAll<HTMLElement>('[data-w]')) out[`code ${el.className}`] = getComputedStyle(el).color
      for (const el of card.querySelectorAll<HTMLElement>('[data-d]')) out[`diff ${el.className}`] = getComputedStyle(el).color
      out['.bg-warning-bg'] = getComputedStyle(card.querySelector('.bg-warning-bg')!).backgroundColor
      out['.bg-elevated'] = getComputedStyle(card.querySelector('.bg-elevated')!).backgroundColor
      // Code in a real reply, when the chat shows one.
      const real = document.querySelector<HTMLElement>('[role=feed] pre code .tok-keyword')
      if (real) out['reply code keyword'] = getComputedStyle(real).color
      return out
    },
    { probe: PROBE, tokens: TOKENS },
  )
}

async function open(browser: Browser, kothar: Running, os: Scheme, pick: Scheme) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: os, reducedMotion: 'reduce' })
  const page = await context.newPage()
  await page.addInitScript((pick: string) => {
    if (window !== window.top) return
    sessionStorage.setItem('kothar.intro.played', 'true')
    sessionStorage.setItem('kothar.inChat', 'true')
    localStorage.setItem('kothar.selectedChat', 'a11yspace')
    localStorage.setItem('kothar.scheme', pick)
  }, pick)
  await page.goto(`${kothar.url}/#token=${kothar.token}`)
  await page.locator('[data-composer] textarea').waitFor()
  await page.locator('[data-feed-article]').first().waitFor()
  return { page, close: () => context.close() }
}

/** Failures, one line each; [] when every colour follows Kothar's pick. */
export async function schemeCheck(browser: Browser, kothar: Running, shots?: string): Promise<string[]> {
  const failures: string[] = []
  // A reply with a code block, so the screenshots show real syntax highlighting too.
  {
    const { page, close } = await open(browser, kothar, 'light', 'light')
    next.script = 'reply'
    await page.locator('[data-composer] textarea').fill('Show me the answer in code.')
    await page.locator('[data-composer] textarea').press('Enter')
    await page.waitForFunction(() => document.querySelector('[role=feed]')?.getAttribute('aria-busy') === 'false' && !!document.querySelector('[role=feed] pre code'))
    await close()
  }
  const seen: Record<string, Record<string, string>> = {}
  for (const pick of ['light', 'dark'] as const) {
    for (const os of [pick, pick === 'light' ? 'dark' : 'light'] as const) {
      const { page, close } = await open(browser, kothar, os, pick)
      try {
        await page.locator('[role=feed] pre code').last().scrollIntoViewIfNeeded()
        seen[`${pick}/${os}`] = await colours(page)
        if (shots) await page.screenshot({ path: join(shots, `scheme-kothar-${pick}-os-${os}.png`) })
      } finally {
        await close()
      }
    }
  }
  for (const pick of ['light', 'dark'] as const) {
    const other = pick === 'light' ? 'dark' : 'light'
    const agree = seen[`${pick}/${pick}`]
    const disagree = seen[`${pick}/${other}`]
    for (const [what, colour] of Object.entries(agree)) {
      if (disagree[what] !== colour) failures.push(`Kothar ${pick}, computer ${other}: ${what} is ${disagree[what]}, not ${colour} as with the computer ${pick}`)
    }
  }
  if (shots) writeFileSync(join(shots, 'scheme-colours.json'), JSON.stringify(seen, null, 2) + '\n')
  // The probe means something only if the two schemes really differ.
  const light = seen['light/light']
  const dark = seen['dark/dark']
  for (const what of ['--syntax-keyword', '--syntax-definition', '--elevated', '.bg-warning-bg', 'code tok-keyword', 'diff tok-keyword']) {
    if (light[what] === dark[what]) failures.push(`${what} is ${light[what]} in both schemes: the check can't tell them apart`)
  }
  return failures
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const args = process.argv.slice(2)
  const shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : undefined
  if (shots) mkdirSync(shots, { recursive: true })
  const kothar = await startKothar()
  const browser = await chromium.launch()
  let failures: string[] = []
  try {
    failures = await schemeCheck(browser, kothar, shots)
  } finally {
    await browser.close()
    await kothar.close()
  }
  for (const f of failures) console.log(`✗ ${f}`)
  console.log(failures.length ? `\n${failures.length} colours follow the computer, not Kothar's pick.` : "Every colour follows Kothar's pick.")
  process.exit(failures.length ? 1 : 0)
}
