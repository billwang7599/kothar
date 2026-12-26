// @vitest-environment jsdom
// Every Settings hint is one short line (HINT_MAX); the rest of an explanation sits under a small ⓘ (`more`). This
// renders every page, Advanced open, with the engines, accounts, subagents and an extension filled in, and fails on any
// row or section hint that grew past the limit. It also locks in that a switch row toggles only on its switch.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, EngineAccounts, EngineInfo, ExtensionInfo, PromptInfo, WorkFolder } from '@kothar/core/shared'
import { SETTINGS_PAGES, SettingsDialog, type SettingsPage } from '../settings.tsx'
import { firstSentence } from './extensions.tsx'
import { HINT_MAX } from './rows.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  localStorage.clear()
  Element.prototype.scrollIntoView = vi.fn()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
})

const LONG =
  'Reads your new messages after each turn and pins the rules it finds. It runs on your own login, so it spends a ' +
  'little of your usage every turn, which is why new installs leave it off.'

const ENGINES: EngineInfo[] = [
  { id: 'claude-code', name: 'Claude Code', enabled: true, installed: true, signedIn: true, completes: true },
  { id: 'pi', name: 'pi', enabled: true, installed: true, signedIn: true },
]
const ACCOUNTS: EngineAccounts[] = [
  {
    engine: 'claude-code',
    active: 'a',
    apiKeys: true,
    accounts: [
      { id: 'a', kind: 'login', signedIn: true },
      { id: 'b', kind: 'login', signedIn: true },
    ],
  },
]
const prompt: PromptInfo = { id: 'combine', label: 'What you can use', where: 'instructions', default: 'Combine.', text: 'Combine.' }
const extension: ExtensionInfo = {
  id: 'memory',
  name: 'Memory',
  description: 'Every chat remembers its whole conversation.',
  enabled: true,
  settings: [
    { key: 'notice', label: 'Notice rules in new messages', description: LONG, hint: 'Off for new installs.', type: 'boolean', default: false },
    { key: 'short', label: 'Short one', description: 'A short line.', type: 'boolean', default: true },
  ],
  values: { notice: false, short: true },
}
const workFolder: WorkFolder = { defaultPath: '/garage/work', path: '/garage/work', canSandbox: true, terminals: [] }

function settings(page: SettingsPage, sent: ClientMessage[] = []) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <SettingsDialog
              open
              page={page}
              openPage={() => {}}
              close={() => {}}
              send={(m) => sent.push(m)}
              engines={ENGINES}
              accounts={ACCOUNTS}
              extensions={[extension]}
              modelLists={{ chat: [], planning: [], searching: [], workers: [] }}
              memory={{}}
              workers={{ start: true, limit: 2, ownCheckouts: true, pickModels: false, instructions: prompt }}
              engineTools={{ enabled: true, engines: [] }}
              corePrompts={[prompt]}
              workFolder={workFolder}
              chooseWorkFolder={() => {}}
              openSetup={() => {}}
              connected
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  return sent
}

const hintsOn = () =>
  [...document.querySelectorAll('[data-row-hint], [data-section-hint]')].map((el) => el.textContent?.trim() ?? '')

test('every hint on every Settings page is one short line', () => {
  const pages = [...SETTINGS_PAGES.map((p) => p.id), 'extension:memory']
  const long: string[] = []
  let seen = 0
  for (const page of pages) {
    localStorage.setItem(`kothar.settings.advanced.${page}`, 'true')
    settings(page as SettingsPage)
    for (const hint of hintsOn()) {
      seen++
      if (hint.length > HINT_MAX) long.push(`${page}: ${hint.length} chars: ${hint}`)
    }
  }
  expect(seen).toBeGreaterThan(20)
  expect(long).toEqual([])
  // Renders every Settings page in turn; under a loaded test machine that can pass 5 s.
}, 20_000)

