// What a turn leaves behind in three cases easy to get wrong: an answer that lands while Kothar quits, a Stop on a
// subagent that never started, and an approval an extension takes its time over.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineEvent, Extension, ExtensionHost, PermissionVerdict } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import type { Adapter } from './shared.ts'
import { until } from './test-wait.ts'

const dirs: string[] = []
const cores: Core[] = []
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close(true)))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

// An engine whose turns end only when the test says so, even once asked to stop.
async function start({ garage, extensions = [] }: { garage?: string; extensions?: Extension[] } = {}) {
  const dir = garage ?? realpathSync(mkdtempSync(join(tmpdir(), 'kothar-turn-endings-')))
  if (!garage) dirs.push(dir)
  const live: { prompt: string; emit: (event: EngineEvent) => void }[] = []
  const adapter: Adapter = {
    id: 'fake',
    name: 'Fake',
    detect: async () => ({ installed: true, signedIn: true }),
    start: (_machine, _options, emit) => ({
      prompt(prompt) {
        live.push({ prompt, emit })
        emit({ type: 'turn.started' })
      },
      interrupt() {},
      respond() {},
      close() {},
    }),
  }
  let host!: ExtensionHost
  const helper: Extension = { id: 'helper', name: 'Helper', description: '', enabledByDefault: true, onStart: (context) => void (host = context.host) }
  const all = [helper, ...extensions]
  const core = openCore({ garage: dir, adapters: [adapter], defaultEngine: 'fake', machine: sandboxingMachine, extensions: all })
  cores.push(core)
  const handle = (m: Parameters<Core['handle']>[0]) => core.handle(m, () => {})
  handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  handle({ type: 'workFolder.set', path: join(dir, 'work') })
  for (const { id } of all) handle({ type: 'extension.setEnabled', extensionId: id, enabled: true })
  // Extensions start once the engines have answered.
  await core.refreshEngines()
  await until(() => !!host)
  const chat = (id: string) => core.chats().find((c) => c.id === id)
  const space = () => {
    handle({ type: 'chat.create', name: 'Space' })
    return core.chats().find((c) => c.name === 'Space')!.id
  }
  return { garage: dir, live, core, handle, chat, space, host }
}

describe('a turn that ends while Kothar quits', () => {
  const quitWith = async (...last: EngineEvent[]) => {
    const t = await start()
    const id = t.space()
    t.handle({ type: 'chat.send', chatId: id, text: 'Go' })
    const closing = t.core.close()
    for (const event of last) t.live[0]!.emit(event)
    await closing
    cores.splice(cores.indexOf(t.core), 1)
    return (await start({ garage: t.garage })).chat(id)!
  }

  it('with its answer is unread after the restart', async () => {
    expect(await quitWith({ type: 'text.completed', text: 'All done' }, { type: 'turn.completed' })).toMatchObject({ doneAt: expect.any(String) })
  })

  it('cut off isn’t', async () => {
    expect((await quitWith({ type: 'turn.completed', error: 'Interrupted', errorKind: 'interrupted' })).doneAt).toBeUndefined()
  })

  it('nor is one whose engine just exits, even cleanly', async () => {
    expect((await quitWith({ type: 'session.ended' })).doneAt).toBeUndefined()
  })
})

describe('Stop on a subagent waiting for a slot', () => {
  const twoSubagents = async (quiet: boolean) => {
    const t = await start()
    t.handle({ type: 'workers.set', limit: 1 })
    const lead = t.space()
    const child = (name: string) => t.host.createChat({ name, parentId: lead, task: `Task ${name}`, ...(quiet && { quiet }) }).id
    const one = child('one')
    const two = child('two')
    await until(() => t.live.length === 1)
    expect(t.chat(two)).toMatchObject({ status: 'idle', queue: [{ text: 'Task two' }] })
    return { ...t, lead, one, two }
  }

  it('ends it, so it never runs, and its lead hears it never started', async () => {
    const t = await twoSubagents(false)
    t.handle({ type: 'chat.interrupt', chatId: t.two })
    expect(t.chat(t.two)).toBeUndefined()
    expect(t.live[1]?.prompt).toContain('stopped before it started')

    // The lead's turn, then the first subagent's report: nothing ever runs the second's task.
    t.live[1]!.emit({ type: 'turn.completed' })
    t.live[0]!.emit({ type: 'turn.completed' })
    expect(t.live).toHaveLength(3)
    expect(t.live.some((session) => session.prompt.includes('Task two'))).toBe(false)
  })

  it('from an extension too, waking nobody when it’s quiet', async () => {
    const t = await twoSubagents(true)
    t.host.interrupt(t.two)
    expect(t.chat(t.two)).toBeUndefined()
    t.live[0]!.emit({ type: 'turn.completed' })
    expect(t.live).toHaveLength(1)
  })
})

describe('an approval an extension takes its time over', () => {
  const asking = async (verdict: PermissionVerdict | undefined) => {
    let rule!: (verdict: PermissionVerdict | undefined) => void
    const slow: Extension = {
      id: 'slow',
      name: 'Slow',
      description: '',
      enabledByDefault: true,
      onPermissionRequested: (request) => (request.summary === 'slow' ? new Promise((resolve) => (rule = resolve)) : undefined),
    }
    const t = await start({ extensions: [slow] })
    const id = t.space()
    t.handle({ type: 'chat.send', chatId: id, text: 'Go' })
    const ask = (requestId: string) => t.live[0]!.emit({ type: 'permission.requested', requestId, name: 'send', kind: 'mcp', summary: requestId, input: {} })
    ask('slow')
    ask('user')
    expect(t.chat(id)!.status).toBe('waiting')
    t.handle({ type: 'permission.respond', chatId: id, requestId: 'user', allow: true })
    const decide = async () => {
      rule(verdict)
      if (verdict) await until(() => t.chat(id)!.entries.some((e) => e.type === 'permission.resolved' && e.requestId === 'slow'))
    }
    return { ...t, id, decide }
  }

  it('leaves the chat working once it’s settled, not waiting', async () => {
    const t = await asking({ allow: true })
    await t.decide()
    expect(t.chat(t.id)!.status).toBe('running')
  })

  it('leaves it waiting while an extension’s wait still holds it', async () => {
    const t = await asking({ allow: true })
    t.host.wait(t.id, { text: 'Log in', buttons: [] })
    await t.decide()
    expect(t.chat(t.id)!.status).toBe('waiting')
  })
})
