// @vitest-environment jsdom
// × on a waiting message of the user's own puts it back in the message box, or sets it aside when the box holds something.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import type { ChatEntry, ClientMessage, ComposerToggleInfo, CoreMessage, QueuedMessage } from '@kothar/core/shared'
import { Chat, QueuedMessages as LateQueue, resetChatForTests } from './chat.tsx'
import { comeBack } from './chat/come-back.ts'
import { missingFiles, NOT_SAVED, SET_ASIDE, unreadFiles } from './chat/take-back.ts'
import { keptUploads } from './chat/kept-uploads.ts'
import { outbox } from './chat/outbox.ts'
import { useCore } from './connection.ts'
import { setToastSink } from './controls.tsx'
import { resetDraftsForTests, saveDraft, stashedCount, stashInOpenBox, takeBacks } from './drafts.ts'
import { pendingOf, setPendingOf } from './pending-attachments.ts'
import { initialState, reduce, type ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const layout = vi.hoisted(() => ({ touch: false }))
vi.mock('./layout.ts', async (original) => ({ ...(await original<typeof import('./layout.ts')>()), typesByTouch: () => layout.touch }))

const view = (change: Partial<ChatView> = {}): ChatView => ({
  id: 'space', name: 'Website', folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T00:00:00.000Z',
  status: 'running', items: [], draft: '', queue: [], ...change,
})
const mine = (change: Partial<QueuedMessage> = {}): QueuedMessage => ({ id: 'q1', text: 'fix the header', byUser: true, ...change })
const file = { name: 'a.txt', mimeType: 'text/plain', base64: 'aGVsbG8=' }

let root: Root
let host: HTMLDivElement
let toasts: { message: string; detail?: string }[]
let sent: ClientMessage[]

beforeAll(() => LateQueue.late.start())
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  layout.touch = false
  toasts = []
  sent = []
  setToastSink((toast) => toasts.push(toast))
  HTMLElement.prototype.scrollTo = vi.fn()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  // Nothing asked for in one test is still waiting in the next.
  takeBacks.on?.({ type: 'chat.queue', chatId: 'space', queue: [] }, () => {})
  act(() => root.unmount())
  host.remove()
  act(() => outbox.flush(() => {}))
  resetDraftsForTests()
  resetChatForTests()
  setPendingOf('space', () => [])
  setToastSink(undefined)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const show = (queue: QueuedMessage[], change: Partial<ChatView> = {}, toggles?: ComposerToggleInfo[], stale?: true) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <Chat
              chat={view({ queue, ...change })}
              chats={[view()]}
              {...(toggles && { extensionUi: { chatId: 'space', panels: [], commands: [], toggles, ...(stale && { stale }) } })}
              engines={[{ id: 'fake', name: 'Fake', enabled: true, installed: true, signedIn: true }]}
              connected
              send={(m) => sent.push(m)}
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
const box = () => host.querySelector<HTMLTextAreaElement>('[data-composer] textarea')!
const button = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!
const press = (name: string) =>
  act(() => {
    button(name).focus()
    button(name).click()
  })
const hear = (message: CoreMessage) => act(() => takeBacks.on!(message, (m) => sent.push(m)))
const answer = (change: object = {}) => hear({ type: 'chat.takenBack', chatId: 'space', id: 'q1', text: 'fix the header', attachments: [], ...change } as CoreMessage)
const unqueues = () => sent.filter((m) => m.type === 'chat.unqueue')

test('Take back puts the text, quotes and files in the empty box once the core has answered, and focuses it', async () => {
  show([mine()])
  press('Take back')
  expect(unqueues()).toEqual([{ type: 'chat.unqueue', chatId: 'space', id: 'q1', confirms: true }])
  expect(box().value).toBe('')
  answer({ text: '> the old header\n\nfix the header', attachments: [file] })
  show([])
  expect(box().value).toBe('fix the header')
  expect(host.querySelector('[data-composer]')!.textContent).toContain('the old header')
  expect(pendingOf('space')).toMatchObject([{ name: 'a.txt', base64: file.base64 }])
  await vi.waitFor(() => expect(document.activeElement).toBe(box()))
  expect(toasts).toEqual([])
})

test('on a touch screen the box isn’t focused, so no keyboard opens', async () => {
  layout.touch = true
  show([mine()])
  press('Take back')
  answer()
  await act(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  expect(box().value).toBe('fix the header')
  expect(document.activeElement).not.toBe(box())
})

test('with something in the box, it is left as it is and the message waits under Stashed, files and all', () => {
  saveDraft('space', 'half a thought')
  show([mine()])
  press('Take back')
  answer({ attachments: [file] })
  expect(box().value).toBe('half a thought')
  expect(pendingOf('space')).toEqual([])
  expect(toasts).toEqual([{ kind: 'info', ...SET_ASIDE }])
  expect(stashedCount('space')).toBe(1)
  // The box emptied by hand: the button shows without the box being drawn anew, and brings it all back.
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), '')
    box().dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => host.querySelector<HTMLButtonElement>('[data-stashed]')!.click())
  expect(box().value).toBe('fix the header')
  expect(pendingOf('space')).toMatchObject([{ name: 'a.txt' }])
  expect(stashedCount('space')).toBe(0)
})

