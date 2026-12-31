// When the user last wrote to a space (wrote-at.ts), which the sidebar sorts by, and spaces archived or grouped by
// Kothar 0.6.3 or before (put-away.ts). The data here is written as 0.6.3 writes it.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import { bySidebar, type ChatEntry, type ChatInfo, type ClientMessage, type CoreMessage } from './shared.ts'
import { until } from './test-wait.ts'

const day = (n: number) => `2026-11-${String(n).padStart(2, '0')}T09:00:00.000Z`
const cores: Core[] = []
const roots: string[] = []
afterEach(async () => {
  for (const core of cores.splice(0)) await core.close(true)
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const put = (garage: string, path: string, content: string | object) => {
  mkdirSync(dirname(join(garage, path)), { recursive: true })
  writeFileSync(join(garage, path), typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n')
}
type Seed = Partial<ChatInfo> & { id: string; log?: object[] }
function garageOf(...spaces: Seed[]) {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-dates-')))
  roots.push(garage)
  put(garage, 'settings.json', { engines: { fake: { enabled: true } }, workFolder: join(garage, 'work') })
  for (const { log = [], ...info } of spaces) {
    put(garage, `chats/${info.id}/chat.json`, { name: info.id, folders: [], files: [], engine: 'fake', archived: false, createdAt: day(1), ...info })
    put(garage, `chats/${info.id}/log.jsonl`, log.map((e) => JSON.stringify(e) + '\n').join(''))
  }
  return garage
}
const user = (at: string, text = 'hi', more: Partial<ChatEntry> = {}) => ({ at, type: 'user.message', text, ...more })
const ended = (at: string) => ({ at, type: 'turn.completed' })

function start(garage: string) {
  const core = openCore({ garage, adapters: [createFakeAdapter([{ type: 'text.completed', text: 'Done' }], 0)], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [] })
  cores.push(core)
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  const handle = (m: ClientMessage) => core.handle(m, () => {})
  const chat = (id: string) => core.chats().find((c) => c.id === id)!
  handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  const said = (id: string, text: string) => chat(id).entries.some((e) => e.type === 'user.message' && e.text.includes(text))
  const send = async (id: string, text: string) => {
    handle({ type: 'chat.send', chatId: id, text })
    await until(() => said(id, text) && chat(id).status === 'idle')
  }
  const order = () => core.chats().filter((c) => !c.parentId).sort(bySidebar()).map((c) => c.id)
  return { core, handle, chat, send, order, messages }
}
const saved = (garage: string, id: string) => JSON.parse(readFileSync(join(garage, 'chats', id, 'chat.json'), 'utf8')) as Record<string, unknown>

describe('when the user last wrote to a space', () => {
  it('is read from the log it already has, and is when it was made if they never did', () => {
    const t = start(
      garageOf(
        { id: 'old', log: [user(day(2)), ended(day(2)), user(day(5)), ended(day(20))] },
        { id: 'new', createdAt: day(4) },
        { id: 'recent', log: [user(day(6)), ended(day(6))] },
      ),
    )
    expect(['old', 'new', 'recent'].map((id) => t.chat(id).wroteAt)).toEqual([day(5), day(4), day(6)])
    expect(t.order()).toEqual(['recent', 'old', 'new'])
  })

  it('leaves out what a subagent, another space or an extension sent, and a turn Kothar ran again', () => {
    const t = start(
      garageOf(
        { id: 'a', log: [user(day(3)), user(day(9), '[subagent "Helper" finished]\nDone'), user(day(10), 'Look at this', { from: 'notes' } as never), user(day(11), 'hi', { again: true } as never), { at: day(12), type: 'worker.report', chatId: 'b', name: 'b', text: 'Port?', space: { hops: 1 } }] },
        { id: 'b', log: [user(day(4))] },
      ),
    )
    expect(t.chat('a').wroteAt).toBe(day(3))
    expect(t.order()).toEqual(['b', 'a'])
  })

  it('is when they typed it, not when its turn began', () => {
    const t = start(garageOf({ id: 'a', log: [user(day(8), 'later', { typedAt: day(3) } as never)] }))
    expect(t.chat('a').wroteAt).toBe(day(3))
  })

  it('is told to windows as they send, and moves back when that message is deleted; the answer moves nothing', async () => {
    const t = start(garageOf({ id: 'a', log: [user(day(3)), ended(day(3))] }, { id: 'b', log: [user(day(4)), ended(day(4))] }))
    expect(t.order()).toEqual(['b', 'a'])
    await t.send('a', 'More')
    const told = t.messages.filter((m) => m.type === 'chat.updated' && m.chat.id === 'a' && m.chat.wroteAt !== day(3))
    expect(told.length).toBeGreaterThan(0)
    const wrote = t.chat('a').entries.findLast((e) => e.type === 'user.message')!
    expect(t.chat('a').wroteAt).toBe(('typedAt' in wrote && wrote.typedAt) || wrote.at)
    expect(t.order()).toEqual(['a', 'b'])
  })

  it('is never saved, so 0.6.3 can’t leave it out of date', async () => {
    const garage = garageOf({ id: 'a' })
    const t = start(garage)
    await t.send('a', 'More')
    expect(saved(garage, 'a')).not.toHaveProperty('wroteAt')
  })

  it('isn’t given for a subagent', () => {
    const t = start(garageOf({ id: 'a' }, { id: 'w', parentId: 'a', worker: true, log: [user(day(9))] }))
    expect(t.chat('w')).not.toHaveProperty('wroteAt')
    expect(t.chat('a').wroteAt).toBe(day(1))
  })
})

describe('a space 0.6.3 archived', () => {
  const put063 = () => garageOf({ id: 'a', order: 0 }, { id: 'away', archived: true, pinned: true, order: 0, log: [user(day(2)), ended(day(2))] })

  it('opens as any other, by its date, and is saved as it was left', async () => {
    const garage = put063()
    const t = start(garage)
    expect(t.chat('away')).toMatchObject({ archived: false, wroteAt: day(2) })
    expect(t.chat('away').pinned).toBeUndefined()
    t.handle({ type: 'chat.rename', chatId: 'away', name: 'Taxes' })
    expect(saved(garage, 'away')).toMatchObject({ name: 'Taxes', archived: true, pinned: true })
    expect(saved(garage, 'away')).not.toHaveProperty('putAway')
  })

  it('is in use again, in 0.6.3 too, once the user writes to it or pins it', async () => {
    const written = put063()
    await start(written).send('away', 'Back to this')
    expect(saved(written, 'away')).toMatchObject({ archived: false })
    expect(saved(written, 'away')).not.toHaveProperty('pinned')
    const pinned = put063()
    start(pinned).handle({ type: 'chat.move', chatId: 'away', pinned: true, index: 0 })
    expect(saved(pinned, 'away')).toMatchObject({ archived: false, pinned: true })
  })

  it('doesn’t run what was still queued in it until the user writes to it', async () => {
    const garage = put063()
    put(garage, 'chats/away/queue.json', [{ id: 'q1', text: 'hold on' }])
    const t = start(garage)
    t.core.resume()
    expect(t.chat('away')).toMatchObject({ status: 'idle', queue: [{ text: 'hold on' }] })
    t.handle({ type: 'chat.send', chatId: 'away', text: 'Go on' })
    await until(() => t.chat('away').queue.length === 0 && t.chat('away').status === 'idle')
  })

  it('counts as a space, so the other one can be deleted', () => {
    const t = start(put063())
    t.handle({ type: 'chat.delete', chatId: 'a' })
    expect(t.order()).toEqual(['away'])
  })
})

it('groups stay on disk as 0.6.3 left them, each space in its own, through pinning, unpinning and deleting', async () => {
  const garage = garageOf({ id: 'a', group: 'g1', order: 0 }, { id: 'b', group: 'g1', order: 1 }, { id: 'c', group: 'gone', order: 2 }, { id: 'd', order: 3 })
  const groups = '{"groups":[{"id":"g1","name":"Work"}],"later":true}'
  put(garage, 'groups.json', groups)
  const t = start(garage)
  t.handle({ type: 'chat.move', chatId: 'b', pinned: true, index: 0 })
  await t.send('a', 'More')
  t.handle({ type: 'chat.move', chatId: 'b', pinned: false })
  t.handle({ type: 'chat.delete', chatId: 'd' })
  await cores.pop()!.close(true)
  expect(readFileSync(join(garage, 'groups.json'), 'utf8')).toBe(groups)
  expect(['a', 'b', 'c'].map((id) => [saved(garage, id).group, saved(garage, id).order])).toEqual([['g1', 0], ['g1', 1], ['gone', 2]])
  expect(existsSync(join(garage, 'chats/d'))).toBe(false)
})
