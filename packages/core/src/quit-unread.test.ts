import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter, type FakeStep } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import { isUnread, type CoreMessage } from './shared.ts'
import { until as waitUntil } from './test-wait.ts'

const dirs: string[] = []
const cores: Core[] = []
afterEach(async () => {
  for (const core of cores.splice(0)) await core.close(true)
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const slowScript: FakeStep[] = [
  { type: 'text.delta', text: 'Working' },
  { type: 'text.completed', text: 'Working on it' },
]

function open(garage: string, delayMs: number) {
  const adapter = createFakeAdapter(slowScript, delayMs)
  const core = openCore({ garage, adapters: [adapter], defaultEngine: adapter.id, machine: sandboxingMachine, stopGraceMs: 30, extensions: [] })
  cores.push(core)
  core.handle({ type: 'engine.setEnabled', engine: adapter.id, enabled: true }, () => {})
  core.handle({ type: 'workFolder.set', path: join(garage, 'work') }, () => {})
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  return { core, messages }
}

describe('quitting mid-turn', () => {
  it("doesn't mark the chat unread, so it isn't unread after the restart", async () => {
    const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-quit-unread-')))
    dirs.push(garage)
    const project = join(garage, 'project')
    mkdirSync(project)
    const first = open(garage, 60_000)
    first.core.handle({ type: 'chat.create', name: 'Web', folders: [project] }, () => {})
    const added = first.messages.findLast((m) => m.type === 'chat.added')
    if (added?.type !== 'chat.added') throw new Error('no chat.added')
    const id = added.chat.id
    first.core.handle({ type: 'chat.send', chatId: id, text: 'hi' }, () => {})
    await waitUntil(() => first.core.chats().find((c) => c.id === id)?.status === 'running', { tries: 200 })
    await first.core.close(true)
    cores.splice(cores.indexOf(first.core), 1)

    const file = JSON.parse(readFileSync(join(garage, 'chats', id, 'chat.json'), 'utf8'))
    expect(file.doneAt).toBeUndefined()
    const reopened = open(garage, 0)
    expect(isUnread(reopened.core.chats().find((c) => c.id === id)!)).toBe(false)
  })
})
