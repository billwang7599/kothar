// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { ExtensionViewer as LateExtensionViewer } from './extension-viewer.tsx'
import type { ChatEntry, ChatState, ClientMessage, CoreMessage } from '@kothar/core/shared'
import { Chat, HELD_ROWS, heldFrames } from './chat.tsx'
import { KEEP_VIEWS } from './chat/transcript-window.ts'
import { FLASH_MS, revealLater } from './search.tsx'
import { resetReveals } from './smooth.ts'
import { stubResizeObserver } from './test-layout.ts'
import { foldSteps, initialState, panelKey, reduce, type ChatView, type State } from './state.ts'

// Extension panels load late (extension-viewer.tsx); these tests draw them with their code already in.
beforeAll(async () => void (await LateExtensionViewer.late.start()))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// Whether replies count as streaming (connection.ts), for a page drawn a few rows a frame.
let streaming = false
vi.mock('./connection.ts', async (original) => ({ ...(await original<typeof import('./connection.ts')>()), streamingNow: () => streaming }))

const at = '2026-01-01T00:00:00.000Z'
const user = (text: string): ChatEntry => ({ at, type: 'user.message', text })
const reply = (text: string): ChatEntry => ({
  at,
  type: 'text.completed',
  text,
})
const step = (id: string): ChatEntry[] => [
  {
    at,
    type: 'tool.started',
    toolId: id,
    name: 'Bash',
    kind: 'shell',
    summary: id,
    input: {},
  },
  { at, type: 'tool.completed', toolId: id, output: 'ok', isError: false },
]
const turn = (n: number): ChatEntry[] => [
  user(`question ${n}`),
  ...step(`a${n}`),
  ...step(`b${n}`),
  reply(`answer ${n}`),
]
const turns = (count: number) => Array.from({ length: count }, (_, n) => turn(n)).flat()

const chatState = (log: ChatEntry[], from: number): ChatState => ({
  id: 'c1',
  name: 'demo',
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: at,
  status: 'idle',
  entries: log.slice(from),
  ...(from > 0 && { from }),
  draft: '',
  queue: [],
})
const opened = (log: ChatEntry[], from: number): State =>
  reduce(initialState, {
    type: 'snapshot',
    chats: [chatState(log, from)],
  } as unknown as CoreMessage)
const older = (log: ChatEntry[], from: number, before: number): CoreMessage => ({
  type: 'chat.history',
  chatId: 'c1',
  before,
  from,
  entries: log.slice(from, before),
})
const chatOf = (state: State) => state.chats[0]!
// The page a jump to `entry` asks for (after): from the start of its turn, two turns' worth.
const jumped = (log: ChatEntry[], entry: number): CoreMessage => {
  let from = entry
  while (from > 0 && log[from]!.type !== 'user.message') from--
  return { type: 'chat.history', chatId: 'c1', before: from + 12, from, entries: log.slice(from, from + 12), after: entry }
}

