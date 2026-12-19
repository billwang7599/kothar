// A main folder Kothar can't write to (a full disk, a permission taken away, a drive gone read-only) never leaves a
// chat stuck running or loses what it said: the turn still ends, the user is told in plain words, and what couldn't be
// saved is kept in memory and written the next time the log can be.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter, type FakeStep } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import type { ChatEntry, CoreMessage } from './shared.ts'
import { until } from './test-wait.ts'

const at = '2026-01-01T00:00:00.000Z'
const dirs: string[] = []
const cores: Core[] = []
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close(true)))
  for (const dir of dirs.splice(0)) {
    writableAgain(dir)
    rmSync(dir, { recursive: true, force: true })
  }
})
// Gives back write permission to everything a test took it from, so the temp folder can be removed.
const writableAgain = (path: string) => {
  if (!existsSync(path)) return
  const folder = statSync(path).isDirectory()
  chmodSync(path, folder ? 0o755 : 0o644)
  if (folder) for (const name of readdirSync(path)) writableAgain(join(path, name))
}
const waitScript: FakeStep[] = [
  { type: 'tool.started', toolId: 't1', name: 'Bash', kind: 'shell', summary: 'touch x', input: { command: 'touch x' } },
  { type: 'permission', toolId: 't1', name: 'Bash', kind: 'shell', summary: 'touch x', input: { command: 'touch x' }, output: 'created' },
  { type: 'text.completed', text: 'Done' },
]

const start = (garage: string, script: FakeStep[]) => {
  const core = openCore({ garage, adapters: [createFakeAdapter(script, 0)], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [] })
  cores.push(core)
  core.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true }, () => {})
  core.handle({ type: 'workFolder.set', path: join(garage, 'work') }, () => {})
  const messages: CoreMessage[] = []
  core.onMessage((message) => messages.push(message))
  return { core, messages }
}

const saveChat = (garage: string, id: string) => {
  const dir = join(garage, 'chats', id)
  mkdirSync(dir, { recursive: true })
  const info = { id, name: `Chat ${id}`, folders: [], files: [], engine: 'fake', archived: false, createdAt: at }
  writeFileSync(join(dir, 'chat.json'), JSON.stringify(info, null, 2) + '\n')
  writeFileSync(join(dir, 'log.jsonl'), '')
  return join(dir, 'log.jsonl')
}
const chatOf = (core: Core, id: string) => core.chats().find((c) => c.id === id)
const logTypes = (log: string) =>
  readFileSync(log, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => (JSON.parse(line) as ChatEntry).type)

describe('a log that stops being writable mid-turn', () => {
  it('still ends the turn, says why in plain words once, and writes what it missed when it can again', async () => {
    const garage = tempDir()
    const log = saveChat(garage, 'aaaa0001')
    const { core, messages } = start(garage, waitScript)
    core.handle({ type: 'chat.send', chatId: 'aaaa0001', text: 'go' }, () => {})
    await until(() => chatOf(core, 'aaaa0001')?.status === 'waiting')
    const request = chatOf(core, 'aaaa0001')!.entries.find((e) => e.type === 'permission.requested')
    if (request?.type !== 'permission.requested') throw new Error('no request')

    chmodSync(log, 0o444)
    core.handle({ type: 'permission.respond', chatId: 'aaaa0001', requestId: request.requestId, allow: true }, () => {})
    await until(() => chatOf(core, 'aaaa0001')?.status === 'idle')

    // The reply is in the chat, though not on disk yet.
    const types = chatOf(core, 'aaaa0001')!.entries.map((e) => e.type)
    expect(types.slice(-2)).toEqual(['text.completed', 'turn.completed'])
    expect(logTypes(log)).not.toContain('text.completed')
    // Told once, in plain words, not Node's "EACCES: permission denied, open …".
    const errors = errorsOf(messages)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain("Kothar doesn't have permission to use")
    expect(errors[0]).not.toContain('EACCES')

    // Writable again: the next entry brings the missed ones with it, in order.
    chmodSync(log, 0o644)
    core.handle({ type: 'chat.send', chatId: 'aaaa0001', text: 'again' }, () => {})
    await until(() => logTypes(log).filter((t) => t === 'user.message').length === 2)
    const written = logTypes(log)
    expect(written.indexOf('text.completed')).toBeGreaterThan(-1)
    expect(written.indexOf('text.completed')).toBeLessThan(written.lastIndexOf('user.message'))
  })
})

const errorsOf = (messages: CoreMessage[]) => messages.flatMap((m) => (m.type === 'error' ? [m.message] : []))
const answer = (core: Core, chatId: string) => {
  const request = chatOf(core, chatId)!.entries.findLast((e) => e.type === 'permission.requested')
  if (request?.type !== 'permission.requested') throw new Error('no request')
  core.handle({ type: 'permission.respond', chatId, requestId: request.requestId, allow: true }, () => {})
}

describe("quitting while a chat can't be saved", () => {
  it('never hangs on a turn stopped while its log is read-only', async () => {
    const garage = tempDir()
    const log = saveChat(garage, 'aaaa0001')
    const { core } = start(garage, waitScript)
    core.handle({ type: 'chat.send', chatId: 'aaaa0001', text: 'go' }, () => {})
    await until(() => chatOf(core, 'aaaa0001')?.status === 'waiting')

    chmodSync(log, 0o444)
    cores.splice(cores.indexOf(core), 1)
    await core.close()
    expect(chatOf(core, 'aaaa0001')?.status).toBe('idle')
  })

  it('writes what it held back once more as it quits', async () => {
    const garage = tempDir()
    const log = saveChat(garage, 'aaaa0001')
    const { core } = start(garage, waitScript)
    core.handle({ type: 'chat.send', chatId: 'aaaa0001', text: 'go' }, () => {})
    await until(() => chatOf(core, 'aaaa0001')?.status === 'waiting')
    chmodSync(log, 0o444)
    answer(core, 'aaaa0001')
    await until(() => chatOf(core, 'aaaa0001')?.status === 'idle')
    expect(logTypes(log)).not.toContain('turn.completed')

    chmodSync(log, 0o644)
    cores.splice(cores.indexOf(core), 1)
    await core.close()
    expect(logTypes(log).slice(-2)).toEqual(['text.completed', 'turn.completed'])
  })
})
