import type { Extension, ExtensionContext, PermissionRequest, PermissionVerdict } from '@kothar/extension-api'
import { expect, test, vi } from 'vitest'
import type { Chat } from './chat.ts'
import { READ_ONLY_REASON } from './permissions.ts'
import type { ChatEntry, EngineEvent, PermissionSwitches, Session } from './shared.ts'
import { openTurnAsks } from './turn-asks.ts'

type Verdict = PermissionVerdict | undefined | Promise<PermissionVerdict | undefined>

const policy = (name: string, onPermissionRequested: () => Verdict): Extension => ({
  id: name.toLowerCase(),
  name,
  description: '',
  enabledByDefault: true,
  onPermissionRequested,
})

// The asks with chats that are plain objects. Everything a reader could see happen goes into `happened`, in order: log
// entries, statuses, and what the engine's session is told.
function setup({ switches = {}, extensions = [], readOnly }: { switches?: PermissionSwitches; extensions?: Extension[]; readOnly?: { reason?: string } } = {}) {
  const happened: string[] = []
  const errors: string[] = []
  const asks = openTurnAsks({
    now: () => new Date(0),
    append: (chat, entry) => {
      chat.entries.push(entry)
      const allow = entry.type === 'permission.resolved' ? ` ${entry.allow}` : ''
      happened.push(`log ${entry.type}${allow}`)
    },
    setStatus: (chat, status) => {
      chat.status = status
      happened.push(`status ${status}`)
    },
    detailOf: (chat) => chat.info as never,
    contextOf: () => ({}) as ExtensionContext,
    watchersOf: (hook) => extensions.filter((extension) => extension[hook]),
    extensionError: (extension, error) => errors.push(`${extension.name}: ${(error as Error).message}`),
  })

  // A chat with a turn running, whose engine's events reach the asks as openTurns' sessionEvents hands them on.
  const running = (id: string) => {
    const session = {
      respond: (requestId: string, allow: boolean) => void happened.push(`engine told ${requestId} ${allow}`),
      answer: (requestId: string) => void happened.push(`engine answered ${requestId}`),
    } as unknown as Session
    const chat = { info: { id, name: id }, entries: [] as ChatEntry[], status: 'running', session, pendingRequests: new Map(), waits: new Map() } as unknown as Chat
    const emit = (event: EngineEvent) => {
      if (event.type === 'permission.requested') {
        requests.log(event, 'at')
        requests.decide(event)
      }
      if (event.type === 'question.asked') asks.questionAsked(chat, event.requestId)
    }
    const requests = asks.forSession(chat, {
      ref: { session },
      permissionsOf: () => ({ cwd: '/work', workDir: '/work', sandboxed: true, switches: [switches], home: '/home/u', garage: '/home/u/garage', ...(readOnly && { readOnly }) }),
      emit,
      guarded: (run) => run(),
    })
    return { chat, emit }
  }
  return { asks, happened, errors, running, ...running('Chat') }
}

const mcp = { name: 'mcp__github__create_issue', kind: 'mcp' as const, summary: 'create_issue', input: {} }
const fromEngine = (requestId: string): PermissionRequest & { type: 'permission.requested' } => ({ type: 'permission.requested', requestId, ...mcp })
const answersTo = (entries: ChatEntry[], requestId: string) =>
  entries.filter((e) => (e.type === 'permission.resolved' || e.type === 'question.resolved') && e.requestId === requestId)
// A tick: every promise already settled has run its handlers.
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

test("the user's answer is logged, then the chat runs, then the engine is told", () => {
  const { asks, chat, emit, happened } = setup()
  emit(fromEngine('r1'))
  expect(happened).toEqual(['log permission.requested', 'status waiting'])
  happened.length = 0
  asks.respond(chat, 'r1', true)
  expect(happened).toEqual(['log permission.resolved true', 'status running', 'engine told r1 true'])
})

test("a rule's answer is logged before the engine is told, and never waits on the user", () => {
  const { emit, happened } = setup({ switches: { autoMcp: true } })
  emit(fromEngine('r1'))
  expect(happened).toEqual(['log permission.requested', 'log permission.resolved true', 'engine told r1 true'])
})

