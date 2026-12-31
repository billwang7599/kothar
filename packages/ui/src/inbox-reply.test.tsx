// @vitest-environment jsdom
// The Inbox's Replies: what each space finished, answered in place.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, useImperativeHandle, useRef, useState, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, ExtensionInfo } from '@kothar/core/shared'
import { ANSWER_CHARS, markdownStart } from '../../core/src/last-turn.ts'
import { comeBack } from './chat/come-back.ts'
import { outbox } from './chat/outbox.ts'
import { knownCommands } from './chat/composer.tsx'
import { useCore } from './connection.ts'
import { draftOf, resetDraftsForTests } from './drafts.ts'
import { EngineBlockContext } from './engine-state.tsx'
import { askedHears } from './inbox-asked.ts'
import { useInboxEntry } from './inbox-badge.tsx'
import { FOLDED_MS, InboxList } from './inbox-list.tsx'
import { wasCut } from './inbox-reply.tsx'
import { inboxShown, showInbox, useInboxShown } from './inbox-shown.ts'
import { InboxAnnouncer } from './inbox-view.tsx'
import { setWaiting } from './inbox.ts'
import { initialState, reduce, type ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// Replies cleared here are remembered by chat for as long as the window lives, so each test's spaces are its own.
let run = 0
const id = (name: string) => `${name}-${run}`
const chat = (name: string, over: Partial<ChatView> = {}): ChatView => ({
  id: id(name),
  name,
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
  ...over,
})
const finished = (name: string, minute: number, over: Partial<ChatView> = {}) =>
  chat(name, { doneAt: `2026-01-02T00:${String(minute).padStart(2, '0')}:00.000Z`, lastTurn: { asked: `Do ${name}`, answer: `**${name}** is done.` }, ...over })
const asks = (name: string) =>
  chat(name, { status: 'waiting', items: [{ kind: 'permission', requestId: `r-${name}`, name: 'Bash', toolKind: 'shell', summary: 'ls', input: {}, outcome: 'pending' }] })
// Where the message box over the rows writes to, so that each test's spaces have a box of their own under their answer.
const general = chat('General', { id: 'main' })
const needsDownload: ExtensionInfo = {
  id: 'clips', name: 'Clips', description: '', enabled: true, enabledByDefault: true, settings: [], values: {}, builtIn: false,
  setup: { status: 'needed', description: 'a video reader' }, setupNotice: { unseen: true },
} as never

let root: Root
let host: HTMLDivElement
let sent: ClientMessage[]
let picked: string[]
let onLine = true

beforeEach(() => {
  run++
  localStorage.clear()
  sessionStorage.clear()
  onLine = true
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => onLine)
  showInbox(false)
  sent = []
  picked = []
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  act(() => outbox.all().forEach((h) => outbox.drop(h.id)))
  setWaiting(0)
  resetDraftsForTests()
  // A frame Motion asked for on the fake clock would never come, and it asks for no other until it does.
  if (vi.isFakeTimers()) vi.runOnlyPendingTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const show = (node: React.ReactNode) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }} reducedMotion="always">
          <Tooltip.Provider delayDuration={0}>{node}</Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
// The main area: the list while the Inbox shows.
const Main = (props: ComponentProps<typeof InboxList>) => (useInboxShown() ? <InboxList {...props} /> : null)
const render = (chats: ChatView[], { extensions = [] as ExtensionInfo[], connected = true } = {}) =>
  show(<Main loaded newSpace={() => {}} chats={[...chats, general]} extensions={extensions} connected={connected} send={(m) => sent.push(m)} select={(c) => (showInbox(false), picked.push(c))} />)
