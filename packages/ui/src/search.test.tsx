// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, SearchHit } from '@kothar/core/shared'
import { ago, centreIn, paletteResults, revealIn, SEARCH_DEBOUNCE_MS, SearchPalette, takeReveal } from './search.tsx'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const chat = (change: Partial<ChatView>): ChatView => ({
  id: 'c1',
  name: 'demo',
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
  ...change,
})

const HOME = chat({ id: 'main', name: 'Home', extension: 'home', doneAt: '2026-03-01T00:00:00Z' })
const WEB = chat({ id: 'web', name: 'Website', doneAt: '2026-03-03T00:00:00Z' })
const API = chat({ id: 'api', name: 'API server', wroteAt: '2026-03-02T00:00:00Z' })
const SUB = chat({ id: 'sub', name: 'Website worker', parentId: 'web', worker: true, doneAt: '2026-03-04T00:00:00Z' })
const CHATS = [HOME, WEB, API, SUB]
const hit = (chatId: string, nth = 0): SearchHit => ({
  chatId,
  at: '2026-03-02T12:00:00Z',
  kind: 'text',
  snippet: 'the web deploy is done',
  match: { start: 4, length: 3 },
  nth,
  entry: nth,
})

test('with no query it lists recent chats, the open one last, and never workers', () => {
  expect(paletteResults(CHATS, 'web', '', undefined).map((r) => r.chat.id)).toEqual(['api', 'main', 'web'])
})

test('with a query, names come first (prefix matches first), then message hits', () => {
  const results = paletteResults(CHATS, '', 'web', [hit('api'), hit('gone')])
  expect(results.map((r) => [r.chat.id, !!r.hit])).toEqual([
    ['web', false],
    ['api', true],
  ])
  expect(paletteResults(CHATS, '', 'SERVER', undefined).map((r) => r.chat.id)).toEqual(['api'])
})

test('messages are grouped by chat, best chats first: a name match, then the most matches, then the newest', () => {
  const at = (chatId: string, when: string, nth: number): SearchHit => ({ ...hit(chatId, nth), at: when })
  // The core's order: newest first, chats interleaved.
  const hits = [
    at('main', '2026-03-05T00:00:00Z', 0),
    at('api', '2026-03-04T00:00:00Z', 0),
    at('web', '2026-03-03T00:00:00Z', 0),
    at('api', '2026-03-02T00:00:00Z', 1),
    at('main', '2026-03-01T00:00:00Z', 1),
    at('api', '2026-02-28T00:00:00Z', 2),
  ]
  const results = paletteResults(CHATS, '', 'web', hits)
  // Website's name matches, so it leads: its own row (which opens the chat), then its messages under it, needing no
  // heading; then API server with three matches, then Home with two. Each chat's messages stay newest first, and only a
  // group's first row heads it.
  expect(results.map((r) => [r.chat.id, r.hit?.nth ?? null, !!r.heads])).toEqual([
    ['web', null, false],
    ['web', 0, false],
    ['api', 0, true],
    ['api', 1, false],
    ['api', 2, false],
    ['main', 0, true],
    ['main', 1, false],
  ])
  // A chat with as many matches as another but newer ones comes first.
  const tied = paletteResults(CHATS, '', 'zzz', [at('main', '2026-03-01T00:00:00Z', 0), at('api', '2026-03-02T00:00:00Z', 0)])
  expect(tied.map((r) => r.chat.id)).toEqual(['api', 'main'])
})

test('ago reads short', () => {
  const now = Date.parse('2026-03-10T12:00:00Z')
  expect(ago('2026-03-10T11:59:30Z', now)).toBe('just now')
  expect(ago('2026-03-10T11:55:00Z', now)).toBe('5m')
  expect(ago('2026-03-10T09:00:00Z', now)).toBe('3h')
  expect(ago('2026-03-08T12:00:00Z', now)).toBe('2d')
})

let root: Root
let container: HTMLElement
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

function render(props: Partial<Parameters<typeof SearchPalette>[0]>, sent: ClientMessage[], selected: string[], closed: number[]) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <SearchPalette
              open
              close={() => closed.push(1)}
              chats={CHATS}
              selectedId="web"
              connected
              send={(m) => sent.push(m)}
              select={(id) => selected.push(id)}
              {...props}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const input = () => document.querySelector('input[aria-label="Search"]') as HTMLInputElement
