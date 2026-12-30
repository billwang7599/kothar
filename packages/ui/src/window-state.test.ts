import { describe, expect, test } from 'vitest'
import type { ChatEntry, ChatState, CoreMessage } from '@kothar/core/shared'
import { endOf, initialState, reduce, TAIL_KEEP, type ChatView, type State } from './state.ts'

const at = '2026-01-01T00:00:00.000Z'
// Four entries a turn: the question, a tool call (two entries) and the answer.
const turn = (n: number): ChatEntry[] => [
  { at, type: 'user.message', text: `question ${n}` },
  { at, type: 'tool.started', toolId: `t${n}`, name: 'Bash', kind: 'shell', summary: `step ${n}`, input: {} },
  { at, type: 'tool.completed', toolId: `t${n}`, output: 'ok', isError: false },
  { at, type: 'text.completed', text: `answer ${n}` },
]
const log = Array.from({ length: 200 }, (_, n) => turn(n)).flat()
const turnAt = (n: number) => n * 4

const opened = (from: number, chats: Partial<ChatState>[] = []): State =>
  reduce(initialState, {
    type: 'snapshot',
    chats: [
      { id: 'c1', name: 'long', folders: [], files: [], engine: 'fake', archived: false, createdAt: at, status: 'idle', entries: log.slice(from), from, draft: '', queue: [] },
      ...chats,
    ],
  } as unknown as CoreMessage)
const select = (state: State, chatId: string) => reduce(state, { type: 'select', chatId })
const chat = (state: State, id = 'c1') => state.chats.find((c) => c.id === id)!
const before = (from: number, to: number): CoreMessage => ({ type: 'chat.history', chatId: 'c1', before: to, from, entries: log.slice(from, to) })
const after = (asked: number, from: number, to: number): CoreMessage => ({ type: 'chat.history', chatId: 'c1', before: to, from, entries: log.slice(from, to), after: asked })
/** What's loaded of a chat: a page that changes nothing leaves all of it as it was, and only counts as come in. */
const loaded = ({ entries, items, from, shift, window }: ChatView) => ({ entries, items, from, shift, window })
const unload = (state: State, from: number, to: number) => reduce(state, { type: 'chat.unload', chatId: 'c1', from, to })
/** The items a chat holding the whole log has, from entry `from` to `to`. */
const itemsBetween = (from: number, to: number) =>
  reduce(initialState, {
    type: 'snapshot',
    chats: [{ id: 'x', name: 'x', folders: [], files: [], engine: 'fake', archived: false, createdAt: at, status: 'idle', entries: log.slice(from, to), from, draft: '', queue: [] }],
  } as unknown as CoreMessage).chats[0]!.items
const held = (c: ChatView) => (c.entries?.length ?? 0) + (c.window?.entries.length ?? 0)