const openWith = (chats: ChatView[], options?: Parameters<typeof render>[1]) => {
  render(chats, options)
  act(() => showInbox(true))
}
const list = () => document.querySelector<HTMLElement>('[data-inbox]')!
const row = (name: string) => list().querySelector<HTMLElement>(`[data-inbox-of="${id(name)}"]`)
const head = (name: string) => row(name)!.querySelector<HTMLButtonElement>('[data-inbox-row]')!
const box = (name?: string) => (name ? row(name) : list())?.querySelector<HTMLTextAreaElement>('[data-reply-box]') ?? null
const names = () => [...list().querySelectorAll('[data-inbox-of] [data-inbox-head]')].map((h) => h.textContent)
const press = (name: string, within: ParentNode = list()) => act(() => [...within.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === name)!.click())
const type = (text: string, into = box()!) =>
  act(() => {
    into.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(into, text)
    into.dispatchEvent(new Event('input', { bubbles: true }))
  })
const key = (at: Element, name: string, more: object = {}) => act(() => void at.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...more })))
const gone = (find: () => unknown) => vi.waitFor(() => expect(find()).toBeNull())

test('what needs the user comes first, then replies newest first, then extensions', () => {
  openWith([finished('Older', 1), asks('Payments'), finished('Newer', 5)], { extensions: [needsDownload] })
  const heads = [...list().querySelectorAll('[data-inbox-head]')].map((h) => h.textContent)
  expect(heads).toEqual(['Payments', 'Newer', 'Older', 'Clips'])
  expect([...list().querySelectorAll('h3')].map((h) => h.textContent)).toEqual(['Needs you', 'Replies', 'Extensions'])
  // The one card an agent waits on still shows open, and no reply takes that from it.
  expect(list().textContent).toContain('Approve')
  expect(box()).toBeNull()
})

test('a row says the space, what came back and when; opened, what was asked, by whom, and a box that names the space', () => {
  openWith([finished('Website', 1), finished('Shop', 2, { lastTurn: { asked: 'Which port?', askedBy: 'Website', answer: '4318' } })])
  expect(head('Website').textContent).toMatch(/^Website, ?Website is done\., finished, Jan \d$/)
  expect(head('Website').getAttribute('aria-expanded')).toBe('false')
  act(() => head('Website').click())
  expect(head('Website').getAttribute('aria-expanded')).toBe('true')
  expect(row('Website')!.querySelector('[data-reply-asked]')!.textContent).toBe('You askedDo Website')
  expect(row('Website')!.querySelector('[data-reply-answer] strong')!.textContent).toBe('Website')
  expect(box('Website')!.getAttribute('aria-label')).toBe('Reply to Website')
  act(() => head('Shop').click())
  expect(row('Shop')!.querySelector('[data-reply-asked]')!.textContent).toBe('Website askedWhich port?')
})

test('a turn that failed or said nothing says so, and one the user stopped has no row', () => {
  openWith([
    finished('Failed', 1, { lastTurn: { asked: 'x', error: 'Out of credit' } }),
    finished('Stopped', 2, { lastTurn: { asked: 'x', stopped: true } }),
    finished('Silent', 3, { lastTurn: {} }),
  ])
  expect(['Failed', 'Silent'].map((n) => row(n)!.querySelector('[data-inbox-line]')!.textContent)).toEqual([
    'Didn’t finish: Out of credit',
    'Finished without a message',
  ])
  expect(row('Stopped')).toBeFalsy()
})

test('opening a row, or closing it, clears nothing', () => {
  openWith([finished('A', 1), finished('B', 2)])
  act(() => head('A').click())
  act(() => head('A').click())
  act(() => showInbox(false))
  expect(sent).toEqual([])
  act(() => showInbox(true))
  expect(names()).toEqual(['B', 'A'])
})

