// @vitest-environment jsdom
// The transcript of a long chat keeps only a few screens loaded around the view (chat/transcript-window.ts): in a fake
// layout where every row is ROW_PX tall and the empty space left for what's let go of is as tall as it's drawn, with a
// fake core that answers chat.history.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ChatEntry, ClientMessage, CoreMessage } from '@kothar/core/shared'
import { Chat } from './chat.tsx'
import { forgetFolds } from './chat/folds.ts'
import { DROP_VIEWS, KEEP_VIEWS } from './chat/transcript-window.ts'
import { forgetHeights } from './chat/row-heights.ts'
import { FLASH_MS } from './reveal.ts'
import { revealLater } from './search.tsx'
import { resetReveals } from './smooth.ts'
import { stubResizeObserver } from './test-layout.ts'
import { endOf, initialState, reduce, TAIL_KEEP, type State } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const at = '2026-01-01T00:00:00.000Z'
// Six entries a turn, drawn as three rows: the question, its two steps folded, and the answer.
const turn = (n: number): ChatEntry[] => [
  { at, type: 'user.message', text: `question ${n}` },
  { at, type: 'tool.started', toolId: `a${n}`, name: 'Bash', kind: 'shell', summary: `a${n}`, input: {} },
  { at, type: 'tool.completed', toolId: `a${n}`, output: 'ok', isError: false },
  { at, type: 'tool.started', toolId: `b${n}`, name: 'Bash', kind: 'shell', summary: `b${n}`, input: {} },
  { at, type: 'tool.completed', toolId: `b${n}`, output: 'ok', isError: false },
  { at, type: 'text.completed', text: `answer ${n}` },
]
const TURNS = 300
// The fold test's chat: long enough that the first turn is let go of at the latest output (checked in the test).
const FOLD_TURNS = 60
// The scroll-up-and-down test's chat: long enough that what it keeps is bounded well below the whole (checked there).
const UP_DOWN_TURNS = 120
const chatOf = (turns: number) => Array.from({ length: turns }, (_, n) => turn(n)).flat()
// The chat the fake core serves: TURNS turns unless a test opens a shorter one (openChat).
let log = chatOf(TURNS)
const lastTurn = () => log.length / 6 - 1
const turnStart = (entry: number) => {
  let from = entry
  while (from > 0 && log[from]!.type !== 'user.message') from--
  return from
}
// The core's pages, roughly: five turns before `before`, or five turns from `after`'s turn on.
const PAGE = 30
const answer = (m: Extract<ClientMessage, { type: 'chat.history' }>): CoreMessage => {
  if ('after' in m) {
    const from = turnStart(m.after)
    const to = Math.min(log.length, from + PAGE)
    return { type: 'chat.history', chatId: 'c1', before: to, from, entries: log.slice(from, to), after: m.after }
  }
  const from = Math.max(0, m.before - PAGE)
  return { type: 'chat.history', chatId: 'c1', before: m.before, from, entries: log.slice(from, m.before) }
}

