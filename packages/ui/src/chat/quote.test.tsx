// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Chat } from '../chat.tsx'
import type { ClientMessage } from '@kothar/core/shared'
import type { ChatView, Item } from '../state.ts'
import { placeQuote, quoteBlock, quoted, splitQuotes, withQuotes } from './quote.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

describe('quoteBlock', () => {
  test('puts > before every line and ends with a blank line', () => {
    expect(quoteBlock('one\ntwo')).toBe('> one\n> two\n\n')
  })
  test('keeps blank lines inside as bare >, and drops trailing whitespace and blank ends', () => {
    expect(quoteBlock('\n  \nfirst  \n\nsecond\t\n\n')).toBe('> first\n>\n> second\n\n')
  })
  test('nothing for whitespace only', () => {
    expect(quoteBlock(' \n\t ')).toBe('')
  })
})

describe('withQuotes', () => {
  test('no quotes: just what was typed', () => {
    expect(withQuotes([], 'hi')).toBe('hi')
  })
  test('each quote its own blockquote block before the text, as the box used to write them', () => {
    expect(withQuotes([{ text: 'a' }, { text: 'one\ntwo' }], 'my note')).toBe('> a\n\n> one\n> two\n\nmy note')
  })
  test('quotes alone, without trailing blank lines', () => {
    expect(withQuotes([{ text: 'a' }], '  ')).toBe('> a')
  })
})

describe('splitQuotes', () => {
  test('takes apart what withQuotes made', () => {
    expect(splitQuotes(withQuotes([{ text: 'a' }, { text: 'one\n\ntwo' }], 'my note\n> later'))).toEqual({
      quotes: ['a', 'one\n\ntwo'],
      rest: 'my note\n> later',
    })
  })
  test('a message of quotes only, and one without any', () => {
    expect(splitQuotes('> a')).toEqual({ quotes: ['a'], rest: '' })
    expect(splitQuotes('hello\n> not leading')).toEqual({ quotes: [], rest: 'hello\n> not leading' })
  })
})

test('quoted: the same passage, however it was spaced', () => {
  expect(quoted([{ text: 'It reads  \n' }], '\nIt reads')).toBe(true)
  expect(quoted([{ text: 'It reads' }], 'It read')).toBe(false)
})

describe('placeQuote', () => {
  const size = { width: 80, height: 28 }
  const view = { top: 50, width: 450, height: 800 }
  test('above the first line, centred on it', () => {
    const place = placeQuote({ top: 300, left: 100, width: 100 }, { bottom: 340, left: 100, width: 50 }, size, view)
    expect(place).toEqual({ x: 150, y: 300 - 6 - 28, below: false })
  })
  test('below the last line when there is no room above', () => {
    const place = placeQuote({ top: 60, left: 100, width: 100 }, { bottom: 120, left: 100, width: 40 }, size, view)
    expect(place).toEqual({ x: 120, y: 126, below: true })
  })
  test('kept inside the window at both sides', () => {
    expect(placeQuote({ top: 300, left: 0, width: 4 }, { bottom: 320, left: 0, width: 4 }, size, view).x).toBe(48)
    expect(placeQuote({ top: 300, left: 440, width: 10 }, { bottom: 320, left: 440, width: 10 }, size, view).x).toBe(402)
  })
})

let root: Root
let container: HTMLElement

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  HTMLElement.prototype.scrollTo = vi.fn()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  window.getSelection()?.removeAllRanges()
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const ITEMS: Item[] = [
  { kind: 'user', text: 'What does it do?' },
  { kind: 'text', text: 'It reads the file.\n\n```\nline one\nline two\n```' },
]

function render(chat: Partial<ChatView> = {}, send: (m: ClientMessage) => void = () => {}) {
  const view: ChatView = {
    id: 'c1',
    name: 'demo',
    folders: [],
    files: [],
    engine: 'fake',
    archived: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    status: 'idle',
    items: ITEMS,
    draft: '',
    queue: [],
    ...chat,
  }
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <Chat
              chat={view}
              chats={[view]}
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

const quoteButton = () => document.querySelector<HTMLButtonElement>('[data-quote-selection]')
const box = () => container.querySelector<HTMLTextAreaElement>('textarea')!

/** Selects all of `node`'s text, as a drag or Shift+arrows would, and lets the page hear of it. */
function select(node: Node, start?: number, end?: number) {
  const range = document.createRange()
  if (start === undefined) range.selectNodeContents(node)
  else {
    range.setStart(node, start)
    range.setEnd(node, end ?? start)
  }
  act(() => {
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  })
}
const textNode = (text: string) => {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.textContent?.includes(text)) return node
  throw new Error(`no text ${text}`)
}

const cards = (within: ParentNode = container.querySelector('[data-composer]')!) =>
  [...within.querySelectorAll('[data-quote-card]:not([data-leaving]) [data-quote-text]')].map((el) => el.textContent!.replace(/^Quote: /, ''))
