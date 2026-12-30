import { describe, expect, it } from 'vitest'
import { COMMAND_SANDBOX_REFUSAL, GLOBAL_CONTEXT, SANDBOX_REFUSAL, type ChatEntry, type ChatState, type ContextItem, type CoreMessage, type ExtensionInfo, type ThinkingLevel } from '@kothar/core/shared'
import type { Account, EngineAccounts } from '@kothar/core/shared'
import {
  chatTree,
  modelChoices,
  familyOf,
  folderName,
  foldSteps,
  folderOf,
  initialState,
  MAX_PREVIEW_BYTES,
  modelKey,
  modelMenu,
  pinState,
  previewText,
  panelKey,
  reduce,
  storedFlag,
  type Action,
  type ChatView,
  type Item,
  type State,
} from './state.ts'
import { accountDetail, accountName, listedAccounts } from './accounts.ts'
import { setAllowAllAsker } from './chat/allow-all-request.ts'
import { formatBytes } from './format.ts'
import { CHAT_BESIDE_PANELS_PX, COLUMN_PX, COLUMN_STOPS, dockedPanels, MIN_WINDOW_PX, PANEL_PX, storedColumn } from './layout.ts'

const MAIN_CHAT_ID = 'main'
const at = '2026-11-06T00:00:00.000Z'
const engines = [{ id: 'fake', enabled: true, installed: true, signedIn: true }]
const chat = (id: string, entries: ChatEntry[] = [], change: Partial<ChatState> = {}): ChatState => ({
  id,
  name: id,
  ...(id === MAIN_CHAT_ID && { extension: 'home' }),
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: at,
  status: 'idle',
  entries,
  draft: '',
  queue: [],
  ...change,
})
const extensionInfo = (id: string, enabled = false): ExtensionInfo => ({
  id,
  name: id,
  description: '',
  enabled,
  settings: [{ key: 'limit', label: 'Limit', type: 'number', default: 4 }],
  values: { limit: 4 },
})
const extensions = [extensionInfo('browser'), extensionInfo('other')]
const workers = {
  start: true,
  limit: 4,
  ownCheckouts: true, pickModels: false,
  instructions: { id: 'instructions', label: 'When to start workers', where: 'instructions' as const, default: 'D', text: 'D' },
}
const noLists = { chat: [], planning: [], searching: [], workers: [] }
const modelLists = noLists
const snapshot = (chats: ChatState[]): Action =>
  ({
    type: 'snapshot',
    engines,
    accounts: [],
    chats,
    extensions,
    modelLists,
    memory: {},
    workers,
    corePrompts: [],
    workFolder: { defaultPath: '/g/work', canSandbox: true },
    themes: [],
    installed: [],
    communityExtensions: false,
    restart: { changes: [], canRestart: false },
  })
type NewEntry = ChatEntry extends infer E ? (E extends unknown ? Omit<E, 'at'> : never) : never
const entry = (chatId: string, e: NewEntry): CoreMessage =>
  ({ type: 'chat.entry', chatId, entry: { at, ...e } as ChatEntry })
const run = (...actions: Action[]): State => actions.reduce(reduce, initialState)
const items = (state: State, id = 'a') => state.chats.find((c) => c.id === id)!.items

describe('deleted messages', () => {
  it('shows nothing for a removed entry, and keeps later entries at their place in the log', () => {
    const state = run(
      snapshot([
        chat('a', [
          { at, type: 'user.message', text: 'secret' },
          { at, type: 'text.completed', text: 'noted' },
          { at, type: 'user.message', text: 'next' },
        ]),
      ]),
      {
        type: 'chat.log',
        chatId: 'a',
        from: 0,
        entries: [
          { at, type: 'entry.removed' },
          { at, type: 'text.completed', text: 'noted' },
          { at, type: 'user.message', text: 'next' },
        ],
      },
    )
    expect(items(state)).toEqual([
      { kind: 'text', text: 'noted', entry: 1 },
      { kind: 'user', text: 'next', entry: 2 },
    ])
    expect(JSON.stringify(state)).not.toContain('secret')
  })

  it('still knows the running turn takes messages, and how a queued edit went, after a change to the chat', () => {
    const { status: _s, entries: _e, draft: _d, queue: _q, ...info } = chat('a')
    const changed: Action = { type: 'chat.updated', chat: { ...info, thinking: 'high' } }
    const edited: Action = { type: 'chat.queueEdited', chatId: 'a', id: 'q1', error: 'no' }
    const during = run(snapshot([chat('a')]), { type: 'chat.status', chatId: 'a', status: 'running', steers: true }, edited, changed)
    const a = (state: State) => state.chats.find((c) => c.id === 'a')!
    expect(a(during)).toMatchObject({ status: 'running', steers: true, thinking: 'high', queueEdited: { id: 'q1', nonce: 1 } })
    // The next edit's answer still reads as a new one.
    expect(a(reduce(during, edited)).queueEdited!.nonce).toBe(2)
    // Only a status says it takes them no more.
    expect(a([{ type: 'chat.status', chatId: 'a', status: 'idle' } as Action, changed].reduce(reduce, during))).not.toHaveProperty('steers')
  })

  it('says why a message was refused in a toast', () => {
    const refused: Action = { type: 'chat.refused', chatId: 'a', text: 'hello', attachments: [], error: "Kothar can't sandbox engines" }
    const state = run(snapshot([chat('a', [])]), refused)
    expect(state.toasts.map((t) => [t.message, t.kind])).toEqual([["Kothar can't sandbox engines", 'error']])
  })

  it('offers Allow all on a toast for a message refused because the system cannot sandbox, for that chat only', () => {
    const asked: string[] = []
    setAllowAllAsker((chatId) => asked.push(chatId))
    try {
      const refused = (chatId: string, error = SANDBOX_REFUSAL): Action => ({ type: 'chat.refused', chatId, text: 'hi', attachments: [], error })
      const state = run(snapshot([chat('a', [])]), refused('a'))
      const [toast] = state.toasts
      expect(toast!.action?.label).toBe('Allow all…')
      toast!.action!.run()
      expect(asked).toEqual(['a'])
      // The same words from a chat this window doesn't know, or another reason: no button.
      expect(run(snapshot([chat('a', [])]), refused('gone')).toasts[0]!.action).toBeUndefined()
      expect(run(snapshot([chat('a', [])]), refused('a', 'Something else')).toasts[0]!.action).toBeUndefined()
      expect(run(snapshot([chat('a', [])]), refused('a', COMMAND_SANDBOX_REFUSAL)).toasts[0]!.action?.label).toBe('Allow all…')
    } finally {
      setAllowAllAsker()
    }
  })

  it('takes the latest page in place of every page loaded before', () => {
    const page = (_from: number, texts: string[]) => texts.map((text): ChatEntry => ({ at, type: 'user.message', text }))
    const state = run(snapshot([chat('a', page(40, ['forty', 'forty-one']), { from: 40 })]), {
      type: 'chat.log',
      chatId: 'a',
      from: 41,
      entries: page(41, ['forty-one']),
    })
    const shown = state.chats.find((c) => c.id === 'a')!
    expect(shown.from).toBe(41)
    expect(shown.items).toEqual([{ kind: 'user', text: 'forty-one', entry: 41 }])
  })
})

