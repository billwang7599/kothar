// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, ExtensionInfo } from '@kothar/core/shared'
import { ConfirmDialog } from './controls.tsx'
import { slashSkillsOf } from './chat/slash-skills.tsx'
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


// A Marketplace item with an error (ExtensionMarketItem.error): one the user has but can't use, such as a skill whose
// SKILL.md doesn't parse. It's listed under Installed, says why, can be uninstalled, and / never offers it.

const ERROR = "Agents don't see it: it has no SKILL.md. Fix its SKILL.md, or delete it."
const skills: ExtensionInfo = {
  id: 'skills',
  name: 'Skills',
  description: '',
  enabled: true,
  settings: [],
  values: {},
  market: {
    kind: 'skill',
    uninstall: true,
    items: [
      { id: 'release-notes', name: 'release-notes', description: 'Writes release notes', installed: true, badge: { text: 'On', tone: 'success' } },
      { id: 'pdf-forms', name: 'pdf-forms', installed: true, error: ERROR, badge: { text: 'Invalid', tone: 'error' } },
      { id: 'deploy', name: 'deploy', description: 'Ship the app', installed: true, removable: false, badge: { text: 'Linked', tone: 'success' } },
    ],
  },
}

function show(sent: ClientMessage[] = []) {
  render(
    <MarketplaceDialog
      open
      close={() => {}}
      market={{ catalog: { entries: [] }, marketFailures: {}, extensions: [skills] }}
      connected
      send={(m) => sent.push(m)}
      startKind="skill"
    />,
  )
  return sent
}
const option = (name: string) => document.querySelector(`[role="option"][aria-label="${name}"]`) as HTMLElement

test('an invalid skill is listed under Installed, with its error in red in place of a description, and an Invalid badge', () => {
  show()
  const installed = document.querySelector('[data-market-group="installed"]')!
  expect([...installed.querySelectorAll('[role="option"]')].map((o) => o.getAttribute('aria-label'))).toEqual(['release-notes', 'pdf-forms', 'deploy'])
  const row = option('pdf-forms')
  expect(row.textContent).toContain('Invalid')
  const why = [...row.querySelectorAll('span')].find((s) => s.textContent === ERROR)!
  expect(why.className).toContain('text-red')
  expect([...option('release-notes').querySelectorAll('span')].find((s) => s.textContent === 'Writes release notes')!.className).not.toContain('text-red')
})

test("its pane says it can't be used and why, above the extension's view, and Uninstall asks then removes it", async () => {
  const sent = show()
  act(() => option('pdf-forms').click())
  const pane = document.querySelector('article[aria-label="pdf-forms"]') as HTMLElement
  expect(pane.textContent).toContain("Can't be used")
  expect(pane.textContent).toContain(ERROR)
  expect(sent).toContainEqual({ type: 'extension.market.view', extensionId: 'skills', item: 'pdf-forms' })
  act(() => ([...pane.querySelectorAll('button')].find((b) => b.textContent === 'Uninstall') as HTMLElement).click())
  const dialog = document.querySelector('[role="alertdialog"]') as HTMLElement
  await act(async () => ([...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Uninstall') as HTMLElement).click())
  expect(sent).toContainEqual({ type: 'extension.market.uninstall', extensionId: 'skills', item: 'pdf-forms' })
})

test('the / picker leaves out a skill with an error, and offers a linked one', () => {
  expect(slashSkillsOf([skills]).map((s) => s.name)).toEqual(['release-notes', 'deploy'])
})

// ExtensionMarketItem.removable false: one the user has that the extension doesn't own (a skill read live from a
// linked folder), so its pane has no Uninstall; the extension's view offers what it can do instead.
test('an item that is not removable shows as installed with no Uninstall', () => {
  show()
  act(() => option('deploy').click())
  const pane = document.querySelector('article[aria-label="deploy"]') as HTMLElement
  expect(pane.textContent).toContain('Installed')
  expect([...pane.querySelectorAll('button')].map((b) => b.textContent)).not.toContain('Uninstall')
})