const options = () => [...document.querySelectorAll('[role="option"]')]
const selectedOption = () => options().findIndex((o) => o.getAttribute('aria-selected') === 'true')
const key = (k: string) =>
  act(() => void input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })))
const type = (value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setter.call(input(), value)
    input().dispatchEvent(new Event('input', { bubbles: true }))
  })
}

test('a space is dated by when the user last wrote to it, as the sidebar sorts it, not when it last answered or was read', () => {
  const day = 86_400_000
  const at = (days: number) => new Date(Date.now() - days * day).toISOString()
  const written = chat({ id: 'new', name: 'Shop', wroteAt: at(0), doneAt: at(5), readAt: at(5) })
  const answered = chat({ id: 'old', name: 'Blog', wroteAt: at(9), doneAt: at(1), readAt: at(1) })
  expect(paletteResults([answered, written], '', '', undefined).map((r) => r.chat.id)).toEqual(['new', 'old'])
  render({ chats: [answered, written], selectedId: '' }, [], [], [])
  expect(options().map((r) => r.textContent)).toEqual([expect.stringMatching(/Shop.*just now/), `Blog${ago(answered.wroteAt!)}`])
})

test('arrows move through results, wrapping, and Enter opens one', () => {
  const sent: ClientMessage[] = []
  const selected: string[] = []
  const closed: number[] = []
  render({}, sent, selected, closed)
  expect(options().map((o) => o.textContent)).toHaveLength(3)
  expect(selectedOption()).toBe(0)
  key('ArrowDown')
  expect(selectedOption()).toBe(1)
  key('ArrowUp')
  key('ArrowUp')
  expect(selectedOption()).toBe(2)
  key('ArrowDown')
  key('Enter')
  expect(selected).toEqual(['api'])
  expect(closed).toHaveLength(1)
})

test('typing searches the core once, after a pause, and shows its hits with the match marked', () => {
  const sent: ClientMessage[] = []
  const selected: string[] = []
  render({}, sent, selected, [])
  type('we')
  type('web')
  expect(sent).toEqual([])
  act(() => vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS))
  expect(sent).toEqual([{ type: 'search', id: 1, query: 'web' }])
  expect(document.body.textContent).toContain('Searching messages…')

  // An answer to an older request is ignored.
  render({ search: { id: 0, query: 'web', hits: [hit('main')] } }, sent, selected, [])
  expect(options()).toHaveLength(1)
  render({ search: { id: 1, query: 'web', hits: [hit('api', 2)] } }, sent, selected, [])
  expect(options().map((o) => o.textContent)).toHaveLength(2)
  expect(document.querySelector('mark')!.textContent).toBe('web')
  key('ArrowDown')
  key('Enter')
  expect(selected).toEqual(['api'])
  expect(takeReveal('api')).toEqual({ chatId: 'api', query: 'web', nth: 2, entry: 2 })
  expect(takeReveal('api')).toBeNull()
})

test('a plan’s card is opened by its place in the chat, not by words it may not draw', () => {
  const sent: ClientMessage[] = []
  const selected: string[] = []
  render({}, sent, selected, [])
  type('deploy')
  act(() => vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS))
  render({ search: { id: 1, query: 'deploy', hits: [{ ...hit('api', 0), kind: 'card', entry: 9 }] } }, sent, selected, [])
  key('Enter')
  expect(selected).toEqual(['api'])
  expect(takeReveal('api')).toEqual({ chatId: 'api', entry: 9 })
})

