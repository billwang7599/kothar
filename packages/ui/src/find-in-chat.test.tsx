// @vitest-environment jsdom
// Find in this chat (⌘F, chat/find.tsx): its bar over a long chat, a match in a message that isn't loaded or drawn,
// and its Esc, which closes the bar and never stops a running reply.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ChatEntry, ChatState, ClientMessage, CoreMessage } from '@kothar/core/shared'
import { Chat } from './chat.tsx'
import { FIND_CURRENT, FIND_DEBOUNCE_MS, FIND_HIGHLIGHT, findReplied, matchAt, rangesIn, startAt } from './chat/find.tsx'
import { resetReveals } from './smooth.ts'
import { conflictsOf, formatBinding, shortcutActions } from './shortcuts.ts'
import { stubResizeObserver } from './test-layout.ts'
import { initialState, reduce, type ChatView, type State } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const at = '2026-01-01T00:00:00.000Z'
const user = (text: string): ChatEntry => ({ at, type: 'user.message', text })
const reply = (text: string): ChatEntry => ({ at, type: 'text.completed', text })
const turns = (count: number) => Array.from({ length: count }, (_, n) => [user(`question ${n}`), reply(`answer ${n} about the needle`)]).flat()

const chatState = (log: ChatEntry[], from: number, status: ChatState['status'] = 'idle'): ChatState => ({
  id: 'c1',
  name: 'demo',
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: at,
  status,
  entries: log.slice(from),
  ...(from > 0 && { from }),
  draft: '',
  queue: [],
})
const opened = (log: ChatEntry[], from: number, status?: ChatState['status']): State =>
  reduce(initialState, { type: 'snapshot', chats: [chatState(log, from, status)] } as unknown as CoreMessage)
const chatOf = (state: State) => state.chats[0]!
// The page a jump to `entry` asks for: from the start of its turn, a few turns' worth.
const jumped = (log: ChatEntry[], entry: number): CoreMessage => {
  let from = entry
  while (from > 0 && log[from]!.type !== 'user.message') from--
  return { type: 'chat.history', chatId: 'c1', before: from + 8, from, entries: log.slice(from, from + 8), after: entry }
}

// The highlights the bar sets, as the CSS Custom Highlight API would hold them.
class FakeHighlight {
  ranges: Range[]
  priority = 0
  constructor(...ranges: Range[]) {
    this.ranges = ranges
  }
}
let marks: Map<string, FakeHighlight>

let root: Root
let container: HTMLElement
beforeEach(() => {
  resetReveals()
  stubResizeObserver()
  marks = new Map()
  vi.stubGlobal('Highlight', FakeHighlight)
  vi.stubGlobal('CSS', { highlights: marks })
  HTMLElement.prototype.scrollTo = vi.fn()
  // jsdom lays nothing out: a match measures as no box, as one in a row skipped off screen does.
  Range.prototype.getBoundingClientRect = () => new DOMRect()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollTo
  delete (Range.prototype as unknown as Record<string, unknown>).getBoundingClientRect
})

function render(chat: ChatView, send: (m: ClientMessage) => void) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <Chat
              chat={chat}
              chats={[chat]}
              engines={[{ id: 'fake', enabled: true, installed: true, signedIn: true }]}
              connected
              send={send}
              openSettings={() => {}}
              sidebarOpen
              toggleSidebar={() => {}}
              contextOpen={false}
              contextOverlay={false}
              toggleContext={() => {}}
              columnPx={720}
              notify={() => {}}
              workFolder={{ defaultPath: '/work', canSandbox: true }}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

// Ctrl+F: the test's navigator isn't a Mac's.
const pressFind = () =>
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true }))
  })
const bar = () => container.querySelector<HTMLElement>('[data-find-bar]')
const field = () => bar()!.querySelector<HTMLInputElement>('input')!
const count = () => container.querySelector('[data-find-count]')?.textContent
function typeQuery(text: string) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setValue.call(field(), text)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => vi.advanceTimersByTime(FIND_DEBOUNCE_MS))
}
const key = (target: Element, init: KeyboardEventInit) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
  })
const currentText = () => marks.get(FIND_CURRENT)?.ranges.map((r) => r.startContainer.parentElement?.closest('[data-item-kind]')?.textContent)

