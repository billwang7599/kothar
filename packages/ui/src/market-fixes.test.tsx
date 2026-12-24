// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ExtensionInfo, MarketEntry } from '@kothar/core/shared'
import { matchingSkills, slashSkillsOf } from './chat/slash-skills.tsx'
import { ConfirmDialog } from './controls.tsx'
import { MarketplaceDialog, type Market } from './marketplace.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: !query.includes('max-width'), addEventListener: () => {} }))
  vi.stubGlobal('fetch', () => Promise.reject(new Error('no network in tests')))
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
          <Tooltip.Provider delayDuration={0}>
            {node}
            <ConfirmDialog />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const LONG = 'Keeps a pomodoro timer in the sidebar, counts the sessions you finish each day and quietly mutes notifications while one runs'
const entry: MarketEntry = { id: 'pomodoro', kind: 'extension', name: 'Pomodoro', author: 'Ana', description: LONG, repo: 'ana/pomodoro' }
const skills: ExtensionInfo = {
  id: 'skills',
  name: 'Skills',
  description: '',
  enabled: true,
  settings: [],
  values: {},
  market: {
    kind: 'skill',
    items: [
      { id: 'verification-before-completion', name: 'Verify before done', description: 'Run the checks first', installed: true },
      { id: 'pdf', name: 'pdf', description: 'Read PDFs', installed: true },
      { id: 'docx', name: 'docx', description: 'Write Word files', installed: true, off: true },
    ],
  },
}

function show(market: Partial<Market> = {}, startKind: 'extension' | 'skill' = 'extension') {
  render(<MarketplaceDialog open startKind={startKind} close={() => {}} market={{ catalog: { entries: [entry] }, marketFailures: {}, extensions: [skills], ...market }} connected send={() => {}} />)
}

const option = (name: string) => document.querySelector(`[role="option"][aria-label="${name}"]`) as HTMLElement
const description = () => [...option('Pomodoro').querySelectorAll('span')].find((s) => s.textContent === LONG) as HTMLElement

/** Makes the element report more content than fits, as a clamped line does in a browser. */
function cut(el: HTMLElement) {
  el.style.overflow = 'hidden'
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: 60 })
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: 40 })
}

const hover = (el: HTMLElement) =>
  act(() => {
    el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }))
    vi.runAllTimers()
  })

test("a row's cut-off description shows in full on hover", () => {
  vi.useFakeTimers()
  try {
    show()
    const text = description()
    expect(text.closest('[data-hint-cut]')).not.toBeNull()
    cut(text)
    hover(text)
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(LONG)
  } finally {
    vi.useRealTimers()
  }
})

test('a description that fits shows no tooltip', () => {
  vi.useFakeTimers()
  try {
    show()
    hover(description())
    expect(document.querySelector('[role="tooltip"]')).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

test("the GitHub link in a row's details has a 24 px hit target without moving the line", () => {
  show()
  act(() => option('Pomodoro').click())
  const link = document.querySelector('a[href="https://github.com/ana/pomodoro"]') as HTMLAnchorElement
  expect(link.textContent).toBe('github.com/ana/pomodoro')
  expect(link.className.split(' ')).toEqual(expect.arrayContaining(['min-h-24', 'inline-flex', '-my-3']))
})

test('a skill installed under a catalog name is listed by that name', () => {
  show({}, 'skill')
  expect(option('Verify before done')).not.toBeNull()
  expect(option('verification-before-completion')).toBeNull()
})

test('the / picker types the id, shows the catalog name beside it, and finds it by either', () => {
  const offered = slashSkillsOf([skills])
  expect(offered).toEqual([
    { name: 'verification-before-completion', title: 'Verify before done', description: 'Run the checks first' },
    { name: 'pdf', description: 'Read PDFs' },
  ])
  expect(matchingSkills(offered, 'verify').map((s) => s.name)).toEqual(['verification-before-completion'])
  expect(matchingSkills(offered, 'before').map((s) => s.name)).toEqual(['verification-before-completion'])
  expect(matchingSkills(offered, 'pd').map((s) => s.name)).toEqual(['pdf'])
})
