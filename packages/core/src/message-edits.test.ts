import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Extension, MessagesRemoved } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter, type FakeStep } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import { messagesOf } from './memory.ts'
import { entriesFrom, entriesToDelete, forgetIds, planForget, scrubForgetCall } from './message-edits.ts'
import { QUEUE_FILE } from './queue-store.ts'
import { messageEntries } from './memory.ts'
import { INLINE_ATTACHMENT_BYTES, type Adapter, type ChatEntry, type ClientMessage, type CoreMessage } from './shared.ts'
import { until } from './test-wait.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const at = (n: number) => new Date(Date.UTC(2026, 10, 1, 0, 0, n)).toISOString()

describe('what one Delete takes', () => {
  const log: ChatEntry[] = [
    { at: at(0), type: 'user.message', text: 'first' },
    { at: at(1), type: 'turn.started' },
    { at: at(2), type: 'extension.note', text: 'an artifact' },
    { at: at(3), type: 'tool.started', toolId: 't', name: 'Bash', kind: 'shell', summary: 'ls', input: {} },
    { at: at(4), type: 'tool.completed', toolId: 't', output: 'a b', isError: false },
    { at: at(5), type: 'text.completed', text: 'reply' },
    { at: at(6), type: 'turn.completed' },
    { at: at(7), type: 'user.message', text: 'second' },
  ]

  it("is the user's message alone", () => {
    expect(entriesToDelete(log, 7)).toEqual([7])
  })

  // Thinking isn't logged at all, only streamed, so there is none to delete.
  it("is a reply with the tool calls and notes around it, but not the turn's markers", () => {
    expect(entriesToDelete(log, 5)).toEqual([2, 3, 4, 5])
  })

  it('refuses entries that are not messages, and messages already gone', () => {
    expect(() => entriesToDelete(log, 3)).toThrow('Only messages and replies can be deleted')
    const gone = log.with(7, { at: at(7), type: 'entry.removed' })
    expect(() => entriesToDelete(gone, 7)).toThrow('already gone')
  })

  it('cuts from a message to the end for Edit and Undo, skipping what is gone', () => {
    expect(entriesFrom(log.with(6, { at: at(6), type: 'entry.removed' }), 5)).toEqual([5, 7])
  })
})

describe('what one forget takes', () => {
  const log: ChatEntry[] = [
    { at: at(0), type: 'user.message', text: 'first' },
    { at: at(1), type: 'turn.started' },
    { at: at(3), type: 'tool.started', toolId: 't', name: 'Bash', kind: 'shell', summary: 'ls', input: {} },
    { at: at(4), type: 'tool.completed', toolId: 't', output: 'a b', isError: false },
    { at: at(5), type: 'text.completed', text: 'reply' },
    { at: at(6), type: 'turn.completed' },
    { at: at(7), type: 'user.message', text: 'second' },
  ]
  const seen = messageEntries(log)

  it('reads numbers, memory lines and ranges', () => {
    expect(forgetIds([3, '10+2', '5-6', '3'])).toEqual([3, 5, 6, 10, 11])
    expect(() => forgetIds([])).toThrow('at least one')
    expect(() => forgetIds(['10+0'])).toThrow("isn't a message id")
    expect(() => forgetIds([-1])).toThrow("isn't a message id")
  })

  it('takes a whole reply for any of its messages, listed once, as Delete does', () => {
    expect(seen).toEqual([0, 2, 3, 4, 6])
    const plan = planForget(log, seen, [1, 2, 3], log.length)
    expect(plan.taken).toEqual([2, 3, 4])
    expect(plan.groups.map((g) => g.preview)).toEqual(['Reply: reply'])
    expect(planForget(log, seen, [0], log.length).groups[0]!.preview).toBe('You: first')
  })

  it('refuses the running turn and what is gone', () => {
    expect(() => planForget(log, seen, [4], 6)).toThrow("turn that's running")
    expect(() => planForget(log, seen, [9], log.length)).toThrow('no message 9')
    expect(() => planForget(log.with(0, { at: at(0), type: 'entry.removed' }), seen, [0], log.length)).toThrow('already gone')
  })

  it("keeps a forget call's ids, never its reason", () => {
    const call = { type: 'tool.started' as const, toolId: 'f', name: 'mcp__kothar__forget', kind: 'mcp' as const, summary: 'secret', input: { ids: [1, '2+2'], reason: 'secret' } }
    expect(scrubForgetCall(call)).toMatchObject({ input: { ids: [1, '2+2'] }, summary: 'forget 1, 2+2' })
    expect(scrubForgetCall({ ...call, name: 'mcp__github__forget_me' })).toMatchObject({ summary: 'secret' })
  })

  it("hides the reason under every engine's name for Kothar's forget, and leaves another server's forget as it is", () => {
    const named = (name: string) => ({ type: 'tool.started' as const, toolId: 'f', name, kind: 'mcp' as const, summary: 'why', input: { ids: [1], reason: 'why' } })
    for (const name of ['mcp__kothar__forget', 'kothar_forget', 'kothar.forget', 'Kothar__forget']) {
      expect(scrubForgetCall(named(name))).toEqual({ ...named(name), input: { ids: [1] }, summary: 'forget 1' })
    }
    // A bare name doesn't say whose it is, so it isn't taken as Kothar's.
    for (const name of ['forget', 'mcp__notes__forget', 'mcp__kothar__forget_learned']) expect(scrubForgetCall(named(name))).toEqual(named(name))
  })
})