describe('reduce', () => {
  it('loads a snapshot, folding saved entries into items and selecting Main', () => {
    const state = run(
      snapshot([
        chat(MAIN_CHAT_ID),
        chat('a', [
          { at, type: 'user.message', text: 'hi' },
          { at, type: 'turn.started' },
          { at, type: 'text.completed', text: 'hello' },
          { at, type: 'tool.started', toolId: 't1', name: 'Bash', kind: 'shell', summary: 'ls', input: { command: 'ls' } },
          { at, type: 'tool.completed', toolId: 't1', output: 'README.md', isError: false },
          { at, type: 'turn.completed', error: 'boom' },
        ]),
        chat('b'),
      ]),
    )
    expect(state.engines).toEqual(engines)
    expect(state.loaded).toBe(true)
    expect(initialState.loaded).toBe(false)
    expect(state.selectedId).toBe(MAIN_CHAT_ID)
    expect(state.chats.map((c) => c.id)).toEqual([MAIN_CHAT_ID, 'a', 'b'])
    expect(items(state)).toEqual([
      { kind: 'user', text: 'hi', entry: 0 },
      { kind: 'text', text: 'hello', entry: 2 },
      { kind: 'tool', toolId: 't1', name: 'Bash', summary: 'ls', toolKind: 'shell', since: Date.parse(at), input: { command: 'ls' }, state: 'done', output: 'README.md' },
      { kind: 'error', text: 'boom', entry: 5 },
    ])
  })

  it("shows an extension's note after the turn's error, outside the folded steps, and nothing for the raw limit", () => {
    const state = run(
      snapshot([
        chat('a', [
          { at, type: 'user.message', text: 'hi' },
          { at, type: 'turn.started' },
          { at, type: 'text.completed', text: 'Looking' },
          { at, type: 'tool.started', toolId: 't1', name: 'Bash', kind: 'shell', summary: 'ls', input: {} },
          { at, type: 'limit.reached', message: 'Out of usage' },
          { at, type: 'turn.completed', error: 'Out of usage' },
          { at, type: 'extension.note', text: 'Switched to Spare' },
          { at, type: 'user.message', text: 'hi' },
        ]),
      ]),
    )
    expect(items(state).slice(-3)).toEqual([
      { kind: 'error', text: 'Out of usage', entry: 5 },
      { kind: 'note', text: 'Switched to Spare', entry: 6 },
      { kind: 'user', text: 'hi', entry: 7 },
    ])
    const rows = foldSteps(items(state), false)
    // "Looking" is a reply, never a step, and the one tool call after it doesn't fold on its own.
    expect(rows.slice(1).map((row) => ('steps' in row ? 'steps' : row.item.kind))).toEqual([
      'text',
      'tool',
      'error',
      'note',
      'user',
    ])
  })

  it('keeps the selection across a reconnect snapshot, and falls back to Main once it is gone', () => {
    const both = snapshot([chat(MAIN_CHAT_ID), chat('a'), chat('b')])
    const state = run(both, { type: 'select', chatId: 'b' }, { type: 'connection', connected: false }, both)
    expect(state.selectedId).toBe('b')
    expect(reduce(state, snapshot([chat(MAIN_CHAT_ID), chat('a')])).selectedId).toBe(MAIN_CHAT_ID)
    expect(run({ type: 'select', chatId: 'gone' }, snapshot([chat(MAIN_CHAT_ID)])).selectedId).toBe(MAIN_CHAT_ID)
  })

  it('falls back to the newest space without a pinned chat, and selects nothing without spaces', () => {
    const later = '2026-11-07T00:00:00.000Z'
    const spaces = [chat('a'), chat('b', [], { createdAt: later }), chat('c', [], { createdAt: later, archived: true })]
    expect(run({ type: 'select', chatId: MAIN_CHAT_ID }, snapshot(spaces)).selectedId).toBe('b')
    expect(run({ type: 'select', chatId: 'a' }, snapshot(spaces)).selectedId).toBe('a')
    expect(run(snapshot([chat('c', [], { archived: true })])).selectedId).toBe('')
    expect(run(snapshot([chat('a')]), { type: 'chat.removed', chatId: 'a' }).selectedId).toBe('')
  })

  it("shows a worker's report as a report, also when an old log saved it as a user message", () => {
    const state = run(
      snapshot([
        chat('a', [
          { at, type: 'user.message', text: '[subagent "Docs" (ab12cd34)] Found **it**\n\nin the FAQ' },
          { at, type: 'user.message', text: '[subagent "Lint" (ab12cd35)] (No reply) (The turn ended early: Interrupted)' },
          { at, type: 'user.message', text: '[subagent: not a report' },
        ]),
      ]),
      entry('a', { type: 'worker.report', chatId: 'ab12cd36', name: 'Tests', text: 'All green' }),
    )
    expect(items(state)).toEqual([
      { kind: 'report', chatId: 'ab12cd34', name: 'Docs', text: 'Found **it**\n\nin the FAQ', entry: 0 },
      { kind: 'report', chatId: 'ab12cd35', name: 'Lint', text: '', error: 'Interrupted', entry: 1 },
      { kind: 'user', text: '[subagent: not a report', entry: 2 },
      { kind: 'report', chatId: 'ab12cd36', name: 'Tests', text: 'All green', entry: 3 },
    ])
  })

  it('names a subagent’s report by its short name, and says what became of its changes once the user chose', () => {
    const state = run(
      snapshot([
        chat('a', [
          { at, type: 'worker.report', chatId: 'w1', name: 'Name: LEDGER. Goal: check the ledger…', text: 'Done' },
          { at, type: 'worker.report', chatId: 'w2', name: 'Audit ledger code and check ledger.ts s…', text: 'Done' },
          { at, type: 'extension.note', text: 'Merged subagent "LEDGER"’s changes into main (app).', reviewed: { worker: 'w1', action: 'merge', into: ['main'] } },
        ]),
      ]),
    )
    expect(items(state)).toEqual([
      { kind: 'report', chatId: 'w1', name: 'LEDGER', text: 'Done', reviewed: { action: 'merge', into: ['main'] }, entry: 0 },
      { kind: 'report', chatId: 'w2', name: 'Audit ledger code and check ledger.ts…', text: 'Done', entry: 1 },
      { kind: 'note', text: 'Merged subagent "LEDGER"’s changes into main (app).', entry: 2 },
    ])
  })

  it('keeps which extension an extension’s report is from', () => {
    const state = run(snapshot([chat('a', [])]), entry('a', { type: 'worker.report', chatId: 'deep-research', name: 'Deep research: X', text: 'Found it', from: 'deep-research' }))
    expect(items(state)).toEqual([{ kind: 'report', chatId: 'deep-research', name: 'Deep research: X', text: 'Found it', from: 'deep-research', entry: 0 }])
  })

  it('adds a worker without switching the view to it', () => {
    const sub: Action = { type: 'chat.added', chat: chat('s', [], { name: 'Search', parentId: 'c' }) }
    const state = run(snapshot([chat(MAIN_CHAT_ID), chat('c')]), { type: 'select', chatId: 'c' }, sub)
    expect(state.chats.map((c) => c.id)).toEqual([MAIN_CHAT_ID, 'c', 's'])
    expect(state.selectedId).toBe('c')
  })

  it('moves the view up to the closest chat still here when the viewed worker is removed', () => {
    const tree = [chat(MAIN_CHAT_ID), chat('c'), chat('s', [], { parentId: 'c' }), chat('t', [], { parentId: 's' })]
    const removed = (chatId: string): Action => ({ type: 'chat.removed', chatId })
    const on = (chatId: string) => run(snapshot(tree), { type: 'select', chatId })
    expect(reduce(on('s'), removed('s')).selectedId).toBe('c')
    expect(reduce(reduce(on('t'), removed('s')), removed('t')).selectedId).toBe('c')
    expect(reduce(on(MAIN_CHAT_ID), removed('s')).selectedId).toBe(MAIN_CHAT_ID)
  })

  it('adds a chat once and selects it, then follows its name, folders and archive flag', () => {
    const added: Action = { type: 'chat.added', chat: chat('c', [], { name: 'Build' }) }
    const state = run(
      snapshot([chat(MAIN_CHAT_ID)]),
      added,
      entry('c', { type: 'user.message', text: 'hi' }),
      { type: 'select', chatId: MAIN_CHAT_ID },
      added,
    )
    expect(state.chats.map((c) => c.id)).toEqual([MAIN_CHAT_ID, 'c'])
    expect(state.selectedId).toBe('c')
    const { status, entries, draft, queue, ...info } = chat('c')
    const change = { name: 'Renamed', folders: ['/code/app'], archived: true }
    const updated = reduce(state, { type: 'chat.updated', chat: { ...info, ...change } })
    expect(updated.chats[1]).toMatchObject({ ...change, items: [{ kind: 'user', text: 'hi' }] })
  })

  it('follows a chat’s usage, which a change to its info keeps', () => {
    const totals = { inputTokens: 5, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.1, turns: 1, calls: 0, unpriced: 0 }
    const { status, entries, draft, queue, ...info } = chat('c')
    const state = run(
      snapshot([chat(MAIN_CHAT_ID), chat('c')]),
      { type: 'chat.usage', chatId: 'c', usage: totals },
      { type: 'chat.usage', chatId: 'c', usage: totals, workers: { ...totals, costUsd: 0.2 } },
      { type: 'chat.updated', chat: { ...info, name: 'Renamed' } },
    )
    expect(state.chats[1]).toMatchObject({ name: 'Renamed', usage: totals, workersUsage: { costUsd: 0.2 } })
  })

  it('sets and clears a chat model and thinking level, since JSON drops the cleared field', () => {
    const { status, entries, draft, ...info } = chat('c')
    const state = run(snapshot([chat(MAIN_CHAT_ID), chat('c')]), {
      type: 'chat.updated',
      chat: { ...info, model: 'large', thinking: 'high' },
    })
    expect(state.chats[1]).toMatchObject({ model: 'large', thinking: 'high' })
    const cleared = reduce(state, { type: 'chat.updated', chat: { ...info, thinking: 'high' } })
    expect(cleared.chats[1]?.model).toBeUndefined()
    expect(cleared.chats[1]?.thinking).toBe('high')
  })

  it('clears any field the core cleared, since JSON drops it: an unpinned space is no longer pinned', () => {
    const { status, entries, draft, queue, ...info } = chat('c')
    const state = run(snapshot([chat(MAIN_CHAT_ID), chat('c', [], { pinned: true, order: 3, workDir: '/w' })]))
    const wire = JSON.parse(JSON.stringify({ ...info, pinned: undefined, order: 0 }))
    const unpinned = reduce({ ...state, chats: state.chats.map((c) => (c.id === 'c' ? { ...c, draft: 'typing' } : c)) }, {
      type: 'chat.updated',
      chat: wire,
    })
    const c = unpinned.chats[1]!
    expect(c).not.toHaveProperty('pinned')
    expect(c).not.toHaveProperty('workDir')
    expect(c).toMatchObject({ order: 0, draft: 'typing', status: 'idle' })
    expect(reduce(unpinned, { type: 'chat.updated', chat: { ...wire, pinned: true } }).chats[1]?.pinned).toBe(true)
  })

  it('removes a chat and selects the pinned chat if the selection went with it', () => {
    const state = run(snapshot([chat(MAIN_CHAT_ID), chat('s'), chat('c')]), { type: 'select', chatId: 's' })
    expect(reduce(state, { type: 'chat.removed', chatId: 'c' }).selectedId).toBe('s')
    const removed = reduce(state, { type: 'chat.removed', chatId: 's' })
    expect(removed.chats.map((c) => c.id)).toEqual([MAIN_CHAT_ID, 'c'])
    expect(removed.selectedId).toBe(MAIN_CHAT_ID)
  })

  it('offers the models of engines that are on, grouped by engine, naming the engine once two offer models', () => {
    const opus = { id: 'opus', label: 'Opus' }
    const listed = [
      { id: 'claude-code', name: 'Claude Code', enabled: true, installed: true, signedIn: true, models: [opus] },
      { id: 'pi', enabled: true, installed: true, signedIn: true, models: [{ id: 'a/opus', label: 'Opus' }] },
      { id: 'fake', enabled: false, installed: true, signedIn: true, models: [opus] },
    ]
    expect(modelChoices(listed)).toEqual([
      { engine: 'claude-code', model: 'opus', name: 'Opus', label: 'Opus · Claude Code', group: 'Claude Code' },
      { engine: 'pi', model: 'a/opus', name: 'Opus', label: 'Opus · pi', group: 'pi' },
    ])
    expect(modelChoices(listed.slice(0, 1))[0]?.label).toBe('Opus')
  })

  it('replaces an engine when it is turned on or off', () => {
    const state = run(
      snapshot([]),
      { type: 'engine.updated', engine: { ...engines[0]!, enabled: false } },
    )
    expect(state.engines).toEqual([{ id: 'fake', enabled: false, installed: true, signedIn: true }])
  })

  it('loads accounts from the snapshot and replaces one engine on update', () => {
    const accounts: Account[] = [{ id: 'default', kind: 'login' }]
    const fake: EngineAccounts = { engine: 'fake', active: 'default', apiKeys: true, accounts }
    const other: EngineAccounts = { ...fake, engine: 'other' }
    const work: Account = { id: 'work', kind: 'login', label: 'me@work.test', signedIn: true }
    const state = run(
      { ...(snapshot([]) as Extract<Action, { type: 'snapshot' }>), accounts: [fake, other] },
      { type: 'accounts.updated', accounts: { ...fake, active: 'work', accounts: [...fake.accounts, work] } },
      { type: 'accounts.updated', accounts: { ...fake, engine: 'new' } },
    )
    expect(state.accounts.map((a) => [a.engine, a.active])).toEqual([
      ['fake', 'work'],
      ['other', 'default'],
      ['new', 'default'],
    ])
  })

  it('names an account by its email or key ending, with what it is on the line under it', () => {
    const work: Account = { id: 'work', kind: 'login', label: 'me@work.test', plan: 'Claude Max', signedIn: true }
    expect(accountName(work)).toBe('me@work.test')
    expect(accountDetail(work)).toBe('Claude Max · added in Kothar')
    const own: Account = { id: 'default', kind: 'login', label: 'me@home.test', signedIn: true }
    expect(accountName(own)).toBe('me@home.test')
    expect(accountDetail(own)).toBe('Your terminal login')
    expect(accountDetail({ ...own, plan: 'Claude Pro' })).toBe('Claude Pro · your terminal login')
    expect(accountName({ id: 'default', kind: 'login' })).toBe('Not signed in')
    expect(accountDetail({ ...work, id: 'old', signedIn: false })).toBe('Signed out')
    expect(accountDetail({ ...work, expired: true, signedIn: false })).toBe('Sign-in expired')
    expect(accountName({ id: 'old', kind: 'login', signedIn: false })).toBe('Signed-out account')
    const billing: Account = { id: 'billing', kind: 'apiKey', label: 'API key ••••abcd', signedIn: true }
    expect(accountName(billing)).toBe('API key ending abcd')
    expect(accountDetail(billing)).toBe('Added in Kothar')
    expect(accountDetail({ ...billing, signedIn: false })).toBe('Key file missing')
    expect(accountDetail({ ...billing, label: 'acme API key', provider: 'acme' }, 'Acme')).toBe('Acme · added in Kothar')
  })

  it("lists the engine's own login once when a saved account is the same login", () => {
    const own: Account = { id: 'default', kind: 'login', label: 'me@work.test', signedIn: true }
    const work: Account = { id: 'work', kind: 'login', label: 'me@work.test', signedIn: true }
    const home: Account = { id: 'home', kind: 'login', label: 'me@home.test', signedIn: true }
    const engine = (active: string, accounts: Account[]): EngineAccounts => ({ engine: 'fake', active, apiKeys: false, accounts })

    expect(listedAccounts(engine('default', [own, work, home]))).toEqual({ active: 'work', accounts: [work, home] })
    expect(listedAccounts(engine('home', [own, work, home]))).toEqual({ active: 'home', accounts: [work, home] })
    expect(listedAccounts(engine('default', [own, home]))).toEqual({ active: 'default', accounts: [own, home] })
    const signedOut = { ...work, signedIn: false }
    expect(listedAccounts(engine('default', [own, signedOut])).accounts).toEqual([own, signedOut])
    const key: Account = { id: 'key', kind: 'apiKey', label: 'me@work.test', signedIn: true }
    expect(listedAccounts(engine('default', [own, key])).accounts).toEqual([own, key])
    const ownSignedOut: Account = { id: 'default', kind: 'login' }
    expect(listedAccounts(engine('default', [ownSignedOut, work])).accounts).toEqual([ownSignedOut, work])
    // On engines with providers a label names the provider, so two ChatGPT sign-ins aren't the same person.
    const ownPlus: Account = { id: 'default', kind: 'login', label: 'OpenAI sign-in', signedIn: true }
    const plus: Account = { ...ownPlus, id: 'plus', provider: 'openai' }
    expect(listedAccounts(engine('default', [ownPlus, plus])).accounts).toEqual([ownPlus, plus])
  })

  it("keeps a tool's permission on its row: waiting while pending, then the verdict", () => {
    const requested = run(
      snapshot([chat('a')]),
      entry('a', { type: 'tool.started', toolId: 't1', name: 'Bash', kind: 'shell', summary: 'ls', input: {} }),
      entry('a', { type: 'permission.requested', requestId: 'r1', toolId: 't1', name: 'Bash', kind: 'shell', summary: 'ls', input: { command: 'ls' } }),
    )
    expect(items(requested)).toEqual([
      {
        kind: 'tool',
        toolId: 't1',
        name: 'Bash',
        summary: 'ls',
        toolKind: 'shell',
        since: Date.parse(at),
        input: {},
        state: 'waiting',
        output: '',
        permission: {
          requestId: 'r1',
          name: 'Bash',
          toolKind: 'shell',
          summary: 'ls',
          input: { command: 'ls' },
          outcome: 'pending',
        },
      },
    ])
    const allowed = reduce(requested, entry('a', { type: 'permission.resolved', requestId: 'r1', allow: true }))
    expect(items(allowed)).toHaveLength(1)
    expect(items(allowed)[0]).toMatchObject({ toolId: 't1', state: 'running', permission: { outcome: 'allowed' } })
    const auto = reduce(requested, entry('a', { type: 'permission.resolved', requestId: 'r1', allow: false, auto: true }))
    expect(items(auto)[0]).toMatchObject({ state: 'running', permission: { outcome: 'denied', auto: true } })
    const ended = reduce(requested, entry('a', { type: 'turn.completed' }))
    expect(items(ended)[0]).toMatchObject({ toolId: 't1', state: 'stopped', permission: { outcome: 'cancelled' } })
  })

  it('shows a call the engine never finished as stopped, not done or failed', () => {
    const state = run(
      snapshot([chat('a')]),
      entry('a', { type: 'tool.started', toolId: 't1', name: 'shell', kind: 'shell', summary: 'sleep 9', input: {} }),
      entry('a', { type: 'tool.completed', toolId: 't1', output: 'Cut short', isError: false, stopped: true }),
    )
    expect(items(state)[0]).toMatchObject({ toolId: 't1', state: 'stopped', output: 'Cut short' })
  })

  it("keeps a tool result's saved pictures as paths on its row", () => {
    const state = run(
      snapshot([chat('a')]),
      entry('a', { type: 'tool.started', toolId: 't1', name: 'browser_screenshot', kind: 'other', summary: '', input: {} }),
      entry('a', {
        type: 'tool.completed',
        toolId: 't1',
        output: 'Screenshot',
        isError: false,
        images: [{ mimeType: 'image/png', path: '/g/chats/a/tool-images/x-t1-0.png' }, { mimeType: 'image/png', data: 'AAAA' }],
      }),
    )
    expect(items(state)[0]).toMatchObject({ state: 'done', images: ['/g/chats/a/tool-images/x-t1-0.png'] })
  })

  it('appends entries to the right chat', () => {
    const state = run(
      snapshot([chat('a'), chat('b')]),
      entry('b', { type: 'user.message', text: 'hi' }),
      entry('b', { type: 'tool.started', toolId: 't1', name: 'Edit', kind: 'edit', summary: '/x', input: { file_path: '/x' } }),
      entry('b', { type: 'tool.completed', toolId: 't1', output: 'no such file', isError: true }),
    )
    expect(items(state, 'a')).toEqual([])
    expect(items(state, 'b')).toEqual([
      { kind: 'user', text: 'hi', entry: 0 },
      { kind: 'tool', toolId: 't1', name: 'Edit', summary: '/x', toolKind: 'edit', since: Date.parse(at), input: { file_path: '/x' }, state: 'error', output: 'no such file' },
    ])
  })

  it("keeps a message's attachments, sent and queued", () => {
    const shot = { name: 'shot.png', path: '/g/chats/a/attachments/shot.png', mimeType: 'image/png', size: 2048 }
    const state = run(
      snapshot([chat(MAIN_CHAT_ID), chat('a')]),
      entry('a', { type: 'user.message', text: '', attachments: [shot] }),
      { type: 'chat.queue', chatId: 'a', queue: [{ id: 'q1', text: 'next', attachments: [shot] }] },
    )
    expect(items(state)).toEqual([{ kind: 'user', text: '', attachments: [shot], entry: 0 }])
    expect(state.chats[1]?.queue).toEqual([{ id: 'q1', text: 'next', attachments: [shot] }])
  })

  it('accumulates deltas and clears them when the text completes', () => {
    const streaming = run(
      snapshot([chat('a')]),
      { type: 'chat.delta', chatId: 'a', text: 'Hel' },
      { type: 'chat.delta', chatId: 'a', text: 'lo' },
    )
    expect(streaming.chats[0]!.draft).toBe('Hello')
    const done = reduce(streaming, entry('a', { type: 'text.completed', text: 'Hello' }))
    expect(done.chats[0]!.draft).toBe('')
    expect(items(done)).toEqual([{ kind: 'text', text: 'Hello', entry: 0 }])
  })

  it('continues the draft a snapshot carries from a turn in progress', () => {
    const state = run(
      snapshot([{ ...chat('a'), status: 'running', draft: 'Hel' }]),
      { type: 'chat.delta', chatId: 'a', text: 'lo' },
    )
    expect(state.chats[0]!.draft).toBe('Hello')
  })

  it('shows the queue a snapshot carries and replaces it on every change', () => {
    const queued = [{ id: 'q1', text: 'next' }]
    const state = run(snapshot([{ ...chat('a'), status: 'running', queue: queued }]))
    expect(state.chats[0]!.queue).toEqual(queued)
    const more = reduce(state, { type: 'chat.queue', chatId: 'a', queue: [...queued, { id: 'q2', text: 'then' }] })
    expect(more.chats[0]!.queue.map((q) => q.text)).toEqual(['next', 'then'])
    expect(reduce(more, { type: 'chat.queue', chatId: 'a', queue: [] }).chats[0]!.queue).toEqual([])
  })

  it('streams thinking into the turn in order and keeps it in place when the turn ends', () => {
    const state = run(
      snapshot([chat('a')]),
      { type: 'chat.thinking', chatId: 'a', text: 'Let me ' },
      { type: 'chat.thinking', chatId: 'a', text: 'look.' },
      entry('a', { type: 'tool.started', toolId: 't1', name: 'Bash', kind: 'shell', summary: 'ls', input: {} }),
      { type: 'chat.thinking', chatId: 'a', text: 'Found it.' },
      entry('a', { type: 'text.completed', text: 'Done' }),
    )
    expect(items(state).map((i) => (i.kind === 'thinking' ? i.text : i.kind))).toEqual([
      'Let me look.',
      'tool',
      'Found it.',
      'text',
    ])
    // Dropping it as the turn ended moved the whole reply up under the reader (audit S-A2); it stays, folded.
    const ended = reduce(state, entry('a', { type: 'turn.completed' }))
    expect(items(ended).map((i) => i.kind)).toEqual(['thinking', 'tool', 'thinking', 'text'])
    expect(items(ended)[0]).toBe(items(state)[0])
  })

  it('keeps that a restart cut a subagent off through updates, until it runs again', () => {
    const before = run(snapshot([{ ...chat('a'), cutOff: true }]), { type: 'chat.updated', chat: { ...chat('a'), name: 'Renamed' } } as Action)
    expect(before.chats[0]).toMatchObject({ name: 'Renamed', cutOff: true })
    expect(reduce(before, { type: 'chat.status', chatId: 'a', status: 'idle' }).chats[0]).toMatchObject({ cutOff: true })
    expect(reduce(before, { type: 'chat.status', chatId: 'a', status: 'running' }).chats[0]).toMatchObject({ cutOff: false })
  })

  it('tracks chat status', () => {
    const state = run(
      snapshot([chat('a')]),
      { type: 'chat.status', chatId: 'a', status: 'running' },
    )
    expect(state.chats[0]!.status).toBe('running')
    expect(reduce(state, { type: 'chat.status', chatId: 'a', status: 'waiting' }).chats[0]!.status).toBe('waiting')
  })

  it('moves a permission from pending to resolved', () => {
    const requested = run(
      snapshot([chat('a')]),
      entry('a', { type: 'permission.requested', requestId: 'r1', name: 'Bash', kind: 'shell', summary: 'rm x', input: { command: 'rm x' } }),
    )
    expect(items(requested)).toEqual([
      {
        kind: 'permission',
        requestId: 'r1',
        name: 'Bash',
        toolKind: 'shell',
        summary: 'rm x',
        input: { command: 'rm x' },
        outcome: 'pending',
      },
    ])
    const denied = reduce(requested, entry('a', { type: 'permission.resolved', requestId: 'r1', allow: false }))
    expect(items(denied)[0]).toMatchObject({ requestId: 'r1', outcome: 'denied' })
    const allowed = reduce(requested, entry('a', { type: 'permission.resolved', requestId: 'r1', allow: true }))
    expect(items(allowed)[0]).toMatchObject({ requestId: 'r1', outcome: 'allowed' })
    expect(items(allowed)[0]).not.toHaveProperty('auto')
    const auto = reduce(requested, entry('a', { type: 'permission.resolved', requestId: 'r1', allow: false, auto: true }))
    expect(items(auto)[0]).toMatchObject({ requestId: 'r1', outcome: 'denied', auto: true })
  })

  it('answers only the card still waiting when an engine uses a request id again in a later turn', () => {
    const turn = (toolId: string | undefined, summary: string, allow: boolean): Action[] => [
      ...(toolId ? [entry('a', { type: 'tool.started', toolId, name: 'Bash', kind: 'shell', summary, input: {} })] : []),
      entry('a', { type: 'permission.requested', requestId: 'codex-0', ...(toolId && { toolId }), name: 'Bash', kind: 'shell', summary, input: { command: summary } }),
      entry('a', { type: 'permission.resolved', requestId: 'codex-0', allow }),
      entry('a', { type: 'turn.completed' }),
    ]
    const onCalls = run(snapshot([chat('a')]), ...turn('t1', 'rm -rf build', false), ...turn('t2', 'ls', true))
    expect(items(onCalls)).toMatchObject([
      { summary: 'rm -rf build', permission: { outcome: 'denied' } },
      { summary: 'ls', permission: { outcome: 'allowed' } },
    ])
    const alone = run(snapshot([chat('a')]), ...turn(undefined, 'rm -rf build', false), ...turn(undefined, 'ls', true))
    expect(items(alone)).toMatchObject([
      { summary: 'rm -rf build', outcome: 'denied' },
      { summary: 'ls', outcome: 'allowed' },
    ])
    const question = (answers?: Record<string, string[]>): Action[] => [
      entry('a', { type: 'question.asked', requestId: 'codex-1', questions: [{ header: 'Pick', question: 'Which?', options: [], multiSelect: false }] }),
      entry('a', { type: 'question.resolved', requestId: 'codex-1', ...(answers && { answers }) }),
      entry('a', { type: 'turn.completed' }),
    ]
    const asked = run(snapshot([chat('a')]), ...question(), ...question({ 'Which?': ['B'] }))
    expect(items(asked)).toMatchObject([{ outcome: 'skipped' }, { outcome: 'answered', answers: { 'Which?': ['B'] } }])
    expect(items(asked)[0]).not.toHaveProperty('answers')
  })

  it('marks a card another window answered first, where it sits, with no toast', () => {
    const requested = run(
      snapshot([chat('a')]),
      entry('a', { type: 'tool.started', toolId: 't1', name: 'Bash', kind: 'shell', summary: 'ls', input: {} }),
      entry('a', { type: 'permission.requested', requestId: 'r1', toolId: 't1', name: 'Bash', kind: 'shell', summary: 'ls', input: { command: 'ls' } }),
      entry('a', { type: 'question.asked', requestId: 'q1', questions: [{ header: 'Detail', question: 'How much?', options: [], multiSelect: false }] }),
    )
    // The other window's answers land first, then this window's late clicks are told so.
    const late: Action[] = [
      entry('a', { type: 'permission.resolved', requestId: 'r1', allow: false }),
      entry('a', { type: 'question.resolved', requestId: 'q1', answers: { 'How much?': ['Some'] } }),
      { type: 'request.answered', chatId: 'a', requestId: 'r1' },
      { type: 'request.answered', chatId: 'a', requestId: 'q1' },
    ]
    const answered = late.reduce(reduce, requested)
    expect(items(answered)[0]).toMatchObject({ toolId: 't1', permission: { outcome: 'denied', elsewhere: true } })
    expect(items(answered)[1]).toMatchObject({ kind: 'question', outcome: 'answered', elsewhere: true })
    expect(answered.toasts).toEqual([])
    // A request this chat doesn't show changes nothing in it.
    const chatA = (state: State) => state.chats.find((c) => c.id === 'a')!
    expect(chatA(reduce(requested, { type: 'request.answered', chatId: 'a', requestId: 'gone' })).items).toEqual(chatA(requested).items)
  })

  it("turns a question's tool row into the question, then shows its answers, a skip or a cancel", () => {
    const questions = [
      { header: 'Format', question: 'Format?', options: [{ label: 'Summary', description: 'Brief' }], multiSelect: false },
    ]
    const asked = run(
      snapshot([chat('a')]),
      entry('a', { type: 'user.message', text: 'go' }),
      entry('a', { type: 'tool.started', toolId: 't1', name: 'AskUserQuestion', kind: 'other', summary: '{}', input: {} }),
      entry('a', { type: 'question.asked', requestId: 'q1', toolId: 't1', questions }),
    )
    const question = { kind: 'question', requestId: 'q1', questions, outcome: 'pending' }
    expect(items(asked)).toEqual([{ kind: 'user', text: 'go', entry: 0 }, question])

    const answers = { 'Format?': ['Summary'] }
    const done = [
      entry('a', { type: 'question.resolved', requestId: 'q1', answers }),
      entry('a', { type: 'tool.completed', toolId: 't1', output: 'answered', isError: false }),
      entry('a', { type: 'turn.completed' }),
    ].reduce(reduce, asked)
    expect(items(done)).toEqual([{ kind: 'user', text: 'go', entry: 0 }, { ...question, outcome: 'answered', answers }])

    const skipped = reduce(asked, entry('a', { type: 'question.resolved', requestId: 'q1' }))
    expect(items(skipped)[1]).toEqual({ ...question, outcome: 'skipped' })
    const ended = reduce(asked, entry('a', { type: 'turn.completed', error: 'Interrupted' }))
    expect(items(ended)[1]).toEqual({ ...question, outcome: 'cancelled' })
    const alone = run(snapshot([chat('a')]), entry('a', { type: 'question.asked', requestId: 'q2', questions }))
    expect(items(alone)).toEqual([{ ...question, requestId: 'q2' }])
  })

  it('stops unfinished tools and permissions when the turn ends', () => {
    const state = run(
      snapshot([chat('a')]),
      { type: 'chat.delta', chatId: 'a', text: 'half' },
      entry('a', { type: 'tool.started', toolId: 't1', name: 'Bash', kind: 'shell', summary: '', input: {} }),
      entry('a', { type: 'permission.requested', requestId: 'r1', name: 'Bash', kind: 'shell', summary: '', input: {} }),
      entry('a', { type: 'turn.completed' }),
    )
    expect(items(state).map((i) => ('state' in i ? i.state : 'outcome' in i ? i.outcome : i.kind))).toEqual([
      'stopped',
      'cancelled',
    ])
    expect(state.chats[0]!.draft).toBe('')
  })

  it('shows errors as toasts until dismissed', () => {
    const state = run({ type: 'error', message: 'a' }, { type: 'error', message: 'b' })
    expect(state.toasts.map((t) => t.message)).toEqual(['a', 'b'])
    const dismissed = reduce(state, { type: 'toast.dismiss', id: state.toasts[0]!.id })
    expect(dismissed.toasts.map((t) => t.message)).toEqual(['b'])
  })

  it('tracks the connection', () => {
    expect(initialState.connected).toBe(false)
    expect(run({ type: 'connection', connected: true }).connected).toBe(true)
  })

  it('remembers that the core rejected the token until a connection opens', () => {
    const rejected = run({ type: 'connection', connected: false, rejected: true })
    expect(rejected).toMatchObject({ connected: false, rejected: true })
    expect(reduce(rejected, { type: 'connection', connected: true })).toMatchObject({ connected: true, rejected: false })
  })

  it('keeps the context of the selected chat and follows file and default changes', () => {
    const item = (section: ContextItem['section'], path: string, from: string, text = ''): ContextItem =>
      ({ section, path, from, text })
    const items = [
      item('agents', '/g/AGENTS.md', MAIN_CHAT_ID),
      item('folders', '/code/app', 'a', 'REPO'),
      item('agents', '/g/chats/a/AGENTS.md', 'a'),
    ]
    const loaded = run(
      snapshot([chat(MAIN_CHAT_ID), chat('a'), chat('b')]),
      { type: 'select', chatId: 'a' },
      { type: 'chat.context', chatId: 'a', items },
      { type: 'chat.context', chatId: 'b', items: [] },
    )
    expect(loaded.context).toEqual({ chatId: 'a', items })

    const written = reduce(loaded, { type: 'context.file', path: '/g/AGENTS.md', text: 'rules' })
    expect(written.context?.items.map((i) => i.text)).toEqual(['rules', 'REPO', ''])

    expect(reduce(written, { type: 'select', chatId: 'b' }).context).toEqual({ chatId: 'b', items: [] })
  })

  it('About you comes with the snapshot, with no chat open, and follows its file', () => {
    expect(run(snapshot([])).aboutYou).toBeUndefined()
    const loaded = run({ ...snapshot([]), instructions: { path: '/g/AGENTS.md', text: 'Be brief.' } } as Action)
    expect(loaded.aboutYou).toEqual({ section: 'agents', path: '/g/AGENTS.md', from: GLOBAL_CONTEXT, text: 'Be brief.', tokens: 3 })
    expect(reduce(loaded, { type: 'context.file', path: '/g/AGENTS.md', text: 'Be very brief.' }).aboutYou?.text).toBe('Be very brief.')
    expect(reduce(loaded, { type: 'context.file', path: '/other/AGENTS.md', text: 'x' }).aboutYou?.text).toBe('Be brief.')
  })

  describe('switching chats', () => {
    const panels = [{ extension: 'notes', id: 'notes', title: 'Notes' }]
    const view = (text: string) => ({ type: 'text', text }) as unknown as NonNullable<State['panelViews'][string]['view']>
    const shown = (chatId: string, text: string): Action => ({ type: 'extension.panel', chatId, extension: 'notes', panel: 'notes', view: view(text) })
    const opened = run(
      snapshot([chat(MAIN_CHAT_ID), chat('a'), chat('b'), chat('c')]),
      { type: 'select', chatId: 'a' },
      { type: 'chat.context', chatId: 'a', items: [] },
      { type: 'chat.extensions', chatId: 'a', panels, commands: [] },
      shown('a', 'A notes'),
    )

    it("draws a chat seen before from what's cached, with nothing emptied in between", () => {
      const back = run(
        snapshot([chat(MAIN_CHAT_ID), chat('a'), chat('b')]),
        { type: 'select', chatId: 'a' },
        { type: 'chat.extensions', chatId: 'a', panels, commands: [] },
        shown('a', 'A notes'),
        { type: 'select', chatId: 'b' },
        { type: 'chat.extensions', chatId: 'b', panels: [], commands: [] },
        { type: 'select', chatId: 'a' },
      )
      expect(back.extensionUi).toEqual({ chatId: 'a', panels, commands: [], toggles: [] })
      expect(back.panelViews[panelKey('a', 'notes', 'notes')]).toEqual({ view: view('A notes') })
    })

    it("lends a chat not seen yet the last chat's panels and views, marked stale, until its own arrive", () => {
      const next = reduce(opened, { type: 'select', chatId: 'b' })
      expect(next.extensionUi).toEqual({ chatId: 'b', panels, commands: [], toggles: [], stale: true })
      expect(next.context).toEqual({ chatId: 'b', items: [], stale: true })
      expect(next.panelViews[panelKey('b', 'notes', 'notes')]).toEqual({ view: view('A notes'), stale: true })
      // The last chat's own view stays for coming back.
      expect(next.panelViews[panelKey('a', 'notes', 'notes')]).toEqual({ view: view('A notes') })

      const arrived = ([{ type: 'chat.extensions', chatId: 'b', panels, commands: [] }, shown('b', 'B notes')] as Action[]).reduce(reduce, next)
      expect(arrived.extensionUi?.stale).toBeUndefined()
      expect(arrived.panelViews[panelKey('b', 'notes', 'notes')]).toEqual({ view: view('B notes') })
    })

    it('drops a borrowed view once its chat is left, so coming back never shows another chat\'s', () => {
      const passed = ([{ type: 'select', chatId: 'b' }, { type: 'select', chatId: 'c' }] as Action[]).reduce(reduce, opened)
      expect(passed.panelViews[panelKey('b', 'notes', 'notes')]).toBeUndefined()
      // The chat after it still borrows, from the view it was showing.
      expect(passed.panelViews[panelKey('c', 'notes', 'notes')]).toEqual({ view: view('A notes'), stale: true })
    })

    it('keeps what arrives for a chat that is not open, and forgets chats that are gone', () => {
      const kept = ([{ type: 'chat.context', chatId: 'b', items: [] }, shown('b', 'B notes')] as Action[]).reduce(reduce, opened)
      expect(kept.contexts.b).toEqual([])
      expect(kept.context?.chatId).toBe('a')
      const gone = reduce(kept, { type: 'chat.removed', chatId: 'b' })
      expect(gone.contexts.b).toBeUndefined()
      expect(gone.panelViews[panelKey('b', 'notes', 'notes')]).toBeUndefined()
      expect(gone.panelViews[panelKey('a', 'notes', 'notes')]).toBeDefined()
    })
  })

  it('loads the extensions from the snapshot and replaces only the one that changed', () => {
    const loaded = run(snapshot([chat(MAIN_CHAT_ID)]))
    expect(loaded.extensions).toEqual(extensions)
    const on = { ...extensionInfo('browser', true), values: { limit: -1 } }
    expect(reduce(loaded, { type: 'extension.updated', extension: on }).extensions).toEqual([on, extensions[1]])
  })

  it('loads Settings → Workers from the snapshot and replaces it on update', () => {
    const loaded = run(snapshot([chat(MAIN_CHAT_ID)]))
    expect(loaded.workers).toEqual(workers)
    const off = { ...workers, start: false, limit: -1 }
    expect(reduce(loaded, { type: 'workers.updated', workers: off }).workers).toEqual(off)
  })

  it('loads the model lists from the snapshot and replaces them on update', () => {
    const lists = { ...noLists, chat: [{ engine: 'pi', model: 'b', thinking: 'low' as const }] }
    expect(run(snapshot([chat(MAIN_CHAT_ID)])).modelLists).toEqual(noLists)
    const state = run(snapshot([chat(MAIN_CHAT_ID)]), { type: 'models.updated', lists })
    expect(state.modelLists).toEqual(lists)
  })
})