test('a second answer to the same request is ignored: not logged, and the engine keeps the first', () => {
  const { asks, chat, emit, happened } = setup()
  emit(fromEngine('r1'))
  expect(asks.answeredAlready(chat, 'r1', 'permission')).toBe(false)
  asks.respond(chat, 'r1', false)
  expect(asks.answeredAlready(chat, 'r1', 'permission')).toBe(true)
  expect(() => asks.respond(chat, 'r1', true)).toThrow('No pending permission request')
  expect(answersTo(chat.entries, 'r1')).toMatchObject([{ allow: false }])
  expect(happened.filter((what) => what.startsWith('engine'))).toEqual(['engine told r1 false'])
})

test('a second answer to the same question is ignored', async () => {
  const { asks, chat } = setup()
  const answered = asks.askQuestions(chat, [])
  const requestId = [...chat.pendingRequests.keys()][0]!
  asks.answer(chat, requestId, { Go: ['Yes'] })
  expect(asks.answeredAlready(chat, requestId, 'question')).toBe(true)
  expect(() => asks.answer(chat, requestId, { Go: ['No'] })).toThrow('No pending question')
  expect(await answered).toEqual({ Go: ['Yes'] })
  expect(answersTo(chat.entries, requestId)).toMatchObject([{ answers: { Go: ['Yes'] } }])
})

test('an answer of the wrong shape is refused and the question stays open', () => {
  const { asks, chat, emit, happened } = setup()
  emit({ type: 'question.asked', requestId: 'q1', questions: [] })
  expect(() => asks.answer(chat, 'q1', { Go: 'Yes' })).toThrow('list of choices')
  expect(asks.answeredAlready(chat, 'q1', 'question')).toBe(false)
  asks.answer(chat, 'q1', undefined)
  expect(happened.at(-1)).toBe('engine answered q1')
})

test('the chat runs again only once nothing is pending', () => {
  const { asks, chat, emit } = setup()
  emit(fromEngine('r1'))
  emit(fromEngine('r2'))
  asks.respond(chat, 'r1', true)
  expect(chat.status).toBe('waiting')
  asks.respond(chat, 'r2', true)
  expect(chat.status).toBe('running')
})

test("a turn's end drops what it asked: later answers are refused, and another chat's asks stay", async () => {
  const { asks, chat, emit, happened, running } = setup()
  const other = running('Other')
  emit(fromEngine('r1'))
  const request = asks.requestPermission(chat, mcp, true, { requestId: 'x1' })
  const question = asks.askQuestions(chat, [])
  const kept = asks.requestPermission(other.chat, mcp, true, { requestId: 'x2' })
  asks.drop(chat, 'The turn ended')
  expect(await request).toEqual({ allow: false, message: 'The turn ended', rule: 'The turn ended' })
  expect(await question).toBeUndefined()
  expect(chat.pendingRequests.size).toBe(0)
  for (const id of ['r1', 'x1']) expect(() => asks.respond(chat, id, true)).toThrow('No pending permission request')
  expect(happened.some((what) => what.startsWith('engine'))).toBe(false)
  asks.respond(other.chat, 'x2', true)
  expect(await kept).toEqual({ allow: true, rule: 'You' })
})

test('forget is answered by the user alone: no rule or extension is asked', async () => {
  const always = vi.fn(() => ({ allow: true }))
  const { asks, chat, emit } = setup({ switches: { autoMcp: true }, extensions: [policy('Relay', always)] })
  const forget = asks.requestPermission(chat, mcp, true, { userOnly: true, requestId: 'f1' })
  await tick()
  expect(always).not.toHaveBeenCalled()
  expect(chat.pendingRequests.get('f1')).toBe('permission')
  expect(answersTo(chat.entries, 'f1')).toEqual([])
  asks.respond(chat, 'f1', true)
  expect(await forget).toEqual({ allow: true, rule: 'You' })
  // The same request, not the user's alone, is the extension's to answer.
  emit(fromEngine('r1'))
  expect(always).toHaveBeenCalledOnce()
})

test('Allow all answers forget, but not in a read-only turn, where the card still asks', async () => {
  const all = setup({ switches: { allowAll: true } })
  expect(await all.asks.requestPermission(all.chat, mcp, true, { userOnly: true })).toMatchObject({ allow: true, rule: expect.stringContaining('Allow all') })
  const reading = setup({ switches: { allowAll: true }, readOnly: {} })
  void reading.asks.requestPermission(reading.chat, mcp, true, { userOnly: true, requestId: 'f1' })
  expect(reading.chat.pendingRequests.get('f1')).toBe('permission')
})