const VIEW_PX = 500
const ROW_PX = 100
let root: Root
let container: HTMLElement
let state: State
let sent: ClientMessage[]
// The list and the feed are found once and kept while they're in the page: the layout below reads them on every
// offsetTop, and the view reads offsetTop for every row each time it checks what's loaded (chat.tsx keepWindow).
let listEl: HTMLElement | null = null
let contentEl: HTMLElement | null = null
const list = () => {
  if (!listEl?.isConnected) listEl = container.querySelector<HTMLElement>('main .overflow-y-auto')
  return listEl!
}
const content = () => {
  if (!contentEl?.isConnected || !list().contains(contentEl))
    contentEl = list().querySelector<HTMLElement>('[role="feed"]')
  return contentEl!
}
// Read with getAttribute, not dataset: jsdom builds a new DOMStringMap for each dataset read, and this runs for every
// row before every row the view measures. That cost, not the view, made these tests take a minute on GitHub's runners.
const heightOf = (el: Element) => (el.hasAttribute('data-gone') ? parseFloat((el as HTMLElement).style.height) || 0 : ROW_PX)
const scrollTops = new WeakMap<Element, number>()
const layout = {
  scrollHeight: {
    configurable: true,
    get(this: HTMLElement) {
      if (this !== list()) return 0
      // The room under a message just sent, held near the top while its reply is short (chat.tsx keepRoom).
      const room = parseFloat(this.querySelector<HTMLElement>('[data-room]')?.style.height ?? '') || 0
      let px = room
      for (let el = content().firstElementChild; el; el = el.nextElementSibling) px += heightOf(el)
      return px
    },
  },
  clientHeight: { configurable: true, get: () => VIEW_PX },
  offsetHeight: {
    configurable: true,
    get(this: HTMLElement) {
      return this.parentElement === content() ? heightOf(this) : 0
    },
  },
  offsetTop: {
    configurable: true,
    get(this: HTMLElement) {
      if (this.parentElement !== content()) return 0
      let px = 0
      for (let el = this.previousElementSibling; el; el = el.previousElementSibling) px += heightOf(el)
      return px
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
  forgetFolds()
  Object.defineProperties(HTMLElement.prototype, layout)
  HTMLElement.prototype.scrollTo = vi.fn(function (this: HTMLElement, options?: ScrollToOptions | number) {
    if (typeof options !== 'object' || options.top === undefined) return
    this.scrollTop = options.top
    // A scroll the view asked for arrives as a scroll event, as in a browser.
    this.dispatchEvent(new Event('scroll'))
  }) as unknown as typeof HTMLElement.prototype.scrollTo
  layoutChanged = stubResizeObserver()
  forgetHeights()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  sent = []
  openChat(TURNS)
})

/** Shows a chat of `turns` turns, its last page loaded, as the core would send it. Call it before the first render. */
function openChat(turns: number) {
  log = chatOf(turns)
  state = reduce(
    reduce(initialState, {
      type: 'snapshot',
      chats: [
        {
          id: 'c1',
          name: 'long',
          folders: [],
          files: [],
          engine: 'fake',
          archived: false,
          createdAt: at,
          status: 'idle',
          entries: log.slice(log.length - PAGE),
          from: log.length - PAGE,
          draft: '',
          queue: [],
        },
      ],
    } as unknown as CoreMessage),
    { type: 'select', chatId: 'c1' },
  )
}

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  for (const key of [...Object.keys(layout), 'scrollTo']) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key]
})