const type = (text: string) =>
  act(() => {
    const input = box()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const key = (target: Element, key: string) =>
  act(() => void target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))

test('selecting text in a reply shows Quote; clicking adds a card above the box, which stays empty and focused', () => {
  render()
  expect(quoteButton()).toBeNull()
  const node = textNode('It reads the file.')
  select(node, 3, 18)
  expect(quoteButton()?.textContent).toMatch(/^Quote/)
  act(() => quoteButton()!.click())
  expect(cards()).toEqual(['reads the file.'])
  expect(box().value).toBe('')
  expect(document.activeElement).toBe(box())
  expect(window.getSelection()!.isCollapsed).toBe(true)
  expect(quoteButton()).toBeNull()
})

test('what is typed stays as it is; quotes stack as cards, and the same passage is not added twice', () => {
  render()
  type('my thoughts')
  select(textNode('What does it do?'))
  act(() => quoteButton()!.click())
  select(textNode('It reads'), 0, 8)
  act(() => quoteButton()!.click())
  select(textNode('It reads'), 0, 8)
  act(() => quoteButton()!.click())
  expect(box().value).toBe('my thoughts')
  expect(cards()).toEqual(['What does it do?', 'It reads'])
})

test('a multi-line selection shows as one flowing card', () => {
  render()
  select(textNode('line one'))
  act(() => quoteButton()!.click())
  expect(cards()).toEqual(['line one line two'])
})

test('sending gives the agent the quotes as blockquotes before the text, then clears the cards', () => {
  const sent: ClientMessage[] = []
  render({}, (m) => sent.push(m))
  select(textNode('It reads'), 0, 8)
  act(() => quoteButton()!.click())
  type('why?')
  key(box(), 'Enter')
  expect(sent.find((m) => m.type === 'chat.send')).toMatchObject({ text: '> It reads\n\nwhy?' })
  expect(cards()).toEqual([])
  expect(localStorage.getItem('kothar.draftQuotes')).toBeNull()
})

test('a quote alone can be sent', () => {
  const sent: ClientMessage[] = []
  render({}, (m) => sent.push(m))
  select(textNode('It reads'), 0, 8)
  act(() => quoteButton()!.click())
  key(box(), 'Enter')
  expect(sent.find((m) => m.type === 'chat.send')).toMatchObject({ text: '> It reads' })
})

test('Backspace in an empty box takes back the last quote; Delete on a focused card removes it', () => {
  render()
  select(textNode('What does it do?'))
  act(() => quoteButton()!.click())
  select(textNode('It reads'), 0, 8)
  act(() => quoteButton()!.click())
  type('x')
  key(box(), 'Backspace')
  expect(cards()).toEqual(['What does it do?', 'It reads'])
  type('')
  key(box(), 'Backspace')
  expect(cards()).toEqual(['What does it do?'])
  const card = container.querySelector<HTMLButtonElement>('[data-composer] [data-quote-open]')!
  act(() => card.focus())
  key(card, 'Delete')
  expect(cards()).toEqual([])
  expect(document.activeElement).toBe(box())
})

test('the × removes a card', () => {
  render()
  select(textNode('It reads'), 0, 8)
  act(() => quoteButton()!.click())
  act(() => container.querySelector<HTMLButtonElement>('[data-quote-remove]')!.click())
  expect(cards()).toEqual([])
})

test('quotes are kept with the draft, across a chat switch or a reload', () => {
  render()
  select(textNode('It reads'), 0, 8)
  act(() => quoteButton()!.click())
  act(() => root.unmount())
  root = createRoot(container)
  render()
  expect(cards()).toEqual(['It reads'])
})

test('quoting while a turn runs just adds the card', () => {
  render({ status: 'running' })
  select(textNode('It reads'), 0, 8)
  act(() => quoteButton()!.click())
  expect(cards()).toEqual(['It reads'])
})

test('a sent message shows its quotes as cards above its text, and a card shows the message it came from', () => {
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    callback(0)
    return 0
  })
  render({
    items: [
      { kind: 'user', text: 'What does it do?', entry: 0 },
      { kind: 'text', text: 'It reads the file.', entry: 1 },
      { kind: 'user', text: '> It reads the file.\n\nwhy?', entry: 2 },
    ],
  })
  const sentRow = container.querySelector<HTMLElement>('[data-entry="2"]')!
  expect(cards(sentRow)).toEqual(['It reads the file.'])
  expect(sentRow.textContent).not.toContain('> It reads')
  expect(sentRow.textContent).toContain('why?')
  act(() => sentRow.querySelector<HTMLButtonElement>('[data-quote-open]')!.click())
  expect(container.querySelector('[data-entry="1"]')!.hasAttribute('data-revealed')).toBe(true)
})

test('a card in the box shows the message it was quoted from', () => {
  render({ items: [{ kind: 'user', text: 'What does it do?', entry: 0 }, { kind: 'text', text: 'It reads the file.', entry: 1 }] })
  select(textNode('It reads'), 0, 8)
  act(() => quoteButton()!.click())
  act(() => container.querySelector<HTMLButtonElement>('[data-composer] [data-quote-open]')!.click())
  expect(container.querySelector('[data-entry="1"]')!.hasAttribute('data-revealed')).toBe(true)
})

