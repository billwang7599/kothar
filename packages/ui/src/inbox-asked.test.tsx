// @vitest-environment jsdom
// What's asked from the Inbox's message box has a row at once, which becomes the answer.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ChatEntry, ClientMessage, LastTurn } from '@kothar/core/shared'
import { outbox } from './chat/outbox.ts'
import { resetDraftsForTests } from './drafts.ts'
import { askedHears, askedNotSent, askingOf, forgetAsked } from './inbox-asked.ts'
import { InboxList } from './inbox-list.tsx'
import { setInboxTo } from './inbox-to.ts'
import { inboxEntries } from './inbox.ts'
import { initialState, reduce, type Action, type ChatView, type State } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
Element.prototype.scrollIntoView ??= () => {}

const info = (id: string, more: object = {}) => ({ id, name: id[0]!.toUpperCase() + id.slice(1), folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T12:00:00.000Z', ...more })
const space = (id: string, more: object = {}) => ({ ...info(id), status: 'idle', items: [], entries: [], from: 0, draft: '', queue: [], ...more }) as unknown as ChatView

let root: Root
let host: HTMLDivElement
let sent: ClientMessage[]
let opened: string[]
let state: State

// The window in small: its state, and what main.tsx does with each message.
const paint = () =>
  root.render(
    <LazyMotion features={domAnimation} strict>
      <MotionConfig transition={{ duration: 0 }} reducedMotion="always">
        <Tooltip.Provider delayDuration={0}>
          <InboxList loaded newSpace={() => {}} chats={state.chats} extensions={[]} connected send={(m) => sent.push(m)} select={(id) => opened.push(id)} />
        </Tooltip.Provider>
      </MotionConfig>
    </LazyMotion>,
  )
const hear = (...actions: object[]) =>
  act(() => {
    for (const action of actions) {
      state = reduce(state, action as Action)
      askedHears(action as Action, () => state.chats)
    }
    paint()
  })
const show = (chats: ChatView[]) => {
  state = { ...initialState, loaded: true, chats }
  act(paint)
}
beforeEach(() => {
  sent = []
  opened = []
  setInboxTo()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  for (const id of ['main', 'shop']) act(() => forgetAsked(id))
  act(() => outbox.all().forEach((h) => outbox.drop(h.id)))
  resetDraftsForTests()
  localStorage.clear()
  sessionStorage.clear()
  vi.restoreAllMocks()
})

const box = () => host.querySelector<HTMLTextAreaElement>('[data-inbox-compose] textarea')!
const type = (text: string) =>
  act(() => {
    box().focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), text)
    box().dispatchEvent(new Event('input', { bubbles: true }))
  })
