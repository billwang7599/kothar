// @vitest-environment jsdom
// A message sent while the computer is offline stays in view as a queued row and goes once it's back (sweep2 OF-01).
import { act, useCallback, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ClientMessage } from '@kothar/core/shared'
import { Chat, QueuedMessages as LateQueue } from './chat.tsx'
import { knownCommands } from './chat/composer.tsx'
import { useCore } from './connection.ts'
import { OFFLINE_WORDS, OfflineNote } from './chat/above-composer.tsx'
import { LOST_FILES, QueuedMessages, SEND_WORDS, WAITS_FOR_YOU } from './chat/queued-messages.tsx'
import { BOX_KEY } from './chat/held-box.ts'
import { createOutbox, NOT_KEPT, outbox, SLOW_MS } from './chat/outbox.ts'
import { fakeWindows } from './chat/test-windows.ts'
import type { Action, ChatView, State } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const view = (change: Partial<ChatView> = {}): ChatView => ({
  id: 'space',
  name: 'Website',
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

let root: Root
let host: HTMLDivElement
let onLine = true

// The queue loads late (chat.tsx): in before any test, so none leans on an earlier one having loaded it.
beforeAll(() => Promise.all([LateQueue.late.start(), knownCommands.start()]))
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  onLine = true
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => onLine)
  HTMLElement.prototype.scrollTo = vi.fn()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  act(() => outbox.all().forEach((h) => outbox.drop(h.id)))
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const show = (node: ReactNode) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>{node}</Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )

function showChat(chat: ChatView, send: (m: ClientMessage) => void, connected = true) {
  show(
    <Chat
      chat={chat}
      chats={[chat]}
      engines={[{ id: 'fake', name: 'Fake', enabled: true, installed: true, signedIn: true }]}
      connected={connected}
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
    />,
  )
}

const box = () => host.querySelector<HTMLTextAreaElement>('[data-composer] textarea, textarea')!
function typeAndSend(text: string) {
  act(() => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    set.call(box(), text)
    box().dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => void box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
}
const sends = (send: ReturnType<typeof vi.fn>) => send.mock.calls.map(([m]) => m as ClientMessage).filter((m) => m.type === 'chat.send')
const queueList = () => host.querySelector('[aria-label="Queued messages"]')
// A row leaves with its collapse, which finishes on the next frame even at zero duration.
const gone = (find: () => unknown) => vi.waitFor(() => expect(find()).toBeNull())
const offlineLine = () => [...host.querySelectorAll('[role="status"]')].find((s) => s.textContent === OFFLINE_WORDS.os) ?? null
// A stand-in socket for useCore: opens when the test says, and keeps what's sent on it.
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
  hear(message: object) {
    act(() => this.onmessage?.({ data: JSON.stringify(message) }))
  }
}
const opens = (socket: FakeSocket) =>
  act(() => {
    socket.readyState = FakeSocket.OPEN
    socket.onopen?.()
  })
/** Opens with the core's snapshot; accepts: false for an older core. */
const open = (socket: FakeSocket, accepts = true) => {
  opens(socket)
  socket.hear({ type: 'snapshot', chats: [], ...(accepts && { accepts }) })
}
/** The socket dies: the network, or the core restarting. */
const drop = (socket: FakeSocket) =>
  act(() => {
    socket.readyState = 3
    socket.onclose?.({ code: 1006 })
  })
const socketSends = (socket: FakeSocket) => socket.sent.filter((m) => m.type === 'chat.send')
const accept = (socket: FakeSocket) => socketSends(socket).forEach((m) => socket.hear({ type: 'chat.accepted', chatId: m.chatId, id: m.id }))
/** The chat wired to a real useCore over a FakeSocket, as main.tsx wires it. */
function showLive({ hear = () => {}, extensionUi }: { hear?: (action: Action) => void; extensionUi?: State['extensionUi'] } = {}) {
  FakeSocket.made = []
  vi.stubGlobal('WebSocket', FakeSocket)
  function Live() {
    const [connected, setConnected] = useState(true)
    const send = useCore(
      useCallback((action: Action) => {
        if (action.type === 'connection') setConnected(action.connected)
        hear(action)
      }, []),
    )
    return (
      <Chat
        chat={view()}
        chats={[view()]}
        engines={[{ id: 'fake', name: 'Fake', enabled: true, installed: true, signedIn: true }]}
        connected={connected}
        extensionUi={extensionUi}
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
    )
  }
  show(<Live />)
  return FakeSocket.made[0]!
}
function goOnline() {
  onLine = true
  act(() => void window.dispatchEvent(new Event('online')))
}