describe('a usage limit the chat switched around', () => {
  const tool = (toolId: string): NewEntry[] => [
    { type: 'tool.started', toolId, name: 'Bash', kind: 'shell', summary: toolId, input: {} },
    { type: 'tool.completed', toolId, output: '', isError: false },
  ]
  const limitEnd: NewEntry = { type: 'turn.completed', error: 'Out of usage', errorKind: 'rate_limit' }
  const moved = 'Claude Code hit its usage limit, moved to Codex · gpt-6 until 5:30 PM and continued'
  // A turn that did two steps, hit the limit, was moved on and continued with two more.
  const continued: NewEntry[] = [
    { type: 'user.message', text: 'Build it' },
    { type: 'turn.started' },
    ...tool('t1'),
    ...tool('t2'),
    { type: 'limit.reached', message: 'Out of usage' },
    limitEnd,
    { type: 'extension.note', text: moved, replacesError: true },
    { type: 'turn.started' },
    ...tool('t3'),
    ...tool('t4'),
    { type: 'text.completed', text: 'Done' },
    { type: 'turn.completed' },
  ]
  const rowsOf = (state: State) =>
    foldSteps(items(state), false).map((row) =>
      'steps' in row ? `${row.steps.length} steps` : row.item.kind === 'tool' ? row.item.toolId : 'text' in row.item ? row.item.text : row.item.kind,
    )
  const live = (entries: NewEntry[]) => run(snapshot([chat('a')]), ...entries.map((e) => entry('a', e)))
  const reloaded = (entries: NewEntry[]) => run(snapshot([chat('a', entries.map((e) => ({ at, ...e }) as ChatEntry))]))

  it('shows the note in place of the red line, between the folded steps before and after it, live and after a reload', () => {
    const expected = ['Build it', '2 steps', moved, '2 steps', 'Done']
    expect(rowsOf(live(continued))).toEqual(expected)
    expect(rowsOf(reloaded(continued))).toEqual(expected)
    expect(items(reloaded(continued)).some((i) => i.kind === 'error')).toBe(false)
  })

  it('shows the note in place of the red line when the message is sent again', () => {
    const sentAgain: NewEntry[] = [
      { type: 'user.message', text: 'Build it' },
      { type: 'turn.started' },
      { type: 'limit.reached', message: 'Out of usage' },
      limitEnd,
      { type: 'extension.note', text: 'Default hit its usage limit, switched to A', replacesError: true },
      { type: 'user.message', text: 'Build it' },
      { type: 'turn.started' },
      { type: 'text.completed', text: 'Done' },
      { type: 'turn.completed' },
    ]
    const expected = ['Build it', 'Default hit its usage limit, switched to A', 'Build it', 'Done']
    expect(rowsOf(live(sentAgain))).toEqual(expected)
    expect(rowsOf(reloaded(sentAgain))).toEqual(expected)
  })

  it('keeps the red line when nothing could switch and the note is a plain one', () => {
    const stuck: NewEntry[] = [
      { type: 'user.message', text: 'Build it' },
      { type: 'turn.started' },
      ...tool('t1'),
      ...tool('t2'),
      { type: 'limit.reached', message: 'Out of usage' },
      limitEnd,
      { type: 'extension.note', text: 'Every account in the rotation has hit its usage limit.' },
    ]
    const expected = ['Build it', '2 steps', 'Out of usage', 'Every account in the rotation has hit its usage limit.']
    expect(rowsOf(live(stuck))).toEqual(expected)
    expect(rowsOf(reloaded(stuck))).toEqual(expected)
  })

  it('replaces only an error of its own turn', () => {
    const earlier: NewEntry[] = [
      { type: 'user.message', text: 'First' },
      { type: 'turn.started' },
      { type: 'turn.completed', error: 'boom' },
      { type: 'user.message', text: 'Second' },
      { type: 'turn.started' },
      { type: 'turn.completed' },
      { type: 'extension.note', text: 'Switched', replacesError: true },
    ]
    expect(rowsOf(live(earlier))).toEqual(['First', 'boom', 'Second', 'Switched'])
  })
})