/** Sends it from the box, to the space the box is on; the id it went with. */
const ask = (text: string) => {
  type(text)
  act(() => void box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  return (sent.findLast((m) => m.type === 'chat.send') as { id: string }).id
}
const rows = () => [...host.querySelectorAll<HTMLElement>('[data-inbox-group="Replies"] [data-inbox-of]')]
const row = () => rows()[0]!
const head = () => row().querySelector<HTMLButtonElement>('[data-inbox-row]')!
const end = () => row().querySelector('[data-asking]')?.textContent
const words = () => row().querySelector('[data-inbox-line]')!.textContent
const isOpen = () => head().getAttribute('aria-expanded') === 'true'
const button = (name: string) => [...row().querySelectorAll('button')].find((b) => b.textContent === name)

let minute = 0
const at = () => `2030-01-01T00:${String(++minute).padStart(2, '0')}:00.000Z`
const said = (chatId: string, text: string, sent?: string, more: object = {}) => ({ type: 'chat.entry', chatId, entry: { type: 'user.message', at: at(), text, ...(sent && { sent }), ...more } as ChatEntry })
const status = (chatId: string, now: string, more: object = {}) => ({ type: 'chat.status', chatId, status: now, ...more })
const starts = (id: string, text: string, chatId = 'main') => [said(chatId, text, id), status(chatId, 'running')]
const ends = (lastTurn: LastTurn, chatId = 'main', more: object = {}) => [status(chatId, 'idle'), { type: 'chat.updated', chat: info(chatId, { doneAt: at(), lastTurn, ...more }) }]

test('a quiet row from the moment it’s sent, and the same row becomes the answer, open', () => {
  show([space('main'), space('shop')])
  const id = ask('Which port?')
  expect(rows()).toHaveLength(1)
  expect(head().textContent).toBe('Main,Which port?, Working…')
  expect(isOpen()).toBe(false)
  const before = row()
  hear(...starts(id, 'Which port?'))
  expect(end()).toBe('Working…')
  // It isn't something that waits on the user.
  expect(inboxEntries(state.chats)).toEqual([])
  hear(...ends({ asked: 'Which port?', answer: '4318' }))
  expect(rows()).toEqual([before])
  expect(end()).toBeUndefined()
  expect(isOpen()).toBe(true)
  expect(row().querySelector('[data-reply-answer]')!.textContent).toContain('4318')
  // They are still where they were.
  expect(document.activeElement).toBe(box())
})

test('opened, it has what was asked and Open chat; it stays open as the answer comes, and focus stays in it', () => {
  show([space('main')])
  const id = ask('Which port?')
  act(() => head().click())
  expect(row().querySelector('[data-reply-asked]')!.textContent).toBe('You askedWhich port?')
  expect(row().querySelector('textarea')).toBeNull()
  act(() => button('Open chat')!.click())
  expect(opened).toEqual(['main'])
  // Nothing to have read yet: it's still here on the way back.
  expect(sent.some((m) => m.type === 'chat.read')).toBe(false)
  expect(end()).toBe('Working…')
  act(() => button('Open chat')!.focus())
  hear(...starts(id, 'Which port?'), ...ends({ asked: 'Which port?', answer: '4318' }))
  expect(isOpen()).toBe(true)
  expect(document.activeElement).toBe(head())
})

test('the answer doesn’t open under someone writing, nor over a row that’s open', () => {
  show([space('main'), space('shop', { doneAt: '2026-01-02T00:00:00.000Z', lastTurn: { asked: 'x', answer: 'Sold out.' } })])
  const shop = () => host.querySelector<HTMLElement>('[data-inbox-of="shop"] [data-inbox-row]')!
  const main = () => host.querySelector<HTMLElement>('[data-inbox-of="main"] [data-inbox-row]')!
  expect(shop().getAttribute('aria-expanded')).toBe('true')
  hear(...starts(ask('One'), 'One'), ...ends({ asked: 'One', answer: 'Yes.' }))
  expect([shop(), main()].map((r) => r.getAttribute('aria-expanded'))).toEqual(['true', 'false'])
  act(() => shop().click())
  const id = ask('Two')
  type('Half a th')
  hear(...starts(id, 'Two'), ...ends({ asked: 'Two', answer: 'No.' }))
  expect([shop(), main()].map((r) => r.getAttribute('aria-expanded'))).toEqual(['false', 'false'])
  type('')
  hear()
  expect(main().getAttribute('aria-expanded')).toBe('false')
})

test('nor over what they read: with the keys on another row, or scrolled down among them, it stays closed', () => {
  const old = (id: string, minute: number) => space(id, { doneAt: `2026-01-02T00:0${minute}:00.000Z`, lastTurn: { asked: 'x', answer: 'Sold out.' } })
  const spaces = () => [space('main'), old('shop', 1), old('blog', 2)]
  const main = () => host.querySelector<HTMLElement>('[data-inbox-of="main"] [data-inbox-row]')!
  const shop = () => host.querySelector<HTMLElement>('[data-inbox-of="shop"] [data-inbox-row]')!
  const list = () => host.querySelector<HTMLElement>('[data-inbox]')!
  /** Whether an answer opened, asked for from the box and come once the user is where `go` takes them. */
  const opensAfter = (go: () => void) => {
    act(() => root.unmount())
    root = createRoot(host)
    show(spaces())
    const id = ask('Which port?')
    act(go)
    const at = document.activeElement
    hear(...starts(id, 'Which port?'), ...ends({ asked: 'Which port?', answer: '4318' }))
    expect(document.activeElement).toBe(at)
    return main().getAttribute('aria-expanded') === 'true'
  }
  expect(opensAfter(() => {})).toBe(true)
  expect(opensAfter(() => main().focus())).toBe(true)
  expect(opensAfter(() => shop().focus())).toBe(false)
  expect(opensAfter(() => void (list().scrollTop = 40))).toBe(false)
})

test('a row that comes in over the open one leaves it where it is, unless there are words in the box', () => {
  const old = space('shop', { doneAt: '2026-01-02T00:01:00.000Z', lastTurn: { asked: 'x', answer: 'Sold out.' } })
  // No layout in jsdom: each row is 40 px, one under the other, less what's scrolled.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const list = this.closest('[data-inbox]')
    const i = [...host.querySelectorAll('[data-inbox-entry]')].indexOf(this)
    const top = this === list ? 0 : 200 + 40 * i - (list?.scrollTop ?? 0)
    return { top, bottom: this === list ? 600 : top + 40 } as DOMRect
  })
  const list = () => host.querySelector<HTMLElement>('[data-inbox]')!
  const top = () => host.querySelector('[data-inbox-of="shop"]')!.getBoundingClientRect().top
  show([space('main'), old, space('blog'), space('docs')])
  expect(host.querySelector('[data-inbox-of="shop"] [data-open]')).not.toBeNull()
  hear(...ends({ asked: 'y', answer: 'Posted.' }, 'blog'))
  expect(rows()).toHaveLength(2)
  expect([top(), list().scrollTop]).toEqual([200, 40])
  type('Half a thought')
  hear(...ends({ asked: 'z', answer: 'Written.' }, 'docs'))
  expect(rows()).toHaveLength(3)
  expect(list().scrollTop).toBe(40)
})