test('each chat’s matches sit under its name, a heading the arrows pass over, and ↑↓ still walk every match in order', () => {
  const sent: ClientMessage[] = []
  const selected: string[] = []
  render({}, sent, selected, [])
  type('deploy')
  act(() => vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS))
  const hits = [hit('api', 0), hit('main', 0), hit('api', 1)]
  render({ search: { id: 1, query: 'deploy', hits } }, sent, selected, [])
  const headings = [...document.querySelectorAll('[data-palette-group]')]
  expect(headings.map((h) => h.textContent)).toEqual(['API server', 'Home'])
  // Headings aren't options: the arrows only land on matches, API server's two, then Home's.
  expect(headings.every((h) => h.getAttribute('role') === 'presentation')).toBe(true)
  expect(options().map((o) => o.getAttribute('data-palette-hit'))).toEqual(['api', 'api', 'main'])
  // A match under its heading shows its line, not the chat's name again (only screen readers hear it).
  const first = options()[0]!
  expect(first.querySelector('.sr-only')!.textContent).toBe('API server: ')
  expect(first.textContent!.replace('API server: ', '')).not.toContain('API server')
  key('ArrowDown')
  key('ArrowDown')
  expect(selectedOption()).toBe(2)
  key('Enter')
  expect(selected).toEqual(['main'])
})

test('a space whose name matches stays its own row as its messages’ matches come in, so Enter opens the space', () => {
  const sent: ClientMessage[] = []
  const selected: string[] = []
  render({}, sent, selected, [])
  type('website')
  // Before the core answers: the name's row, picked.
  expect(options().map((o) => o.textContent)).toEqual([expect.stringContaining('Website')])
  act(() => vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS))
  // The answer adds Website's own messages: the row the user was about to press Enter on is still first, and still the
  // space, not one of its old messages.
  const hits = [{ ...hit('web', 0), snippet: 'the website deploy is done', match: { start: 4, length: 7 } }]
  render({ search: { id: 1, query: 'website', hits } }, sent, selected, [])
  expect(options().map((o) => o.getAttribute('data-palette-hit'))).toEqual([null, 'web'])
  // The space's own row names it, so no heading repeats the name over its messages.
  expect(document.querySelectorAll('[data-palette-group]')).toHaveLength(0)
  key('Enter')
  expect(selected).toEqual(['web'])
  // Opened as the space, at its newest, not scrolled back to a message.
  expect(takeReveal('web')).toBeNull()
})

test('says when nothing matches', () => {
  const sent: ClientMessage[] = []
  render({}, sent, [], [])
  type('zzz')
  act(() => vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS))
  render({ search: { id: 1, query: 'zzz', hits: [] } }, sent, [], [])
  expect(document.body.textContent).toContain('Nothing matches')
})

test('revealIn picks the nth matching message, or the last one shown', () => {
  const list = document.createElement('div')
  list.innerHTML = `
    <div data-item-kind="user">deploy it</div>
    <div data-item-kind="steps">deploy step</div>
    <div data-item-kind="text">Deploy   done</div>`
  expect(revealIn(list, { chatId: 'x', query: 'deploy', nth: 1 })).toBe(true)
  expect(list.children[2]!.hasAttribute('data-revealed')).toBe(true)
  expect(revealIn(list, { chatId: 'x', query: 'deploy', nth: 9 })).toBe(true)
  expect(revealIn(list, { chatId: 'x', query: 'nope', nth: 0 })).toBe(false)
})

test('centring a revealed row scrolls only its own scroller, not the window', () => {
  const scroller = document.createElement('div')
  scroller.style.overflowY = 'auto'
  const row = document.createElement('div')
  scroller.append(row)
  document.body.append(scroller)
  Object.defineProperties(scroller, {
    scrollHeight: { value: 5000 },
    clientHeight: { value: 400 },
    scrollTop: { value: 1000, writable: true },
  })
  scroller.getBoundingClientRect = () => ({ top: 50, height: 400 }) as DOMRect
  row.getBoundingClientRect = () => ({ top: 850, height: 100 }) as DOMRect
  const scrollTo = vi.fn()
  scroller.scrollTo = scrollTo as typeof scroller.scrollTo
  const intoView = vi.fn()
  row.scrollIntoView = intoView
  centreIn(row)
  // 1000 + (850 - 50) - (400 - 100) / 2
  expect(scrollTo).toHaveBeenCalledWith({ top: 1650 })
  expect(intoView).not.toHaveBeenCalled()
  scroller.remove()
})

test('a name or snippet in Arabic or Hebrew is cut at its own end, and still starts where the rows do', () => {
  render({}, [], [], [])
  const names = [...document.querySelectorAll('[data-palette-name]')]
  expect(names).toHaveLength(3)
  for (const name of names) {
    expect(name.getAttribute('dir')).toBe('auto')
    expect(name.classList).toContain('text-left')
  }
})
