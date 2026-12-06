// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, ExtensionInfo, MarketEntry } from '@kothar/core/shared'
import { ConfirmDialog } from './controls.tsx'
import { MarketplaceDialog } from './marketplace.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: !query.includes('max-width'), addEventListener: () => {} }))
  localStorage.clear()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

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

// Skills and Tools are built in: with the Marketplace's switch off they still open, with what's built in and the
// user's own, while the catalog, extensions and themes wait for the switch.

const listing: MarketEntry = { id: 'pomodoro', kind: 'extension', name: 'Pomodoro', author: 'Ana', description: 'A timer', repo: 'ana/pomodoro' }
const info = (change: Partial<ExtensionInfo>): ExtensionInfo => ({ id: 'x', name: 'X', description: '', enabled: true, settings: [], values: {}, ...change })
const skills = info({
  id: 'skills',
  name: 'Skills',
  market: {
    kind: 'skill',
    uninstall: true,
    add: { label: 'Add skill', item: '+add' },
    items: [{ id: 'release-notes', name: 'release-notes', installed: true, badge: { text: 'On', tone: 'success' } }],
  },
})
const mcp = info({
  id: 'mcp',
  name: 'MCP servers',
  market: { kind: 'tool', uninstall: true, add: { label: 'Add server', item: 'add-own' }, items: [{ id: 'github', name: 'GitHub', badge: { text: 'Official' } }] },
})

function show({ catalogOn, startKind, showSwitch }: { catalogOn: boolean; startKind?: 'all' | 'skill' | 'tool'; showSwitch?: () => void }) {
  const sent: ClientMessage[] = []
  render(
    <MarketplaceDialog
      open
      close={() => {}}
      market={{ catalog: { entries: [listing] }, marketFailures: {}, extensions: [skills, mcp] }}
      connected
      send={(m) => sent.push(m)}
      catalogOn={catalogOn}
      {...(startKind && { startKind })}
      {...(showSwitch && { showSwitch })}
    />,
  )
  return sent
}
const kinds = () => [...document.querySelectorAll('[role="group"][aria-label="Kind"] button')].map((b) => b.textContent)
const pressed = () => document.querySelector('[role="group"][aria-label="Kind"] button[aria-pressed="true"]')?.textContent
const options = () => [...document.querySelectorAll('[role="option"]')].map((o) => o.getAttribute('aria-label'))
const title = () => document.querySelector('[role="dialog"] [data-popup-title]')?.textContent

test('off, it opens as Skills and tools: only those tabs, no catalog asked for, and Add skill works', () => {
  const sent = show({ catalogOn: false, startKind: 'skill' })
  expect(title()).toBe('Skills and tools')
  expect(kinds()).toEqual(['Tools', 'Skills'])
  expect(pressed()).toBe('Skills')
  expect(options()).toEqual(['release-notes'])
  expect(sent.some((m) => m.type === 'marketplace.list')).toBe(false)
  expect(document.querySelector('[aria-label="Refresh"]')).toBeNull()
  expect(document.querySelector('[data-market-off]')?.textContent).toContain('The Marketplace is off')
  act(() => (document.querySelector('[data-market-add]') as HTMLElement).click())
  expect(document.querySelector('[data-market-add-pane]')).not.toBeNull()
  expect(sent).toContainEqual({ type: 'extension.market.view', extensionId: 'skills', item: '+add' })
})

test('off, asked for All (or nothing), it opens on Skills; Tools lists servers and offers Add server', () => {
  show({ catalogOn: false })
  expect(pressed()).toBe('Skills')
  act(() => ([...document.querySelectorAll('[role="group"][aria-label="Kind"] button')].find((b) => b.textContent === 'Tools') as HTMLElement).click())
  expect(options()).toEqual(['GitHub'])
  expect(document.querySelector('[data-market-add]')?.textContent).toBe('+ Add server')
})

test("off, its line's Turn it on… shows the switch", () => {
  let shown = 0
  show({ catalogOn: false, showSwitch: () => shown++ })
  act(() => ([...document.querySelectorAll('[data-market-off] button')].find((b) => b.textContent === 'Turn it on…') as HTMLElement).click())
  expect(shown).toBe(1)
})

test('on, it is the whole Marketplace: every kind, the catalog asked for and its listings shown', () => {
  show({ catalogOn: true })
  expect(title()).toBe('Marketplace')
  expect(kinds()).toEqual(['All', 'Extensions', 'Tools', 'Themes', 'Skills'])
  expect(options()).toEqual(['Pomodoro', 'GitHub', 'release-notes'])
  expect(document.querySelector('[data-market-off]')).toBeNull()
  expect(document.querySelector('[aria-label="Refresh"]')).not.toBeNull()
})