describe('foldSteps', () => {
  const user = (text: string): Item => ({ kind: 'user', text })
  const text = (text: string): Item => ({ kind: 'text', text })
  const tool = (toolId: string): Item => ({ kind: 'tool', toolId, name: 'Bash', summary: '', state: 'done', output: '' })
  const shown = (items: Item[], running = false) =>
    foldSteps(items, running).map((row) =>
      'steps' in row
        ? `${row.steps.length} steps`
        : row.item.kind === 'tool'
          ? row.item.toolId
          : 'text' in row.item
            ? row.item.text
            : row.item.kind,
    )
  const twoTurns = [
    user('a'),
    tool('t1'),
    text('Installing'),
    tool('t2'),
    text('Done'),
    user('b'),
    tool('t3'),
    { kind: 'thinking', text: 'Hmm' } as Item,
    tool('t4'),
  ]

  it("folds each run of steps between a turn's replies into its own row, keeping every reply in view", () => {
    expect(shown([...twoTurns, text('Ok')])).toEqual(['a', 't1', 'Installing', 't2', 'Done', 'b', '3 steps', 'Ok'])
    const rows = foldSteps([user('a'), tool('t1'), tool('t2'), text('Looking'), tool('t3'), tool('t4'), text('Done')], false)
    expect(rows.filter((r) => 'steps' in r)).toEqual([
      { at: 1, steps: [tool('t1'), tool('t2')] },
      { at: 4, steps: [tool('t3'), tool('t4')] },
    ])
  })

  it('keeps text written before a tool call as a reply, never a step', () => {
    expect(shown([user('a'), text('First'), tool('t1'), text('Then')])).toEqual(['a', 'First', 't1', 'Then'])
    expect(shown([user('a'), text('First'), tool('t1'), tool('t2'), text('Then')])).toEqual(['a', 'First', '2 steps', 'Then'])
    expect(shown([user('a'), text('A'), tool('t1'), tool('t2'), text('B'), tool('t3'), text('C'), tool('t4'), tool('t5'), tool('t6')]))
      .toEqual(['a', 'A', '2 steps', 'B', 't3', 'C', '3 steps'])
  })

  it("starts a new turn at a worker's report, like at a message from the user", () => {
    const report: Item = { kind: 'report', chatId: 's1', name: 'Docs', text: 'Found it' }
    expect(shown([user('a'), tool('t1'), text('Waiting'), report, tool('t2'), text('Done')]))
      .toEqual(['a', 't1', 'Waiting', 'Found it', 't2', 'Done'])
  })

  it('leaves the last turn unfolded when asked and folds the finished ones above it', () => {
    expect(shown(twoTurns, true)).toEqual(['a', 't1', 'Installing', 't2', 'Done', 'b', 't3', 'Hmm', 't4'])
  })

  it('draws every step of an unfolded turn as a step row, and its replies never as one', () => {
    const rows = foldSteps([user('a'), text('First'), tool('t1'), tool('t2'), text('Then'), tool('t3'), text('Done')], true)
    expect(rows.map((r) => ('item' in r ? `${r.item.kind}${r.step ? ' step' : ''}` : 'fold'))).toEqual([
      'user',
      'text',
      'tool step',
      'tool step',
      'text',
      'tool step',
      'text',
    ])
  })

  it('folds the running turn as it goes, but not while a permission request in it waits', () => {
    expect(shown(twoTurns)).toEqual(['a', 't1', 'Installing', 't2', 'Done', 'b', '3 steps'])
    const asking = { ...tool('t5'), state: 'waiting' } as Item
    expect(shown([...twoTurns, asking])).toEqual(['a', 't1', 'Installing', 't2', 'Done', 'b', 't3', 'Hmm', 't4', 't5'])
    // A run waiting after a reply keeps the whole turn open, the runs before it too.
    expect(shown([user('a'), tool('t1'), tool('t2'), text('Next'), tool('t3'), asking])).toEqual(['a', 't1', 't2', 'Next', 't3', 't5'])
  })

  it('leaves the last turn unfolded while a question in it waits, and folds it once answered', () => {
    const question = (outcome: 'pending' | 'answered'): Item => ({ kind: 'question', requestId: 'q1', questions: [], outcome })
    expect(shown([...twoTurns, question('pending')])).toEqual(['a', 't1', 'Installing', 't2', 'Done', 'b', 't3', 'Hmm', 't4', 'question'])
    expect(shown([user('a'), tool('t1'), question('pending')])).toEqual(['a', 't1', 'question'])
    expect(shown([...twoTurns, question('answered'), text('Ok')])).toEqual(['a', 't1', 'Installing', 't2', 'Done', 'b', '4 steps', 'Ok'])
  })

  it("keeps a /usage card in view in its place, never inside a turn's folded steps", () => {
    const usage: Item = { kind: 'usage', engine: 'claude-code' }
    // Asked while the agent worked: it lands between tool calls.
    expect(shown([user('a'), tool('t1'), tool('t2'), usage, tool('t3'), tool('t4'), text('Done')]))
      .toEqual(['a', '2 steps', 'usage', '2 steps', 'Done'])
    expect(shown([user('a'), tool('t1'), tool('t2'), tool('t3'), usage, text('Done')])).toEqual(['a', '3 steps', 'usage', 'Done'])
    // Still checking, in a turn that's still running.
    const checking: Item = { ...usage, checking: true }
    expect(shown([user('a'), tool('t1'), tool('t2'), checking, tool('t3')])).toEqual(['a', '2 steps', 'usage', 't3'])
    // An unfolded turn draws it as itself, never as a quiet step row.
    const open = foldSteps([user('a'), tool('t1'), usage, tool('t2')], true)
    expect(open.map((r) => ('item' in r ? `${r.item.kind}${r.step ? ' step' : ''}` : 'fold'))).toEqual(['user', 'tool step', 'usage', 'tool step'])
  })

  it('keeps every /usage card in view when the user asks twice, wherever they land', () => {
    const usage: Item = { kind: 'usage', engine: 'claude-code' }
    const checking: Item = { ...usage, checking: true }
    // Asked twice after the reply, while idle: both cards end the finished turn.
    expect(shown([user('a'), tool('t1'), tool('t2'), text('Done'), usage, usage])).toEqual(['a', '2 steps', 'Done', 'usage', 'usage'])
    // One answered, the next still checking.
    expect(shown([user('a'), text('Done'), usage, checking])).toEqual(['a', 'Done', 'usage', 'usage'])
    // Back to back in a turn with no reply yet, and then in the turn above a new message.
    expect(shown([user('a'), usage, usage])).toEqual(['a', 'usage', 'usage'])
    expect(shown([user('a'), tool('t1'), usage, usage, text('Done'), user('b')])).toEqual(['a', 't1', 'usage', 'usage', 'Done', 'b'])
    // Mid-turn, back to back and apart.
    expect(shown([user('a'), tool('t1'), tool('t2'), usage, usage, tool('t3'), tool('t4'), text('Done')]))
      .toEqual(['a', '2 steps', 'usage', 'usage', '2 steps', 'Done'])
    expect(shown([user('a'), tool('t1'), usage, tool('t2'), tool('t3'), usage, tool('t4')], true))
      .toEqual(['a', 't1', 'usage', 't2', 't3', 'usage', 't4'])
    expect(shown([user('a'), tool('t1'), usage, tool('t2'), tool('t3'), usage, tool('t4')]))
      .toEqual(['a', 't1', 'usage', '2 steps', 'usage', 't4'])
  })

  it('keeps a failed step in a middle run with its own fold', () => {
    const failed = { ...tool('t2'), state: 'error' } as Item
    const rows = foldSteps([user('a'), text('A'), tool('t0'), tool('t1'), text('B'), tool('t9'), failed, text('C')], false)
    expect(rows.filter((r) => 'steps' in r)).toEqual([
      { at: 2, steps: [tool('t0'), tool('t1')] },
      { at: 5, steps: [tool('t9'), failed] },
    ])
  })

  it('folds a turn without a reply up to its error line, keeping a reply above the error', () => {
    const interrupted: Item = { kind: 'error', text: 'Interrupted' }
    expect(shown([user('a'), tool('t1'), text('Looking'), tool('t2'), interrupted])).toEqual([
      'a',
      't1',
      'Looking',
      't2',
      'Interrupted',
    ])
    expect(shown([user('a'), tool('t1'), tool('t2'), text('Partly'), interrupted])).toEqual([
      'a',
      '2 steps',
      'Partly',
      'Interrupted',
    ])
    expect(shown([user('a'), tool('t1'), tool('t2')])).toEqual(['a', '2 steps'])
  })

  it("keeps an extension's card out of the folded steps", () => {
    const card: Item = { kind: 'note', text: 'Made the artifact', card: { title: 'Chart' } }
    const plain: Item = { kind: 'note', text: 'Switched account' }
    expect(shown([user('a'), tool('t1'), card, tool('t2'), plain, tool('t3'), text('Done')])).toEqual([
      'a',
      '4 steps',
      'Made the artifact',
      'Done',
    ])
  })

  it('leaves a single step unfolded', () => {
    expect(shown([user('a'), tool('t1'), text('Done')])).toEqual(['a', 't1', 'Done'])
    expect(shown([user('a'), text('Hi')])).toEqual(['a', 'Hi'])
  })

  describe("a plan's card stands for its submit_plan call", () => {
    const submit = (toolId: string, state: 'done' | 'error' | 'running' = 'done'): Item => ({
      kind: 'tool',
      toolId,
      name: 'mcp__kothar__submit_plan',
      summary: '',
      state,
      output: '',
    })
    const card = (key: string): Item => ({ kind: 'note', text: `Plan ${key}`, extension: 'plan', view: { id: 'plan-card', key } })

    it('shows only the card, live or folded', () => {
      const items = [user('a'), text('I will plan this first.'), submit('p1'), card('k1'), text('Handed in.')]
      const want = ['a', 'I will plan this first.', 'Plan k1', 'Handed in.']
      expect(shown(items)).toEqual(want)
      expect(shown(items, true)).toEqual(want)
      // Among other steps it doesn't count as one of them either.
      expect(shown([user('a'), tool('t1'), submit('p1'), tool('t2'), card('k1'), text('Done')])).toEqual(['a', '2 steps', 'Plan k1', 'Done'])
    })

    it('keeps the row of a call with no card: failed, still running, or for another view', () => {
      expect(shown([user('a'), submit('p1', 'error'), text('Oops')])).toEqual(['a', 'p1', 'Oops'])
      expect(shown([user('a'), submit('p1', 'running')], true)).toEqual(['a', 'p1'])
      const other: Item = { kind: 'note', text: 'Other', extension: 'plan', view: { id: 'something-else', key: 'x' } }
      expect(shown([user('a'), submit('p1'), other, text('Done')])).toEqual(['a', 'p1', 'Other', 'Done'])
      // A card from an earlier turn doesn't take a later turn's call.
      expect(shown([user('a'), submit('p1'), card('k1'), user('b'), submit('p2'), text('Done')])).toEqual(['a', 'Plan k1', 'b', 'p2', 'Done'])
    })

    it('pairs each card with one call when a plan is handed in again', () => {
      expect(shown([user('a'), submit('p1', 'error'), submit('p2'), card('k2'), submit('p3'), card('k3'), text('Done')]))
        .toEqual(['a', 'p1', 'Plan k2', 'Plan k3', 'Done'])
    })
  })
})

