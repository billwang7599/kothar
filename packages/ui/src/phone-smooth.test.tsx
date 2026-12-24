// @vitest-environment jsdom
// What keeps a phone's frames short (DESIGN.md → Touch): a chat opens with its newest rows and fills in, and
// the spaces list is drawn before it's asked for. A phone from the first import on (BY_FINGER is read once, as
// layout.ts loads).
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, m, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ChatEntry, CoreMessage } from '@kothar/core/shared'
import { stubResizeObserver } from './test-layout.ts'

vi.hoisted(() => {
  const matchMedia = (query: string) => ({ matches: /pointer: coarse|hover: none/.test(query), media: query, addEventListener() {}, removeEventListener() {} })
  Object.assign(globalThis, { matchMedia, IS_REACT_ACT_ENVIRONMENT: true })
})

const { Chat, FIRST_STEP, HELD_ROWS, heldFrames, OPENING_ROWS, TOUCH_STEP } = await import('./chat.tsx')
const { KeptSheet, useCollapse } = await import('./controls.tsx')
const { initialState, reduce } = await import('./state.ts')
const { resetReveals } = await import('./smooth.ts')
const { revealLater } = await import('./reveal.ts')

let root: Root
let container: HTMLElement
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  stubResizeObserver()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  resetReveals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})
const render = (node: React.ReactNode) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>{node}</Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )

const TURNS = 20
function openChat() {
  const at = '2026-12-01T00:00:00.000Z'
  const entries = Array.from({ length: TURNS }, (_, i): ChatEntry[] => [
    { at, type: 'user.message', text: `question ${i}` } as ChatEntry,
    { at, type: 'text.completed', text: `answer ${i}` } as ChatEntry,
  ]).flat()
  const chat = { id: 'c1', name: 'One', engine: 'fake', folders: [], files: [], archived: false, createdAt: at, status: 'idle', entries, draft: '', queue: [] }
  const state = reduce({ ...initialState, selectedId: 'c1' }, { type: 'chat.added', chat } as unknown as CoreMessage)
  const view = state.chats[0]!
  render(
    createElement(Chat as never, {
      chat: view,
      chats: [view],
      engines: [{ id: 'fake', enabled: true, installed: true, signedIn: true }],
      connected: true,
      send: () => {},
      openSettings: () => {},
      toggleSidebar: () => {},
      toggleContext: () => {},
      columnPx: 560,
      notify: () => {},
      workFolder: { defaultPath: '/work', canSandbox: true },
    }),
  )
}
const rows = () => [...container.querySelectorAll<HTMLElement>('[data-part]')]

test('a chat opens with its newest rows, and the older ones go in above them a step at a time', () => {
  const frames: (() => void)[] = []
  vi.spyOn(heldFrames, 'request').mockImplementation((run) => frames.push(run))
  openChat()
  expect(rows()).toHaveLength(OPENING_ROWS)
  expect(rows().at(-1)!.textContent).toContain(`answer ${TURNS - 1}`)
  const newest = rows().at(-1)
  act(() => frames.splice(0).forEach((run) => run()))
  expect(rows()).toHaveLength(OPENING_ROWS + FIRST_STEP)
  for (let before = rows().length; frames.length; before = rows().length) {
    act(() => frames.splice(0).forEach((run) => run()))
    expect(rows().length - before).toBeLessThanOrEqual(TOUCH_STEP)
  }
  expect(rows()).toHaveLength(TURNS * 2)
  expect(rows()[0]!.textContent).toContain('question 0')
  // Still the same row, not drawn again.
  expect(rows().at(-1)).toBe(newest)
})

test('while the chat is being scrolled the rows left wait, and go in a few at a time near the top', () => {
  const frames: (() => void)[] = []
  vi.spyOn(heldFrames, 'request').mockImplementation((run) => frames.push(run))
  const now = vi.spyOn(performance, 'now').mockReturnValue(10_000)
  openChat()
  const list = container.querySelector<HTMLElement>('[data-transcript-scroller]')!
  Object.defineProperty(list, 'clientHeight', { value: 100 })
  const added = () => {
    const before = rows().length
    act(() => frames.splice(0).forEach((run) => run()))
    return rows().length - before
  }
  list.scrollTop = 1000
  list.dispatchEvent(new Event('touchstart', { bubbles: true }))
  expect(added()).toBe(0)
  // Near the top, so the flick never gets there first.
  list.scrollTop = 150
  expect(added()).toBe(HELD_ROWS)
  // At rest again.
  now.mockReturnValue(11_000)
  expect(added()).toBeGreaterThan(HELD_ROWS)
  while (frames.length) added()
  expect(rows()).toHaveLength(TURNS * 2)
})

test('a chat opened on an old message shows it once it is drawn', () => {
  const frames: (() => void)[] = []
  vi.spyOn(heldFrames, 'request').mockImplementation((run) => frames.push(run))
  revealLater({ chatId: 'c1', entry: 2 })
  openChat()
  expect(container.querySelector('[data-revealed]')).toBeNull()
  while (frames.length) act(() => frames.splice(0).forEach((run) => run()))
  expect(container.querySelector('[data-revealed]')?.textContent).toContain('question 1')
})

test('the list is drawn while it is away, out of reach, and is the same one each time it opens', async () => {
  const draw = (open: boolean, name = 'Invoices') =>
    render(
      <>
        <button>Spaces</button>
        <KeptSheet side="left" open={open}>
          <button>{name}</button>
        </KeptSheet>
      </>,
    )
  draw(false)
  const row = () => [...container.querySelectorAll('button')].at(-1)!
  const first = row()
  expect(first.textContent).toBe('Invoices')
  expect(container.querySelector('[data-sheet], [role="dialog"]')).toBeNull()
  expect(first.closest('.hidden')).not.toBeNull()

  const opener = container.querySelector('button')!
  opener.focus()
  draw(true)
  expect(container.querySelector('[data-sheet]')!.getAttribute('data-state')).toBe('open')
  expect(row()).toBe(first)
  expect(document.activeElement).toBe(first)
  expect(opener.hasAttribute('inert')).toBe(true)

  draw(false)
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(container.querySelector('[data-sheet]')).toBeNull()
  })
  expect(document.activeElement).toBe(opener)
  expect(opener.hasAttribute('inert')).toBe(false)
  draw(false, 'Recipes')
  expect(row()).toBe(first)
  expect(first.textContent).toBe('Recipes')
})

test('its rows don’t clip again each time it opens, which cut the edge off their ⋯', async () => {
  const Row = () => <m.div {...useCollapse(false)} data-row />
  const draw = (open: boolean) =>
    render(
      <KeptSheet side="left" open={open}>
        <Row />
      </KeptSheet>,
    )
  draw(false)
  const row = container.querySelector<HTMLElement>('[data-row]')!
  const styles: (string | null)[] = []
  const seen = new MutationObserver((changes) => styles.push(...changes.map((c) => c.oldValue)))
  seen.observe(row, { attributes: true, attributeFilter: ['style'], attributeOldValue: true })
  for (const open of [true, false, true]) {
    draw(open)
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(!!container.querySelector('[data-sheet]')).toBe(open)
    })
  }
  seen.disconnect()
  expect([...styles, row.getAttribute('style')].filter((s) => s?.includes('hidden'))).toEqual([])
  expect(row.style.overflow).toBe('visible')
})