test('Enter sends to that space, clears its row and opens the next one with its box ready', () => {
  vi.useFakeTimers()
  openWith([finished('A', 1), finished('B', 2), finished('C', 3)])
  act(() => head('B').click())
  type('yes, go')
  key(box('B')!, 'Enter')
  expect(sent).toEqual([
    { type: 'chat.send', chatId: id('B'), text: 'yes, go', draft: true, id: expect.any(String) },
    { type: 'chat.read', chatId: id('B') },
  ])
  expect(names()).toEqual(['C', 'A'])
  expect(list().querySelector('[data-inbox-folded]')!.textContent).toBe('SentB')
  expect(document.activeElement).toBe(box('A'))
  expect(box('A')!.value).toBe('')
  // From the last one, the first left opens; from the only one, nothing's left.
  type('ok', box('A')!)
  press('Send', row('A')!)
  expect(document.activeElement).toBe(box('C'))
  type('fine', box('C')!)
  key(box('C')!, 'Enter')
  expect(names()).toEqual([])
  act(() => void vi.advanceTimersByTime(FOLDED_MS + 50))
  expect(list().textContent).toContain('Nothing needs you.')
  expect(sent.flatMap((m) => (m.type === 'chat.send' ? [[m.chatId, m.text]] : []))).toEqual([[id('B'), 'yes, go'], [id('A'), 'ok'], [id('C'), 'fine']])
})

test('Shift+Enter, an empty box and a word still being composed send nothing', () => {
  openWith([finished('A', 1)])
  key(box()!, 'Enter')
  type('  ')
  key(box()!, 'Enter')
  type('half')
  key(box()!, 'Enter', { shiftKey: true })
  key(box()!, 'Enter', { isComposing: true })
  expect(sent).toEqual([])
})

test('a touch keyboard coming up takes the row to the top, so the answer shows over it; one read past its name stays', () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: /coarse/.test(query), addEventListener() {}, removeEventListener() {} }))
  const view = new EventTarget()
  vi.stubGlobal('visualViewport', view)
  openWith([finished('A', 1)])
  const scrolled = vi.fn()
  row('A')!.scrollIntoView = scrolled
  let top = 300
  row('A')!.getBoundingClientRect = () => ({ top }) as DOMRect
  act(() => box()!.focus())
  expect(scrolled).not.toHaveBeenCalled()
  act(() => void view.dispatchEvent(new Event('resize')))
  expect(scrolled).toHaveBeenCalledExactlyOnceWith({ block: 'start' })
  act(() => box()!.blur())
  top = -200
  act(() => box()!.focus())
  act(() => void view.dispatchEvent(new Event('resize')))
  expect(scrolled).toHaveBeenCalledOnce()
})

test('on a touch keyboard Return only adds a line, and Send sends', () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: /coarse/.test(query), addEventListener() {}, removeEventListener() {} }))
  openWith([finished('A', 1)])
  type('two lines')
  key(box()!, 'Enter')
  expect(sent).toEqual([])
  press('Send', row('A')!)
  expect(sent[0]).toMatchObject({ type: 'chat.send', text: 'two lines' })
})