describe('chat tree', () => {
  const view = (id: string, change: Partial<ChatState> = {}, createdAt = at) =>
    reduce(initialState, snapshot([chat(id, [], { createdAt, ...change })])).chats[0]!
  const rows = (list: { chat: ChatView; depth: number }[]) => list.map(({ chat, depth }) => `${depth} ${chat.id}`)
  const later = '2026-11-07T00:00:00.000Z'
  const chats = [
    view('old'),
    view('new', {}, later),
    view(MAIN_CHAT_ID),
    view('s1', { parentId: 'old', worker: true }),
    view('s0', { parentId: MAIN_CHAT_ID, worker: true }),
    view('gone', { archived: true }),
    view('gone-s', { parentId: 'gone', worker: true, archived: true }),
    view('orphan', { parentId: 'nope' }, '2026-11-06T12:00:00.000Z'),
  ]

  it("shows an extension's chat first, then the spaces newest first, each with its workers below it", () => {
    expect(rows(chatTree(chats).active)).toEqual(['0 main', '1 s0', '0 new', '0 orphan', '0 old', '1 s1'])
    const spaces = chats.filter((c) => c.id !== MAIN_CHAT_ID && c.parentId !== MAIN_CHAT_ID)
    expect(rows(chatTree(spaces).active)).toEqual(['0 new', '0 orphan', '0 old', '1 s1'])
  })

  it('lists archived chats apart, each with the archived chats below it', () => {
    expect(rows(chatTree(chats).archived)).toEqual(['0 gone', '1 gone-s'])
  })

  it('finds a chat with every chat below it', () => {
    expect(familyOf(chats, 'old').map((c) => c.id)).toEqual(['old', 's1'])
    expect(familyOf(chats, MAIN_CHAT_ID).map((c) => c.id)).toEqual([MAIN_CHAT_ID, 's0'])
  })

  it("names a chat's working folder: its own first folder, else the nearest one above it", () => {
    const tree = [
      view(MAIN_CHAT_ID),
      view('a', { folders: ['/code/app', '/code/lib'] }),
      view('s', { parentId: 'a', worker: true }),
      view('b'),
    ]
    expect(folderOf(tree, tree[1]!)).toBe('/code/app')
    expect(folderOf(tree, tree[2]!)).toBe('/code/app')
    expect(folderOf(tree, tree[3]!)).toBeUndefined()
  })

  it('names a chat after the last part of its folder', () => {
    expect(folderName('/Users/me/code/app')).toBe('app')
    expect(folderName('/Users/me/code/app/')).toBe('app')
    expect(folderName('/')).toBe('/')
  })
})