function open(garage: string, options: { steps?: (n: number) => FakeStep[]; delayMs?: number; extensions?: Extension[] } = {}) {
  const prompts: string[] = []
  const fake = createFakeAdapter(() => options.steps?.(prompts.length) ?? [{ type: 'text.completed', text: `reply ${prompts.length}` }], options.delayMs ?? 1)
  // The fake engine doesn't keep what it was sent; this one does.
  const adapter: Adapter = {
    ...fake,
    start(machine, sessionOptions, emit) {
      const session = fake.start(machine, sessionOptions, emit)
      return {
        ...session,
        prompt(text, ...rest) {
          prompts.push(text)
          return session.prompt(text, ...rest)
        },
      }
    },
  }
  const core = openCore({
    garage,
    adapters: [adapter],
    defaultEngine: 'fake',
    machine: sandboxingMachine,
    extensions: options.extensions ?? [],
  })
  const broadcasts: CoreMessage[] = []
  core.onMessage((m) => broadcasts.push(m))
  const replies: CoreMessage[] = []
  const handle = (m: ClientMessage) => core.handle(m, (answer) => replies.push(answer))
  handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  handle({ type: 'chat.create', name: 'App' })
  const chatId = core.chats().find((c) => c.name === 'App')!.id
  const state = () => core.chats().find((c) => c.id === chatId)!
  const idle = () => until(() => state().status === 'idle', { timeoutMs: 5000, what: 'the chat to be idle' })
  let detected = false
  const send = async (text: string, attachments?: { name: string; mimeType: string; base64: string }[]) => {
    if (!detected) await core.refreshEngines()
    detected = true
    const before = prompts.length
    handle({ type: 'chat.send', chatId, text, ...(attachments && { attachments }) })
    await until(() => prompts.length > before, { timeoutMs: 5000, what: 'the prompt' })
    await idle()
  }
  const log = () => readFileSync(join(garage, 'chats', chatId, 'log.jsonl'), 'utf8')
  const entries = (): ChatEntry[] => log().split('\n').filter(Boolean).map((line) => JSON.parse(line))
  const entryOf = (find: (e: ChatEntry) => boolean) => entries().findIndex(find)
  return { core, chatId, prompts, broadcasts, replies, handle, send, idle, log, entries, entryOf, state }
}

const tempGarage = () => {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-edits-')))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  return garage
}

const userAt = (text: string) => (e: ChatEntry) => e.type === 'user.message' && e.text === text
const upload = (name: string, text: string) => ({ name, mimeType: 'text/plain', base64: Buffer.from(text).toString('base64') })