describe('a message sent while the computer is offline', () => {
  test('stays in view as a queued row that says it sends when you are back, and the box clears', async () => {
    const send = vi.fn()
    showChat(view(), send)
    onLine = false
    act(() => void window.dispatchEvent(new Event('offline')))
    typeAndSend('Still there?')
    expect(sends(send)).toEqual([])
    expect(box().value).toBe('')
    const list = queueList()!
    expect(list.textContent).toContain('Still there?')
    expect(list.textContent).toContain(OFFLINE_WORDS.queued)
    expect(list.querySelector('[data-held]')).not.toBeNull()
    // One line, not two: the queue's own last line says it, so the line above the box steps aside.
    await gone(offlineLine)
  })

  test('goes out through the socket once the computer is back online, once, after the online report', async () => {
    const socket = showLive()
    open(socket)
    onLine = false
    act(() => void window.dispatchEvent(new Event('offline')))
    typeAndSend('Still there?')
    expect(socketSends(socket)).toEqual([])
    goOnline()
    expect(socket.sent.slice(-2)).toEqual([
      { type: 'connectivity.report', online: true },
      { type: 'chat.send', chatId: 'space', text: 'Still there?', draft: true, id: expect.any(String) },
    ])
    // Its row stays until Kothar has it.
    expect(queueList()!.textContent).toContain(SEND_WORDS.sending)
    accept(socket)
    await gone(queueList)
    goOnline()
    expect(socketSends(socket)).toHaveLength(1)
  })

  test('waits for the socket to open again before it goes', () => {
    const socket = showLive()
    onLine = false
    typeAndSend('Still there?')
    goOnline()
    expect(socketSends(socket)).toEqual([])
    open(socket)
    expect(socketSends(socket)).toHaveLength(1)
  })

  test('× takes it back before it goes, even while Kothar is out of reach', async () => {
    const send = vi.fn()
    showChat(view(), send)
    onLine = false
    typeAndSend('Never mind')
    const remove = queueList()!.querySelector<HTMLButtonElement>('button[aria-label="Take back"]')!
    expect(remove.disabled).toBe(false)
    act(() => remove.click())
    await gone(queueList)
    expect(outbox.all()).toEqual([])
    goOnline()
    expect(sends(send)).toEqual([])
    expect(box().value).toBe('Never mind')
  })

  test('online, a message goes straight to Kothar as before', () => {
    const send = vi.fn()
    showChat(view(), send)
    typeAndSend('Hello')
    expect(sends(send)).toHaveLength(1)
    expect(queueList()).toBeNull()
  })
})

