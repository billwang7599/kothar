// @vitest-environment jsdom
// An install, once answered, stays answered: what happens to the item later never shows it as under way again.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { CoreMessage, InstalledItem, MarketEntry } from '@kothar/core/shared'
import { ConfirmDialog } from './controls.tsx'
import { dropLookUps } from './market-lookup.ts'
import { installAnswered } from './market-sent.ts'
import { usePending } from './market-updates.tsx'
import { MarketplaceDialog } from './marketplace.tsx'
import { initialState, reduce, type State } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const counter: MarketEntry = {
  id: 'counter',
  kind: 'extension',
  name: 'Counter',
  author: 'Someone',
  description: 'Counts words.',
  repo: 'someone/counter',
  latest: { tag: 'v1.0.0', version: '1.0.0', uses: ['panels'], main: 'code' },
}
const installed = (updatedAt: string): InstalledItem => ({ kind: 'extension', id: 'counter', name: 'Counter', version: '1.0.0', source: 'marketplace', repo: 'someone/counter', tag: 'v1.0.0', updatedAt })

let root: Root
let container: HTMLElement
let state: State

beforeEach(() => {
  dropLookUps()
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: !query.includes('max-width'), addEventListener: () => {} }))
  localStorage.clear()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  state = { ...initialState, installed: [], catalog: { entries: [counter] } }
  draw()
  act(() => document.querySelector<HTMLElement>('[role="option"][aria-label="Counter"]')!.click())
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

// Another place that shows the same list, as Settings does.
const Elsewhere = () => <output>{usePending(state).outcome('extension:counter')}</output>
const outcome = () => document.querySelector('output')!.textContent
const draw = () =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <MarketplaceDialog open startKind="extension" close={() => {}} market={state} connected send={() => {}} />
            <Elsewhere />
            <ConfirmDialog />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
// What the core says next, as the window hears it (main.tsx).
const core = (message: Extract<CoreMessage, { type: 'market.installed' | 'market.installFailed' }>) => {
  act(() => installAnswered(message))
  state = reduce(state, message)
  draw()
}
const has = (items: InstalledItem[]) => core({ type: 'market.installed', items })
const fails = () => core({ type: 'market.installFailed', kind: 'extension', id: 'counter', error: "Couldn't reach GitHub" })
const button = (label: string, within: Element = document.querySelector('article[aria-label="Counter"]')!) =>
  [...within.querySelectorAll('button')].find((b) => b.textContent === label)
const install = async () => {
  await act(async () => button('Install')!.click())
  await act(async () => button('Install', document.querySelector('[role="alertdialog"]')!)!.click())
  expect([button('Installing…')?.disabled, outcome()]).toEqual([true, 'pending'])
}

test('installed, then removed: Install is ready again, and a second install shows as under way, then done', async () => {
  await install()
  has([installed('2026-12-26T01:00:00.000Z')])
  expect([button('Installing…'), outcome()]).toEqual([undefined, 'done'])
  has([])
  expect([button('Install')?.disabled, outcome()]).toEqual([false, 'done'])
  await install()
  has([installed('2026-12-26T02:00:00.000Z')])
  expect([button('Installing…'), button('Install'), outcome()]).toEqual([undefined, undefined, 'done'])
})

test('failed, tried again, installed, then removed: it went well, and Install is ready again', async () => {
  await install()
  fails()
  expect([button('Install')?.disabled, outcome()]).toEqual([false, 'failed'])
  await install()
  // Another item's install answers nothing here.
  has([{ ...installed('2026-12-26T01:00:00.000Z'), id: 'other' }])
  expect(outcome()).toBe('pending')
  has([installed('2026-12-26T01:00:00.000Z')])
  has([])
  expect([button('Install')?.disabled, outcome()]).toEqual([false, 'done'])
})