test('a read-only turn refuses what may change something, with no card', async () => {
  const { asks, chat } = setup({ readOnly: {} })
  expect(await asks.requestPermission(chat, mcp, true)).toEqual({ allow: false, message: READ_ONLY_REASON, rule: 'Read-only turn' })
  expect(chat.entries).toEqual([])
})

test("the first extension with a verdict answers, before the core's own yes; one that fails is skipped", () => {
  const last = vi.fn(() => ({ allow: true }))
  const { chat, emit, errors } = setup({
    switches: { autoMcp: true },
    extensions: [
      policy('Broken', () => {
        throw new Error('boom')
      }),
      policy('Odd', () => ({ allow: 'yes' }) as never),
      policy('Silent', () => undefined),
      policy('Strict', () => ({ allow: false })),
      policy('Last', last),
    ],
  })
  emit(fromEngine('r1'))
  expect(answersTo(chat.entries, 'r1')).toMatchObject([{ allow: false, auto: true }])
  expect(last).not.toHaveBeenCalled()
  expect(errors).toEqual(['Broken: boom', 'Odd: A permission verdict needs allow: true or false'])
})

test("the core's own no stands: no extension is asked", () => {
  const always = vi.fn(() => ({ allow: true }))
  const { chat, emit } = setup({ extensions: [policy('Relay', always)] })
  emit({ ...fromEngine('r1'), name: 'Bash', kind: 'shell', summary: 'pkill node', command: 'pkill node' })
  expect(answersTo(chat.entries, 'r1')).toMatchObject([{ allow: false, auto: true }])
  expect(always).not.toHaveBeenCalled()
})

test.each([
  ['the user answered first', (asks: ReturnType<typeof openTurnAsks>, chat: Chat) => asks.respond(chat, 'r1', false), [{ allow: false }]],
  ['the turn ended', (asks: ReturnType<typeof openTurnAsks>, chat: Chat) => asks.drop(chat, 'The turn ended'), []],
])("an extension's late verdict does nothing once %s", async (_when, first, logged) => {
  const verdict = Promise.withResolvers<PermissionVerdict>()
  const { asks, chat, emit } = setup({ extensions: [policy('Slow', () => verdict.promise)] })
  emit(fromEngine('r1'))
  first(asks, chat)
  verdict.resolve({ allow: true })
  await tick()
  expect(answersTo(chat.entries, 'r1')).toMatchObject(logged)
})

test('a chat with no session, or a newer one than the asks know, has nothing to ask in', async () => {
  const { asks, chat } = setup()
  chat.session = {} as Session
  await expect(asks.requestPermission(chat, mcp, true)).rejects.toThrow('has no turn running')
  delete chat.session
  await expect(asks.askQuestions(chat, [])).rejects.toThrow('has no turn running')
})

test("a card's SSH server is there only while its request is pending", () => {
  const { asks, chat, emit } = setup({ switches: { autoRunCommands: true } })
  emit({ ...fromEngine('r1'), name: 'Bash', kind: 'shell', summary: 'ssh box ls', command: 'ssh box ls' })
  expect(asks.sshHostAsked(chat, 'r1')).toMatchObject({ host: 'box' })
  asks.respond(chat, 'r1', true)
  expect(asks.sshHostAsked(chat, 'r1')).toBeUndefined()
})

// Engines number their requests from the start in each session, so ids come back.
test("a request's SSH server is its own chat's and turn's, though another's has the same id", () => {
  const { asks, chat, emit, running } = setup({ switches: { autoRunCommands: true } })
  const other = running('Other')
  const ssh = (host: string) => ({ ...fromEngine('r1'), name: 'Bash', kind: 'shell' as const, summary: `ssh ${host} ls`, command: `ssh ${host} ls` })
  emit(ssh('box'))
  other.emit(ssh('elsewhere'))
  expect(asks.sshHostAsked(chat, 'r1')).toMatchObject({ host: 'box' })
  expect(asks.sshHostAsked(other.chat, 'r1')).toMatchObject({ host: 'elsewhere' })
  // Left unanswered as its turn ended: nothing of it is kept, and the other chat's stays.
  asks.drop(chat, 'The turn ended')
  emit(fromEngine('r1'))
  expect(chat.pendingRequests.get('r1')).toBe('permission')
  expect(asks.sshHostAsked(chat, 'r1')).toBeUndefined()
  expect(asks.sshHostAsked(other.chat, 'r1')).toMatchObject({ host: 'elsewhere' })
})