describe('modelMenu', () => {
  const catalog = [
    { id: 'opus-5-5', label: 'Opus 5.5' },
    { id: 'opus-4-8', label: 'Opus 4.8', thinking: [] as ThinkingLevel[] },
    { id: 'haiku-5-5', label: 'Haiku 5.5', thinking: ['low'] as ThinkingLevel[] },
  ]
  const levels: ThinkingLevel[] = ['low', 'medium', 'high']
  const cc = { ...engines[0]!, id: 'cc', models: catalog, thinking: levels, defaultThinking: 'medium' as const }
  const pi = { ...engines[0]!, id: 'pi', models: [{ id: 'p/one', label: 'One' }], thinking: ['off', 'high'] as ThinkingLevel[] }
  const view = (extra: object = {}) => ({ ...reduce(initialState, snapshot([chat('a')])).chats[0]!, engine: 'cc', ...extra })

  it('shows what the core says the chat runs, with only the levels that model takes', () => {
    const menu = modelMenu(view({ run: { engine: 'cc', model: 'opus-5-5', thinking: 'high' } }), [cc, pi])
    expect(menu).toMatchObject({ value: modelKey({ engine: 'cc', model: 'opus-5-5' }), thinking: 'high', levels })
    expect(menu.choices.map((c) => c.group)).toEqual(['cc', 'cc', 'cc', 'pi'])
    expect(modelMenu(view({ run: { engine: 'pi', model: 'p/one', thinking: 'high' } }), [cc, pi])).toMatchObject({
      runnable: true,
      levels: ['off', 'high'],
    })
    const haiku = modelMenu(view({ model: 'haiku-5-5', run: { engine: 'cc', model: 'haiku-5-5', thinking: 'low' } }), [cc])
    expect(haiku).toMatchObject({ thinking: 'low', levels: ['low'] })
    const none = modelMenu(view({ model: 'opus-4-8', run: { engine: 'cc', model: 'opus-4-8' } }), [cc])
    expect(none).toMatchObject({ thinking: undefined, levels: [] })
  })

  it("shows a pick of the chat's own that can't run, so the user sees why nothing does", () => {
    const gone = modelMenu(view({ model: 'opus-1' }), [cc])
    expect(gone).toMatchObject({ run: undefined, runnable: false, value: modelKey({ engine: 'cc', model: 'opus-1' }) })
    expect(gone.choices.at(-1)).toMatchObject({ model: 'opus-1', label: 'opus-1 (not available)' })
  })

  it('runs an engine that lists no models as it is, and says so when nothing else can run', () => {
    const bare = { ...engines[0]!, id: 'cc' }
    expect(modelMenu(view(), [bare])).toMatchObject({ run: undefined, runnable: true, value: undefined })
    expect(modelMenu(view(), [cc]).runnable).toBe(false)
  })

  it('takes the run from each update, and drops it when the core sends none', () => {
    const run = { engine: 'cc', model: 'opus-5-5', thinking: 'high' as const }
    const base = reduce(initialState, snapshot([chat('a')]))
    const info = { ...base.chats[0]!, items: undefined }
    const running = reduce(base, { type: 'chat.updated', chat: { ...info, run } })
    expect(running.chats[0]!.run).toEqual(run)
    expect(reduce(running, { type: 'chat.updated', chat: info }).chats[0]!.run).toBeUndefined()
  })
})