test("an extension setting's long description keeps its first sentence inline; the rest and its hint go under ⓘ", () => {
  settings('extension:memory' as SettingsPage)
  const row = [...document.querySelectorAll('[data-row-name]')].find((el) => el.textContent?.includes('Notice rules'))!
  expect(row.querySelector('[data-row-description]')!.textContent).toBe('Reads your new messages after each turn and pins the rules it finds.')
  expect(row.querySelector('[data-row-more]')).not.toBeNull()
  // A short one stays whole, with no ⓘ.
  const short = [...document.querySelectorAll('[data-row-name]')].find((el) => el.textContent?.includes('Short one'))!
  expect(short.querySelector('[data-row-more]')).toBeNull()
  expect(firstSentence(LONG)[1]).toContain('It runs on your own login')
  expect(firstSentence('Use e.g. this one, which is a long description that keeps on going past ninety characters for sure')).toEqual([
    'Use e.g. this one, which is a long description that keeps on going past ninety characters for sure',
    undefined,
  ])
})

test('a switch row toggles only on its switch: clicking its name, hint or ⓘ changes nothing', () => {
  const sent = settings('agents' as SettingsPage)
  const row = document.getElementById('setting-workers-start') ?? [...document.querySelectorAll('[data-row-name]')].find((el) => el.textContent?.includes('Let agents start subagents'))!.parentElement!
  const before = sent.length
  for (const el of row.querySelectorAll('[data-row-name], [data-row-hint], [data-row-more]')) act(() => (el as HTMLElement).click())
  expect(sent.slice(before).filter((m) => m.type === 'workers.set')).toEqual([])
  act(() => (row.querySelector('[role="switch"]') as HTMLElement).click())
  expect(sent.slice(before).filter((m) => m.type === 'workers.set')).toEqual([{ type: 'workers.set', start: false }])
})

test('row names wrap at word boundaries, never anywhere', () => {
  settings('agents' as SettingsPage)
  const names = [...document.querySelectorAll('[data-row-name]')]
  expect(names.length).toBeGreaterThan(0)
  for (const n of names) expect(n.className).not.toContain('wrap-anywhere')
})

// An ⓘ after a hint never wraps onto a line of its own on a narrow page: it shares a no-wrap span with the hint's last
// word (WithMore, DESIGN.md → Hints). jsdom can't lay text out, so this checks the structure that guarantees it.
test('every ⓘ after a hint shares a no-wrap span with its last word', () => {
  const pages = [...SETTINGS_PAGES.map((p) => p.id), 'extension:memory']
  const loose: string[] = []
  let seen = 0
  for (const page of pages) {
    localStorage.setItem(`kothar.settings.advanced.${page}`, 'true')
    settings(page as SettingsPage)
    for (const more of document.querySelectorAll('[data-row-hint] [data-row-more], [data-section-hint] [data-row-more]')) {
      seen++
      const join = more.parentElement!
      const word = join.textContent?.trim() ?? ''
      if (!join.matches('[data-more-join]') || !join.classList.contains('whitespace-nowrap') || !word || /\s/.test(word)) {
        loose.push(`${page}: ${join.closest('[data-row-hint], [data-section-hint]')?.textContent}`)
      }
    }
  }
  expect(seen).toBeGreaterThan(5)
  expect(loose).toEqual([])
  // Renders every Settings page in turn; under a loaded test machine that can pass 5 s.
}, 20_000)

test("Appearance: the ⓘ after 'a row of icons' travels with 'icons'", () => {
  settings('appearance' as SettingsPage)
  const hint = [...document.querySelectorAll('[data-row-hint]')].find((el) => el.textContent?.includes('How the launchers above Home show'))!
  const join = hint.querySelector('[data-more-join]')!
  expect(join.textContent).toBe('icons')
  expect(join.querySelector('[data-row-more]')).not.toBeNull()
  expect(hint.textContent).toBe('How the launchers above Home show: named rows, or a row of icons')
})