test('a file alone in the box counts as something in it', () => {
  setPendingOf('space', () => [{ id: 'p', name: 'mine.txt', mimeType: 'text/plain', size: 1, base64: 'YQ==' }])
  show([mine()])
  press('Take back')
  answer()
  expect(box().value).toBe('')
  expect(pendingOf('space')).toHaveLength(1)
  expect(stashedCount('space')).toBe(1)
})

test('two taken back at once are never mixed: the first is in the box, the second set aside', () => {
  show([mine(), mine({ id: 'q2', text: 'and the footer' })])
  act(() => host.querySelectorAll<HTMLButtonElement>('button[aria-label="Take back"]').forEach((b) => b.click()))
  answer()
  answer({ id: 'q2', text: 'and the footer' })
  expect(box().value).toBe('fix the header')
  expect(stashedCount('space')).toBe(1)
})

test('a steered one the engine took in first stays out of the box, after a reconnect too', () => {
  show([mine({ steering: true, takeBack: true })])
  press('Take back')
  hear({ type: 'chat.queue', chatId: 'space', queue: [] })
  hear({ type: 'snapshot', chats: [view({ entries: [] })] } as unknown as CoreMessage)
  expect(box().value).toBe('')
  expect(stashedCount('space')).toBe(0)
})

test('the connection drops before the answer: asked again if it still waits, else its words come back', () => {
  show([mine({ attachments: [{ name: 'a.txt', mimeType: 'text/plain', size: 5, path: '/x/a.txt' }] })])
  press('Take back')
  const again = (change: object) => hear({ type: 'snapshot', chats: [{ ...view(), entries: [], ...change }] } as unknown as CoreMessage)
  again({ queue: [mine()] })
  expect(unqueues()).toHaveLength(2)
  expect(box().value).toBe('')
  again({})
  expect(box().value).toBe('fix the header')
  expect(toasts).toEqual([{ kind: 'info', ...missingFiles(['a.txt'], ['/x/a.txt']) }])
})

const said = (text: string, ...paths: string[]) =>
  ({ at: '', type: 'user.message', text, ...(paths.length && { attachments: paths.map((path) => ({ name: 'a.txt', mimeType: 'text/plain', size: 5, path })) }) }) as ChatEntry
const reconnect = (entries: ChatEntry[], from = 0) => hear({ type: 'snapshot', chats: [{ ...view(), entries, from }] } as unknown as CoreMessage)

test('the connection drops and the message had gone: it isn’t offered again', () => {
  show([mine()], { entries: [said('first')] })
  press('Take back')
  reconnect([said('first'), said('fix the header')])
  expect(box().value).toBe('')
  expect(toasts).toEqual([])
})

test('the connection drops: an older message that says the same doesn’t count as this one being sent', () => {
  const entries = [said('yes'), said('yes, and go on')]
  show([mine({ text: 'yes' })], { entries, from: 40 })
  press('Take back')
  reconnect(entries, 40)
  expect(box().value).toBe('yes')
})

test('the connection drops: a newer message that only contains the words doesn’t count either', () => {
  show([mine({ text: 'go' })], { entries: [] })
  press('Take back')
  reconnect([said('going well')])
  expect(box().value).toBe('go')
})

test('the connection drops: a message with only files isn’t forgotten, the notice names them, unless it was sent', () => {
  const files = mine({ text: '', attachments: [{ name: 'a.txt', mimeType: 'text/plain', size: 5, path: '/x/a.txt' }] })
  show([files], { entries: [said('hi')] })
  press('Take back')
  reconnect([said('hi'), said('', '/x/other.txt')])
  expect(toasts).toEqual([{ kind: 'info', ...missingFiles(['a.txt'], ['/x/a.txt']) }])
  toasts = []
  press('Take back')
  reconnect([said('hi'), said('', '/x/a.txt')])
  expect(toasts).toEqual([])
})