test('the box and its buttons stay in reach: pinned as one to the Inbox’s own scroller, with nothing showing under them', () => {
  openWith([finished('A', 1)])
  const bar = box()!.closest('.inbox-reply-bar')!
  expect([...bar.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Send', 'Open chat', 'Done'])
  // The same box as the one over the rows, with its round Send.
  expect(bar.querySelector('[data-reply-frame] [data-send]')).toBeTruthy()
  // The names of a chat's Copy row (transcript-items.tsx, styles.css, touch.css) aren't its: each one's rules would reach the other.
  expect(bar.matches('.reply-bar, [data-reply-bar]')).toBe(false)
  // Its answer isn't in it, and scrolls under it.
  expect(bar.querySelector('[data-reply-answer]')).toBeNull()
  const scrollers = []
  for (let el = bar.parentElement; el && el !== list(); el = el.parentElement) if (/overflow-(y-)?(auto|scroll|hidden)/.test(el.className)) scrollers.push(el)
  expect(scrollers).toEqual([])
  expect(list().className).toContain('overflow-y-auto')
  // Bottom padding on the scroller would leave a strip under the pinned box where the answer shows.
  expect(list().className).not.toMatch(/(^| )(p|py|pb)-/)
  expect(readFileSync(join(import.meta.dirname, 'inbox.css'), 'utf8')).toMatch(/\.inbox-reply-bar \{\s*position: sticky;\s*bottom: 0;/)
})

// jsdom lays nothing out, so this reads the class that does it. Without it, bringing a long reply into view scrolled the
// whole view by its header's height.
test('the rows’ words for screen readers stay inside the Inbox’s scroller, so only it scrolls', () => {
  openWith([finished('A', 1), finished('B', 2)])
  expect(list().querySelector('.sr-only')).toBeTruthy()
  expect(list().className.split(' ')).toContain('relative')
})

test('a row that opens comes into view; one that closes moves nothing', async () => {
  const into = vi.fn()
  Object.assign(HTMLElement.prototype, { scrollIntoView: into })
  openWith([finished('A', 1), finished('B', 2)])
  act(() => head('A').click())
  await vi.waitFor(() => expect(into.mock.contexts).toContain(row('A')))
  into.mockClear()
  act(() => head('A').click())
  await gone(() => box())
  expect(into).not.toHaveBeenCalled()
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
})

test('Done clears the row and moves to the next without opening it', () => {
  openWith([finished('A', 1), finished('B', 2)])
  act(() => head('B').click())
  press('Done', row('B')!)
  expect(sent).toEqual([{ type: 'chat.read', chatId: id('B') }])
  expect(names()).toEqual(['A'])
  expect(document.activeElement).toBe(head('A'))
  expect(head('A').getAttribute('aria-expanded')).toBe('false')
})

test('done with, a row folds away out of reach: nothing in it can be pressed or found meanwhile, and its heading and room go too', async () => {
  openWith([finished('cook', 2), finished('garden', 1)])
  act(() => head('cook').click())
  press('Done')
  const leaving = [...list().querySelectorAll('li')].find((li) => li.textContent?.includes('cook'))!
  expect(leaving.hasAttribute('inert')).toBe(true)
  expect(leaving.querySelector('[data-inbox-row]')).toBeNull()
  expect(names()).toEqual(['garden'])
  expect(document.activeElement).toBe(head('garden'))
  await gone(() => list().querySelector('li[inert]'))
  act(() => head('garden').click())
  press('Done')
  await gone(() => list().querySelector('li, h3'))
  expect(list().querySelector('[data-inbox-group]')).toBeNull()
})

test('an answer that was cut says its chat has the rest', () => {
  const long = markdownStart('A word or two. '.repeat(200), ANSWER_CHARS)
  const code = markdownStart(`\`\`\`js\n${'const a = 1\n'.repeat(200)}\`\`\``, ANSWER_CHARS)
  expect([long, code, 'Short, and it trails off…'].map(wasCut)).toEqual([true, true, false])
  openWith([finished('A', 1, { lastTurn: { asked: 'x', answer: long } })])
  press('Read the rest in chat')
  expect(picked).toEqual([id('A')])
})

test('Open chat goes there with what was typed, and clears the row', () => {
  openWith([finished('A', 1), finished('B', 2)])
  act(() => head('A').click())
  type('half a thought')
  press('Open chat', row('A')!)
  expect(picked).toEqual([id('A')])
  expect(inboxShown()).toBe(false)
  expect(sent).toEqual([{ type: 'chat.read', chatId: id('A') }])
  expect(draftOf(id('A'))).toBe('half a thought')
})

test('unsent text is there when the Inbox opens again, and each space keeps its own', async () => {
  const chats = [finished('A', 1), finished('B', 2)]
  openWith(chats)
  act(() => head('A').click())
  type('for A')
  act(() => head('B').click())
  expect(box('B')!.value).toBe('')
  act(() => showInbox(false))
  await gone(list)
  act(() => showInbox(true))
  act(() => head('A').click())
  await vi.waitFor(() => expect(box('A')!.value).toBe('for A'))
})

test('a space that starts again while the user types keeps its row, and the reply goes into the running turn', () => {
  const a = finished('A', 1)
  openWith([a, finished('B', 2)])
  act(() => head('A').click())
  type('one more thing')
  render([{ ...a, status: 'running', steers: true }, finished('B', 2)])
  expect(box('A')!.value).toBe('one more thing')
  expect(head('A').textContent).toContain('Working again')
  key(box('A')!, 'Enter')
  expect(sent[0]).toEqual({ type: 'chat.send', chatId: id('A'), text: 'one more thing', steer: true, draft: true, id: expect.any(String) })
})

test('read in another window, the reply being answered here stays until it’s done with here; with no words and no cursor in it, it goes', () => {
  const a = finished('A', 1)
  // The core sends a read one without its last turn.
  const readA = { ...a, readAt: '2026-01-03T00:00:00.000Z', lastTurn: undefined }
  const b = finished('B', 2)
  openWith([a, b])
  act(() => head('A').click())
  type('Dear cook, ')
  render([readA, b])
  expect(document.activeElement).toBe(box('A'))
  expect(box('A')!.value).toBe('Dear cook, ')
  expect(row('A')!.querySelector('[data-reply-answer]')!.textContent).toContain('A is done.')
  // Emptied with the cursor still in it, they may be about to start over.
  type('')
  render([{ ...readA }, b])
  expect(document.activeElement).toBe(box('A'))
  act(() => box('A')!.blur())
  render([{ ...readA }, b])
  expect(names()).toEqual(['B'])
  // Words without the cursor hold it too; Done here is being done with it.
  render([a, b])
  act(() => head('A').click())
  type('Dear cook, ')
  act(() => box('A')!.blur())
  render([readA, b])
  expect(names()).toEqual(['B', 'A'])
  press('Done', row('A')!)
  expect(names()).toEqual(['B'])
})

test('a lone reply shows open, and another arriving doesn’t close it under the user', () => {
  const a = finished('A', 1)
  openWith([a])
  render([a, finished('B', 2)])
  expect(box('A')).not.toBeNull()
  type('typing')
  render([a, finished('B', 2), finished('C', 3)])
  expect(box('A')!.value).toBe('typing')
  expect(names()).toEqual(['C', 'B', 'A'])
})

test('a space cleared here comes back with its next answer', () => {
  openWith([finished('A', 1)])
  press('Done')
  render([finished('A', 1)])
  expect(names()).toEqual([])
  render([finished('A', 4)])
  expect(names()).toEqual(['A'])
})

test('↑↓ walk from what needs the user into the replies', () => {
  openWith([asks('Payments'), finished('A', 1), finished('B', 2)])
  const rows = [...list().querySelectorAll<HTMLElement>('[data-inbox-row]')]
  expect(document.activeElement).toBe(rows[0])
  key(rows[0]!, 'ArrowDown')
  expect(document.activeElement).toBe(head('B'))
  key(head('B'), 'End')
  expect(document.activeElement).toBe(head('A'))
})

test('the count leaves replies out: they’re a quiet mark, said in its name', () => {
  let entry!: ReturnType<typeof useInboxEntry>
  function Probe() {
    // oxlint-disable-next-line react/globals -- a probe: the test reads what the hook gives
    entry = useInboxEntry()
    return null
  }
  show(<Probe />)
  act(() => setWaiting(0, false, 2))
  expect(entry).toMatchObject({ badge: 0, mark: true, name: 'Home, 2 new replies' })
  act(() => setWaiting(1, false, 2))
  expect(entry).toMatchObject({ badge: 1, name: 'Home, 1 waiting, 2 new replies' })
  act(() => setWaiting(0))
  expect(entry).toMatchObject({ badge: 0, mark: false, name: 'Home' })
})

test('a new reply is announced; one that’s cleared isn’t', () => {
  const said = () => host.querySelector('[data-inbox-announcer]')!.textContent
  show(<InboxAnnouncer count={0} replies={0} />)
  show(<InboxAnnouncer count={0} replies={1} />)
  expect(said()).toBe('1 new reply on Home')
  show(<InboxAnnouncer count={1} replies={1} />)
  expect(said()).toBe('1 thing needs you on Home')
  show(<InboxAnnouncer count={1} replies={0} />)
  expect(said()).toBe('1 thing needs you on Home')
})

// The Inbox on the window's own socket and state, as main.tsx wires them.
class FakeSocket {
  static OPEN = 1
  static made: FakeSocket[] = []
  readyState = 0
  sent: ClientMessage[] = []
  onopen?: () => void
  onclose?: (e: { code: number }) => void
  onmessage?: (e: { data: string }) => void
  constructor() {
    FakeSocket.made.push(this)
  }
  send(data: string) {
    this.sent.push(JSON.parse(data))
  }
  close() {}
}
function live(chats: ChatView[]) {
  FakeSocket.made = []
  vi.stubGlobal('WebSocket', FakeSocket)
  function Live() {
    const [state, setState] = useState({ ...initialState, chats: [...chats, general] })
    const now = useRef(state)
    const say = useRef<(m: ClientMessage) => void>(() => {})
    const [dispatch] = useState(() => (action: Parameters<typeof reduce>[1]) => {
      if (action.type !== 'snapshot') setState((now.current = reduce(now.current, action) as typeof state))
      askedHears(action, () => now.current.chats, say.current)
      if (action.type === 'chat.refused') comeBack(action, say.current)
    })
    const send = useCore(dispatch)
    useImperativeHandle(say, () => send, [send])
    return <Main loaded newSpace={() => {}} chats={state.chats} extensions={[]} connected={state.connected} send={send} select={() => {}} />
  }
  show(<Live />)
  const socket = FakeSocket.made[0]!
  act(() => {
    socket.readyState = 1
    socket.onopen?.()
    socket.onmessage?.({ data: JSON.stringify({ type: 'snapshot', chats: [], accepts: true }) })
  })
  act(() => showInbox(true))
  return socket
}

const sends = (socket: FakeSocket) => socket.sent.filter((m) => m.type === 'chat.send')
const hears = async (socket: FakeSocket, message: object) => {
  act(() => socket.onmessage?.({ data: JSON.stringify(message) }))
  // What the core says lands with the window's next frame.
  await act(() => new Promise<void>((done) => requestAnimationFrame(() => done())))
}
const end = (name: string) => row(name)?.querySelector('[data-asking]')?.textContent
const foldedWords = () => list().querySelector('[data-inbox-folded]')?.textContent
const online = (on: boolean) => {
  onLine = on
  act(() => void window.dispatchEvent(new Event(on ? 'online' : 'offline')))
}

test('a reply says Sent, and its answer is read, only once Kothar has it; the next one is open by then', async () => {
  const socket = live([finished('A', 2), finished('B', 1)])
  act(() => head('A').click())
  type('And the port?')
  key(box()!, 'Enter')
  expect(end('A')).toBe('Sending…')
  expect(foldedWords()).toBeUndefined()
  expect(document.activeElement).toBe(box('B'))
  expect(socket.sent.filter((m) => m.type === 'chat.read')).toEqual([])
  await hears(socket, { type: 'chat.accepted', chatId: id('A'), id: (sends(socket)[0] as { id: string }).id })
  expect(names()).toEqual(['B'])
  expect(foldedWords()).toBe('SentA')
  expect(socket.sent.filter((m) => m.type === 'chat.read')).toEqual([{ type: 'chat.read', chatId: id('A') }])
  expect(document.activeElement).toBe(box('B'))
})

test('a reply Kothar refuses keeps its row and its words, and never says Sent', async () => {
  const socket = live([finished('A', 1)])
  type('My long answer')
  key(box()!, 'Enter')
  const [message] = sends(socket) as { id: string }[]
  await hears(socket, { type: 'chat.refused', chatId: id('A'), id: message!.id, text: 'My long answer', attachments: [], error: 'Claude Code is off.' })
  expect(end('A')).toBeUndefined()
  expect(foldedWords()).toBeUndefined()
  expect(box('A')!.value).toBe('My long answer')
  expect(row('A')!.textContent).toContain('A is done.')
  expect(socket.sent.filter((m) => m.type === 'chat.read')).toEqual([])
})

test('offline, a reply keeps a row that says it waits, and goes once when the computer is back', async () => {
  const socket = live([finished('A', 1)])
  online(false)
  type('when you’re back')
  key(box()!, 'Enter')
  expect(end('A')).toBe('Waiting to send')
  expect(row('A')!.textContent).toContain('when you’re back')
  expect(foldedWords()).toBeUndefined()
  expect(sends(socket)).toEqual([])
  expect(outbox.all().map((h) => [h.message.chatId, h.message.text])).toEqual([[id('A'), 'when you’re back']])
  online(true)
  expect(sends(socket)).toMatchObject([{ chatId: id('A'), text: 'when you’re back' }])
  await hears(socket, { type: 'chat.accepted', chatId: id('A'), id: (sends(socket)[0] as { id: string }).id })
  expect(names()).toEqual([])
  expect(foldedWords()).toBe('SentA')
})

// What the message box over the rows refuses, a reply's refuses too: the row stays open, its words in it.
const refused = (words: string, text: string) => {
  expect(sent.filter((m) => m.type === 'chat.send')).toEqual([])
  expect(box()!.value).toBe(text)
  expect(draftOf(id('A'))).toBe(text)
  expect(row('A')!.querySelector('[data-reply-note]')!.textContent).toBe(words)
  expect(list().querySelector('[data-inbox-folded]')).toBeNull()
}

test('a command of Kothar’s own is never sent from a reply as text: /plan would reach the agent with Plan off', async () => {
  openWith([finished('A', 1)])
  await knownCommands.start()
  for (const text of ['/plan paint the fence', '/plan', '/model', '/clear']) {
    type(text)
    key(box()!, 'Enter')
    refused(`${text.split(' ')[0]} works in the chat’s own message box.`, text)
  }
  type('Paint the fence')
  expect(row('A')!.querySelector('[data-reply-note]')!.textContent).toBe('')
  key(box()!, 'Enter')
  expect(sent).toContainEqual(expect.objectContaining({ type: 'chat.send', text: 'Paint the fence' }))
})

test('/plan is held back from a reply even before Kothar’s commands are loaded', () => {
  vi.spyOn(knownCommands, 'get').mockReturnValue(undefined)
  openWith([finished('A', 1)])
  type('/plan paint the fence')
  key(box()!, 'Enter')
  refused('/plan works in the chat’s own message box.', '/plan paint the fence')
})

test('with its engine off, signed out or gone, a reply stays in its row', () => {
  const states = { off: 'is off', signedOut: 'isn’t signed in', missing: 'isn’t installed' } as const
  for (const state of ['off', 'signedOut', 'missing'] as const) {
    showInbox(true)
    show(
      <EngineBlockContext value={() => ({ name: 'Claude Code', state })}>
        <Main loaded newSpace={() => {}} chats={[finished('A', 1), general]} extensions={[]} connected send={(m) => sent.push(m)} select={() => {}} />
      </EngineBlockContext>,
    )
    type('My long answer')
    key(box()!, 'Enter')
    refused(`Claude Code ${states[state]}. Your message stays here.`, 'My long answer')
  }
})

test('with the connection to Kothar down, a reply waits in its row, as in the box over the rows', () => {
  const socket = live([finished('A', 1)])
  act(() => {
    socket.readyState = 3
    socket.onclose?.({ code: 1006 })
  })
  type('still here')
  key(box()!, 'Enter')
  expect(outbox.all()).toEqual([])
  refused('Can’t send until Kothar reconnects. Your message stays here.', 'still here')
})