describe('deleting a message', () => {
  it('takes it off the disk and out of what the next session sees, and keeps every other index', async () => {
    const t = open(tempGarage())
    cleanups.push(() => t.core.close(true))
    await t.send('my key is sk-SECRET-123')
    await t.send('hello')
    const length = t.entries().length
    const entry = t.entryOf(userAt('my key is sk-SECRET-123'))

    t.handle({ type: 'chat.deleteMessage', chatId: t.chatId, entry })

    expect(t.log()).not.toContain('SECRET')
    expect(t.entries()).toHaveLength(length)
    expect(t.entries()[entry]).toEqual({ at: expect.any(String), type: 'entry.removed' })
    expect(t.entryOf(userAt('hello'))).toBeGreaterThan(entry)
    expect(t.broadcasts.findLast((m) => m.type === 'chat.log')).toMatchObject({ chatId: t.chatId, from: 0 })
    await t.send('next')
    expect(t.prompts.at(-1)).not.toContain('SECRET')
    expect(t.prompts.at(-1)).toContain('hello')
  })

  it("deletes the agent's reply with its tool calls and output, and leaves the turn finished", async () => {
    const t = open(tempGarage(), {
      steps: (n) =>
        n === 0
          ? [
              { type: 'tool.started', toolId: 'ls', name: 'Bash', kind: 'shell', summary: 'cat .env', input: { command: 'cat .env' } },
              { type: 'tool.completed', toolId: 'ls', output: 'TOKEN=tool-SECRET', isError: false },
              { type: 'text.completed', text: 'Your token is tool-SECRET' },
            ]
          : [{ type: 'text.completed', text: 'later' }],
    })
    cleanups.push(() => t.core.close(true))
    await t.send('what is in .env?')
    const reply = t.entryOf((e) => e.type === 'text.completed')

    t.handle({ type: 'chat.deleteMessage', chatId: t.chatId, entry: reply })

    expect(t.log()).not.toContain('SECRET')
    expect(t.log()).toContain('what is in .env?')
    expect(t.entries().map((e) => e.type)).toEqual(['user.message', 'turn.started', 'entry.removed', 'entry.removed', 'entry.removed', 'turn.completed'])
    expect(messagesOf(t.entries()).map((m) => m.kind)).toEqual(['user'])
    await t.send('again')
    expect(t.prompts.at(-1)).not.toContain('SECRET')
  })

  it("deletes a message's attachments unless another message uses them", async () => {
    const t = open(tempGarage())
    cleanups.push(() => t.core.close(true))
    await t.send('see file', [upload('notes.txt', 'private')])
    const entry = t.entryOf(userAt('see file'))
    const [attachment] = (t.entries()[entry] as Extract<ChatEntry, { type: 'user.message' }>).attachments!
    expect(existsSync(attachment!.path)).toBe(true)

    t.handle({ type: 'chat.deleteMessage', chatId: t.chatId, entry })

    expect(existsSync(attachment!.path)).toBe(false)
  })

  it("can't delete the turn that is running, but can delete an earlier one", async () => {
    const ask: FakeStep[] = [
      { type: 'question', questions: [{ header: 'Pick', question: 'Which?', options: [{ label: 'A', description: '' }], multiSelect: false }] },
    ]
    const t = open(tempGarage(), { steps: (n) => (n === 0 ? [{ type: 'text.completed', text: 'done' }] : ask) })
    cleanups.push(() => t.core.close(true))
    await t.send('earlier')
    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'now' })
    await until(() => t.state().status === 'waiting', { timeoutMs: 5000, what: 'the question' })
    const now = t.entryOf(userAt('now'))

    expect(() => t.handle({ type: 'chat.deleteMessage', chatId: t.chatId, entry: now })).toThrow('still running')
    expect(() => t.handle({ type: 'chat.editMessage', chatId: t.chatId, entry: now, text: 'x' })).toThrow('Stop the chat first')
    expect(() => t.handle({ type: 'chat.undoMessage', chatId: t.chatId, entry: now })).toThrow('Stop the chat first')
    t.handle({ type: 'chat.deleteMessage', chatId: t.chatId, entry: t.entryOf(userAt('earlier')) })
    expect(t.log()).not.toContain('earlier')
    expect(t.log()).toContain('"now"')
  })

  it('tells extensions that are on what went, with the first memory id that moved', async () => {
    const heard: Omit<MessagesRemoved, 'chat'>[] = []
    const watcher: Extension = {
      id: 'watcher',
      name: 'Watcher',
      description: 'Hears deletions',
      enabledByDefault: true,
      onMessagesRemoved: ({ chat: _chat, ...removed }) => void heard.push(removed),
    }
    const t = open(tempGarage(), { extensions: [watcher] })
    cleanups.push(() => t.core.close(true))
    await t.send('one')
    await t.send('two')
    const entry = t.entryOf(userAt('two'))
    const firstMessage = messagesOf(t.entries()).findIndex((m) => m.text === 'two')
    const since = t.entries()[entry]!.at

    t.handle({ type: 'chat.deleteMessage', chatId: t.chatId, entry })

    expect(heard).toEqual([{ entries: [entry], firstMessage, since }])
  })

  it('stays deleted after a restart', async () => {
    const garage = tempGarage()
    const t = open(garage)
    await t.send('forget me')
    await t.send('keep me')
    t.handle({ type: 'chat.deleteMessage', chatId: t.chatId, entry: t.entryOf(userAt('forget me')) })
    await t.core.close(true)

    const again = openCore({ garage, adapters: [createFakeAdapter(() => [])], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [] })
    cleanups.push(() => again.close(true))
    const shown = again.chats().find((c) => c.id === t.chatId)!
    expect(JSON.stringify(shown.entries)).not.toContain('forget me')
    expect(JSON.stringify(shown.entries)).toContain('keep me')
    expect(shown.status).toBe('idle')
  })
})