test('its mode comes back with it, so a plan-first message is still sent plan first', () => {
  show([mine({ modes: ['plan\nfirst'] })])
  press('Take back')
  answer()
  expect(sent).toContainEqual({ type: 'extension.toggle', chatId: 'space', extension: 'plan', toggle: 'first', on: true })
})

const planFirst: ComposerToggleInfo = { extension: 'plan', id: 'first', label: 'Plan first', on: false }
const turnedOn = () => sent.filter((m) => m.type === 'extension.toggle')
const PLAN_ON = { type: 'extension.toggle', chatId: 'space', extension: 'plan', toggle: 'first', on: true }
const setAside = (modes?: string[]) => {
  saveDraft('space', 'half a thought')
  show([mine(modes && { modes })])
  press('Take back')
  answer()
  // A reload: the window starts again from what's saved, with an empty box.
  act(() => root.unmount())
  saveDraft('space', '')
  root = createRoot(host)
}

test('set aside, it keeps its mode, and is plan first again once it’s back in the box, after a reload too', () => {
  setAside(['plan\nfirst'])
  expect(turnedOn()).toEqual([])
  show([], {}, [planFirst])
  act(() => stashInOpenBox())
  expect(box().value).toBe('fix the header')
  expect(turnedOn()).toEqual([PLAN_ON])
})

test('stashed with ⌘S, a draft takes its mode with it: off for the next message, on again when it’s back, each time', () => {
  const PLAN_OFF = { ...PLAN_ON, on: false }
  saveDraft('space', 'rework the header')
  show([], { status: 'idle' }, [{ ...planFirst, on: true }])
  act(() => stashInOpenBox())
  expect(box().value).toBe('')
  expect(turnedOn()).toEqual([PLAN_OFF])
  // The core says so: something quick is typed and sent with no mode on.
  show([], { status: 'idle' }, [planFirst])
  act(() => stashInOpenBox())
  expect(box().value).toBe('rework the header')
  expect(turnedOn()).toEqual([PLAN_OFF, PLAN_ON])
  // Stashed once more: the mode isn't lost.
  show([], { status: 'idle' }, [{ ...planFirst, on: true }])
  act(() => stashInOpenBox())
  show([], { status: 'idle' }, [planFirst])
  act(() => stashInOpenBox())
  expect(turnedOn()).toEqual([PLAN_OFF, PLAN_ON, PLAN_OFF, PLAN_ON])
})

test('a draft stashed with no mode on switches none, then or when it’s back', () => {
  saveDraft('space', 'rework the header')
  show([], { status: 'idle' }, [planFirst])
  act(() => stashInOpenBox())
  act(() => stashInOpenBox())
  expect(box().value).toBe('rework the header')
  expect(turnedOn()).toEqual([])
})

test('brought back before the core has said which modes there are, its mode is asked for all the same', () => {
  setAside(['plan\nfirst'])
  show([])
  act(() => stashInOpenBox())
  expect(turnedOn()).toEqual([PLAN_ON])
})

test('until this chat’s modes arrive, the last chat’s, drawn meanwhile, are never taken for its own', () => {
  // The first look at a chat borrows what the last one had (state.ts follow), marked stale.
  const borrowed = (toggles: ComposerToggleInfo[]) => {
    const before = reduce({ ...initialState, chats: [view({ id: 'other' }), view()], selectedId: 'other' }, { type: 'chat.extensions', chatId: 'other', panels: [], commands: [], toggles })
    const { extensionUi } = reduce(before, { type: 'select', chatId: 'space' })
    expect(extensionUi).toMatchObject({ chatId: 'space', stale: true, toggles })
    show([], { status: 'idle' }, extensionUi!.toggles, extensionUi!.stale)
  }
  // The last chat had no Plan first: this one's is still asked for.
  setAside(['plan\nfirst'])
  borrowed([])
  act(() => stashInOpenBox())
  expect(turnedOn()).toEqual([PLAN_ON])
  // The last chat's was on: that says nothing of this draft's.
  borrowed([{ ...planFirst, on: true }])
  act(() => stashInOpenBox())
  expect(box().value).toBe('')
  expect(turnedOn()).toEqual([PLAN_ON])
})