describe('storedFlag', () => {
  it('reads a saved true or false, and falls back when nothing usable is saved', () => {
    expect(storedFlag('true', false)).toBe(true)
    expect(storedFlag('false', true)).toBe(false)
    expect(storedFlag(null, true)).toBe(true)
    expect(storedFlag(null, false)).toBe(false)
    expect(storedFlag('yes', true)).toBe(true)
  })
})

describe('chat width', () => {
  it('defaults to a reading measure: 80ch of the reply’s 13 px text, on a 480–960 slider in steps of 20', () => {
    // Archivo's ch at 13 px is 7 px; at 760 a line of prose ran to about 130 characters.
    expect(COLUMN_PX.default / 7).toBeLessThanOrEqual(80)
    expect(COLUMN_PX.default / 7).toBeGreaterThanOrEqual(70)
    expect(COLUMN_STOPS[0]).toBe(480)
    expect(COLUMN_STOPS.at(-1)).toBe(960)
    expect(COLUMN_STOPS).toContain(COLUMN_PX.default)
    expect(new Set(COLUMN_STOPS.slice(1).map((px, i) => px - COLUMN_STOPS[i]!))).toEqual(new Set([20]))
  })

  it('reads the saved width, falling back to the default and clamping it between the minimum and maximum', () => {
    expect(storedColumn(null)).toBe(COLUMN_PX.default)
    expect(storedColumn(String(COLUMN_PX.min + 100))).toBe(COLUMN_PX.min + 100)
    expect(storedColumn(String(COLUMN_PX.min - 100))).toBe(COLUMN_PX.min)
    expect(storedColumn(String(COLUMN_PX.max * 10))).toBe(COLUMN_PX.max)
    expect(storedColumn('Infinity')).toBe(COLUMN_PX.default)
  })
})