describe("a chat's folder that can't be written", () => {
  it('leaves the message and its files as they were, and it can be deleted once the folder can be written', async () => {
    const garage = tempGarage()
    const t = open(garage)
    cleanups.push(() => t.core.close(true))
    await t.send('my secret', [upload('notes.txt', 'private')])
    await t.send('hello')
    const entry = t.entryOf(userAt('my secret'))
    const [attachment] = (t.entries()[entry] as Extract<ChatEntry, { type: 'user.message' }>).attachments!
    const dir = join(garage, 'chats', t.chatId)
    const before = t.log()
    const told = t.broadcasts.length

    chmodSync(dir, 0o555)
    cleanups.push(() => chmodSync(dir, 0o755))
    const remove = () => t.handle({ type: 'chat.deleteMessage', chatId: t.chatId, entry })
    expect(remove).toThrow(`Nothing was changed. Kothar doesn't have permission to use ${dir}.`)
    expect(t.log()).toBe(before)
    expect(t.state().entries[entry]).toMatchObject({ type: 'user.message', text: 'my secret' })
    expect(existsSync(attachment!.path)).toBe(true)
    expect(t.broadcasts.slice(told).filter((m) => m.type === 'chat.log')).toEqual([])

    chmodSync(dir, 0o755)
    remove()
    expect(t.log()).not.toContain('my secret')
    expect(existsSync(attachment!.path)).toBe(false)
  })
})