describe('older pages in the state', () => {
  test('go in front, and a turn the page cut in two folds as one again', () => {
    const log = turns(3)
    // The loaded page starts mid-turn: after the first step of the second turn.
    const cut = log.indexOf(log.find((e) => e.type === 'tool.completed' && e.toolId === 'a1')!) + 1
    let state = opened(log, cut)
    const before = chatOf(state).items.length
    // The cut turn's one step left on this page doesn't fold; the whole turn after it does.
    expect(foldSteps(chatOf(state).items, false).filter((r) => 'steps' in r)).toHaveLength(1)

    state = reduce(state, older(log, 0, cut))
    const whole = reduce(initialState, {
      type: 'snapshot',
      chats: [chatState(log, 0)],
    } as unknown as CoreMessage)
    expect(chatOf(state).items).toEqual(chatOf(whole).items)
    expect(chatOf(state).from).toBe(0)
    expect(foldSteps(chatOf(state).items, false).filter((r) => 'steps' in r)).toHaveLength(3)
    expect(chatOf(state).shift).toBe(chatOf(state).items.length - before)
  })

  test('keep thinking that streamed in, and live entries after them', () => {
    const log = turns(4)
    let state = opened(log, 6)
    state = reduce(state, {
      type: 'chat.entry',
      chatId: 'c1',
      entry: user('more'),
    })
    state = reduce(state, {
      type: 'chat.thinking',
      chatId: 'c1',
      text: 'Hmm, ',
    })
    state = reduce(state, {
      type: 'chat.thinking',
      chatId: 'c1',
      text: 'let me look',
    })
    state = reduce(state, older(log, 0, 6))
    expect(chatOf(state).items.at(-1)).toEqual({
      kind: 'thinking',
      text: 'Hmm, let me look',
    })
    // Each message knows where it is in the log; streamed thinking isn't in it.
    expect(chatOf(state).items.at(-2)).toEqual({ kind: 'user', text: 'more', entry: log.length })
    expect(chatOf(state).items[0]).toEqual({
      kind: 'user',
      text: 'question 0',
      entry: 0,
    })
  })

  test('keep the items already loaded, so their rows don\'t draw again', () => {
    const log = turns(6)
    let state = opened(log, 12)
    const loaded = chatOf(state).items
    state = reduce(state, older(log, 0, 12))
    const items = chatOf(state).items
    expect(items.length).toBeGreaterThan(loaded.length)
    expect(items.slice(-loaded.length).every((item, i) => item === loaded[i])).toBe(true)
  })

  test('that no longer fit where the loaded part starts are ignored', () => {
    const log = turns(4)
    const state = opened(log, 12)
    const stale = reduce(state, older(log, 0, 6)).chats[0]!
    expect(stale.entries).toBe(state.chats[0]!.entries)
    expect(stale.items).toBe(state.chats[0]!.items)
    expect(stale.from).toBe(state.chats[0]!.from)
    expect(stale.paged).toEqual({ before: 1, after: 0 })
    expect(reduce(state, older(log, 6, 12)).chats[0]!.from).toBe(6)
  })
})

// The transcript in a fake layout: every element in the list is ROW_PX tall, in document order.
const VIEW_PX = 500
// Within this of the top, the view asks for the page before what it has.
const OLDER_PX = KEEP_VIEWS * VIEW_PX
const ROW_PX = 100
const scrollTops = new WeakMap<Element, number>()
let root: Root
let container: HTMLElement
const list = () => container.querySelector<HTMLElement>('main .overflow-y-auto')!
const rows = () => [...list().querySelectorAll<HTMLElement>('[data-item-kind], [data-loading-older]')]
const layout = {
  scrollHeight: {
    configurable: true,
    get(this: HTMLElement) {
      return this === list() ? rows().length * ROW_PX : 0
    },
  },
  clientHeight: { configurable: true, get: () => VIEW_PX },
  offsetTop: {
    configurable: true,
    get(this: HTMLElement) {
      return Math.max(0, rows().indexOf(this)) * ROW_PX
    },
  },
  scrollTop: {
    configurable: true,
    get(this: Element) {
      return scrollTops.get(this) ?? 0
    },
    set(this: HTMLElement, top: number) {
      scrollTops.set(this, Math.max(0, Math.min(top, this.scrollHeight - VIEW_PX)))
    },
  },
}

let layoutChanged: () => Promise<void>

beforeEach(() => {
  resetReveals()
  Object.defineProperties(HTMLElement.prototype, layout)
  HTMLElement.prototype.scrollTo = vi.fn()
  layoutChanged = stubResizeObserver()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  vi.restoreAllMocks()
  streaming = false
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  for (const key of [...Object.keys(layout), 'scrollTo'])
    delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key]
})