test('a mode whose extension is off or gone by then is left out, without a word', () => {
  setAside(['plan\nfirst'])
  // The core leaves the list out when no extension has a mode.
  const { extensionUi } = reduce({ ...initialState, selectedId: 'space' }, { type: 'chat.extensions', chatId: 'space', panels: [], commands: [] })
  expect(extensionUi?.toggles).toEqual([])
  show([], {}, extensionUi!.toggles)
  act(() => stashInOpenBox())
  expect(box().value).toBe('fix the header')
  expect(turnedOn()).toEqual([])
})

test('a stash an older version saved, or one with odd modes, still opens', () => {
  localStorage.setItem('kothar.draftStash', JSON.stringify({ space: [{ text: 'odd', quotes: [], modes: [3, 'plan\nfirst'] }, { text: 'old', quotes: [] }] }))
  show([], {}, [planFirst])
  act(() => stashInOpenBox())
  expect(box().value).toBe('old')
  expect(turnedOn()).toEqual([])
  act(() => root.unmount())
  saveDraft('space', '')
  root = createRoot(host)
  show([], {}, [planFirst])
  act(() => stashInOpenBox())
  expect(box().value).toBe('odd')
  expect(turnedOn()).toEqual([PLAN_ON])
})

test('what was typed in an edit left open before a restart comes back, not the old words', () => {
  localStorage.setItem('kothar.queueEdit.q1', 'fix the header and footer')
  show([mine({ editing: true })])
  press('Take back')
  answer()
  expect(box().value).toBe('fix the header and footer')
  expect(localStorage.getItem('kothar.queueEdit.q1')).toBeNull()
})

test('a report, another space’s message or an extension’s is only removed', () => {
  show([{ id: 'r1', text: 'done', report: { chatId: 'w', name: 'W' } }])
  expect(button('Take back')).toBeNull()
  press('Remove queued message')
  expect(unqueues()).toHaveLength(1)
  hear({ type: 'chat.takenBack', chatId: 'space', id: 'r1', text: 'done', attachments: [] })
  expect(box().value).toBe('')
})

test('a message held while offline comes back with its files; ones lost in a reload are named', async () => {
  show([])
  await act(() => outbox.hold({ type: 'chat.send', chatId: 'space', text: 'when you’re back', attachments: [file], draft: true }).then(() => {}))
  press('Take back')
  expect(outbox.all()).toEqual([])
  expect(box().value).toBe('when you’re back')
  expect(pendingOf('space')).toMatchObject([{ name: 'a.txt' }])

  act(() => saveDraft('space', ''))
  setPendingOf('space', () => [])
  await act(() => outbox.hold({ type: 'chat.send', chatId: 'space', text: 'see this', attachments: [{ ...file, name: 'shot.png' }], draft: true }).then(() => {}))
  // As a reload finds it with its files gone.
  delete outbox.all()[0]!.message.attachments
  await vi.waitFor(() => expect(button('Take back')).not.toBeNull())
  press('Take back')
  expect(box().value).toBe('see this')
  expect(toasts).toEqual([{ kind: 'info', ...missingFiles(['shot.png']) }])
})

test('an undone message’s files that didn’t come back are named, with where Kothar’s copy is', () => {
  const unread = [{ name: 'shot.png', path: '/chats/1/attachments/shot.png' }]
  hear({ type: 'chat.undone', chatId: 'space', text: 'look', attachments: [file], missing: ['b.txt'], unread })
  expect(toasts).toEqual([{ kind: 'info', ...missingFiles(['b.txt']) }, unreadFiles(unread)])
  hear({ type: 'chat.undone', chatId: 'space', text: 'look', attachments: [file] })
  expect(toasts).toHaveLength(2)
})

const undone = (change: { modes?: string[] } = {}) =>
  act(() => comeBack({ type: 'chat.undone', chatId: 'space', text: 'fix the header', attachments: [], ...change }, (m) => sent.push(m)))

test.each(['', 'and the footer'])('an undone Plan first message is back with Plan first on (typed meanwhile: "%s")', (typed) => {
  saveDraft('space', typed)
  show([], { status: 'idle' }, [planFirst])
  undone({ modes: ['plan\nfirst'] })
  expect(box().value).toBe(typed ? `fix the header\n\n${typed}` : 'fix the header')
  expect(turnedOn()).toEqual([PLAN_ON])
  // Once: the user may turn it off.
  show([], { status: 'idle', draft: 'x' }, [planFirst])
  expect(turnedOn()).toHaveLength(1)
})

test('an undone message that ran in two modes gets both back, whichever came first: either may be what made it read only', () => {
  const both = ['plan\nfirst', 'research\ndeep']
  for (const modes of [both, both.toReversed()]) {
    sent.length = 0
    undone({ modes })
    const [first, second] = modes.map((mode) => mode.split('\n'))
    expect(turnedOn()).toEqual([
      { ...PLAN_ON, extension: first![0], toggle: first![1] },
      { ...PLAN_ON, extension: second![0], toggle: second![1], also: true },
    ])
  }
})