// The window keeps each message until the core says it has it, and sends it again under the same id if the connection
// drops first.
describe('a message sent as the connection drops', () => {
  const reconnected = async () => {
    const before = FakeSocket.made.length
    await vi.waitFor(() => expect(FakeSocket.made.length).toBeGreaterThan(before), { timeout: 3000 })
    return FakeSocket.made.at(-1)!
  }
  const ids = (socket: FakeSocket) => socketSends(socket).map((m) => [m.text, m.id])
  const saved = () => Object.keys(localStorage).filter((k) => k.startsWith(BOX_KEY)).flatMap((k) => JSON.parse(localStorage.getItem(k)!).held)

  test('goes again under the same id once reconnected, its row in view meanwhile', async () => {
    const first = showLive()
    open(first)
    typeAndSend('Still there?')
    // Nothing shows while the answer is quick, and nothing is saved.
    expect([queueList(), box().value, saved()]).toEqual([null, '', []])
    drop(first)
    expect(queueList()!.textContent).toContain(`Still there?×${SEND_WORDS.back}`)
    expect(saved()).toMatchObject([{ message: { text: 'Still there?' }, maybe: true }])
    // The top of the chat and the message box say it's reconnecting; the row doesn't say so a third time.
    expect(queueList()!.textContent).not.toMatch(/reconnecting/i)
    const second = await reconnected()
    open(second)
    expect(ids(second)).toEqual(ids(first))
    accept(second)
    await gone(queueList)
    expect([outbox.all(), saved()]).toEqual([[], []])
  })

  test('cut again and again, it still goes, in order and ahead of one sent since', async () => {
    const first = showLive()
    open(first)
    typeAndSend('one')
    typeAndSend('two')
    drop(first)
    const second = await reconnected()
    open(second)
    drop(second)
    const third = await reconnected()
    // Open, but its snapshot isn't in: this one waits behind the two.
    opens(third)
    typeAndSend('three')
    expect(socketSends(third)).toEqual([])
    third.hear({ type: 'snapshot', chats: [], accepts: true })
    expect(ids(third).map(([text]) => text)).toEqual(['one', 'two', 'three'])
    expect(ids(third).slice(0, 2)).toEqual(ids(first))
  })

  test('a refused one comes back once, however often it was sent', async () => {
    const hear = vi.fn()
    const first = showLive({ hear })
    open(first)
    typeAndSend('no')
    drop(first)
    const second = await reconnected()
    open(second)
    const refusal = { type: 'chat.refused', chatId: 'space', text: 'no', attachments: [], error: 'Archived', id: socketSends(second)[0]!.id }
    second.hear(refusal)
    second.hear(refusal)
    drop(second)
    expect(hear.mock.calls.filter(([a]) => a.type === 'chat.refused')).toHaveLength(1)
    expect(outbox.all()).toEqual([])
  })

  test('unanswered for a second, it’s saved and shows as sending, with no taking it back', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const socket = showLive()
    open(socket)
    typeAndSend('slow')
    act(() => vi.advanceTimersByTime(SLOW_MS - 1))
    expect(queueList()).toBeNull()
    act(() => vi.advanceTimersByTime(1))
    expect(queueList()!.textContent).toBe(`slow×${SEND_WORDS.sending}`)
    expect(queueList()!.querySelector('button')!.disabled).toBe(true)
    expect(saved()).toMatchObject([{ message: { text: 'slow' }, maybe: true }])
    accept(socket)
    expect([outbox.all(), saved()]).toEqual([[], []])
  })

  test('an older core gets it once, and it’s forgotten, as before', async () => {
    const first = showLive()
    open(first, false)
    typeAndSend('hello')
    expect([socketSends(first).length, outbox.all()]).toEqual([1, []])
    drop(first)
    const second = await reconnected()
    open(second, false)
    expect([socketSends(second), queueList()]).toEqual([[], null])
  })

  const PLAN = { extension: 'plan', id: 'plan', label: 'Plan first', command: 'plan' }
  const ui = (on: boolean) => ({ chatId: 'space', panels: [], commands: [], toggles: [{ ...PLAN, on }] }) as State['extensionUi']
  const off = { type: 'extension.toggle', chatId: 'space', extension: 'plan', toggle: 'plan', on: false }

  test('sent in Plan first, it goes again in Plan first, which is then off for the next one', async () => {
    const first = showLive({ extensionUi: ui(true) })
    open(first)
    typeAndSend('plan it')
    expect(socketSends(first)[0]).not.toHaveProperty('modes')
    expect(socketSends(first)[0]).not.toHaveProperty('picked')
    drop(first)
    const second = await reconnected()
    open(second)
    expect(second.sent.slice(-2)).toEqual([off, { ...socketSends(first)[0], modes: ['plan\nplan'] }])
    // Again: turned off only once, so a pick made since for another message stands.
    drop(second)
    const third = await reconnected()
    open(third)
    expect(socketSends(third)).toMatchObject([{ modes: ['plan\nplan'] }])
    expect(third.sent).not.toContainEqual(off)
  })

  test('sent in no mode, it goes again in none, whatever is picked by then', async () => {
    const first = showLive({ extensionUi: ui(false) })
    open(first)
    typeAndSend('just do it')
    drop(first)
    const second = await reconnected()
    open(second)
    expect(socketSends(second)).toMatchObject([{ modes: [] }])
  })

  test('Plan first picked right before, the core not having said so yet: it goes again in Plan first', async () => {
    const first = showLive({ extensionUi: ui(false) })
    open(first)
    const mode = host.querySelector<HTMLElement>('[data-composer-more]')!
    act(() => void mode.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    const item = await vi.waitFor(() => [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((i) => i.textContent!.includes('Plan first'))!)
    act(() => item.click())
    expect(first.sent).toContainEqual({ ...off, on: true })
    typeAndSend('plan it')
    drop(first)
    const second = await reconnected()
    open(second)
    expect(socketSends(second)).toMatchObject([{ text: 'plan it', modes: ['plan\nplan'] }])
  })

  test('/plan with a message: Plan first goes on just before it, and it goes again in it, once; the next goes in none', async () => {
    const first = showLive({ extensionUi: ui(false) })
    open(first)
    typeAndSend('/plan fix it')
    expect(first.sent.slice(-2)).toEqual([{ ...off, on: true }, { type: 'chat.send', chatId: 'space', text: 'fix it', draft: true, id: expect.any(String) }])
    // Before the core has said anything back.
    typeAndSend('next')
    drop(first)
    const second = await reconnected()
    open(second)
    expect(ids(second)).toEqual(ids(first))
    expect(socketSends(second)).toMatchObject([{ text: 'fix it', modes: ['plan\nplan'] }, { text: 'next', modes: [] }])
    accept(second)
    typeAndSend('later')
    drop(second)
    const third = await reconnected()
    open(third)
    expect(socketSends(third)).toMatchObject([{ text: 'later', modes: [] }])
  })

  test('/plan with a message, behind one still waiting to go: only it goes in Plan first', async () => {
    const socket = showLive({ extensionUi: ui(false) })
    // Its snapshot isn't in, so both wait.
    opens(socket)
    typeAndSend('one')
    typeAndSend('/plan fix it')
    expect(socketSends(socket)).toEqual([])
    socket.hear({ type: 'snapshot', chats: [], accepts: true })
    expect(socketSends(socket)).toMatchObject([{ text: 'one', modes: [] }, { text: 'fix it', modes: ['plan\nplan'] }])
    expect(socket.sent.filter((m) => m.type === 'extension.toggle').at(-1)).toEqual(off)
  })

  describe('to an older core, which may go only by what’s picked as a message arrives', () => {
    const older = (socket: FakeSocket) => {
      opens(socket)
      socket.hear({ type: 'snapshot', chats: [view()] })
    }
    /** The core's answer to one context.get. */
    const answers = (socket: FakeSocket, on: boolean) => {
      socket.hear({ type: 'chat.context', chatId: 'space', items: [] })
      socket.hear({ type: 'chat.extensions', ...ui(on) })
    }
    const asks = (socket: FakeSocket) => socket.sent.filter((m) => m.type === 'context.get').length
    const goes = (socket: FakeSocket) => socket.sent.flatMap<string | boolean>((m) => (m.type === 'chat.send' ? [m.text] : m.type === 'extension.toggle' ? [m.on] : []))
    /** Two sent before the snapshot, the second in Plan first; every context.get but the last answered. */
    const waiting = () => {
      const socket = showLive({ extensionUi: ui(false) })
      opens(socket)
      typeAndSend('one')
      typeAndSend('/plan fix it')
      const before = goes(socket).length
      socket.hear({ type: 'snapshot', chats: [view()] })
      expect(socketSends(socket)).toEqual([])
      for (let i = asks(socket); i > 1; i--) answers(socket, false)
      return { socket, since: () => goes(socket).slice(before) }
    }

    test('Plan first is on for only its own message, once the core has said what’s picked', () => {
      const { socket, since } = waiting()
      // Only the last answer counts, and one the core sends unasked doesn't.
      socket.hear({ type: 'chat.extensions', ...ui(true) })
      expect(since()).toEqual([])
      answers(socket, false)
      expect(since()).toEqual(['one', true, 'fix it', false])
      expect(outbox.all()).toEqual([])
    })

    test('Plan first picked while the core is being asked: it’s asked again, and the pick stays', async () => {
      onLine = false
      const socket = showLive({ extensionUi: ui(false) })
      older(socket)
      typeAndSend('just do it')
      goOnline()
      const first = asks(socket)
      const mode = host.querySelector<HTMLElement>('[data-composer-more]')!
      act(() => void mode.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
      const item = await vi.waitFor(() => [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((i) => i.textContent!.includes('Plan first'))!)
      act(() => item.click())
      expect(asks(socket)).toBe(first + 1)
      for (let i = 0; i < first; i++) answers(socket, false)
      expect(goes(socket)).toEqual([true])
      answers(socket, true)
      expect(goes(socket)).toEqual([true, false, 'just do it', true])
    })

    test('given back without its mode, as 0.6.0 does: it’s heard with it', () => {
      const heard: Action[] = []
      onLine = false
      const socket = showLive({ extensionUi: ui(true), hear: (a) => heard.push(a) })
      older(socket)
      typeAndSend('plan it')
      goOnline()
      for (let i = asks(socket); i > 0; i--) answers(socket, false)
      expect(goes(socket)).toEqual([false, true, 'plan it', false])
      socket.hear({ type: 'chat.refused', chatId: 'space', text: 'plan it', attachments: [], error: 'No' })
      return vi.waitFor(() => expect(heard).toContainEqual(expect.objectContaining({ type: 'chat.refused', modes: ['plan\nplan'] })))
    })

    test('for a chat it doesn’t have: one in no mode goes, to be given back, and one in Plan first waits', () => {
      onLine = false
      const socket = showLive({ extensionUi: ui(false) })
      opens(socket)
      socket.hear({ type: 'snapshot', chats: [] })
      typeAndSend('/plan fix it')
      typeAndSend('one')
      goOnline()
      expect(goes(socket).filter((g) => typeof g === 'string')).toEqual(['one'])
      expect(outbox.all().map((h) => h.message.text)).toEqual(['fix it'])
    })
  })

  test('/usage sent right after picking Plan first takes none, so the next message still goes in it', async () => {
    const first = showLive({ extensionUi: ui(false) })
    open(first)
    typeAndSend('/plan')
    typeAndSend('/usage')
    typeAndSend('plan it')
    drop(first)
    const second = await reconnected()
    open(second)
    expect(socketSends(second).at(-1)).toMatchObject({ text: 'plan it', modes: ['plan\nplan'] })
  })
})

describe('outbox: unanswered', () => {
  test('an ordinary send writes nothing to storage', () => {
    const windows = fakeWindows()
    const box = createOutbox(windows.open().load())
    box.track({ type: 'chat.send', chatId: 'a', text: 'hi', id: 's1' })
    expect([box.drop('s1'), box.drop('s1')]).toEqual([true, false])
    expect(windows.writes()).toBe(0)
  })

  test('one the core may have isn’t sent again to a core that can’t tell a repeat, and its row says so', () => {
    const box = createOutbox(fakeWindows().open().load())
    box.track({ type: 'chat.send', chatId: 'space', text: 'maybe', id: 'm1' })
    box.land()
    const send = vi.fn()
    box.flush(send)
    expect(send).not.toHaveBeenCalled()
    show(<QueuedMessages chat={view()} connected send={() => {}} held={box.all()} unhold={() => true} />)
    expect(host.textContent).toBe(`maybe×${SEND_WORDS.unsure}`)
  })
})

test('a held message’s row reads like a queued one, with its attachments named', () => {
  const held = [{ id: 'h1', message: { type: 'chat.send' as const, chatId: 'space', text: 'Look at this' }, names: ['shot.png'] }]
  const unhold = vi.fn(() => true)
  show(
    <>
      <OfflineNote chat={view()} offline={{ offline: true, reason: 'os' }} held />
      <QueuedMessages chat={view()} connected={false} send={() => {}} offline={{ offline: true, reason: 'os' }} held={held} unhold={unhold} />
    </>,
  )
  expect(host.textContent).toBe(`Look at thisshot.png×${OFFLINE_WORDS.queued}`)
  act(() => host.querySelector<HTMLButtonElement>('button')!.click())
  expect(unhold).toHaveBeenCalledWith('h1')
})

test('a held message whose picture was lost in a reload says so plainly on its row', () => {
  const held = [{ id: 'h1', message: { type: 'chat.send' as const, chatId: 'space', text: 'Look at this' }, names: ['shot.png'], lost: true as const }]
  show(<QueuedMessages chat={view()} connected={false} send={() => {}} offline={{ offline: true, reason: 'os' }} held={held} unhold={() => true} />)
  expect(host.textContent).toContain(LOST_FILES)
  expect(host.textContent).toContain('shot.png')
})

test('one left from before that only the user may send says so, and nothing says it sends by itself', () => {
  const held = [{ id: 'h1', message: { type: 'chat.send' as const, chatId: 'space', text: 'Old news' }, back: 'waits' as const }]
  const draw = (more: object) => show(<QueuedMessages chat={view()} connected send={() => {}} held={[{ ...held[0]!, ...more }]} unhold={() => true} offline={{ offline: true, reason: 'os' }} />)
  draw({})
  expect(host.textContent).toBe(`${WAITS_FOR_YOU}Old news×`)
  draw({ maybe: true })
  expect(host.textContent).toBe(`${WAITS_FOR_YOU}Old news×${SEND_WORDS.unsure}`)
})

test('a message sent offline that the window can’t keep tells the user', async () => {
  onLine = false
  // Full: the held message doesn't fit (and jsdom has no IndexedDB to park it in).
  const setItem = Storage.prototype.setItem
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
    if (key.startsWith(BOX_KEY)) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
    setItem.call(this, key, value)
  })
  const notify = vi.fn()
  show(
    <Chat
      chat={view()}
      chats={[view()]}
      engines={[{ id: 'fake', name: 'Fake', enabled: true, installed: true, signedIn: true }]}
      connected
      send={() => {}}
      openSettings={() => {}}
      sidebarOpen
      toggleSidebar={() => {}}
      contextOpen={false}
      contextOverlay={false}
      toggleContext={() => {}}
      columnPx={720}
      notify={notify}
      workFolder={{ defaultPath: '/work', canSandbox: true }}
    />,
  )
  typeAndSend('hello')
  await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(NOT_KEPT))
  expect(queueList()!.textContent).toContain('hello')
})