test('no Quote for a selection outside the transcript, or a whitespace-only one', () => {
  render()
  const outside = document.body.appendChild(document.createElement('p'))
  outside.textContent = 'Somewhere else'
  select(outside)
  expect(quoteButton()).toBeNull()
  // From the transcript into somewhere else.
  const range = document.createRange()
  range.setStart(textNode('It reads'), 0)
  range.setEnd(outside.firstChild!, 4)
  act(() => {
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  })
  expect(quoteButton()).toBeNull()
  select(textNode('It reads'), 2, 3)
  expect(quoteButton()).toBeNull()
})

test('Escape hides it, and so does the selection collapsing', () => {
  render()
  const node = textNode('It reads')
  select(node, 0, 8)
  expect(quoteButton()).not.toBeNull()
  act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
  expect(quoteButton()).toBeNull()
  // The same selection stays dismissed; a new one shows it again.
  act(() => document.dispatchEvent(new Event('selectionchange')))
  expect(quoteButton()).toBeNull()
  select(node, 0, 6)
  expect(quoteButton()).not.toBeNull()
  select(node, 2, 2)
  expect(quoteButton()).toBeNull()
})

test('the same text selected again with the mouse after Escape shows Quote again', () => {
  vi.useFakeTimers()
  render()
  const node = textNode('It reads')
  select(node, 0, 8)
  act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
  expect(quoteButton()).toBeNull()
  act(() => node.parentElement!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
  select(node, 0, 8)
  act(() => {
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    vi.runAllTimers()
  })
  expect(quoteButton()).not.toBeNull()
  vi.useRealTimers()
})

test('pressing the button keeps the selection; dragging a selection waits for the mouse to come up', () => {
  vi.useFakeTimers()
  render()
  select(textNode('It reads'), 0, 8)
  const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
  act(() => quoteButton()!.dispatchEvent(press))
  expect(press.defaultPrevented).toBe(true)
  expect(quoteButton()).not.toBeNull()
  act(() => textNode('It reads').parentElement!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
  select(textNode('It reads'), 0, 5)
  expect(quoteButton()).toBeNull()
  act(() => {
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    vi.runAllTimers()
  })
  expect(quoteButton()).not.toBeNull()
  vi.useRealTimers()
})

test('no Quote in an archived chat, where the box takes no text', () => {
  render({ archived: true })
  select(textNode('It reads'), 0, 8)
  expect(quoteButton()).toBeNull()
})

// Reading the selection makes the browser lay the page out on the spot, so scrolls must not do it for nothing.
// jsdom sends selectionchange a task after the selection changes: let those land before counting reads.
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve))))

test('scrolling with nothing selected never reads the selection', () => {
  render()
  const read = vi.spyOn(window, 'getSelection')
  const frames = vi.spyOn(window, 'requestAnimationFrame')
  act(() => {
    for (let i = 0; i < 20; i++) container.querySelector('[role="feed"]')!.parentElement!.dispatchEvent(new Event('scroll'))
  })
  expect(read).not.toHaveBeenCalled()
  expect(frames).not.toHaveBeenCalled()
})

test('while Quote shows, the button follows a scroll once a frame', async () => {
  render()
  select(textNode('It reads the file.'), 3, 18)
  await settle()
  expect(quoteButton()).not.toBeNull()
  const pending: FrameRequestCallback[] = []
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => pending.push(callback))
  const read = vi.spyOn(window, 'getSelection')
  act(() => {
    for (let i = 0; i < 5; i++) document.dispatchEvent(new Event('scroll'))
  })
  expect(pending).toHaveLength(1)
  expect(read).not.toHaveBeenCalled()
  act(() => pending.shift()!(0))
  expect(read).toHaveBeenCalledTimes(1)
  expect(quoteButton()).not.toBeNull()
})

test('once the selection is gone, scrolling stops reading it', async () => {
  render()
  select(textNode('It reads the file.'), 3, 18)
  act(() => {
    window.getSelection()!.removeAllRanges()
    document.dispatchEvent(new Event('selectionchange'))
  })
  await settle()
  expect(quoteButton()).toBeNull()
  const read = vi.spyOn(window, 'getSelection')
  act(() => {
    for (let i = 0; i < 5; i++) document.dispatchEvent(new Event('scroll'))
  })
  expect(read).not.toHaveBeenCalled()
})

test('with nothing selected, a streamed chunk never measures the transcript for the Quote button', () => {
  render({ status: 'running', items: [...ITEMS, { kind: 'text', text: 'Some' }] })
  const list = container.querySelector<HTMLElement>('[data-transcript-scroller]')!
  const measured = vi.spyOn(Element.prototype, 'getBoundingClientRect')
  const ofList = () => measured.mock.contexts.filter((node) => node === list).length
  for (const text of ['Some words', 'Some words arrive', 'Some words arrive one by one']) {
    render({ status: 'running', items: [...ITEMS, { kind: 'text', text }] })
  }
  expect(ofList()).toBe(0)
  // Once text is selected, the button is placed within the transcript's box as before.
  select(textNode('It reads the file.'), 3, 18)
  expect(quoteButton()).not.toBeNull()
  expect(ofList()).toBeGreaterThan(0)
  measured.mockRestore()
})