test('an undone message sent in no mode leaves the box’s own as it is', () => {
  show([], { status: 'idle' }, [{ ...planFirst, on: true }])
  undone()
  expect(box().value).toBe('fix the header')
  expect(sent.filter((m) => m.type === 'extension.toggle')).toEqual([])
})

const noRoom = () =>
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError')
  })

test('with no room left to save, the words are in the box all the same, and the user hears they aren’t saved', () => {
  show([mine()])
  press('Take back')
  const full = noRoom()
  answer({ text: '> the old header\n\nfix the header', attachments: [file] })
  hear({ type: 'chat.queue', chatId: 'space', queue: [] })
  show([])
  expect(box().value).toBe('fix the header')
  expect(host.querySelector('[data-composer]')!.textContent).toContain('the old header')
  expect(pendingOf('space')).toMatchObject([{ name: 'a.txt' }])
  expect(toasts).toMatchObject([{ message: 'Couldn’t save a.txt' }, NOT_SAVED])
  // Room again: the next change saves it, and nothing more is said.
  full.mockRestore()
  act(() => saveDraft('space', 'fix the header now'))
  expect(JSON.parse(localStorage.getItem('kothar.drafts')!)).toEqual({ space: 'fix the header now' })
})

test('with no room left and something in the box, it waits under Stashed all the same', () => {
  saveDraft('space', 'half a thought')
  show([mine()])
  press('Take back')
  noRoom()
  answer()
  expect(box().value).toBe('half a thought')
  expect(stashedCount('space')).toBe(1)
  expect(toasts).toEqual([{ kind: 'info', ...SET_ASIDE }, { kind: 'info', ...NOT_SAVED }])
  act(() => saveDraft('space', ''))
  act(() => root.unmount())
  root = createRoot(host)
  show([])
  act(() => stashInOpenBox())
  expect(box().value).toBe('fix the header')
})

test('if putting it back fails, it’s kept, and the queue without it tries again instead of taking it for sent', () => {
  show([mine()])
  press('Take back')
  const broken = vi.spyOn(crypto, 'randomUUID').mockImplementation(() => {
    throw new Error('broken')
  })
  expect(() => takeBacks.on!({ type: 'chat.takenBack', chatId: 'space', id: 'q1', text: 'fix the header', attachments: [file] }, () => {})).toThrow('broken')
  broken.mockRestore()
  hear({ type: 'chat.queue', chatId: 'space', queue: [] })
  expect(box().value).toBe('fix the header')
})

class FakeSocket {
  static OPEN = 1
  static last: FakeSocket
  readyState = 1
  sent: ClientMessage[] = []
  onopen?: () => void
  onmessage?: (e: { data: string }) => void
  constructor() {
    FakeSocket.last = this
  }
  send(data: string) {
    this.sent.push(JSON.parse(data))
  }
  close() {}
}

test('an error while putting a message back doesn’t keep what the core said from the window', async () => {
  vi.stubGlobal('WebSocket', FakeSocket)
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  const heard: string[] = []
  const dispatch = (action: { type: string }) => void heard.push(action.type)
  const Live = () => (useCore(dispatch), null)
  act(() => root.render(<Live />))
  const on = takeBacks.on
  takeBacks.on = () => {
    throw new Error('broken')
  }
  try {
    FakeSocket.last.onmessage!({ data: JSON.stringify({ type: 'snapshot', chats: [] }) })
    await vi.waitFor(() => expect(heard).toContain('snapshot'))
    expect(errors).toHaveBeenCalledOnce()
  } finally {
    takeBacks.on = on
  }
})

/** Kothar opens again: the window starts from what's saved, and its first snapshot comes before the queue's code. */
async function reopen(chat?: (Partial<ChatView> & { handedBack?: string[] }) | 'away', then?: CoreMessage) {
  vi.resetModules()
  const after = await import('./drafts.ts')
  const asks: ClientMessage[] = []
  const said = { type: 'snapshot', chats: chat === 'away' ? [] : [{ ...view({ entries: [] }), ...chat }] } as unknown as CoreMessage
  after.takeBacks.missed = () => after.takeBacks.on!(said, (m) => asks.push(m))
  await import('./chat/take-back.ts')
  await vi.waitFor(() => expect(after.takeBacks.missed).toBeUndefined())
  if (then) after.takeBacks.on!(then, (m) => asks.push(m))
  return { asks, inBox: after.draftOf('space'), stashed: after.stashedCount('space') }
}
const keptAsks = () => Object.keys(localStorage).filter((key) => key.startsWith('kothar.takeBack.'))