describe('a long chat held in parts', () => {
  test('lets go of the middle of the latest part: its front becomes the window', () => {
    let state = select(opened(turnAt(150)), 'c1')
    state = unload(state, turnAt(160), turnAt(190))
    const c = chat(state)
    expect(c.window).toMatchObject({ from: turnAt(150) })
    expect(endOf(c.window!)).toBe(turnAt(160))
    expect(c.window!.items).toEqual(itemsBetween(turnAt(150), turnAt(160)))
    expect(c.from).toBe(turnAt(190))
    expect(c.items).toEqual(itemsBetween(turnAt(190), log.length))
    expect(endOf(c)).toBe(log.length)
  })

  test('a page the view no longer wants is let by when it comes, once, and the next one asked for that way still lands', () => {
    const skip = (state: State, asked: number) => reduce(state, { type: 'chat.skip', chatId: 'c1', after: asked })
    const start = select(opened(turnAt(150)), 'c1')
    let state = skip(start, turnAt(20))
    state = reduce(state, after(turnAt(20), turnAt(20), turnAt(30)))
    expect(loaded(chat(state))).toEqual(loaded(chat(start)))
    // Not counted as come in, so the one asked for after it still reads as on its way.
    expect(chat(state).paged).toEqual({ before: 0, after: 0, skip: [] })
    state = reduce(state, after(turnAt(20), turnAt(20), turnAt(30)))
    expect(chat(state).window).toMatchObject({ from: turnAt(20) })
    // In already but not drawn yet when the view went elsewhere: its window goes.
    expect(chat(skip(state, turnAt(20))).window).toBeUndefined()
    expect(chat(skip(state, turnAt(20))).paged).toMatchObject({ after: 0 })
  })

  test('loads older pages in front of the window, and lets go of the window from either end', () => {
    let state = select(opened(turnAt(150)), 'c1')
    state = unload(state, turnAt(160), turnAt(190))
    state = reduce(state, before(turnAt(140), turnAt(150)))
    expect(chat(state).window!.from).toBe(turnAt(140))
    expect(chat(state).window!.items).toEqual(itemsBetween(turnAt(140), turnAt(160)))
    // A page before the latest part is out of date while a window is held: it's ignored.
    const stale = chat(reduce(state, before(turnAt(180), turnAt(190))))
    expect(loaded(stale)).toEqual(loaded(chat(state)))
    expect(stale.window).toBe(chat(state).window)
    expect(stale.paged!.before).toBe((chat(state).paged?.before ?? 0) + 1)

    state = unload(state, turnAt(155), turnAt(160))
    expect(endOf(chat(state).window!)).toBe(turnAt(155))
    state = unload(state, turnAt(140), turnAt(145))
    expect(chat(state).window!.from).toBe(turnAt(145))
    expect(chat(state).window!.items).toEqual(itemsBetween(turnAt(145), turnAt(155)))
  })

  test('pages after the window go behind it, and it joins the latest part once it reaches it', () => {
    let state = select(opened(turnAt(150)), 'c1')
    state = unload(state, turnAt(160), turnAt(190))
    state = reduce(state, after(turnAt(160), turnAt(160), turnAt(175)))
    expect(endOf(chat(state).window!)).toBe(turnAt(175))
    // A page that runs on past where the latest part starts joins the two, without the overlap twice.
    state = reduce(state, after(turnAt(175), turnAt(175), turnAt(195)))
    const c = chat(state)
    expect(c.window).toBeUndefined()
    expect(c.from).toBe(turnAt(150))
    expect(c.entries).toEqual(log.slice(turnAt(150)))
    expect(c.items).toEqual(itemsBetween(turnAt(150), log.length))
  })

  test('the latest part keeps its items in place (same keys) as its front goes and comes back', () => {
    let state = select(opened(turnAt(150)), 'c1')
    const keyOf = (c: ChatView, text: string) => c.items.findIndex((i) => i.kind === 'user' && i.text === text) - (c.shift ?? 0)
    const key = keyOf(chat(state), 'question 180')
    state = unload(state, turnAt(150), turnAt(170))
    expect(keyOf(chat(state), 'question 180')).toBe(key)
    state = reduce(state, before(turnAt(160), turnAt(170)))
    expect(keyOf(chat(state), 'question 180')).toBe(key)
  })

  test('a page asked for far back (a jump) becomes the window in place of the one held', () => {
    let state = select(opened(turnAt(150)), 'c1')
    state = unload(state, turnAt(160), turnAt(190))
    state = reduce(state, after(turnAt(20), turnAt(20), turnAt(45)))
    expect(chat(state).window).toMatchObject({ from: turnAt(20) })
    expect(chat(state).window!.items).toEqual(itemsBetween(turnAt(20), turnAt(45)))
    // Asked from the start of the chat with no window: one too.
    let fresh = select(opened(turnAt(150)), 'c1')
    fresh = reduce(fresh, after(0, 0, turnAt(25)))
    expect(chat(fresh).window).toMatchObject({ from: 0 })
    // One the latest part already holds changes nothing.
    const held = chat(reduce(fresh, after(turnAt(160), turnAt(160), turnAt(185))))
    expect(loaded(held)).toEqual(loaded(chat(fresh)))
    expect(held.entries).toBe(chat(fresh).entries)
    expect(held.paged!.after).toBe((chat(fresh).paged?.after ?? 0) + 1)
  })

  test('takes no part it does not hold, and never the latest part’s end', () => {
    const state = select(opened(turnAt(150)), 'c1')
    expect(chat(unload(state, turnAt(160), log.length + 4))).toBe(chat(state))
    expect(chat(unload(state, turnAt(100), turnAt(140)))).toBe(chat(state))
  })
})

describe('memory however long the chat', () => {
  test('a chat left goes back to about a page, with no window', () => {
    let state = select(opened(0, [{ id: 'c2', name: 'other', folders: [], files: [], engine: 'fake', archived: false, createdAt: at, status: 'idle', entries: [], draft: '', queue: [] }]), 'c1')
    const left = select(unload(state, turnAt(20), turnAt(190)), 'c2')
    expect(chat(left).window).toBeUndefined()
    state = select(state, 'c2')
    const c = chat(state)
    expect(c.window).toBeUndefined()
    expect(held(c)).toBeLessThanOrEqual(TAIL_KEEP + 4)
    expect(held(c)).toBeGreaterThanOrEqual(TAIL_KEEP)
    expect(c.entries![0]!.type).toBe('user.message')
    expect(c.items).toEqual(itemsBetween(c.from!, log.length))
  })

  test('a chat running in the background, or while its view is far back, keeps its latest part short', () => {
    const other = { id: 'c2', name: 'other', folders: [], files: [], engine: 'fake', archived: false, createdAt: at, status: 'idle' as const, entries: [], draft: '', queue: [] }
    let state = select(opened(turnAt(190), [other]), 'c2')
    for (let n = 200; n < 400; n++) for (const entry of turn(n)) state = reduce(state, { type: 'chat.entry', chatId: 'c1', entry })
    expect(held(chat(state))).toBeLessThanOrEqual(TAIL_KEEP * 2 + 4)

    // The same while its view is far back: the window stays as it was.
    let shown = select(opened(turnAt(150)), 'c1')
    shown = unload(shown, turnAt(160), turnAt(190))
    const window = chat(shown).window
    for (let n = 200; n < 400; n++) for (const entry of turn(n)) shown = reduce(shown, { type: 'chat.entry', chatId: 'c1', entry })
    expect(chat(shown).window).toBe(window)
    expect(chat(shown).entries!.length).toBeLessThanOrEqual(TAIL_KEEP * 2 + 4)
    // Shown and following the bottom, it's the view that lets go of what's far above.
    let following = select(opened(turnAt(190)), 'c1')
    for (let n = 200; n < 300; n++) for (const entry of turn(n)) following = reduce(following, { type: 'chat.entry', chatId: 'c1', entry })
    expect(chat(following).entries!.length).toBe(turnAt(110))
  })
})