describe('Find in this chat', () => {
  test('is on Mod+F, which no other action has (Expand is ⌘⇧F), and is listed with the shortcuts', () => {
    const action = shortcutActions().find((a) => a.id === 'findInChat')
    expect(action).toMatchObject({ label: 'Find in this chat', defaultKeys: 'Mod+F', menu: true })
    expect(conflictsOf('findInChat', 'Mod+F')).toEqual([])
    expect(formatBinding('Mod+F', true)).toBe('⌘F')
  })

  test('finds a match in a message that is not loaded: loads the page about it, then marks that match', () => {
    vi.useFakeTimers()
    const log = turns(30)
    const from = 50
    let state = opened(log, from)
    const sent: ClientMessage[] = []
    render(chatOf(state), (m) => sent.push(m))
    pressFind()
    expect(bar()).not.toBeNull()
    expect(document.activeElement).toBe(field())

    typeQuery('answer 3 ')
    const asked = sent.find((m) => m.type === 'find')
    expect(asked).toEqual({ type: 'find', id: expect.any(Number), chatId: 'c1', query: 'answer 3' })
    // Entry 7 ("answer 3 …") is far above what's loaded: nothing on screen holds it.
    const entry = log.findIndex((e) => e.type === 'text.completed' && e.text.startsWith('answer 3 '))
    expect(entry).toBeLessThan(from)
    expect(container.querySelector(`[data-entry="${entry}"]`)).toBeNull()

    act(() => findReplied({ type: 'find.results', id: (asked as { id: number }).id, chatId: 'c1', query: 'answer 3', hits: [{ entry, count: 1 }] }))
    expect(count()).toBe('1 of 1')
    // The chat view asks for the page about it, as for a search match from ⌘O.
    expect(sent.filter((m) => m.type === 'chat.history')).toContainEqual({ type: 'chat.history', chatId: 'c1', after: entry })

    state = reduce(state, jumped(log, entry))
    render(chatOf(state), (m) => sent.push(m))
    act(() => vi.advanceTimersByTime(300))
    const row = container.querySelector<HTMLElement>(`[data-entry="${entry}"]`)
    expect(row?.textContent).toContain('answer 3 about the needle')
    // Its match is the strong mark; the row itself doesn't flash, as a ⌘O match's does.
    expect(currentText()).toEqual([row!.textContent])
    expect(marks.get(FIND_CURRENT)!.ranges[0]!.toString()).toBe('answer 3')
    expect(row!.hasAttribute('data-revealed')).toBe(false)
  })

  test('Enter and Shift+Enter step through the matches, wrapping, with the count', () => {
    vi.useFakeTimers()
    const log = turns(4)
    const sent: ClientMessage[] = []
    render(chatOf(opened(log, 0)), (m) => sent.push(m))
    pressFind()
    typeQuery('needle')
    const id = (sent.find((m) => m.type === 'find') as { id: number }).id
    const hits = log.flatMap((e, entry) => (e.type === 'text.completed' ? [{ entry, count: 1 }] : []))
    act(() => findReplied({ type: 'find.results', id, chatId: 'c1', query: 'needle', hits }))
    // Starts at the newest match in view (the whole short chat is): the last.
    expect(count()).toBe('4 of 4')
    expect(marks.get(FIND_HIGHLIGHT)!.ranges).toHaveLength(3)
    key(field(), { key: 'Enter' })
    expect(count()).toBe('1 of 4')
    expect(currentText()?.[0]).toContain('answer 0')
    key(field(), { key: 'Enter', shiftKey: true })
    expect(count()).toBe('4 of 4')
    expect(currentText()?.[0]).toContain('answer 3')
  })

  test('says so when nothing matches', () => {
    vi.useFakeTimers()
    const sent: ClientMessage[] = []
    render(chatOf(opened(turns(2), 0)), (m) => sent.push(m))
    pressFind()
    typeQuery('zebra')
    const id = (sent.find((m) => m.type === 'find') as { id: number }).id
    act(() => findReplied({ type: 'find.results', id, chatId: 'c1', query: 'zebra', hits: [] }))
    expect(count()).toBe('No matches')
    expect(bar()!.querySelector<HTMLButtonElement>('[aria-label="Next match"]')!.disabled).toBe(true)
  })

  test("Esc closes it and puts the cursor in the message box, and a quick Esc there doesn't stop the running reply", async () => {
    const sent: ClientMessage[] = []
    render(chatOf(opened(turns(2), 0, 'running')), (m) => sent.push(m))
    pressFind()
    key(field(), { key: 'Escape' })
    const box = container.querySelector<HTMLTextAreaElement>('[data-composer] textarea')!
    expect(document.activeElement).toBe(box)
    key(box, { key: 'Escape' })
    expect(sent.filter((m) => m.type === 'chat.interrupt')).toEqual([])
    await vi.waitFor(() => expect(bar()).toBeNull())
    expect(marks.size).toBe(0)
  })
})

describe('find helpers', () => {
  test('rangesIn finds every match case-insensitively, across elements', () => {
    const el = document.createElement('div')
    el.innerHTML = 'Fix <b>the Nee</b>dle and the needle'
    const found = rangesIn(el, 'needle')
    expect(found.map((r) => r.toString())).toEqual(['Needle', 'needle'])
    expect(found[0]!.startContainer.parentElement?.tagName).toBe('B')
  })

  test('matchAt and startAt place the nth match among the messages', () => {
    const hits = [
      { entry: 2, count: 2 },
      { entry: 9, count: 1 },
      { entry: 20, count: 3 },
    ]
    expect(matchAt(hits, 0)).toEqual({ hit: hits[0], k: 0 })
    expect(matchAt(hits, 2)).toEqual({ hit: hits[1], k: 0 })
    expect(matchAt(hits, 5)).toEqual({ hit: hits[2], k: 2 })
    expect(matchAt(hits, 6)).toBeUndefined()
    // Keeps the message it was on; else the newest above the view's bottom; else the first, or the last with no view.
    expect(startAt(hits, 9, 0)).toBe(2)
    expect(startAt(hits, 5, 12)).toBe(2)
    expect(startAt(hits, undefined, 1)).toBe(0)
    expect(startAt(hits, undefined, undefined)).toBe(5)
    expect(startAt([], undefined, undefined)).toBe(-1)
  })
})