test('one that fails says why in its row; one the user stops folds and goes', () => {
  show([space('main')])
  hear(...starts(ask('Go'), 'Go'), ...ends({ asked: 'Go', error: 'Out of credit' }))
  expect(isOpen()).toBe(true)
  expect(row().textContent).toContain('Didn’t finish: Out of credit')
  // Open, it stays for them to answer or close.
  hear(...starts(ask('Again'), 'Again'), ...ends({ asked: 'Again', stopped: true }))
  expect(row().textContent).toContain('Stopped before it finished.')
  act(() => head().click())
  hear(...starts(ask('Once more'), 'Once more'), ...ends({ asked: 'Once more', stopped: true }))
  expect(rows()).toEqual([])
  expect(host.querySelector('[data-inbox-folded]')!.textContent).toBe('StoppedMain')
})

test('refused, its row goes; so does one taken back from the queue, or before Kothar had it', () => {
  show([space('main')])
  const id = ask('Go')
  hear({ type: 'chat.refused', chatId: 'main', text: 'Go', attachments: [], error: 'No', id })
  expect(rows()).toEqual([])
  hear(status('main', 'running'))
  const queued = ask('Later')
  hear({ type: 'chat.queue', chatId: 'main', queue: [{ id: 'q1', text: 'Later', byUser: true, sent: queued }] })
  expect(end()).toBe('Waiting its turn')
  hear({ type: 'chat.takenBack', chatId: 'main', id: 'q1', text: 'Later', attachments: [] }, { type: 'chat.queue', chatId: 'main', queue: [] })
  expect(rows()).toEqual([])
  const held = ask('Offline')
  act(() => askedNotSent(held))
  expect(rows()).toEqual([])
})

test('offline it waits to be sent, and goes on as it’s back', () => {
  show([space('main')])
  const id = ask('Go')
  act(() => void outbox.hold({ type: 'chat.send', chatId: 'main', text: 'Go', id }))
  expect(end()).toBe('Waiting to send')
  act(() => void outbox.drop(id))
  expect(end()).toBe('Working…')
})

test('one a closed window left unsent shows as waiting, unless an answer there is still unread', () => {
  const left = { id: 'h1', message: { type: 'chat.send' as const, chatId: 'shop', text: 'Closed too soon' }, at: 1, back: 'sends' as const }
  const state = (shop: object, held: object) => askingOf([space('main'), space('shop', shop)], {}, [{ ...left, ...held }]).get('shop')?.state
  expect(state({}, {})).toBe('unsent')
  expect(state({}, { back: 'waits' })).toBe('unsent')
  // Sent from this window's chat: the chat shows it.
  expect(state({}, { back: undefined })).toBeUndefined()
  expect(state({}, { flying: true })).toBeUndefined()
  expect(state({ doneAt: '2026-01-02T00:00:00.000Z' }, {})).toBeUndefined()
})

test('an approval midway is under Needs you, and the row is back once it’s answered', () => {
  show([space('main')])
  const id = ask('Go')
  hear(...starts(id, 'Go'), { type: 'chat.entry', chatId: 'main', entry: { type: 'permission.requested', at: at(), requestId: 'r1', name: 'Bash', kind: 'shell', summary: 'ls', input: {} } }, status('main', 'waiting'))
  expect(inboxEntries(state.chats)).toHaveLength(1)
  expect(rows()).toEqual([])
  expect(host.querySelectorAll('[data-inbox-of="main"]')).toHaveLength(1)
  hear({ type: 'chat.entry', chatId: 'main', entry: { type: 'permission.resolved', at: at(), requestId: 'r1', outcome: 'allowed' } }, status('main', 'running'))
  expect(end()).toBe('Working…')
  hear(...ends({ asked: 'Go', answer: 'Went.' }))
  expect(row().textContent).toContain('Went.')
})

