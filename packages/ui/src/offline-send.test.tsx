// @vitest-environment jsdom
// A message sent while the computer is offline stays in view as a queued row and goes once it's back (sweep2 OF-01).
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ClientMessage } from '@kothar/core/shared'
import { Chat } from './chat.tsx'
import { useCore } from './connection.ts'
import { OFFLINE_WORDS, OfflineNote, QueuedMessages } from './chat/above-composer.tsx'
import { createOutbox, outbox, OUTBOX_KEY } from './chat/outbox.ts'
import type { ChatView } from './state.ts'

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
  act(() => outbox.flush(() => {}))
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
}
const open = (socket: FakeSocket) =>
  act(() => {
    socket.readyState = FakeSocket.OPEN
    socket.onopen?.()
  })
const socketSends = (socket: FakeSocket) => socket.sent.filter((m) => m.type === 'chat.send')
/** The chat wired to a real useCore over a FakeSocket, as main.tsx wires it. */
function showLive() {
  FakeSocket.made = []
  vi.stubGlobal('WebSocket', FakeSocket)
  function Live() {
    const send = useCore(() => {})
    return (
      <Chat
        chat={view()}
        chats={[view()]}
        engines={[{ id: 'fake', name: 'Fake', enabled: true, installed: true, signedIn: true }]}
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
      { type: 'chat.send', chatId: 'space', text: 'Still there?', draft: true },
    ])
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
    const remove = queueList()!.querySelector<HTMLButtonElement>('button[aria-label="Remove queued message"]')!
    expect(remove.disabled).toBe(false)
    act(() => remove.click())
    await gone(queueList)
    expect(outbox.all()).toEqual([])
    goOnline()
    expect(sends(send)).toEqual([])
  })

  test('online, a message goes straight to Kothar as before', () => {
    const send = vi.fn()
    showChat(view(), send)
    typeAndSend('Hello')
    expect(sends(send)).toHaveLength(1)
    expect(queueList()).toBeNull()
  })
})

describe('outbox', () => {
  const memory = () => {
    const map = new Map<string, string>()
    return {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
      map,
    }
  }

  test('keeps held messages across a reload of the window, and sends every chat’s in order', () => {
    const storage = memory()
    const first = createOutbox(() => storage)
    first.hold({ type: 'chat.send', chatId: 'a', text: 'one' })
    first.hold({ type: 'chat.send', chatId: 'b', text: 'two' }, ['notes.md'])
    expect(JSON.parse(storage.map.get(OUTBOX_KEY)!)).toHaveLength(2)
    const reloaded = createOutbox(() => storage)
    expect(reloaded.all().map((h) => [h.message.text, h.names])).toEqual([['one', undefined], ['two', ['notes.md']]])
    const sent: ClientMessage[] = []
    reloaded.flush((m) => sent.push(m))
    expect(sent.map((m) => m.type === 'chat.send' && m.text)).toEqual(['one', 'two'])
    expect(storage.map.has(OUTBOX_KEY)).toBe(false)
    expect(reloaded.all()).toEqual([])
  })

  test('a damaged saved outbox reads as empty', () => {
    const storage = memory()
    storage.setItem(OUTBOX_KEY, '{not json')
    expect(createOutbox(() => storage).all()).toEqual([])
  })
})

test('a held message’s row reads like a queued one, with its attachments named', () => {
  const held = [{ id: 'h1', message: { type: 'chat.send' as const, chatId: 'space', text: 'Look at this' }, names: ['shot.png'] }]
  const unhold = vi.fn()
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
