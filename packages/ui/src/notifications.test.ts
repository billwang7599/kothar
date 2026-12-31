import { INBOX_TARGET } from './inbox.ts'
import { describe, expect, it } from 'vitest'
import type { ChatEntry, CoreMessage } from '@kothar/core/shared'
import { createNotifier, DEFAULT_NOTIFICATIONS, excerpt, merged, type NotificationPrefs, type Seen } from './notifications.ts'
import type { ChatView } from './state.ts'

const chat = (id: string, name: string, parent?: string): ChatView => ({
  id,
  name,
  engine: 'fake',
  folders: [],
  files: [],
  archived: false,
  createdAt: '2026-11-10T00:00:00Z',
  status: 'running',
  items: [],
  draft: '',
  queue: [],
  ...(parent && { parentId: parent, worker: true }),
})

const chats = [chat('a', 'Alpha'), chat('b', 'Beta'), chat('w', 'Fixer', 'a'), chat('main', 'Home')]
const away: Seen = { chats, selectedId: 'a', looking: false }
const here: Seen = { ...away, looking: true }

type Unstamped = ChatEntry extends infer E ? (E extends ChatEntry ? Omit<E, 'at'> : never) : never
const entry = (chatId: string, e: Unstamped): CoreMessage =>
  ({ type: 'chat.entry', chatId, entry: { at: '2026-11-10T00:00:01Z', ...e } }) as CoreMessage
const reply = (chatId: string, text: string) => entry(chatId, { type: 'text.completed', text })
const done = (chatId: string, error?: string) => entry(chatId, { type: 'turn.completed', ...(error && { error }) })
const asks = (chatId: string) =>
  entry(chatId, {
    type: 'permission.requested',
    requestId: 'r1',
    name: 'Bash',
    kind: 'shell',
    summary: 'npm test',
    command: 'npm test',
    input: {},
  })

// A notifier on a hand-run timer: flush() fires the burst's timer.
function harness(prefs: Partial<NotificationPrefs> = {}) {
  const shown: { title: string; body: string; open?: string }[] = []
  let pending: (() => void) | undefined
  const notifier = createNotifier((s) => shown.push(s), {
    timer: { set: (run) => ((pending = run), 1), clear: () => (pending = undefined) },
    settings: () => ({ ...DEFAULT_NOTIFICATIONS, ...prefs }),
  })
  const flush = () => {
    const run = pending
    pending = undefined
    run?.()
  }
  return { shown, notifier, flush }
}