test('Kothar quits before the engine answers: after the restart it’s back in the box, once, in its mode', async () => {
  show([mine({ steering: true, takeBack: true, modes: ['plan\nfirst'] })], { entries: [said('fix the header')] })
  press('Take back')
  expect(await reopen({ entries: [said('fix the header')] })).toEqual({ asks: [PLAN_ON], inBox: 'fix the header', stashed: 0 })
  expect(keptAsks()).toEqual([])
  expect(await reopen()).toEqual({ asks: [], inBox: 'fix the header', stashed: 0 })
})

test('Kothar quits before the engine answers with something in the box: after the restart it’s under Stashed', async () => {
  saveDraft('space', 'half a thought')
  show([mine({ steering: true, takeBack: true })], { entries: [] })
  press('Take back')
  expect(await reopen()).toEqual({ asks: [], inBox: 'half a thought', stashed: 1 })
})

test('Kothar quits before the engine answers, and it was sent after all: it isn’t offered again', async () => {
  show([mine({ steering: true, takeBack: true })], { entries: [said('first')] })
  press('Take back')
  expect(await reopen({ entries: [said('first'), said('fix the header')] })).toEqual({ asks: [], inBox: '', stashed: 0 })
  expect(keptAsks()).toEqual([])
})

test('Kothar quits before the engine answers, and where the log ended isn’t known: its words come back', async () => {
  show([mine({ steering: true, takeBack: true })])
  press('Take back')
  expect(await reopen({ entries: [said('fix the header')] })).toMatchObject({ inBox: 'fix the header' })
})

test('still queued after the restart, it’s asked for again and kept until the answer', async () => {
  show([mine()], { entries: [] })
  press('Take back')
  expect(await reopen({ queue: [mine()] })).toEqual({ asks: [{ type: 'chat.unqueue', chatId: 'space', id: 'q1', confirms: true }], inBox: '', stashed: 0 })
  expect(keptAsks()).toHaveLength(1)
})

test('once the core has answered, or sent it first, nothing of it is kept for a restart', () => {
  show([mine(), mine({ id: 'q2', text: 'and the footer' })], { entries: [] })
  act(() => host.querySelectorAll<HTMLButtonElement>('button[aria-label="Take back"]').forEach((b) => b.click()))
  expect(keptAsks()).toHaveLength(2)
  answer()
  expect(keptAsks()).toHaveLength(1)
  hear({ type: 'chat.queue', chatId: 'space', queue: [] })
  expect(keptAsks()).toEqual([])
})

test('the snapshot that comes before the queue’s code has loaded waits for it', () => {
  vi.stubGlobal('WebSocket', FakeSocket)
  const Live = () => (useCore(() => {}), null)
  act(() => root.render(<Live />))
  const { on } = takeBacks
  takeBacks.on = undefined
  const heard = vi.fn()
  try {
    FakeSocket.last.onmessage!({ data: JSON.stringify({ type: 'snapshot', chats: [] }) })
    takeBacks.on = heard
    takeBacks.missed!()
    expect(heard).toHaveBeenCalledWith({ type: 'snapshot', chats: [] }, expect.any(Function))
  } finally {
    takeBacks.on = on
    takeBacks.missed = undefined
  }
})

test('a file Kothar couldn’t read just now is said to be where it was kept, not gone', () => {
  show([mine()])
  press('Take back')
  answer({ missing: ['b.txt'], unread: [{ name: 'shot.png', path: '/chats/1/attachments/shot.png' }] })
  expect(box().value).toBe('fix the header')
  expect(toasts).toEqual([
    { kind: 'info', ...missingFiles(['b.txt']) },
    { kind: 'error', message: 'Couldn’t bring back shot.png', detail: 'Kothar couldn’t read or copy it just now. Attach again from /chats/1/attachments/shot.png' },
  ])
})

const here = (change: Partial<ChatView> = {}) => ({ ...view({ entries: [] }), ...change })
const back = {
  'a later snapshot': (change?: Partial<ChatView>) => ({ type: 'snapshot', chats: [here(change)] }) as unknown as CoreMessage,
  'the space opening again': (change?: Partial<ChatView>) => ({ type: 'chat.added', chat: here(change) }) as unknown as CoreMessage,
}