const chat = () => state.chats[0]!
function render() {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <Chat
              chat={chat()}
              chats={state.chats}
              engines={[{ id: 'fake', enabled: true, installed: true, signedIn: true }]}
              connected
              send={(m) => sent.push(m)}
              unload={(chatId, from, to) => {
                state = reduce(state, { type: 'chat.unload', chatId, from, to })
                queueMicrotask(render)
              }}
              skip={(chatId, after) => {
                state = reduce(state, { type: 'chat.skip', chatId, after })
                queueMicrotask(render)
              }}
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
/** Answers what the view asked for, as the core would, until it asks for nothing more. Returns what it asked for. */
async function serve() {
  const all: Extract<ClientMessage, { type: 'chat.history' }>[] = []
  for (let round = 0; round < 50; round++) {
    await act(async () => {})
    const asked = sent.filter((m): m is Extract<ClientMessage, { type: 'chat.history' }> => m.type === 'chat.history')
    sent = []
    if (!asked.length) return all
    all.push(...asked)
    for (const m of asked) state = reduce(state, answer(m))
    render()
    await layoutChanged()
  }
  return all
}
const scrollTo = async (top: number) => {
  act(() => {
    list().scrollTop = top
    list().dispatchEvent(new Event('scroll'))
  })
  await serve()
}
const rows = () => [...content().querySelectorAll<HTMLElement>('[data-item-kind]')]
/** The text of the row at the top of the view. */
const inView = () => {
  const top = list().scrollTop
  return rows().find((r) => r.offsetTop + ROW_PX > top)?.textContent
}
const held = () => (chat().entries?.length ?? 0) + (chat().window?.entries.length ?? 0)
// What the view may keep, however long the chat: DROP_VIEWS screens each way, the view, a page either side still to be
// let go of, and the latest part's last page (TAIL_KEEP entries, three rows a turn of six), which always stays.
const MOST_ROWS = ((2 * DROP_VIEWS + 1) * VIEW_PX) / ROW_PX + 2 * (PAGE / 2) + TAIL_KEEP / 2 + 3

// How long a wait for the view to settle (a page served, a glide finished) may take before it fails. It returns as soon
// as the view is there; 2.5 s ran out on a busy computer, the full suite twice over beside it.
const SETTLE_MS = 20_000
// The limit for one test here, a backstop for a hung one. The longest now take about 4 s alone on the Linux test box
// (the two that scrolled the 300-turn chat end to end took 9 s each, and up to 3.5 minutes under heavy load, so this
// was 10 minutes). 90 s leaves room for a busy computer and still shows a real hang in a minute and a half.
const LONG_TEST_MS = 90_000

describe('a long chat in the view', { timeout: LONG_TEST_MS }, () => {
  test('scrolling all the way up and back down keeps a bounded number of rows, and never moves what you look at', async () => {
    // 120 turns, not 300: what's kept doesn't grow with the chat (174 entries at the top either way), and 360 rows are
    // still well past MOST_ROWS, so the bound is tested at a third of the scrolling.
    openChat(UP_DOWN_TURNS)
    expect(UP_DOWN_TURNS * 3).toBeGreaterThan(MOST_ROWS)
    render()
    await layoutChanged()
    await serve()
    let most = 0
    // Up, a screen and a half at a time, as a fast trackpad fling's steps do.
    for (let step = 0; step < 400 && list().scrollTop > 0; step++) {
      const before = list().scrollTop
      const target = Math.max(0, before - 1.5 * VIEW_PX)
      act(() => {
        list().scrollTop = target
        list().dispatchEvent(new Event('scroll'))
      })
      const shown = inView()
      await serve()
      // Whatever loaded or went above, the same row is in view.
      expect(inView()).toBe(shown)
      most = Math.max(most, rows().length)
    }
    expect(chat().window ?? chat()).toMatchObject({ from: 0 })
    expect(rows()[0]!.textContent).toContain('question 0')
    expect(most).toBeLessThanOrEqual(MOST_ROWS)
    expect(held()).toBeLessThan(log.length / 3)

    // And back down to the end: the window joins the latest part again.
    for (let step = 0; step < 400; step++) {
      const target = list().scrollTop + 1.5 * VIEW_PX
      act(() => {
        list().scrollTop = target
        list().dispatchEvent(new Event('scroll'))
      })
      const shown = inView()
      await serve()
      expect(inView()).toBe(shown)
      most = Math.max(most, rows().length)
      if (!chat().window && list().scrollTop >= list().scrollHeight - VIEW_PX - 1) break
    }
    expect(chat().window).toBeUndefined()
    expect(rows().at(-1)!.textContent).toContain(`answer ${lastTurn()}`)
    expect(most).toBeLessThanOrEqual(MOST_ROWS)
  })

  test('a fling on through empty space asks for one page at a time, while the one it asked for waits to be drawn', async () => {
    render()
    await layoutChanged()
    await serve()
    for (let step = 0; step < 60; step++) await scrollTo(Math.max(0, list().scrollTop - 1.5 * VIEW_PX))
    expect(chat().window).toBeDefined()
    // Down into the empty space between the window and the latest part, as a fast fling outruns the window's end.
    const gap = content().querySelector<HTMLElement>('[data-gone="gap"]')!
    expect(gap.offsetHeight).toBeGreaterThan(20 * VIEW_PX)
    const fling = (top: number) =>
      act(() => {
        list().scrollTop = top
        list().dispatchEvent(new Event('scroll'))
      })
    fling(gap.offsetTop + 2 * VIEW_PX)
    const pages = () => sent.filter((m): m is Extract<ClientMessage, { type: 'chat.history' }> => m.type === 'chat.history')
    expect(pages()).toHaveLength(1)
    // Its answer comes in, but isn't drawn yet: in the app it's drawn as a transition, which the fling's scrolling puts
    // off. Meanwhile the fling goes on, a little under a screen a step, still in what's drawn as empty space.
    for (const m of pages()) state = reduce(state, answer(m))
    sent = []
    for (let step = 1; step <= 12; step++) fling(gap.offsetTop + 2 * VIEW_PX + step * 0.8 * VIEW_PX)
    // It asked again a few rows further on at every step (16–23 times in a fast fling), each answer putting off the
    // draw again, with nothing in view meanwhile.
    expect(pages()).toEqual([])
    // Once drawn, it lands where the fling is and asks for what's next from there, one page at a time.
    render()
    await layoutChanged()
    await serve()
    expect(inView()).toBeDefined()
    expect(pages()).toEqual([])
  })

  test('a fold opened far back is still open after it was let go of and came back', async () => {
    // A shorter chat than the others here: the fold only has to be far enough back to be let go of at the latest
    // output, more than DROP_VIEWS screens away. The 300-turn one made this the slowest test in the suite.
    openChat(FOLD_TURNS)
    expect(FOLD_TURNS * 3 * ROW_PX).toBeGreaterThan(2 * (DROP_VIEWS + 1) * VIEW_PX)
    render()
    await layoutChanged()
    await serve()
    for (let step = 0; step < 400 && list().scrollTop > 0; step++) await scrollTo(Math.max(0, list().scrollTop - 1.5 * VIEW_PX))
    // The first turn's steps, folded into the row under its question.
    const fold = () => {
      const question = rows().find((r) => r.textContent?.includes('question 0'))
      const steps = question?.nextElementSibling as HTMLElement | null
      return steps?.dataset.itemKind === 'steps' ? steps.querySelector<HTMLElement>('button[aria-expanded]') : null
    }
    act(() => fold()!.click())
    expect(fold()!.getAttribute('aria-expanded')).toBe('true')
    // Down to the latest output, where the first turn is far above what's kept.
    for (let step = 0; step < 400; step++) {
      await scrollTo(list().scrollTop + 1.5 * VIEW_PX)
      if (!chat().window && list().scrollTop >= list().scrollHeight - VIEW_PX - 1) break
    }
    expect(rows().at(-1)!.textContent).toContain(`answer ${lastTurn()}`)
    expect(fold()).toBeNull()
    for (let step = 0; step < 400 && list().scrollTop > 0; step++) await scrollTo(Math.max(0, list().scrollTop - 1.5 * VIEW_PX))
    expect(fold()!.getAttribute('aria-expanded')).toBe('true')
  })

  test("far back, a reply in the window part keeps its end's room, so it's as tall as it was in the latest part", async () => {
    render()
    await layoutChanged()
    await serve()
    for (let step = 0; step < 60 && !chat().window; step++) await scrollTo(Math.max(0, list().scrollTop - 1.5 * VIEW_PX))
    expect(chat().window).toBeDefined()
    const answers = rows().filter((r) => r.dataset.part === 'window' && r.textContent?.includes('answer'))
    expect(answers.length).toBeGreaterThan(0)
    // Without it, each was drawn 26 px shorter than the height it was kept at, and shrank above the view as it neared.
    // Its Copy and ⋯ aren't drawn there (row-facts.ts): that doubled a long scroll up's style work.
    for (const answer of answers) expect(answer.querySelector('[data-reply-end]')).not.toBeNull()
  })

  test('the jump button, far back, lets go of the window and goes to the latest output', async () => {
    render()
    await layoutChanged()
    await serve()
    for (let step = 0; step < 60; step++) await scrollTo(Math.max(0, list().scrollTop - 1.5 * VIEW_PX))
    expect(chat().window).toBeDefined()
    const jump = container.querySelector<HTMLElement>('[aria-label="Scroll to bottom"]')!
    act(() => jump.click())
    await act(async () => {})
    render()
    await layoutChanged()
    expect(chat().window).toBeUndefined()
    // It glides the last stretch down once the latest part shows.
    await vi.waitFor(() => expect(list().scrollTop).toBe(list().scrollHeight - VIEW_PX), { timeout: SETTLE_MS })
    expect(rows().at(-1)!.textContent).toContain(`answer ${lastTurn()}`)
    expect(endOf(chat())).toBe(log.length)
  })

  test('scrolling back and forth by uneven steps: what you look at never moves, and no loading row stays once pages are in', async () => {
    render()
    await layoutChanged()
    await serve()
    // Erratic, but the same every run: legs up and down of 1 to 40 steps, each step a third of a screen to two screens.
    // Going down lets go of what's far above, and of the middle of the latest part, whose front becomes the window: its
    // rows are drawn again as the window's, while a page asked for above them is on its way.
    let seed = 1
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    const legs = Array.from({ length: 14 }, (_, i) => (i % 2 ? 1 : -1) * Math.ceil(next() * 40))
    for (const leg of legs) {
      for (let step = 0; step < Math.abs(leg); step++) {
        const target = Math.max(0, list().scrollTop + Math.sign(leg) * (0.3 + next() * 2) * VIEW_PX)
        act(() => {
          list().scrollTop = target
          list().dispatchEvent(new Event('scroll'))
        })
        const shown = inView()
        await serve()
        expect(inView()).toBe(shown)
        // Everything asked for has been answered: a loading row still there waits for a page nobody asked for.
        expect(content().querySelector('[data-loading-older]')).toBeNull()
      }
    }
  })

  test('KEEP_VIEWS is less than DROP_VIEWS, so a turn is never let go of and loaded again at once', () => {
    expect(KEEP_VIEWS).toBeLessThan(DROP_VIEWS)
  })
})

// A click on a bookmark (or a search match, or a quote) asks the view to show a message by its log entry (revealLater):
// it lands on that message, centred and highlighted, however often it's asked and wherever the message is.
describe('going to a message far back', { timeout: LONG_TEST_MS }, () => {
  const row = (entry: number) => content().querySelector<HTMLElement>(`[data-entry="${entry}"]`)
  /**
   * Asks for the message at entry, answers what the view loads for it, and lets a glide there finish. The highlight
   * goes again after FLASH_MS (1.6 s) of real time, which a busy computer can spend serving the pages, so this checks
   * that the row was lit, not that it still is. The view holds the message centred for as long, by performance.now():
   * here that moves on 16 ms with each frame drawn, so it's the same few frames however long the computer takes.
   */
  const goTo = async (entry: number) => {
    const from = performance.now()
    let frames = 0
    const tick = () => {
      frames++
      frame = requestAnimationFrame(tick)
    }
    let frame = requestAnimationFrame(tick)
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => from + frames * 16)
    const lit = new Set<string | null>()
    const watch = new MutationObserver((changes) => {
      for (const { target } of changes)
        if ((target as Element).hasAttribute('data-revealed')) lit.add((target as Element).getAttribute('data-entry'))
    })
    watch.observe(container, { subtree: true, attributes: true, attributeFilter: ['data-revealed'] })
    try {
      act(() => revealLater({ chatId: 'c1', entry }))
      await serve()
      await vi.waitFor(() => expect(lit).toContain(String(entry)), { timeout: SETTLE_MS })
      await vi.waitFor(() => expect(centred(entry)).toBe(true), { timeout: SETTLE_MS })
    } finally {
      watch.disconnect()
      cancelAnimationFrame(frame)
      clock.mockRestore()
    }
  }
  // The row's middle is in the middle of the view, or as near as the list's ends let it be.
  const centred = (entry: number) => {
    const el = row(entry)!
    const want = Math.max(0, Math.min(el.offsetTop + ROW_PX / 2 - VIEW_PX / 2, list().scrollHeight - VIEW_PX))
    return Math.abs(list().scrollTop - want) <= 1
  }

  test('lands on it again after the view went back down to the latest output', async () => {
    render()
    await layoutChanged()
    await serve()
    const entry = 600
    await goTo(entry)
    const jump = container.querySelector<HTMLElement>('[aria-label="Scroll to bottom"]')!
    act(() => jump.click())
    await act(async () => {})
    render()
    await layoutChanged()
    expect(chat().window).toBeUndefined()
    expect(row(entry)).toBeNull()
    // The same bookmark again: it used to ask for nothing, since it had asked for that page once before.
    await goTo(entry)
  })

  test('lands on a message just past the loaded window', async () => {
    render()
    await layoutChanged()
    await serve()
    await goTo(600)
    const past = endOf(chat().window!)
    expect(past).toBeLessThan(chat().from!)
    expect(row(past)).toBeNull()
    // Its page joins the window's end, so where the window starts doesn't change: it used to never look again.
    await goTo(past)
  })

  /**
   * A slow device: each page the view asks for is drawn only once the last one's highlight time is long over, but
   * before the view gives up on it. between runs after each page is in.
   */
  const serveSlowly = async (between: () => void) => {
    let now = performance.now()
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
    let pages = 0
    try {
      act(() => revealLater({ chatId: 'c1', entry: 600 }))
      for (let round = 0; round < 50; round++) {
        await act(async () => {})
        const asked = sent.filter((m): m is Extract<ClientMessage, { type: 'chat.history' }> => m.type === 'chat.history')
        sent = []
        if (!asked.length) return pages
        now += 2 * FLASH_MS
        for (const m of asked) state = reduce(state, answer(m))
        pages += asked.length
        render()
        await layoutChanged()
        between()
      }
      throw new Error('the view never stopped asking for pages')
    } finally {
      clock.mockRestore()
    }
  }

  test('the ↓ button, while a jump far back waits for its page, wins: no window opens and nothing in between loads', async () => {
    render()
    await layoutChanged()
    await serve()
    await scrollTo(list().scrollTop - 2 * VIEW_PX)
    act(() => revealLater({ chatId: 'c1', entry: 600 }))
    act(() => container.querySelector<HTMLElement>('[aria-label="Scroll to bottom"]')!.click())
    const asked = await serve()
    expect(asked.filter((m) => 'after' in m)).toEqual([{ type: 'chat.history', chatId: 'c1', after: 600 }])
    await vi.waitFor(() => expect(list().scrollTop).toBe(list().scrollHeight - VIEW_PX), { timeout: SETTLE_MS })
    expect(chat().window).toBeUndefined()
    // The same bookmark again still lands.
    await goTo(600)
  })

  test('a second jump, while the first waits for its page, goes only to the second', async () => {
    render()
    await layoutChanged()
    await serve()
    act(() => revealLater({ chatId: 'c1', entry: 600 }))
    act(() => revealLater({ chatId: 'c1', entry: 1200 }))
    await act(async () => {})
    const asked = await serve()
    const after = asked.flatMap((m) => ('after' in m ? [m.after] : []))
    expect(after.slice(0, 2)).toEqual([600, 1200])
    // Nothing around the first, and the second asked for once.
    expect(after.slice(2).every((entry) => entry > 1200)).toBe(true)
    await vi.waitFor(() => expect(centred(1200)).toBe(true), { timeout: SETTLE_MS })
    expect(row(600)).toBeNull()
  })

  test('a second jump to a message already loaded, while the first waits for its page, stays there', async () => {
    render()
    await layoutChanged()
    await serve()
    const near = log.length - PAGE
    act(() => revealLater({ chatId: 'c1', entry: 600 }))
    act(() => revealLater({ chatId: 'c1', entry: near }))
    await serve()
    await vi.waitFor(() => expect(centred(near)).toBe(true), { timeout: SETTLE_MS })
    expect(chat().window).toBeUndefined()
  })

  test('stays centred on it while the pages around it come in, however long after its highlight', async () => {
    render()
    await layoutChanged()
    await serve()
    const pages = await serveSlowly(() => expect(centred(600)).toBe(true))
    // The page about it, and more on both sides of it.
    expect(pages).toBeGreaterThan(3)
  })

  test('lets go of it at once when the user moves, with pages around it still on their way', async () => {
    render()
    await layoutChanged()
    await serve()
    let shown: string | null | undefined
    await serveSlowly(() => {
      if (shown !== undefined) return expect(inView()).toBe(shown)
      act(() => {
        list().scrollTop += 1.5 * ROW_PX
        list().dispatchEvent(new Event('scroll'))
      })
      shown = inView()
    })
    expect(shown).toBeDefined()
    expect(centred(600)).toBe(false)
  })

  test('lands on a message already on screen, centred', async () => {
    render()
    await layoutChanged()
    await serve()
    const entry = log.length - PAGE
    await goTo(entry)
  })
})

