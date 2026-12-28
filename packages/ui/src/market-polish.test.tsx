// @vitest-environment jsdom
// The 0.6 Marketplace polish: the list is in an order the user picks (A to Z by default), grid cards show an icon or a
// calm letter tile, and a release whose notes are only GitHub's Full Changelog link shows
// none.
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, MarketEntry } from '@kothar/core/shared'
import { ConfirmDialog } from './controls.tsx'
import { MarketplaceDialog, releaseNotes, type Market } from './marketplace.tsx'
import { forgetExtensionIcons, rememberExtensionIcons } from './panel-icons.tsx'
import { startAppearance } from './themes.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: !query.includes('max-width'), addEventListener: () => {} }))
  localStorage.clear()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  startAppearance()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  forgetExtensionIcons()
  vi.unstubAllGlobals()
})

const extension = (id: string, name: string, notes?: string): MarketEntry => ({
  id,
  kind: 'extension',
  name,
  author: 'Kothar',
  description: `${name} does a thing.`,
  repo: `someone/${id}`,
  latest: { tag: 'v1.0.1', version: '1.0.1', uses: ['panels'], ...(notes !== undefined && { notes }) },
})
// In the catalog's own order, as the live one has it: Research before Git.
const entries = [extension('deep-research', 'Research'), extension('git', 'Git'), extension('artifacts', 'Artifacts')]

function render(node: ReactNode) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            {node}
            <ConfirmDialog />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

function show(change: Partial<Market> = {}, sent: ClientMessage[] = []) {
  const market: Market = { marketFailures: {}, themes: [], installed: [], catalog: { entries }, ...change }
  render(<MarketplaceDialog open startKind="extension" close={() => {}} market={market} connected send={(m) => sent.push(m)} />)
  return sent
}

const names = () => [...document.querySelectorAll('[role="option"]')].map((o) => o.getAttribute('aria-label'))

test('lists entries A to Z by default, and the shared Sort by flips it and is kept', () => {
  show()
  expect(names()).toEqual(['Artifacts', 'Git', 'Research'])
  const sort = document.querySelector('[data-sort]')!
  expect(sort.textContent).toContain('Sort by')
  const arrow = sort.querySelector<HTMLButtonElement>('button[data-direction]')!
  expect(arrow.getAttribute('aria-label')).toBe('A to Z')
  act(() => arrow.click())
  expect(names()).toEqual(['Research', 'Git', 'Artifacts'])
  // Opened again, it keeps the order picked.
  act(() => root.unmount())
  root = createRoot(container)
  show()
  expect(names()).toEqual(['Research', 'Git', 'Artifacts'])
})

test("grid cards show the extension's own icon, or else a calm first-letter tile, never a fetched picture", () => {
  localStorage.setItem('kothar.marketplaceView', 'grid')
  rememberExtensionIcons([{ extension: 'git', icon: 'diff' }])
  show()
  const card = (name: string) => document.querySelector(`[role="option"][aria-label="${name}"] [data-market-icon]`)!
  expect(card('Git').getAttribute('data-market-icon')).toBe('own')
  expect(card('Git').querySelector('svg')).not.toBeNull()
  for (const [name, letter] of [['Artifacts', 'A'], ['Research', 'R']]) {
    expect(card(name!).getAttribute('data-market-icon'), name).toBe('letter')
    expect(card(name!).textContent, name).toBe(letter)
    expect(card(name!).querySelector('img'), name).toBeNull()
  }
})

test("hides release notes that are only GitHub's Full Changelog link, and keeps real ones", () => {
  const changelog = '**Full Changelog**: https://github.com/someone/git/compare/v1.0.0...v1.0.1'
  expect(releaseNotes(changelog)).toBeUndefined()
  expect(releaseNotes(`Full Changelog: https://github.com/someone/git/compare/v1.0.0...v1.0.1\n`)).toBeUndefined()
  // GitHub's own "What's changed" heading goes with the rest of its boilerplate; the change stays.
  expect(releaseNotes(`## What's changed\n- Faster diffs\n\n${changelog}`)).toBe('- Faster diffs')
  show({ catalog: { entries: [extension('git', 'Git', changelog)] } })
  const pane = document.querySelector('article[aria-label="Git"]')!
  expect(pane.textContent).not.toContain('Release notes')
  expect(pane.textContent).not.toContain('Full Changelog')
  // The link itself stays, as a short "Full changelog ↗" beside View on GitHub, never its raw address.
  const link = pane.querySelector('[data-market-changelog]')!
  expect(link.textContent).toBe('Full changelog ↗')
  expect(link.getAttribute('href')).toBe('https://github.com/someone/git/compare/v1.0.0...v1.0.1')
  expect(pane.textContent).not.toContain('https://')
})

