// @vitest-environment jsdom
// How popups, dialogs and the palettes move (DESIGN.md → Motion): ⌘O and ⌘P open with at most an 80 ms fade and close at
// once; popups and confirms fade in over 120 ms, never scale, and close at once. These render with Motion's real
// timings (no MotionConfig duration 0), since what's checked is that nothing waits on an exit.
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { MarketEntry } from '@kothar/core/shared'
import { ConfirmDialog, Meter, MOTION, resetControlsForTests } from './controls.tsx'
import { MarketplaceDialog, type Market } from './marketplace.tsx'
import { PaletteShell } from './search.tsx'
import { NameDialog } from './name-dialog.tsx'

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
  act(() => resetControlsForTests())
  vi.unstubAllGlobals()
})

function render(node: ReactNode) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <Tooltip.Provider>
          {node}
          <ConfirmDialog />
        </Tooltip.Provider>
      </LazyMotion>,
    ),
  )
}

const escape = () =>
  act(() => {
    ;(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })

test('popups and menus never scale, rise or animate out: a short fade in, and closing is instant', () => {
  for (const token of [MOTION.popup, MOTION.menu]) {
    expect(token).not.toHaveProperty('exit')
    expect(token.initial).toEqual({ opacity: 0 })
    expect(token.animate).toEqual({ opacity: 1 })
  }
  expect(MOTION.popup.transition.duration).toBe(0.12)
  expect(MOTION.menu.transition.duration).toBe(0.08)
})

function Palette({ open }: { open: boolean }) {
  return (
    <PaletteShell open={open} close={() => {}} title="Commands" placeholder="Type a command" query="" setQuery={() => {}} onKeyDown={() => {}}>
      <li role="option" aria-selected="false">
        Open settings
      </li>
    </PaletteShell>
  )
}

test('⌘O and ⌘P go at once when closed, and their list fades where it runs under the keys line', () => {
  render(<Palette open />)
  const list = document.querySelector('[data-palette-list]')!
  expect(list.className).toContain('edge-fade-y')
  render(<Palette open={false} />)
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

const theme: MarketEntry = {
  id: 'nord',
  kind: 'theme',
  name: 'Nord',
  author: 'Arctic',
  description: 'Cool blues',
  repo: 'arctic/nord',
  latest: { tag: 'v1.0.0', version: '1.0.0' },
}
const market: Market = { catalog: { entries: [theme] }, themes: [], installed: [], marketFailures: {} }

test('Esc closes the install confirm at once, so a quick second Esc closes the Marketplace', async () => {
  const close = vi.fn()
  render(<MarketplaceDialog open close={close} market={market} connected send={() => {}} startKind="theme" />)
  const install = [...document.querySelectorAll('article[aria-label="Nord"] button')].find((b) => b.textContent === 'Install and use') as HTMLElement
  await act(async () => install.click())
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull()
  escape()
  // Gone in the same moment, not after an exit animation: nothing is left to catch the next Esc.
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  escape()
  expect(close).toHaveBeenCalledTimes(1)
})

test('a Meter keeps its track on a lifted card in the dark: the ink wash, not --raised', () => {
  render(<Meter value={0.4} label="Used" />)
  const meter = document.querySelector('[role="meter"]')!
  expect(meter.className).toContain('bg-wash')
  expect(meter.className).not.toContain('bg-raised')
})

test('a popup (the Marketplace here) closes at once, with no exit animation holding it on screen', () => {
  render(<MarketplaceDialog open close={() => {}} market={market} connected send={() => {}} startKind="theme" />)
  expect(document.querySelector('[data-popup="marketplace"]')).not.toBeNull()
  render(<MarketplaceDialog open={false} close={() => {}} market={market} connected send={() => {}} startKind="theme" />)
  expect(document.querySelector('[data-popup="marketplace"]')).toBeNull()
})

test('New space fades in like every dialog, never scales, and Esc closes it at once with its scrim', () => {
  const close = vi.fn()
  render(<NameDialog request={{ kind: 'new' }} connected send={() => {}} close={close} />)
  const form = document.querySelector<HTMLElement>('form[role="dialog"], [role="dialog"] form, form')!
  expect(form).not.toBeNull()
  expect(form.style.transform).not.toMatch(/scale/)
  escape()
  expect(close).toHaveBeenCalledTimes(1)
  render(<NameDialog request={null} connected send={() => {}} close={close} />)
  // Gone in the same moment, not after a 220 ms shrink: a second Esc reaches what's under it.
  expect(document.querySelector('form')).toBeNull()
  expect(document.querySelector('.bg-backdrop')).toBeNull()
})