// Sending a message goes back down to the latest output, wherever the view was: it shows the message just sent, and
// the reply as it streams in under it.
describe('sending a message', { timeout: LONG_TEST_MS }, () => {
  /** Types text and presses Enter, as in the composer. */
  const typeAndSend = (text: string) => {
    const area = container.querySelector('textarea')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, text)
      area.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => {
      area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(sent.some((m) => m.type === 'chat.send' && m.text === text)).toBe(true)
    sent = sent.filter((m) => m.type !== 'chat.send')
  }
  /** What the core sends back for a message: the message, the turn running, and the reply's lines one by one. */
  const coreAnswers = async (text: string, lines: number) => {
    await act(async () => {})
    const steps: CoreMessage[] = [
      { type: 'chat.entry', chatId: 'c1', entry: { at, type: 'user.message', text } },
      { type: 'chat.status', chatId: 'c1', status: 'running' },
      ...Array.from({ length: lines }, (_, n): CoreMessage => ({
        type: 'chat.entry',
        chatId: 'c1',
        entry: { at, type: 'tool.started', toolId: `r${n}`, name: 'Bash', kind: 'shell', summary: `reply step ${n}`, input: {} },
      })),
    ]
    for (const step of steps) {
      state = reduce(state, step)
      render()
      await layoutChanged()
      await serve()
    }
  }
  const sentRow = (text: string) => rows().find((r) => r.dataset.itemKind === 'user' && r.textContent?.includes(text))
  /** The view comes to the end of the transcript, once a glide there has landed: what's newest is on screen. */
  const atLatest = () =>
    vi.waitFor(
      () => {
        const top = list().scrollTop
        const shows = (el: HTMLElement | undefined) => !!el && el.offsetTop >= top - 1 && el.offsetTop + ROW_PX <= top + VIEW_PX + 1
        expect(chat().window).toBeUndefined()
        expect(shows(sentRow('Next'))).toBe(true)
        expect(shows(rows().at(-1))).toBe(true)
      },
      { timeout: SETTLE_MS },
    )

  test('right after going to a message far back, shows the message sent and follows its reply', async () => {
    render()
    await layoutChanged()
    await serve()
    act(() => revealLater({ chatId: 'c1', entry: 600 }))
    await serve()
    await vi.waitFor(() => expect(content().querySelector('[data-entry="600"]')).not.toBeNull(), { timeout: SETTLE_MS })
    expect(chat().window).toBeDefined()
    // Sent at once, while the bookmarked message is still held in place and highlighted.
    typeAndSend('Next')
    await act(async () => {})
    render()
    await layoutChanged()
    await coreAnswers('Next', 12)
    expect(sentRow('Next')).toBeDefined()
    await atLatest()
  })

  test('while scrolled up in the latest output, shows the message sent and follows its reply', async () => {
    render()
    await layoutChanged()
    await serve()
    await scrollTo(Math.max(0, list().scrollTop - 3 * VIEW_PX))
    expect(chat().window).toBeUndefined()
    typeAndSend('Next')
    await act(async () => {})
    render()
    await layoutChanged()
    await coreAnswers('Next', 12)
    expect(sentRow('Next')).toBeDefined()
    await atLatest()
  })

  test('after going far back, older messages loading in before the sent message comes back do not take its place', async () => {
    render()
    await layoutChanged()
    await serve()
    act(() => revealLater({ chatId: 'c1', entry: 600 }))
    await serve()
    await vi.waitFor(() => expect(content().querySelector('[data-entry="600"]')).not.toBeNull(), { timeout: SETTLE_MS })
    typeAndSend('Next')
    await act(async () => {})
    render()
    await layoutChanged()
    // What the view asks for as it lands on the latest part arrives first.
    await serve()
    await coreAnswers('Next', 12)
    await atLatest()
  })

  test('a page of older messages loading in before the sent message comes back does not take its place', async () => {
    render()
    await layoutChanged()
    await serve()
    // At the top: the page before it is asked for, and answered only once the message is sent.
    act(() => {
      list().scrollTop = 0
      list().dispatchEvent(new Event('scroll'))
    })
    await act(async () => {})
    expect(sent.some((m) => m.type === 'chat.history')).toBe(true)
    const from = chat().from
    typeAndSend('Next')
    await serve()
    expect(chat().from).toBeLessThan(from!)
    await coreAnswers('Next', 12)
    await atLatest()
  })

  test('sent while a jump far back still waits for its page, the page landing does not pull the view back up', async () => {
    render()
    await layoutChanged()
    await serve()
    // Far enough back to need its page, and no farther: every page from there to the latest is asked for after the send.
    act(() => revealLater({ chatId: 'c1', entry: log.length - 10 * PAGE }))
    await act(async () => {})
    expect(sent.some((m) => m.type === 'chat.history')).toBe(true)
    typeAndSend('Next')
    await serve()
    await coreAnswers('Next', 12)
    await atLatest()
  })

  test('sent while a jump far back still waits for its page, asks for no page in between', async () => {
    render()
    await layoutChanged()
    await serve()
    act(() => revealLater({ chatId: 'c1', entry: 600 }))
    await act(async () => {})
    typeAndSend('Next')
    const asked = await serve()
    // The jump's own page, asked for before the send, and none after it: it made 38 requests, one after another.
    expect(asked.filter((m) => 'after' in m)).toEqual([{ type: 'chat.history', chatId: 'c1', after: 600 }])
    expect(chat().window).toBeUndefined()
    await coreAnswers('Next', 12)
    await atLatest()
  })
})