// A release body as GitHub generates it (Generate release notes), with a hand-written line on top.
const GENERATED = [
  'Adds a word count to the panel.',
  '',
  "## What's Changed",
  '* Word count in the panel footer by @billwang7599 in https://github.com/billwang7599/kothar-notes/pull/12',
  '* Fix: saving twice lost the title by @someone-else, @dependabot[bot] in https://github.com/billwang7599/kothar-notes/pull/14',
  '* Uses @kothar/extension-api 1.2 (https://github.com/billwang7599/kothar-notes/pull/15)',
  '* Mail me at dev@example.com about the sync',
  '',
  '## New Contributors',
  '* @someone-else made their first contribution in https://github.com/billwang7599/kothar-notes/pull/14',
  '',
  '**Full Changelog**: https://github.com/billwang7599/kothar-notes/compare/v1.0.0...v1.1.0',
// GitHub's API sends a release body with Windows line ends.
].join('\r\n')

test("release notes keep the change lines and drop GitHub's generated boilerplate", () => {
  expect(releaseNotes(GENERATED)).toBe(
    [
      'Adds a word count to the panel.',
      '',
      '* Word count in the panel footer',
      '* Fix: saving twice lost the title',
      '* Uses @kothar/extension-api 1.2',
      '* Mail me at dev@example.com about the sync',
    ].join('\n'),
  )
  // Nothing but boilerplate: no notes at all.
  expect(releaseNotes("## What's Changed\n\n## New Contributors\n* @a made their first contribution in https://github.com/o/r/pull/1")).toBeUndefined()
  // A heading of the author's own after New Contributors ends that section.
  expect(releaseNotes('## New Contributors\n* @a made their first contribution in https://github.com/o/r/pull/1\n\n## Known issues\n- Slow on huge notes')).toBe(
    '## Known issues\n- Slow on huge notes',
  )

  show({ catalog: { entries: [extension('notes', 'Notes', GENERATED)] } })
  const pane = document.querySelector('article[aria-label="Notes"]')!
  expect(pane.textContent).toContain('Word count in the panel footer')
  for (const gone of ["What's Changed", 'New Contributors', '@billwang7599', '@someone-else', 'first contribution', '/pull/']) {
    expect(pane.textContent).not.toContain(gone)
  }
})

test('notes too long to list link to the rest on GitHub; whole ones have no link', () => {
  const link = () => document.querySelector<HTMLAnchorElement>('[data-market-notes-rest]')
  show({ catalog: { entries: [extension('git', 'Git', '- One fix\n\n…')] } })
  expect(link()!.href).toBe('https://github.com/someone/git/releases/tag/v1.0.1')
  // The link says there's more, so no "…" stands alone above it.
  expect(link()!.closest('section')!.textContent).toBe('Release notes, 1.0.1\nOne fix\nRead the rest on GitHub ↗')
  show({ catalog: { entries: [extension('git', 'Git', '- One fix')] } })
  expect(link()).toBeNull()
})

test('a long search that matches nothing wraps in its line instead of scrolling the list sideways', () => {
  show()
  const search = document.querySelector<HTMLInputElement>('input[type="search"]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'https-example-com-'.repeat(6))
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const line = [...document.querySelectorAll('[role="listbox"] p')].find((p) => p.textContent?.startsWith('Nothing matches'))!
  expect(line.classList).toContain('wrap-break-word')
})

test("offline, it says what's installed is listed only when something is", () => {
  const failed = (installed: boolean) => {
    const items = [{ id: 'files', name: 'Files', description: 'Reads files', installed }]
    const mcp = { id: 'mcp', name: 'MCP servers', description: '', enabled: true, settings: [], values: {}, market: { kind: 'tool' as const, items } }
    // The first is what it opens with; the second answers the list it asks for.
    for (const _ of [1, 2])
      render(<MarketplaceDialog open startKind="tool" close={() => {}} market={{ marketFailures: {}, themes: [], installed: [], extensions: [mcp], catalog: { error: "Couldn't reach GitHub: fetch failed" } }} connected send={() => {}} />)
    return document.querySelector('[role="alert"]')!.textContent
  }
  expect(failed(false)).not.toContain('listed below')
  expect(failed(true)).toContain("What's installed is listed below.")
})