test.each(Object.entries(back))('a space missing after the restart keeps its message, and %s puts it back in its mode', async (_how, returns) => {
  show([mine({ steering: true, takeBack: true, modes: ['plan\nfirst'] })], { entries: [] })
  press('Take back')
  expect(await reopen('away')).toEqual({ asks: [], inBox: '', stashed: 0 })
  expect(keptAsks()).toHaveLength(1)
  expect(await reopen('away', returns())).toEqual({ asks: [PLAN_ON], inBox: 'fix the header', stashed: 0 })
  expect(keptAsks()).toEqual([])
})

test.each(Object.entries(back))('a space missing after the restart, whose message was sent after all: %s gives nothing back', async (_how, returns) => {
  show([mine({ steering: true, takeBack: true })], { entries: [said('first')] })
  press('Take back')
  await reopen('away')
  expect(keptAsks()).toHaveLength(1)
  expect(await reopen('away', returns({ entries: [said('first'), said('fix the header')] }))).toEqual({ asks: [], inBox: '', stashed: 0 })
  expect(keptAsks()).toEqual([])
})

test('a space that opens again with the message still queued is asked for it again', async () => {
  show([mine()], { entries: [] })
  press('Take back')
  expect(await reopen('away', back['the space opening again']({ queue: [mine()] }))).toMatchObject({ asks: [{ type: 'chat.unqueue', chatId: 'space', id: 'q1', confirms: true }], inBox: '' })
  expect(keptAsks()).toHaveLength(1)
})

test('a removed space lets go of its message; another one’s stays', async () => {
  show([mine()], { entries: [] })
  press('Take back')
  await reopen('away', { type: 'chat.removed', chatId: 'other' })
  expect(keptAsks()).toHaveLength(1)
  await reopen('away', { type: 'chat.removed', chatId: 'space' })
  expect(keptAsks()).toEqual([])
})

test('turning off a space’s extension keeps its message, and turning it on again puts it back', async () => {
  show([mine({ modes: ['plan\nfirst'] })], { entries: [] })
  press('Take back')
  await reopen('away', { type: 'chat.removed', chatId: 'space', away: true })
  expect(keptAsks()).toHaveLength(1)
  expect(await reopen('away', back['the space opening again']())).toEqual({ asks: [PLAN_ON], inBox: 'fix the header', stashed: 0 })
  expect(keptAsks()).toEqual([])
})

test('a message whose space stays away is let go of after 30 days, counted from now when it was saved without its time', async () => {
  const day = 24 * 60 * 60 * 1000
  const start = Date.now()
  const now = vi.spyOn(Date, 'now').mockReturnValue(start)
  localStorage.setItem('kothar.takeBack.q1', JSON.stringify({ chatId: 'space', message: mine() }))
  await reopen('away')
  now.mockReturnValue(start + 29 * day)
  await reopen('away')
  expect(keptAsks()).toHaveLength(1)
  now.mockReturnValue(start + 31 * day)
  await reopen('away')
  expect(keptAsks()).toEqual([])
})

const ack = { type: 'chat.handedBack', chatId: 'space', id: 'q1', saved: true }
const askAgain = { ...ack, saved: false }

test('the core hears the message is back only once its files are saved here', async () => {
  let saved = (_: boolean) => {}
  vi.spyOn(keptUploads, 'keep').mockImplementation(() => new Promise((done) => (saved = done)))
  show([mine()])
  press('Take back')
  answer({ kept: 'q1', attachments: [{ ...file, name: 'big.txt', base64: btoa('x'.repeat(2_000_001)) }] })
  await act(async () => {})
  expect(sent).not.toContainEqual(ack)
  await act(async () => saved(true))
  expect(sent.filter((m) => m.type === 'chat.handedBack')).toEqual([ack])
})

test('the connection drops before the answer: it’s asked for again, and comes back once, with its file', async () => {
  show([mine({ attachments: [{ name: 'a.txt', mimeType: 'text/plain', size: 5, path: '/a.txt' }] })], { entries: [] })
  press('Take back')
  const { asks, inBox } = await reopen({ handedBack: ['q1'] })
  expect([asks, inBox]).toEqual([[askAgain], ''])
  const after = await reopen({ handedBack: ['q1'] }, { type: 'chat.takenBack', chatId: 'space', id: 'q1', kept: 'q1', text: 'fix the header', attachments: [file] })
  await vi.waitFor(() => expect(after.asks).toEqual([askAgain, ack]))
  expect(after.inBox).toBe('fix the header')
  expect((await import('./pending-attachments.ts')).pendingOf('space')).toMatchObject([{ name: 'a.txt', base64: file.base64 }])
  // The core never heard: told once more, and nothing comes back a second time.
  expect(await reopen({ handedBack: ['q1'] })).toEqual({ asks: [ack], inBox: 'fix the header', stashed: 0 })
  expect(keptAsks()).toEqual([])
})