describe('editing a message', () => {
  it('removes it and everything after it, then runs the new text with its attachments', async () => {
    const t = open(tempGarage())
    cleanups.push(() => t.core.close(true))
    await t.send('draft one', [upload('spec.txt', 'spec')])
    await t.send('later message')
    const entry = t.entryOf(userAt('draft one'))
    const [attachment] = (t.entries()[entry] as Extract<ChatEntry, { type: 'user.message' }>).attachments!
    const before = t.prompts.length

    t.handle({ type: 'chat.editMessage', chatId: t.chatId, entry, text: 'draft two' })
    await until(() => t.prompts.length > before, { timeoutMs: 5000 })
    await t.idle()

    expect(t.log()).not.toContain('draft one')
    expect(t.log()).not.toContain('later message')
    expect(t.log()).not.toContain('reply 0')
    const edited = t.entries().find(userAt('draft two')) as Extract<ChatEntry, { type: 'user.message' }>
    expect(edited.attachments).toEqual([attachment])
    expect(existsSync(attachment!.path)).toBe(true)
    expect(t.prompts.at(-1)).toContain('draft two')
    expect(t.prompts.at(-1)).not.toContain('later message')
    expect(messagesOf(t.entries()).map((m) => m.kind)).toEqual(['user', 'talk'])
  })

  it("only edits the user's own messages", async () => {
    const t = open(tempGarage())
    cleanups.push(() => t.core.close(true))
    await t.send('hi')
    const reply = t.entryOf((e) => e.type === 'text.completed')
    expect(() => t.handle({ type: 'chat.editMessage', chatId: t.chatId, entry: reply, text: 'x' })).toThrow('Only your own messages')
  })

  it("is refused while the chat can't start, leaving the log, queue and files as they were", async () => {
    const garage = tempGarage()
    const t = open(garage)
    cleanups.push(() => t.core.close(true))
    await t.send('first with a file', [upload('pic.txt', 'picture')])
    await t.send('second')
    const entry = t.entryOf(userAt('first with a file'))
    const { path } = (t.entries()[entry] as Extract<ChatEntry, { type: 'user.message' }>).attachments![0]!
    const folder = join(garage, 'chats', t.chatId)
    const log = t.log()
    const files = readdirSync(dirname(path))
    const before = t.prompts.length

    t.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: false })
    expect(() => t.handle({ type: 'chat.editMessage', chatId: t.chatId, entry, text: 'first EDITED' })).toThrow('Fake is off')
    expect(t.log()).toBe(log)
    expect(readdirSync(dirname(path))).toEqual(files)
    expect(t.state().queue).toEqual([])
    expect(existsSync(join(folder, QUEUE_FILE))).toBe(false)

    // Nothing was kept to run later either.
    t.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(t.state().status).toBe('idle')
    expect(t.prompts.length).toBe(before)
    expect(t.log()).toBe(log)
  })

  it('is refused while messages wait in the queue, which stays as it was and goes once', async () => {
    const t = open(tempGarage())
    cleanups.push(() => t.core.close(true))
    await t.send('first')
    const window = () => {}
    t.core.handle({ type: 'connectivity.report', online: false }, window)
    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'third (typed offline)' })
    const queue = t.state().queue
    expect(queue).toMatchObject([{ text: 'third (typed offline)' }])
    const log = t.log()

    const entry = t.entryOf(userAt('first'))
    expect(() => t.handle({ type: 'chat.editMessage', chatId: t.chatId, entry, text: 'first EDITED' })).toThrow('Messages are waiting to send')
    expect(t.state().queue).toEqual(queue)
    expect(t.log()).toBe(log)

    const before = t.prompts.length
    t.core.handle({ type: 'connectivity.report', online: true }, window)
    await until(() => t.prompts.length > before, { timeoutMs: 5000 })
    await t.idle()
    expect(t.entries().filter(userAt('third (typed offline)'))).toHaveLength(1)
    expect(t.log()).not.toContain('first EDITED')
  })
})

