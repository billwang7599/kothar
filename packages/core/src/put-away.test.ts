// Messages left waiting in a space Kothar 0.6.3 or before archived (put-away.ts): they stay until the user writes there,
// whatever else is done with the space, and 0.6.3 finds them as it left them. The data here is written as 0.6.3 writes it.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import type { ChatInfo, ClientMessage, QueuedMessage } from './shared.ts'
import { until } from './test-wait.ts'

const DAY = '2026-11-02T09:00:00.000Z'
const LATER = '2026-11-03T09:00:00.000Z'
const cores: Core[] = []
const roots: string[] = []
afterEach(async () => {
  for (const core of cores.splice(0)) await core.close(true)
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const put = (garage: string, path: string, content: string | object) => {
  mkdirSync(dirname(join(garage, path)), { recursive: true })
  writeFileSync(join(garage, path), typeof content === 'string' ? content : JSON.stringify(content))
}
const read = <T>(garage: string, path: string) => JSON.parse(readFileSync(join(garage, path), 'utf8')) as T
const chatFile = (garage: string, id: string) => read<Record<string, unknown>>(garage, `chats/${id}/chat.json`)
const queueFile = (garage: string, id: string) => read<QueuedMessage[]>(garage, `chats/${id}/queue.json`)

const WAITED: QueuedMessage = { id: 'q1', text: 'since November', byUser: true, typedAt: LATER }
function garageOf(...spaces: (Partial<ChatInfo> & { id: string; queue?: QueuedMessage[] })[]) {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-put-away-')))
  roots.push(garage)
  put(garage, 'settings.json', { engines: { fake: { enabled: true } }, workFolder: join(garage, 'work') })
  for (const { queue, ...info } of spaces) {
    put(garage, `chats/${info.id}/chat.json`, { name: info.id, folders: [], files: [], engine: 'fake', archived: false, createdAt: DAY, ...info })
    const log = [{ at: DAY, type: 'user.message', text: 'hi' }, { at: DAY, type: 'turn.completed' }]
    put(garage, `chats/${info.id}/log.jsonl`, log.map((e) => JSON.stringify(e) + '\n').join(''))
    if (queue) put(garage, `chats/${info.id}/queue.json`, queue)
  }
  return garage
}
const away = (more: Partial<ChatInfo> = {}) => garageOf({ id: 'a', order: 0 }, { id: 'away', archived: true, order: 1, queue: [WAITED], ...more })

/** Kothar as it starts: every chat loaded, then what was queued let go (main.ts startCore). */
function start(garage: string) {
  const core = openCore({ garage, adapters: [createFakeAdapter([{ type: 'text.completed', text: 'Done' }], 0)], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [] })
  cores.push(core)
  const handle = (m: ClientMessage) => core.handle(m, () => {})
  const chat = (id: string) => core.chats().find((c) => c.id === id)!
  const said = (id: string) => chat(id).entries.flatMap((e) => (e.type === 'user.message' && e.text !== 'hi' ? [e.text] : e.type === 'worker.report' ? [`report: ${e.text}`] : []))
  const waiting = (id: string) => chat(id).queue.map((q) => q.text)
  handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  core.resume()
  return { core, handle, chat, said, waiting }
}
async function restart(garage: string) {
  for (const core of cores.splice(0)) await core.close(true)
  return start(garage)
}
/** A turn in another space ends after any this start began: nothing more was going to run. */
async function settled(t: ReturnType<typeof start>) {
  t.handle({ type: 'chat.send', chatId: 'a', text: 'ping' })
  await until(() => t.said('a').includes('ping') && t.chat('a').status === 'idle')
}

describe('what waited in a space 0.6.3 archived', () => {
  it('stays through pinning, moving, renaming, unpinning and a restart after each, and goes once the user writes', async () => {
    const garage = away()
    let t = start(garage)
    const still = async (pinned: boolean) => {
      for (const again of [false, true]) {
        if (again) t = await restart(garage)
        await settled(t)
        expect(t.said('away')).toEqual([])
        expect(t.chat('away')).toMatchObject({ status: 'idle', queue: [{ text: 'since November' }] })
        expect(!!t.chat('away').pinned).toBe(pinned)
      }
    }
    await still(false)
    t.handle({ type: 'chat.move', chatId: 'away', pinned: true, index: 0 })
    await still(true)
    t.handle({ type: 'chat.move', chatId: 'a', pinned: true, index: 0 })
    t.handle({ type: 'chat.move', chatId: 'away', pinned: true, index: 0 })
    await still(true)
    expect(t.chat('away').order).toBeLessThan(t.chat('a').order!)
    t.handle({ type: 'chat.rename', chatId: 'away', name: 'Taxes' })
    await still(true)
    t.handle({ type: 'chat.move', chatId: 'away', pinned: false })
    await still(false)
    // Which the line above it says (queued-messages.tsx).
    expect(t.chat('away').queue[0]!.untilWritten).toBe(true)
    t.handle({ type: 'chat.send', chatId: 'away', text: 'Go on' })
    await until(() => t.said('away').length === 2 && t.chat('away').status === 'idle')
    expect(t.said('away')).toEqual(['since November', 'Go on'])
    expect(chatFile(garage, 'away')).toMatchObject({ archived: false })
    expect(chatFile(garage, 'away')).not.toHaveProperty('herePinned')
    t = await restart(garage)
    await settled(t)
    expect(t.said('away')).toEqual(['since November', 'Go on'])
  })

  it('stays archived for 0.6.3 while it waits, though pinned here; back here the pin is there again', async () => {
    const garage = away({ pinned: true })
    let t = start(garage)
    t.handle({ type: 'chat.move', chatId: 'away', pinned: true, index: 0 })
    t.handle({ type: 'chat.move', chatId: 'away', pinned: false })
    expect(chatFile(garage, 'away')).toMatchObject({ archived: true, pinned: true, herePinned: false })
    t.handle({ type: 'chat.move', chatId: 'away', pinned: true, index: 0 })
    expect(chatFile(garage, 'away')).toMatchObject({ archived: true, pinned: true, herePinned: true })
    t = await restart(garage)
    expect(t.chat('away')).toMatchObject({ pinned: true, archived: false })
    expect(t.waiting('away')).toEqual(['since November'])
  })

  it('is an ordinary queue once 0.6.3 has unarchived the space', async () => {
    const garage = away()
    start(garage).handle({ type: 'chat.move', chatId: 'away', pinned: true, index: 0 })
    for (const core of cores.splice(0)) await core.close(true)
    // 0.6.3 keeps the fields it doesn't know. Offline, say, it hadn't sent it yet.
    put(garage, 'chats/away/chat.json', { ...chatFile(garage, 'away'), archived: false })
    const t = start(garage)
    await until(() => t.said('away').length === 1 && t.chat('away').status === 'idle')
    expect(t.said('away')).toEqual(['since November'])
    expect(t.waiting('away')).toEqual([])
  })

  it('leaves no pin behind when 0.6.3 sent it and archived the space again', async () => {
    const garage = away()
    start(garage).handle({ type: 'chat.move', chatId: 'away', pinned: true, index: 0 })
    for (const core of cores.splice(0)) await core.close(true)
    rmSync(join(garage, 'chats/away/queue.json'))
    const t = start(garage)
    expect(t.chat('away').pinned).toBeUndefined()
    t.handle({ type: 'chat.rename', chatId: 'away', name: 'Taxes' })
    expect(chatFile(garage, 'away')).toMatchObject({ archived: true })
    expect(chatFile(garage, 'away')).not.toHaveProperty('herePinned')
  })

  it('taken back, leaves an ordinary pinned space', async () => {
    const garage = away()
    const t = start(garage)
    t.handle({ type: 'chat.move', chatId: 'away', pinned: true, index: 0 })
    t.handle({ type: 'chat.unqueue', chatId: 'away', id: 'q1' })
    expect(t.waiting('away')).toEqual([])
    expect(chatFile(garage, 'away')).toMatchObject({ archived: false, pinned: true })
    expect(chatFile(garage, 'away')).not.toHaveProperty('herePinned')
    expect(t.said('away')).toEqual([])
  })

  it('isn’t sent by editing it, saved or cancelled', async () => {
    const garage = away()
    const t = start(garage)
    t.handle({ type: 'chat.editQueued', chatId: 'away', id: 'q1', hold: true })
    t.handle({ type: 'chat.editQueued', chatId: 'away', id: 'q1' })
    t.handle({ type: 'chat.editQueued', chatId: 'away', id: 'q1', hold: true })
    t.handle({ type: 'chat.editQueued', chatId: 'away', id: 'q1', text: 'since October' })
    await settled(t)
    expect(t.said('away')).toEqual([])
    expect(t.waiting('away')).toEqual(['since October'])
  })

  it('stays when the user’s message couldn’t be sent, also once the AI is back', async () => {
    const garage = away()
    const t = start(garage)
    t.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: false })
    expect(() => t.handle({ type: 'chat.send', chatId: 'away', text: 'Go on' })).toThrow('off')
    expect(t.said('away')).toEqual([])
    t.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
    await settled(t)
    expect(t.said('away')).toEqual([])
    expect(t.waiting('away')).toEqual(['since November'])
    expect(chatFile(garage, 'away')).toMatchObject({ archived: true })
  })

  it('stays while what came since runs, as in any space', async () => {
    const garage = away()
    start(garage).handle({ type: 'chat.move', chatId: 'away', pinned: true, index: 0 })
    for (const core of cores.splice(0)) await core.close(true)
    put(garage, 'chats/away/queue.json', [...queueFile(garage, 'away'), { id: 'q2', text: 'Port?', report: { chatId: 'a', name: 'a' } }])
    const t = start(garage)
    await until(() => t.said('away').length === 1 && t.chat('away').status === 'idle')
    expect(t.said('away')).toEqual(['report: Port?'])
    expect(t.waiting('away')).toEqual(['since November'])
  })

  it('stays in a subagent too, until the user writes in its space', async () => {
    const garage = garageOf({ id: 'a' }, { id: 'away', archived: true }, { id: 'sub', archived: true, parentId: 'away', worker: true })
    put(garage, 'chats/sub/log.jsonl', '')
    put(garage, 'chats/sub/queue.json', [{ id: 'q1', text: 'Look into it' }])
    let t = start(garage)
    t.handle({ type: 'chat.move', chatId: 'away', pinned: true, index: 0 })
    t = await restart(garage)
    await settled(t)
    expect(t.said('sub')).toEqual([])
    expect(t.waiting('sub')).toEqual(['Look into it'])
    t.handle({ type: 'chat.send', chatId: 'away', text: 'Go on' })
    expect(t.chat('sub').queue[0]).not.toHaveProperty('untilWritten')
  })
})

it('an ordinary queue goes by itself as Kothar starts, once, pinned or not', async () => {
  const garage = garageOf({ id: 'a' }, { id: 'pinned', pinned: true, order: 0, queue: [WAITED] }, { id: 'plain', queue: [WAITED] })
  let t = start(garage)
  for (const again of [false, true]) {
    if (again) t = await restart(garage)
    for (const id of ['pinned', 'plain']) {
      await until(() => t.said(id).length === 1 && t.chat(id).status === 'idle')
      expect(t.waiting(id)).toEqual([])
    }
    await settled(t)
  }
  expect(t.said('pinned')).toEqual(['since November'])
})