describe('notifications', () => {
  it('tell of a space finishing while the window is away, with its last reply', () => {
    const t = harness()
    t.notifier.observe(reply('b', 'All tests pass.\n\nShipped it.'), away)
    t.notifier.observe(done('b'), away)
    t.flush()
    expect(t.shown).toEqual([{ title: 'Beta', body: 'All tests pass. Shipped it.', open: 'b' }])
  })

  it('never tell of a worker finishing, but do of its error and its requests, opening its space', () => {
    const t = harness()
    t.notifier.observe(done('w'), away)
    t.flush()
    expect(t.shown).toEqual([])
    t.notifier.observe(entry('w', { type: 'turn.started' }), away)
    t.notifier.observe(done('w', 'API Error: 500'), away)
    t.flush()
    expect(t.shown).toEqual([{ title: 'Alpha: Fixer', body: 'Your AI is having trouble right now.', open: 'a' }])
  })

  it('say nothing of a turn the user stopped, or of a session ending after its turn', () => {
    const t = harness()
    t.notifier.observe(done('b', 'Interrupted'), away)
    t.notifier.observe(done('a'), away)
    t.notifier.observe(entry('a', { type: 'session.ended', error: 'exit 1' }), away)
    t.flush()
    expect(t.shown).toEqual([{ title: 'Alpha', body: 'Finished', open: 'a' }])
  })

  it('with the window in front: nothing about the open space or its workers, nothing finished, but another space asking', () => {
    const t = harness()
    t.notifier.observe(asks('a'), here)
    t.notifier.observe(asks('w'), here)
    t.notifier.observe(done('b'), here)
    t.flush()
    expect(t.shown).toEqual([])
    t.notifier.observe(asks('b'), here)
    t.flush()
    expect(t.shown).toEqual([{ title: 'Beta', body: 'Asks to npm test', open: 'b' }])
  })

  it('a card with its own buttons is named by what a yes does, not by its details', () => {
    const t = harness()
    const buttons = { allow: 'Make space', deny: 'Don’t make it' }
    t.notifier.observe(entry('b', { type: 'permission.requested', requestId: 'r', name: 'Make the space "App"', kind: 'other', summary: 'Folders it can work in:\n/x', input: {}, buttons }), away)
    t.flush()
    expect(t.shown).toEqual([{ title: 'Beta', body: 'Make the space "App"?', open: 'b' }])
  })

  it('leave out a turn that only answered another space, which tells the user itself; not one the user wrote in too', () => {
    const at = '2026-11-10T00:00:00Z'
    const asked = { at, type: 'worker.report', chatId: 'main', name: 'Home', text: 'Which port?', space: { hops: 1 } } as ChatEntry
    const wrote = { at, type: 'user.message', text: 'And the host', midTurn: true } as ChatEntry
    const seen = (entries: ChatEntry[], homeGone = false): Seen => ({
      ...away,
      chats: chats.filter((c) => c.id !== 'main' || !homeGone).map((c) => (c.id === 'b' ? { ...c, entries } : c)),
    })
    const told = (entries: ChatEntry[], error?: string, homeGone?: boolean) => {
      const t = harness()
      t.notifier.observe(done('b', error), seen(entries, homeGone))
      t.flush()
      return t.shown.map((s) => s.title)
    }
    expect(told([asked])).toEqual([])
    expect(told([asked], 'Out of credit')).toEqual([])
    expect(told([asked, wrote])).toEqual(['Beta'])
    expect(told([asked], undefined, true)).toEqual(['Beta'])
  })

  it('turn a burst into one, opening the most urgent', () => {
    const t = harness()
    t.notifier.observe(done('a'), away)
    t.notifier.observe(done('main'), away)
    t.notifier.observe(asks('b'), away)
    t.flush()
    expect(t.shown).toEqual([{ title: '3 updates in Kothar', body: 'Alpha, Home, Beta', open: 'b' }])
  })

  it('open the Inbox for several finished spaces, and the space itself for one', () => {
    const t = harness()
    t.notifier.observe(done('a'), away)
    t.notifier.observe(done('b'), away)
    t.flush()
    t.notifier.observe(entry('b', { type: 'turn.started' }), away)
    t.notifier.observe(done('b'), away)
    t.flush()
    expect(t.shown.map(({ title, open }) => [title, open])).toEqual([['2 finished', INBOX_TARGET], ['Beta', 'b']])
  })

  it('keep the more urgent of two about one chat: a hold after an error asks instead', () => {
    const t = harness()
    t.notifier.observe(done('b', 'Connection error'), away)
    t.notifier.observe(
      { type: 'chat.waits', chatId: 'b', waits: [{ extension: 'reconnect', text: 'Offline: will continue', buttons: [] }] },
      away,
    )
    t.flush()
    expect(t.shown).toEqual([{ title: 'Beta', body: 'Offline: will continue', open: 'b' }])
  })

  it('tell of a wait only when it is new', () => {
    const t = harness()
    const waiting = { ...away, chats: chats.map((c) => (c.id === 'b' ? { ...c, waits: [{ extension: 'x', text: 'Log in', buttons: [] }] } : c)) }
    t.notifier.observe({ type: 'chat.waits', chatId: 'b', waits: [{ extension: 'x', text: 'Log in', buttons: [] }] }, waiting)
    t.flush()
    expect(t.shown).toEqual([])
  })

  it('follow the settings: all off, or one kind off', () => {
    const off = harness({ enabled: false })
    off.notifier.observe(asks('b'), away)
    off.notifier.observe({ type: 'notify', extension: 'x', title: 'Hi', body: '' }, away)
    off.flush()
    expect(off.shown).toEqual([])
    const noFinished = harness({ finished: false })
    noFinished.notifier.observe(done('b'), away)
    noFinished.notifier.observe(done('a', 'Boom'), away)
    noFinished.flush()
    expect(noFinished.shown).toEqual([{ title: 'Alpha', body: 'Boom', open: 'a' }])
  })

  it("show an extension's own, opening the chat it names", () => {
    const t = harness()
    t.notifier.observe({ type: 'notify', extension: 'reconnect', title: 'Couldn’t carry on', body: 'Still offline', chatId: 'w' }, away)
    t.notifier.observe({ type: 'notify', extension: 'x', title: 'Updated', body: '' }, away)
    t.flush()
    expect(t.shown).toEqual([{ title: '2 notifications', body: 'Couldn’t carry on, Updated', open: 'a' }])
  })

  it('cut long lines', () => {
    expect(excerpt('a'.repeat(200))).toHaveLength(140)
    expect(merged([{ kind: 'finished', title: 'A', body: 'x' }])).toEqual({ title: 'A', body: 'x' })
  })
})

describe('with the Inbox in view', () => {
  const inbox: Seen = { chats, selectedId: '', looking: true, inbox: true }
  const told = (message: CoreMessage, seen: Seen) => {
    const t = harness()
    t.notifier.observe(message, seen)
    t.flush()
    return t.shown.length
  }
  const waits = (goesOn: boolean): CoreMessage => ({ type: 'chat.waits', chatId: 'b', waits: [{ extension: 'x', text: 'Waits', goesOn }] }) as unknown as CoreMessage

  it('says nothing of what has a row there: a space’s or subagent’s card, a wait, an error', () => {
    for (const message of [asks('b'), asks('w'), waits(false), done('b', 'Out of credit')]) {
      expect(told(message, inbox)).toBe(0)
      // Under a dialog, in the background or with a chat open, it does.
      expect(told(message, { ...inbox, inbox: false })).toBe(1)
      expect(told(message, { ...inbox, looking: false })).toBe(1)
    }
  })

  it('still tells of what has none: a wait that goes on by itself, a subagent’s error, an extension’s own', () => {
    const own = { type: 'notify', title: 'Build', body: 'Done' } as unknown as CoreMessage
    for (const message of [waits(true), done('w', 'Broke'), own]) expect(told(message, inbox)).toBe(1)
  })
})
