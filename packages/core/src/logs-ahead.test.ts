// Reading the chats' logs before the core opens (logs-ahead.ts): the same entries as readLog, or none, never others.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { logFileOf, readLog } from './chat-store.ts'
import { holdAndReadLogs, openCore } from './core.ts'
import { ALREADY_RUNNING, lockGarage } from './garage-lock.ts'
import { readLogsAhead } from './logs-ahead.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** A main folder with a chat for each log given, by the chat's id. */
function garageWith(logs: Record<string, string>) {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-logs-ahead-')))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  for (const [id, log] of Object.entries(logs)) {
    const dir = join(garage, 'chats', id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'chat.json'), JSON.stringify({ id, name: id, folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T00:00:00.000Z' }))
    writeFileSync(logFileOf(dir), log)
  }
  return garage
}

const said = (text: string) => ({ at: '2026-01-01T00:00:00.000Z', type: 'text.completed', text })
const lines = (...entries: object[]) => entries.map((entry) => JSON.stringify(entry) + '\n').join('')

it('reads what readLog reads: lines longer than a piece, letters cut by one, old names, blank lines', async () => {
  const command = 'echo long enough to be shared between a step and its permission request, once each'
  const log =
    lines(
      ...Array.from({ length: 40 }, (_, i) => said(`${i} ${'é🙂'.repeat(9000 + i)}`)),
      said('x'.repeat(1_300_000)),
      { at: 'x', type: 'mod.note', mod: 'git', text: 'hi' },
    ) +
    '\n' +
    lines(
      { at: 'x', type: 'tool.started', toolId: 't', name: 'Bash', kind: 'shell', summary: command, input: { command } },
      { at: 'x', type: 'permission.requested', requestId: 'r', toolId: 't', name: 'Bash', summary: command, input: { command } },
    )
  const garage = garageWith({ long: log, empty: '' })
  const ahead = await readLogsAhead(join(garage, 'chats'))
  const dir = join(garage, 'chats', 'long')
  expect(ahead.take(dir)).toEqual(readLog(logFileOf(dir)))
  expect(ahead.take(join(garage, 'chats', 'empty'))).toEqual([])
  // Handed over once, so a chat's entries aren't held here for good.
  expect(ahead.take(dir)).toBeUndefined()
})

it.each([
  ['a last line cut off', lines(said('one')) + '{"at":"x","ty'],
  ['a last line without its newline', lines(said('one')) + JSON.stringify(said('two'))],
  ['a damaged line', lines(said('one')) + 'not json\n' + lines(said('two'))],
])('leaves a log with %s to readLog, and the file as it is', async (_what, log) => {
  const garage = garageWith({ chat: log })
  const dir = join(garage, 'chats', 'chat')
  expect((await readLogsAhead(join(garage, 'chats'))).take(dir)).toBeUndefined()
  expect(readFileSync(logFileOf(dir), 'utf8')).toBe(log)
})

it('gives openCore its chats, and holds the main folder from the first read until the core closes', async () => {
  const garage = garageWith({ whole: lines(said('hello')), torn: lines(said('kept')) + '{"at":"x","ty' })
  const { logs, release } = await holdAndReadLogs(garage)
  const core = openCore({ garage, logs, adapters: [createFakeAdapter()], defaultEngine: 'fake', machine: sandboxingMachine })
  release()
  const locked = () => JSON.parse(readFileSync(join(garage, 'kothar.lock'), 'utf8')).pid
  expect(locked()).toBe(process.pid)
  const texts = Object.fromEntries(core.chats().map((chat) => [chat.id, JSON.stringify(chat)]))
  expect(texts.whole).toContain('hello')
  expect(texts.torn).toContain('kept')
  await core.close(true)
  expect(locked).toThrow()
})

it('lets the main folder go when a quit stops the reading', async () => {
  const garage = garageWith({ chat: lines(said('hello')) })
  const quit = new AbortController()
  const reading = holdAndReadLogs(garage, quit.signal)
  quit.abort()
  await expect(reading).rejects.toMatchObject({ name: 'AbortError' })
  lockGarage(garage)()
})

it('says another Kothar holds the main folder before reading anything', async () => {
  const garage = garageWith({ chat: lines(said('hello')) })
  // Another process that is certainly alive: this one's parent.
  writeFileSync(join(garage, 'kothar.lock'), JSON.stringify({ pid: process.ppid, token: 'other' }))
  await expect(holdAndReadLogs(garage)).rejects.toMatchObject({ code: ALREADY_RUNNING })
})