function render(chat: ChatView, send: (m: ClientMessage) => void, extras: { extensionUi?: State['extensionUi']; panelViews?: State['panelViews'] } = {}) {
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
              {...extras}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const scrollTo = (top: number) =>
  act(() => {
    list().scrollTop = top
    list().dispatchEvent(new Event('scroll'))
  })
const texts = () => rows().map((r) => r.textContent ?? '')

describe('a page while a reply streams', () => {
  test('draws a few rows a frame, nearest the view first, keeps the view on its row, and always lands', async () => {
    streaming = true
    const frames: (() => void)[] = []
    vi.spyOn(heldFrames, 'request').mockImplementation((run) => frames.push(run))
    const log = turns(20)
    const from = 60
    let state = reduce(opened(log, from), { type: 'chat.status', chatId: 'c1', status: 'running' } as CoreMessage)
    const sent: ClientMessage[] = []
    const draw = () => render(chatOf(state), (m) => sent.push(m))
    draw()
    await layoutChanged()
    scrollTo(OLDER_PX - 1)
    expect(sent.filter((m) => m.type === 'chat.history')).toEqual([{ type: 'chat.history', chatId: 'c1', before: from }])
    const onScreen = texts()[Math.floor(list().scrollTop / ROW_PX)]
    const first = texts().find((t) => t.includes('question'))

    state = reduce(state, older(log, 30, from))
    draw()
    // In, but none of its rows drawn yet: the loading row is gone and the view is where it was.
    expect(container.querySelector('[aria-label="Loading earlier messages"]')).toBeNull()
    expect(texts().find((t) => t.includes('question'))).toBe(first)
    expect(texts()[Math.floor(list().scrollTop / ROW_PX)]).toBe(onScreen)

    const counts = [rows().length]
    for (let frame = 0; frames.length && frame < 50; frame++) {
      // A streamed word every frame, as a reply would send.
      state = reduce(state, { type: 'chat.delta', chatId: 'c1', text: 'word ' } as CoreMessage)
      draw()
      act(() => frames.splice(0).forEach((run) => run()))
      counts.push(rows().length)
      expect(texts()[Math.floor(list().scrollTop / ROW_PX)]).toBe(onScreen)
    }
    // All of it, a few rows a frame, the nearest first; nothing more asked for while they were drawn in (the view is
    // a page further from the top now).
    expect(frames).toHaveLength(0)
    expect(texts()[0]).toContain('question 5')
    const added = counts.slice(1).map((n, i) => n - counts[i]!)
    expect(added.length).toBeGreaterThan(2)
    expect(Math.max(...added)).toBeLessThanOrEqual(HELD_ROWS)
    expect(sent.filter((m) => m.type === 'chat.history')).toHaveLength(1)
  })
})

describe('the chat view', () => {
  test('asks for the older page near the top, shows it is loading, and keeps the view on the same row', async () => {
    const log = turns(20)
    const from = 60
    let state = opened(log, from)
    const sent: ClientMessage[] = []
    render(chatOf(state), (m) => sent.push(m))
    await layoutChanged()
    expect(list().scrollTop).toBe(list().scrollHeight - VIEW_PX)
    expect(sent.filter((m) => m.type === 'chat.history')).toEqual([])

    scrollTo(OLDER_PX - 1)
    expect(sent.filter((m) => m.type === 'chat.history')).toEqual([
      { type: 'chat.history', chatId: 'c1', before: from },
    ])
    expect(container.querySelector('[aria-label="Loading earlier messages"]')).not.toBeNull()
    // Its dots stay out of sight for the first half second (styles.css .loading-later): a page is nearly always in by
    // then, so a pause at the loaded edge shows nothing.
    expect(container.querySelector('[data-loading-older]')!.classList).toContain('loading-later')
    // Asked once per page, however much the user scrolls.
    scrollTo(OLDER_PX - 50)
    expect(sent.filter((m) => m.type === 'chat.history')).toHaveLength(1)

    const top = list().scrollTop
    const onScreen = texts()[Math.floor(top / ROW_PX)]
    state = reduce(state, older(log, 30, from))
    render(chatOf(state), (m) => sent.push(m))
    expect(container.querySelector('[aria-label="Loading earlier messages"]')).toBeNull()
    expect(texts()[Math.floor(list().scrollTop / ROW_PX)]).toBe(onScreen)
    expect(texts()[0]).toContain('question 5')
  })

  test('asks for nothing once the whole log is loaded', () => {
    const log = turns(20)
    const sent: ClientMessage[] = []
    render(chatOf(opened(log, 0)), (m) => sent.push(m))
    scrollTo(0)
    expect(sent.filter((m) => m.type === 'chat.history')).toEqual([])
    expect(container.querySelector('[aria-label="Loading earlier messages"]')).toBeNull()
  })

  test('opened from a search match older than what is loaded, loads the page about it (not all between) and shows it', () => {
    const log = turns(20)
    const from = 60
    let state = opened(log, from)
    const entry = log.findIndex((e) => e.type === 'user.message' && e.text === 'question 2')
    revealLater({ chatId: 'c1', query: 'question 2', nth: 0, entry })
    const sent: ClientMessage[] = []
    render(chatOf(state), (m) => sent.push(m))
    expect(sent.filter((m) => m.type === 'chat.history')).toEqual([{ type: 'chat.history', chatId: 'c1', after: entry }])

    state = reduce(state, jumped(log, entry))
    render(chatOf(state), (m) => sent.push(m))
    const revealed = container.querySelector<HTMLElement>('[data-revealed]')
    expect(revealed?.textContent).toContain('question 2')
  })

  test("an extension's quoted message older than what is loaded: loads the page about it, then flashes it", () => {
    const log = turns(20)
    const from = 60
    let state = opened(log, from)
    const entry = log.findIndex((e) => e.type === 'text.completed' && e.text === 'answer 3')
    const sent: ClientMessage[] = []
    render(chatOf(state), (m) => sent.push(m))
    // The chat is open already when the panel asks.
    act(() => revealLater({ chatId: 'c1', entry }))
    expect(sent.filter((m) => m.type === 'chat.history')).toEqual([{ type: 'chat.history', chatId: 'c1', after: entry }])

    state = reduce(state, jumped(log, entry))
    render(chatOf(state), (m) => sent.push(m))
    const revealed = container.querySelector<HTMLElement>('[data-revealed]')
    expect(revealed?.dataset.entry).toBe(String(entry))
    expect(revealed?.textContent).toContain('answer 3')
  })

  test("Show plan: a plan card older than what is loaded loads its page, flashes the card's own row, and again on a second click", () => {
    vi.useFakeTimers()
    try {
      // The card's note lands between the plan turn's steps, far above a long chat after it.
      const card: ChatEntry = { at, type: 'extension.note', text: 'Plan: Add dark mode', extension: 'plan', view: { id: 'plan-card', key: at } }
      const log: ChatEntry[] = [user('plan it'), ...step('p1'), card, ...step('p2'), reply('Plan handed in'), ...turns(20)]
      const entry = log.indexOf(card)
      const from = 60
      let state = opened(log, from)
      const sent: ClientMessage[] = []
      render(chatOf(state), (m) => sent.push(m))
      act(() => revealLater({ chatId: 'c1', entry }))
      expect(sent.filter((m) => m.type === 'chat.history')).toEqual([{ type: 'chat.history', chatId: 'c1', after: entry }])

      state = reduce(state, jumped(log, entry))
      render(chatOf(state), (m) => sent.push(m))
      const row = () => container.querySelector<HTMLElement>(`[data-entry="${entry}"]`)
      expect(row()?.dataset.itemKind).toBe('note')
      expect(row()?.hasAttribute('data-revealed')).toBe(true)
      expect(container.querySelectorAll('[data-revealed]')).toHaveLength(1)

      // Clicked again while it still shows: the highlight lasts its full time from the second click.
      act(() => vi.advanceTimersByTime(FLASH_MS - 200))
      act(() => revealLater({ chatId: 'c1', entry }))
      act(() => vi.advanceTimersByTime(400))
      expect(row()?.hasAttribute('data-revealed')).toBe(true)
      act(() => vi.advanceTimersByTime(FLASH_MS))
      expect(row()?.hasAttribute('data-revealed')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  test("a bookmark in the header's list, older than what is loaded: the list closes, the page about it loads, and it flashes", () => {
    const log = turns(20)
    const from = 60
    let state = opened(log, from)
    const entry = log.findIndex((e) => e.type === 'user.message' && e.text === 'question 2')
    const extensionUi: State['extensionUi'] = {
      chatId: 'c1',
      panels: [{ extension: 'bookmarks', id: 'list', title: 'Bookmarks', icon: 'bookmark', placement: 'header' }],
      commands: [],
    }
    const panelViews: State['panelViews'] = {
      [panelKey('c1', 'bookmarks', 'list')]: {
        view: { type: 'list', label: 'Bookmarks', items: [{ key: `e${entry}`, label: 'question 2', action: { name: 'go', value: entry } }] },
      },
    }
    const sent: ClientMessage[] = []
    render(chatOf(state), (m) => sent.push(m), { extensionUi, panelViews })
    act(() => document.querySelector<HTMLButtonElement>('[data-header-panel="bookmarks:list"]')!.click())
    const popover = () => document.querySelector('[data-header-popover="bookmarks:list"]')
    const row = [...popover()!.querySelectorAll<HTMLElement>('button, [role="option"], [role="button"]')].find((b) => b.textContent?.includes('question 2'))!
    act(() => row.click())
    expect(sent.at(-1)).toEqual({ type: 'extension.panel.action', chatId: 'c1', extension: 'bookmarks', panel: 'list', action: { name: 'go', value: entry } })
    // The extension calls host.openChat; the window hears extension.chat.open and reveals the entry (main.tsx).
    act(() => revealLater({ chatId: 'c1', entry }))
    expect(popover()).toBeNull()
    expect(sent.filter((m) => m.type === 'chat.history')).toEqual([{ type: 'chat.history', chatId: 'c1', after: entry }])

    state = reduce(state, jumped(log, entry))
    render(chatOf(state), (m) => sent.push(m), { extensionUi, panelViews })
    const revealed = container.querySelector<HTMLElement>('[data-revealed]')
    expect(revealed?.dataset.entry).toBe(String(entry))
    expect(revealed?.textContent).toContain('question 2')
  })

  test('a revealed row lights at once with Reduce Motion: its fade is off', () => {
    const log = turns(2)
    render(chatOf(opened(log, 0)), () => {})
    const entry = log.findIndex((e) => e.type === 'text.completed' && e.text === 'answer 1')
    act(() => revealLater({ chatId: 'c1', entry }))
    const revealed = container.querySelector<HTMLElement>('[data-revealed]')!
    expect(revealed.className).toContain('motion-reduce:transition-none')
  })

  test('a quoted reply between two folds flashes the reply itself, not a fold', () => {
    const log: ChatEntry[] = [user('go'), ...step('a'), ...step('a2'), reply('on the way'), ...step('b'), ...step('b2'), reply('done')]
    const state = opened(log, 0)
    render(chatOf(state), () => {})
    const entry = log.findIndex((e) => e.type === 'text.completed' && e.text === 'on the way')
    act(() => revealLater({ chatId: 'c1', entry }))
    const revealed = container.querySelector<HTMLElement>('[data-revealed]')
    expect(revealed?.dataset.itemKind).toBe('text')
    expect(revealed?.textContent).toContain('on the way')
    expect(container.querySelectorAll('[data-item-kind="steps"]')).toHaveLength(2)
  })
})