test('a queue without it, said before the core hears it’s asked for again, doesn’t let go of it', async () => {
  show([mine()], { entries: [] })
  press('Take back')
  await reopen({ handedBack: ['q1'] }, { type: 'chat.queue', chatId: 'space', queue: [] })
  expect(keptAsks()).toHaveLength(1)
})

test('a reload while its file was still being saved fills the file in, and adds nothing twice', async () => {
  let saved = (_: boolean) => {}
  vi.spyOn(keptUploads, 'keep').mockImplementation(() => new Promise((done) => (saved = done)))
  const big = { ...file, name: 'big.txt', base64: btoa('x'.repeat(2_000_001)) }
  show([mine()])
  press('Take back')
  answer({ kept: 'q1', attachments: [big] })
  const after = await reopen({ handedBack: ['q1'] }, { type: 'chat.takenBack', chatId: 'space', id: 'q1', kept: 'q1', text: 'fix the header', attachments: [big] })
  expect(after).toMatchObject({ inBox: 'fix the header', stashed: 0 })
  expect((await import('./pending-attachments.ts')).pendingOf('space')).toMatchObject([{ name: 'big.txt', base64: big.base64 }])
  // The page before the reload still waits for it, and so would every later test's files.
  await act(async () => saved(true))
})

test('another window open beside the one that asked leaves it alone', async () => {
  const held = new Set<string>()
  const locks = {
    request: async (name: string, a: { signal: AbortSignal } | (() => unknown), b?: () => unknown) => {
      if (!b) return held.add(name) && (a as () => unknown)()
      if (held.has(name)) throw new DOMException('timed out', 'TimeoutError')
      return b()
    },
  }
  vi.stubGlobal('navigator', new Proxy(navigator, { get: (real, key) => (key === 'locks' ? locks : Reflect.get(real, key, real)) }))
  vi.resetModules()
  const first = await import('./chat/take-back.ts')
  first.takeBack({ id: 'space', entries: [] }, mine(), () => {})
  const beside = await reopen({ handedBack: ['q1'] })
  expect([beside.asks, beside.inBox, keptAsks().length]).toEqual([[], '', 1])
  // The first one is gone, as after a quit: whoever opens next takes it over.
  held.clear()
  expect((await reopen({ handedBack: ['q1'] })).asks).toEqual([askAgain])
})

test('connected again with an undo unanswered, the code that asks again loads at once, not when the window is idle', async () => {
  vi.stubGlobal('WebSocket', FakeSocket)
  const Live = () => (useCore(() => {}), null)
  act(() => root.render(<Live />))
  const { on, need } = takeBacks
  takeBacks.on = undefined
  takeBacks.need = vi.fn()
  try {
    FakeSocket.last.onmessage!({ data: JSON.stringify({ type: 'snapshot', chats: [] }) })
    expect(takeBacks.need).toHaveBeenCalledOnce()
  } finally {
    Object.assign(takeBacks, { on, need, missed: undefined })
  }
  vi.resetModules()
  const { takeBacks: fresh } = await import('./drafts.ts')
  const { askUndo } = await import('./chat/handed-back.ts')
  fresh.need!()
  await vi.dynamicImportSettled()
  expect(fresh.on).toBeUndefined()
  askUndo('space', 3, () => {})
  await vi.waitFor(() => expect(fresh.on).toBeDefined())
})

test('an undo asked for before that code loaded isn’t let go of by the snapshot from before it', async () => {
  vi.resetModules()
  const { takeBacks: fresh } = await import('./drafts.ts')
  const { askUndo, asked } = await import('./chat/handed-back.ts')
  const said = { type: 'snapshot', chats: [view({ entries: [] })] } as unknown as CoreMessage
  const asks: ClientMessage[] = []
  const say = (m: ClientMessage) => asks.push(m)
  fresh.missed = () => fresh.on!(said, say)
  fresh.need!()
  askUndo('space', 3, say)
  await vi.waitFor(() => expect(fresh.missed).toBeUndefined())
  expect(asked.size).toBe(1)
  // The next connection's does say: the undo never reached the core.
  fresh.on!(said, say)
  expect(asked.size).toBe(0)
})
