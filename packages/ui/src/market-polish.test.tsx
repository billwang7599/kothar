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
  expect(releaseNotes(`## What's changed\n- Faster diffs\n\n${changelog}`)).toBe("## What's changed\n- Faster diffs")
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