test('two messages to one space are one row, with the latest asked; the first’s answer isn’t taken for the second’s', () => {
  show([space('main')])
  hear(...starts(ask('One'), 'One'))
  const two = ask('Two')
  hear({ type: 'chat.queue', chatId: 'main', queue: [{ id: 'q1', text: 'Two', byUser: true, sent: two }] })
  expect(rows()).toHaveLength(1)
  expect(words()).toBe('Two')
  hear(...ends({ asked: 'One', answer: 'First.' }))
  expect(end()).toBe('Waiting its turn')
  hear({ type: 'chat.queue', chatId: 'main', queue: [] }, ...starts(two, 'Two'))
  expect(end()).toBe('Working…')
  hear(...ends({ asked: 'Two', answer: 'Second.' }))
  expect(rows()).toHaveLength(1)
  expect(row().querySelector('[data-reply-answer]')!.textContent).toContain('Second.')
})

test('asked again over an answer not read yet, it’s still one row, and the user’s own open one stays', () => {
  show([space('main', { doneAt: '2026-01-02T00:00:00.000Z', lastTurn: { asked: 'x', answer: 'Old.' } })])
  act(() => row().querySelector<HTMLElement>('[data-reply-box]')!.focus())
  const id = ask('New')
  hear(...starts(id, 'New'))
  expect(rows()).toHaveLength(1)
  expect(row().textContent).toContain('Old.')
  act(() => button('Done')!.click())
  expect(rows()).toHaveLength(1)
  expect(end()).toBe('Working…')
})

test('its subagents at work, it still works; the user going on in the chat itself ends it', () => {
  const helper = (now: string) => space('helper', { parentId: 'main', worker: {}, status: now })
  show([space('main'), helper('idle')])
  hear(...starts(ask('Go'), 'Go'), status('helper', 'running'), ...ends({ asked: 'Go', answer: 'Started it.' }))
  expect(end()).toBe('Working…')
  hear(status('main', 'running'), said('main', 'Typed there', 'other'))
  expect(rows()).toEqual([])
})

test('an answer read in the chat leaves no row, and later work there isn’t taken for it', () => {
  show([space('main')])
  hear(...starts(ask('Go'), 'Go'), ...ends({ asked: 'Go', answer: 'Done.' }, 'main', { readAt: '2031-01-01T00:00:00.000Z' }))
  expect(rows()).toEqual([])
  hear(status('main', 'running'))
  expect(rows()).toEqual([])
})

test('newest asked first, and an answer keeps the place its question had', () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2030-01-01T00:00:00.000Z') })
  show([space('main'), space('shop')])
  const first = ask('One')
  vi.setSystemTime(Date.parse('2030-01-01T00:00:05.000Z'))
  act(() => setInboxTo({ id: 'shop', name: 'Shop' }))
  ask('Two')
  const order = () => rows().map((r) => r.dataset.inboxOf)
  expect(order()).toEqual(['shop', 'main'])
  hear(...starts(first, 'One'), ...ends({ asked: 'One', answer: 'Yes.' }))
  expect(order()).toEqual(['shop', 'main'])
  vi.useRealTimers()
})

test('a reload keeps it: still going it works, answered meanwhile it’s the answer, cut off or never there it’s gone', async () => {
  show([space('main')])
  const id = ask('Go')
  hear(...starts(id, 'Go'))
  const reload = async (chat: ChatView) => {
    vi.resetModules()
    const again = await import('./inbox-asked.ts')
    again.askedHears({ type: 'snapshot' }, () => [chat])
    return JSON.parse(sessionStorage.getItem('kothar.inboxAsked')!).main
  }
  const saved = sessionStorage.getItem('kothar.inboxAsked')!
  const entries = [{ type: 'user.message', at: at(), text: 'Go', sent: id }]
  expect(await reload(space('main', { status: 'running', entries }))).toMatchObject({ id, text: 'Go' })
  expect(await reload(space('main', { entries, doneAt: at(), lastTurn: { answer: 'Went.' } }))).toMatchObject({ id })
  expect(await reload(space('main', { entries }))).toBeUndefined()
  sessionStorage.setItem('kothar.inboxAsked', saved)
  expect(await reload(space('other'))).toBeUndefined()
})
