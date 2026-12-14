import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineEvent, Extension, ExtensionHost } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import { messagesOf } from './memory.ts'
import type { Adapter, ChatEntry } from './shared.ts'
import { until } from './test-wait.ts'

const dirs: string[] = []
const cores: Core[] = []
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close(true)))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

// An engine whose turns run until the test ends them.
function testEngine() {
  const turns: ((event: EngineEvent) => void)[] = []
  const prompts: string[] = []
  const adapter: Adapter = {
    id: 'test',
    detect: async () => ({ installed: true, signedIn: true }),
    start(_machine, _options, emit) {
      return {
        prompt(text) {
          prompts.push(text)
          turns.push(emit)
          emit({ type: 'turn.started' })
        },
        interrupt: () => emit({ type: 'turn.completed', error: 'Interrupted', errorKind: 'interrupted' }),
        respond() {},
        close() {},
      }
    },
  }
  return { adapter, prompts, emit: (event: EngineEvent) => turns.at(-1)!(event) }
}

// An extension that keeps its host, so a test can report changes the way a tool would.
function reporter(onTurnCompleted?: Extension['onTurnCompleted']) {
  const box: { host?: ExtensionHost } = {}
  const extension: Extension = {
    id: 'jotter',
    name: 'Jotter',
    description: 'Reports changes',
    enabledByDefault: true,
    panels: [{ id: 'jots', icon: 'note', render: () => ({ type: 'text', text: '' }) }],
    noteViews: [{ id: 'jot', render: () => ({ type: 'text', text: 'live' }) }],
    onStart: (context) => void (box.host = context.host),
    ...(onTurnCompleted && { onTurnCompleted }),
  }
  return { extension, host: () => box.host! }
}

function start(extensions: Extension[], garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-changes-')))) {
  if (!dirs.includes(garage)) dirs.push(garage)
  const engine = testEngine()
  const core = openCore({ garage, adapters: [engine.adapter], defaultEngine: 'test', machine: sandboxingMachine, extensions })
  cores.push(core)
  const handle = (m: Parameters<Core['handle']>[0]) => core.handle(m, () => {})
  handle({ type: 'engine.setEnabled', engine: 'test', enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  for (const extension of extensions) handle({ type: 'extension.setEnabled', extensionId: extension.id, enabled: true })
  return { core, engine, handle, garage }
}

const changesOf = (entries: ChatEntry[]) => entries.filter((e) => e.type === 'turn.changes')

describe('turn.changes', () => {
  it('logs what extensions reported during a turn and in onTurnCompleted as one entry, after the reply', async () => {
    const { extension, host } = reporter((summary, context) =>
      context.host.changed?.(summary.chat.id, { kind: 'rule', label: 'Remembered: tabs, not spaces', view: { id: 'jot', key: 'k1' } }),
    )
    const t = start([extension])
    await t.core.refreshEngines()
    t.handle({ type: 'chat.create', name: 'Space' })
    const chatId = t.core.chats().at(-1)!.id
    const chat = () => t.core.chats().find((c) => c.id === chatId)!
    t.handle({ type: 'chat.send', chatId, text: 'Write it down' })
    await until(() => chat().status === 'running')
    host().changed!(chatId, { kind: 'note', label: 'Trip ideas', detail: 'new', panel: 'jots', action: { name: 'open', value: 'trip' } })
    t.engine.emit({ type: 'text.completed', text: 'Done.' })
    t.engine.emit({ type: 'turn.completed' })
    await until(() => chat().status === 'idle')

    const entries = chat().entries
    const changes = changesOf(entries)
    expect(changes).toHaveLength(1)
    expect(entries.findIndex((e) => e.type === 'turn.changes')).toBeGreaterThan(entries.findIndex((e) => e.type === 'turn.completed'))
    expect(changes[0]).toMatchObject({
      items: [
        { kind: 'note', label: 'Trip ideas', detail: 'new', extension: 'jotter', panel: 'jots', action: { name: 'open', value: 'trip' } },
        { kind: 'rule', label: 'Remembered: tabs, not spaces', extension: 'jotter', view: { id: 'jot', key: 'k1' } },
      ],
    })
  })

  it('logs nothing for a turn that changed nothing', async () => {
    const { extension } = reporter()
    const t = start([extension])
    await t.core.refreshEngines()
    t.handle({ type: 'chat.create', name: 'Space' })
    const chatId = t.core.chats().at(-1)!.id
    const chat = () => t.core.chats().find((c) => c.id === chatId)!
    t.handle({ type: 'chat.send', chatId, text: 'Hi' })
    await until(() => chat().status === 'running')
    t.engine.emit({ type: 'text.completed', text: 'Hello.' })
    t.engine.emit({ type: 'turn.completed' })
    await until(() => chat().status === 'idle')
    expect(changesOf(chat().entries)).toEqual([])
  })

  it('gives a report while the chat is idle a line of its own', async () => {
    const { extension, host } = reporter()
    const t = start([extension])
    await t.core.refreshEngines()
    t.handle({ type: 'chat.create', name: 'Space' })
    const chatId = t.core.chats().at(-1)!.id
    await until(() => host() !== undefined)
    host().changed!(chatId, { kind: 'note', label: 'Groceries' })
    expect(changesOf(t.core.chats().find((c) => c.id === chatId)!.entries)).toMatchObject([{ items: [{ label: 'Groceries' }] }])
  })

  it('stays after a restart, and memory never sees it, so agents get the same context', async () => {
    const { extension } = reporter((summary, context) => context.host.changed?.(summary.chat.id, { kind: 'note', label: 'Trip ideas' }))
    const t = start([extension])
    await t.core.refreshEngines()
    t.handle({ type: 'chat.create', name: 'Space' })
    const chatId = t.core.chats().at(-1)!.id
    const chat = () => t.core.chats().find((c) => c.id === chatId)!
    t.handle({ type: 'chat.send', chatId, text: 'Plan a trip' })
    await until(() => chat().status === 'running')
    t.engine.emit({ type: 'text.completed', text: 'Planned.' })
    t.engine.emit({ type: 'turn.completed' })
    await until(() => chat().status === 'idle')
    const withChanges = chat().entries
    const without = withChanges.filter((e) => e.type !== 'turn.changes')
    expect(withChanges.length).toBe(without.length + 1)
    expect(messagesOf(withChanges)).toEqual(messagesOf(without))

    await t.core.close(true)
    const again = start([reporter().extension], t.garage)
    expect(changesOf(again.core.chats().find((c) => c.id === chatId)!.entries)).toMatchObject([{ items: [{ label: 'Trip ideas' }] }])
  })

  it('refuses a change with no label, a file, or a panel the extension lacks', async () => {
    const { extension, host } = reporter()
    const t = start([extension])
    await t.core.refreshEngines()
    t.handle({ type: 'chat.create', name: 'Space' })
    const chatId = t.core.chats().at(-1)!.id
    await until(() => host() !== undefined)
    expect(() => host().changed!(chatId, { kind: 'note', label: ' ' })).toThrow(/label/)
    expect(() => host().changed!(chatId, { kind: 'file', label: 'a.ts' })).toThrow(/Kothar’s own/)
    expect(() => host().changed!(chatId, { kind: 'note', label: 'x', panel: 'nope' })).toThrow(/no panel/)
  })
})