describe('undoing a message', () => {
  it('gives a big attachment back staged as an upload, not as base64, for the composer to send again', async () => {
    const garage = tempGarage()
    const t = open(garage)
    cleanups.push(() => t.core.close(true))
    const bytes = Buffer.alloc(INLINE_ATTACHMENT_BYTES + 1, 3)
    await t.send('big one', [{ name: 'big.bin', mimeType: 'application/octet-stream', base64: bytes.toString('base64') }])
    const entry = t.entryOf(userAt('big one'))

    t.handle({ type: 'chat.undoMessage', chatId: t.chatId, entry })

    const undone = t.replies.at(-1) as Extract<CoreMessage, { type: 'chat.undone' }>
    expect(undone.attachments).toEqual([
      { name: 'big.bin', mimeType: 'application/octet-stream', uploadId: expect.stringMatching(/^[0-9a-f]{32}$/), size: bytes.length },
    ])
    const [staged] = undone.attachments
    expect(readFileSync(join(garage, 'uploads', (staged as { uploadId: string }).uploadId)).equals(bytes)).toBe(true)
  })

  it('removes it and everything after it, and gives its text and attachments back for the composer', async () => {
    const t = open(tempGarage())
    cleanups.push(() => t.core.close(true))
    await t.send('keep')
    await t.send('oops, wrong chat', [upload('a.txt', 'contents')])
    const entry = t.entryOf(userAt('oops, wrong chat'))
    const [attachment] = (t.entries()[entry] as Extract<ChatEntry, { type: 'user.message' }>).attachments!
    const prompts = t.prompts.length

    t.handle({ type: 'chat.undoMessage', chatId: t.chatId, entry, undo: 'undo-1234' })

    expect(t.replies.at(-1)).toEqual({
      type: 'chat.undone',
      chatId: t.chatId,
      kept: 'undo-1234',
      text: 'oops, wrong chat',
      attachments: [upload('a.txt', 'contents')],
    })
    expect(t.log()).not.toContain('oops')
    expect(t.log()).toContain('"keep"')
    expect(existsSync(attachment!.path)).toBe(true)
    t.handle({ type: 'chat.handedBack', chatId: t.chatId, id: 'undo-1234', saved: true })
    expect(existsSync(attachment!.path)).toBe(false)
    expect(t.prompts).toHaveLength(prompts)
    expect(t.state().status).toBe('idle')
  })
  /** A message sent with these files, about to be undone; undo answers the window, or nobody once it's closed. */
  async function sentWith(...files: { name: string; mimeType: string; base64: string }[]) {
    const garage = tempGarage()
    const t = open(garage)
    cleanups.push(() => t.core.close(true))
    await t.send('look at this', files)
    const entry = t.entryOf(userAt('look at this'))
    const paths = (t.entries()[entry] as Extract<ChatEntry, { type: 'user.message' }>).attachments!.map((a) => a.path)
    const undo = (open = true) => t.core.handle({ type: 'chat.undoMessage', chatId: t.chatId, entry, undo: 'undo-1234' }, (r) => (open ? t.replies.push(r) : false))
    return { ...t, garage, paths, undo, undone: () => t.replies.filter((r) => r.type === 'chat.undone') }
  }
  const big = { name: 'big.bin', mimeType: 'application/octet-stream', base64: Buffer.alloc(INLINE_ATTACHMENT_BYTES + 1).toString('base64') }

  it('keeps a file that can’t be staged just now, and says where it is; the one that came back goes', async () => {
    const t = await sentWith(big, upload('a.txt', 'contents'))
    rmSync(join(t.garage, 'uploads'), { recursive: true, force: true })
    writeFileSync(join(t.garage, 'uploads'), 'in the way')

    t.undo()

    expect(t.undone()).toEqual([
      { type: 'chat.undone', chatId: t.chatId, kept: 'undo-1234', text: 'look at this', attachments: [upload('a.txt', 'contents')], unread: [{ name: 'big.bin', path: t.paths[0] }] },
    ])
    t.handle({ type: 'chat.handedBack', chatId: t.chatId, id: 'undo-1234', saved: true })
    expect(t.paths.map((path) => existsSync(path))).toEqual([true, false])
    expect(t.log()).not.toContain('look at this')
  })

  // Root reads everything.
  it.skipIf(process.getuid?.() === 0)('keeps a file that can’t be read just now, whole', async () => {
    const t = await sentWith(upload('a.txt', 'contents'))
    const [path] = t.paths
    chmodSync(path!, 0)
    t.undo()
    expect(t.undone()).toMatchObject([{ attachments: [], unread: [{ name: 'a.txt', path }] }])
    chmodSync(path!, 0o600)
    expect(readFileSync(path!, 'utf8')).toBe('contents')
  })

  it('names a file that is gone', async () => {
    const t = await sentWith(upload('a.txt', 'contents'))
    rmSync(t.paths[0]!)
    t.undo()
    expect(t.undone()).toMatchObject([{ text: 'look at this', attachments: [], missing: ['a.txt'] }])
  })

  it('keeps its files when the window closed before the answer', async () => {
    const t = await sentWith(upload('a.txt', 'contents'))
    t.undo(false)
    expect(existsSync(t.paths[0]!)).toBe(true)
  })

  it.skipIf(process.getuid?.() === 0)('gives the text and file back even when its copy can’t be deleted', async () => {
    const t = await sentWith(upload('a.txt', 'contents'))
    const dir = dirname(t.paths[0]!)
    chmodSync(dir, 0o555)
    cleanups.push(() => chmodSync(dir, 0o755))
    t.undo()
    expect(t.undone()).toMatchObject([{ text: 'look at this', attachments: [upload('a.txt', 'contents')] }])
  })
})