describe('dockedPanels', () => {
  it('docks a panel only while the chat keeps room beside it', () => {
    const sidebar = PANEL_PX.sidebar + CHAT_BESIDE_PANELS_PX
    const both = sidebar + PANEL_PX.context
    expect(dockedPanels(MIN_WINDOW_PX.width)).toBe('none')
    expect(dockedPanels(sidebar - 1)).toBe('none')
    expect(dockedPanels(sidebar)).toBe('sidebar')
    expect(dockedPanels(both - 1)).toBe('sidebar')
    expect(dockedPanels(both)).toBe('both')
  })

  it('counts the widths the panels were resized to', () => {
    const widths = { sidebar: 400, context: 500 }
    expect(dockedPanels(400 + CHAT_BESIDE_PANELS_PX + 499, widths)).toBe('sidebar')
    expect(dockedPanels(400 + CHAT_BESIDE_PANELS_PX + 500, widths)).toBe('both')
  })

  it('folds the sidebar away in a narrow window, so the chat keeps room', () => {
    // The 0.6 audit's 640 px window: a docked 232 px sidebar left the chat 408 px.
    expect(dockedPanels(640)).toBe('none')
    expect(dockedPanels(900)).toBe('sidebar')
    expect(dockedPanels(1024)).toBe('both')
  })
})

describe('formatBytes', () => {
  it('shows sizes in decimal units, with one decimal below ten', () => {
    expect([0, 999, 1500, 20_480, 2_500_000, 20_000_000].map(formatBytes)).toEqual([
      '0 B',
      '999 B',
      '1.5 KB',
      '20 KB',
      '2.5 MB',
      '20 MB',
    ])
  })
})

describe('attachments', () => {
  const view = (id: string, change: Partial<ChatState> = {}) =>
    reduce(initialState, snapshot([chat(id, [], change)])).chats[0]!
  const path = '/g/chats/a/attachments/shot.png'
  const file = (from: string, filePath = path): ContextItem =>
    ({ section: 'files', path: filePath, from, text: '', binary: true })

  it('offers a pin outside Home and archived chats, pinned while the chat itself lists the file', () => {
    expect(pinState(view('a'), [file('a')], path)).toBe('pinned')
    expect(pinState(view('a'), [file('a', '/g/other.png'), file(MAIN_CHAT_ID)], path)).toBe('unpinned')
    expect(pinState(view('a'), undefined, path)).toBeUndefined()
    expect(pinState(view(MAIN_CHAT_ID), [], path)).toBeUndefined()
    expect(pinState(view('a', { archived: true }), [file('a')], path)).toBeUndefined()
  })

  it('previews text up to the cap without a broken last character, and nothing for a file that is not text', () => {
    const bytes = (text: string) => new TextEncoder().encode(text)
    expect(previewText(bytes('hello <b>'))).toBe('hello <b>')
    expect(previewText(new Uint8Array([104, 105, 0, 33]))).toBeUndefined()
    const long = 'a'.repeat(MAX_PREVIEW_BYTES - 1)
    expect(previewText(bytes(`${long}éz`))).toBe(long)
  })
})

describe('a message the turn ran again with', () => {
  const sent = (change: object = {}): ChatEntry => ({ at, type: 'user.message', text: 'Water the ferns', ...change })
  const limit: ChatEntry = { at, type: 'turn.completed', error: 'Out of usage', errorKind: 'rate_limit' }
  const moved = (text: string): ChatEntry => ({ at, type: 'extension.note', text, replacesError: true })
  const itemsOf = (entries: ChatEntry[]) => run({ type: 'snapshot', chats: [chat('a', entries)], engines } as unknown as Action).chats[0]!.items

  it('shows once, with each switch’s note under it and the reply after them', () => {
    const items = itemsOf([sent(), limit, moved('Switched to B'), sent({ again: true }), limit, moved('Moved to Codex'), sent({ again: true }), { at, type: 'text.completed', text: 'Done' }])
    expect(items.map((i) => ('text' in i ? i.text : i.kind))).toEqual(['Water the ferns', 'Switched to B', 'Moved to Codex', 'Done'])
    // What a click on a row names is still its place in the log.
    expect(items.map((i) => ('entry' in i ? i.entry : undefined))).toEqual([0, 2, 5, 7])
  })

  it('shows a subagent’s report once too, and the same words sent anew as a message of their own', () => {
    const report = (change: object = {}): ChatEntry => ({ at, type: 'worker.report', chatId: 'w', name: 'Helper', text: 'Found it', ...change })
    expect(itemsOf([report(), limit, report({ again: true })]).filter((i) => i.kind === 'report')).toHaveLength(1)
    expect(itemsOf([sent(), limit, sent()]).filter((i) => i.kind === 'user')).toHaveLength(2)
  })
})
