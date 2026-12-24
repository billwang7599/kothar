// @vitest-environment jsdom
// What keeps a phone's frames short (DESIGN.md → Touch): a chat opens with its newest rows and fills in, a reply types
// in fewer steps, and the spaces list is drawn before it's asked for. A phone from the first import on (BY_FINGER is
// read once, as layout.ts loads).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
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
const { resetReveals, useReveal } = await import('./smooth.ts')
const { revealLater } = await import('./reveal.ts')
const { markField } = await import('./viewport.ts')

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

test('a reply types in at most 30 steps a second, and all of it shows', () => {
  vi.useFakeTimers()
  let draws = 0
  const text = 'Hello there, this is a reply that streams in. '.repeat(10)
  function Reply() {
    draws++
    return useReveal('c1:text:0', text, 'start')
  }
  render(<Reply />)
  const before = draws
  act(() => vi.advanceTimersByTime(500))
  expect(container.textContent!.length).toBeGreaterThan(50)
  expect(draws - before).toBeLessThanOrEqual(16)
  act(() => vi.advanceTimersByTime(5000))
  expect(container.textContent).toBe(text)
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

// The rule that hides the ↓ button, as keyboard.css has it.
const FIELD_FOCUSED = readFileSync(join(import.meta.dirname, 'keyboard.css'), 'utf8').match(/\[data-transcript-scroller\][^\s]*\[data-field-focused\][^\s]*/)![0]
test('a field in the transcript marks it only while it has the cursor', () => {
  container.innerHTML = '<div data-transcript-scroller data-jump-lane><textarea></textarea><button></button></div><input>'
  const marked = () => container.querySelector('[data-transcript-scroller]')!.matches(FIELD_FOCUSED)
  for (const type of ['focusin', 'focusout']) document.addEventListener(type, markField as EventListener)
  container.querySelector('textarea')!.focus()
  expect(marked()).toBe(true)
  container.querySelector('button')!.focus()
  expect(marked()).toBe(false)
  container.querySelector('input')!.focus()
  expect(marked()).toBe(false)
  // Taken away with the cursor in it (its question answered), Safari and jsdom send no focusout.
  container.querySelector('textarea')!.focus()
  expect(marked()).toBe(true)
  container.querySelector('textarea')!.remove()
  expect(marked()).toBe(false)
  for (const type of ['focusin', 'focusout']) document.removeEventListener(type, markField as EventListener)
})

// The browser looks a :has() over again whenever anything inside its element changes: on the page, the transcript or a
// reply's paragraphs, that's every word streamed, and it was most of a phone's work while a reply came in.
test('no :has() is asked of the page, the transcript or the text streaming in', () => {
  for (const file of ['styles.css', 'keyboard.css', 'touch.css', 'swipe.css']) {
    const css = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const selectors = css.match(/[^{};]*:has\([^{};]*(?=\{)/g) ?? []
    for (const selector of selectors) expect(selector, file).not.toMatch(/(^|[\s,(])(html|body|#root|\[data-transcript-scroller\][^\s]*|p|pre|td|th|h\d):has\(|:is\([^:]*\)[^\s]*:not\(:has\(/)
  }
})
