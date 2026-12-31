// The Home chat of 0.6.3 and before as General, an ordinary space (home-to-space.ts). The data here is written as 0.6.3
// writes it; the real 0.6.3 was run against this too, by hand, when it was made.
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Extension } from '@kothar/extension-api'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import { LAST_SPACE, type ChatInfo, type ClientMessage, type CoreMessage } from './shared.ts'
import { until } from './test-wait.ts'

const at = '2026-11-06T00:00:00.000Z'
const BASE = 'You are Home. Be friendly.\nMake a space for each project.'
const ROLE = 'You are Home. Be friendly. Always answer in French.\nMake a space for each project.\nNever use emoji.'
const CARRIED = 'Always answer in French.\nNever use emoji.\n'

const roots: string[] = []
const cores: Core[] = []
afterEach(async () => {
  for (const core of cores.splice(0)) await core.close(true)
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const garageDir = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-upgrade-')))
  roots.push(dir)
  return dir
}
const put = (garage: string, path: string, content: string | object) => {
  mkdirSync(dirname(join(garage, path)), { recursive: true })
  writeFileSync(join(garage, path), typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n')
}
const said = (text: string) => JSON.stringify({ at, type: 'user.message', text }) + '\n' + JSON.stringify({ at, type: 'turn.completed' }) + '\n'
const space = (id: string, more: Partial<ChatInfo> = {}) => ({ id, name: id, folders: [], files: [], engine: 'fake', archived: false, createdAt: at, ...more })
const infoOf = (garage: string, id = 'main') => JSON.parse(readFileSync(join(garage, 'chats', id, 'chat.json'), 'utf8')) as Record<string, unknown>
const roleOf = (garage: string) => (existsSync(join(garage, 'chats/main/AGENTS.md')) ? readFileSync(join(garage, 'chats/main/AGENTS.md'), 'utf8') : undefined)

const HOME = { id: 'main', name: 'Home', extension: 'home', folders: [], files: [], engine: 'fake', archived: false, createdAt: at, autoRunCommands: true }

/** A main folder as 0.6.3 leaves it: Home with a history and a subagent, two spaces, and an edited role. */
function oldGarage({ home = {}, role = ROLE, spaces = [space('blog', { order: 0 }), space('shop', { order: 1 })] as object[] } = {}) {
  const garage = garageDir()
  put(garage, 'chats/main/chat.json', { ...HOME, ...home })
  put(garage, 'chats/main/log.jsonl', said('Remember the milk'))
  put(garage, 'chats/main/learned-items.md', '- Likes tea\n')
  put(garage, 'chats/helper/chat.json', space('helper', { worker: true, parentId: 'main' }))
  put(garage, 'work/home/notes.txt', 'from Home')
  for (const info of spaces as { id: string }[]) {
    put(garage, `chats/${info.id}/chat.json`, info)
    put(garage, `chats/${info.id}/log.jsonl`, said(`About ${info.id}`))
  }
  put(garage, 'settings.json', { engines: { fake: { enabled: true } }, workFolder: join(garage, 'work'), ...(role && { prompts: { home: { role: { text: role, base: BASE } } } }) })
  return garage
}

function start(garage: string, { firstSpace = true, extensions = [] as Extension[] } = {}) {
  const cwds: string[] = []
  const fake = createFakeAdapter([{ type: 'text.completed', text: 'Done' }], 0)
  const adapter: typeof fake = { ...fake, start: (machine, options, emit) => (cwds.push(options.cwd), fake.start(machine, options, emit)) }
  const core = openCore({ garage, adapters: [adapter], defaultEngine: 'fake', machine: sandboxingMachine, extensions, firstSpace })
  cores.push(core)
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  const handle = (m: ClientMessage) => core.handle(m, (r) => messages.push(r))
  const chat = (id = 'main') => core.chats().find((c) => c.id === id)
  const ask = async (id: string, text: string) => {
    handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
    const turns = () => chat(id)!.entries.filter((e) => e.type === 'turn.completed').length
    const before = turns()
    handle({ type: 'chat.send', chatId: id, text })
    await until(() => turns() > before && chat(id)!.status === 'idle')
  }
  const close = () => core.close(true)
  return { core, handle, chat, ask, cwds, close, messages }
}
const open = async (garage: string) => {
  const t = start(garage)
  const seen = { info: t.chat()!, names: t.core.chats().filter((c) => !c.parentId).map((c) => c.name) }
  await t.close()
  return seen
}

/** What running 0.6.3 again does to the chat: it's Home once more, keeping what 0.6.3 doesn't know. */
const backTo063 = (garage: string) => put(garage, 'chats/main/chat.json', { ...infoOf(garage), name: 'Home', extension: 'home', folders: [], files: [] })

describe('the Home chat becomes General', () => {
  it('keeps its id, history, memory, permissions, subagents and folder, and stands first', async () => {
    const garage = oldGarage()
    const t = start(garage)
    const general = t.chat()!
    expect(general).toMatchObject({ name: 'General', archived: false, createdAt: at, autoRunCommands: true, workDir: join(garage, 'work', 'home') })
    expect(general).not.toHaveProperty('extension')
    expect(general.entries.map((e) => e.type)).toEqual(['user.message', 'turn.completed'])
    expect(t.chat('helper')).toMatchObject({ parentId: 'main', worker: true })
    const order = (id: string) => t.chat(id)!.order!
    expect(order('main')).toBeLessThan(order('blog'))
    expect(order('blog')).toBeLessThan(order('shop'))
    expect(readFileSync(join(garage, 'chats/main/learned-items.md'), 'utf8')).toBe('- Likes tea\n')
    await t.ask('main', 'Hi')
    expect(t.cwds).toEqual([join(garage, 'work', 'home')])
    expect(infoOf(garage)).not.toHaveProperty('extension')
    expect(infoOf(garage)).not.toHaveProperty('upgrade')
  })

  it('can be renamed, archived and deleted, and is never made again', async () => {
    const garage = oldGarage()
    const t = start(garage)
    t.handle({ type: 'chat.rename', chatId: 'main', name: 'Desk' })
    t.handle({ type: 'chat.archive', chatId: 'main', archived: true })
    t.handle({ type: 'chat.archive', chatId: 'main', archived: false })
    expect(t.chat()).toMatchObject({ name: 'Desk', archived: false })
    t.handle({ type: 'chat.delete', chatId: 'main' })
    await t.close()
    expect(existsSync(join(garage, 'chats/main'))).toBe(false)
    expect((await open(garage)).names.sort()).toEqual(['blog', 'shop'])
  })

  it('is called Home chat beside a space of the user’s own called General, and stays so', async () => {
    const garage = oldGarage({ spaces: [space('mine', { name: 'general ' })] })
    expect((await open(garage)).info.name).toBe('Home chat')
    expect((await open(garage)).info.name).toBe('Home chat')
  })

  it('one never used becomes General too', async () => {
    const garage = garageDir()
    put(garage, 'chats/main/chat.json', HOME)
    put(garage, 'settings.json', { engines: {} })
    const { info, names } = await open(garage)
    expect(names).toEqual(['General'])
    expect(info.entries).toEqual([])
  })

  it('an archived one opens again only when no other space is active', async () => {
    expect((await open(oldGarage({ home: { archived: true } }))).info.archived).toBe(true)
    expect((await open(oldGarage({ home: { archived: true }, spaces: [space('blog', { archived: true })] }))).info.archived).toBe(false)
  })

  it('works in the same folder, which other extensions’ chats used too: deleting General leaves it then', async () => {
    const garage = oldGarage()
    put(garage, 'chats/desk/chat.json', { ...HOME, id: 'desk', name: 'Desk', extension: 'desk' })
    const t = start(garage)
    t.handle({ type: 'chat.delete', chatId: 'main' })
    await t.close()
    expect(readFileSync(join(garage, 'work/home/notes.txt'), 'utf8')).toBe('from Home')
  })

  it('deleting it removes its own chat, subagent and work folder, and nothing of another space’s or the scratch folder', async () => {
    const garage = oldGarage()
    put(garage, 'work/scratch/call.txt', 'a one-shot call’s')
    put(garage, 'work/blog/post.md', 'blog’s')
    const t = start(garage)
    t.handle({ type: 'chat.delete', chatId: 'main' })
    await until(() => !existsSync(join(garage, 'work/home')))
    await t.close()
    expect(readdirSync(join(garage, 'chats')).sort()).toEqual(['blog', 'shop'])
    expect(readdirSync(join(garage, 'work')).sort()).toEqual(['blog', 'scratch'])
  })

  it('leaves it to an extension that declares the chat as its own', () => {
    const garage = oldGarage()
    const desk: Extension = { id: 'home', name: 'Home', description: '', enabledByDefault: true, chats: [{ id: 'main', name: 'Home', instructions: 'You are Home.' }] }
    expect(start(garage, { extensions: [desk] }).chat()).toMatchObject({ name: 'Home', extension: 'home' })
  })
})

describe('an edited role', () => {
  it('goes to AGENTS.md, for Memory, less what came with Kothar; the edit stays in Settings', async () => {
    const garage = oldGarage()
    await open(garage)
    expect(roleOf(garage)).toBe(CARRIED)
    expect(JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8')).prompts.home.role.text).toBe(ROLE)
  })

  it('an unchanged role, or one only cut down, writes nothing', async () => {
    for (const role of ['', 'You are Home.']) {
      const garage = oldGarage({ role })
      await open(garage)
      expect(roleOf(garage)).toBeUndefined()
    }
  })

  it('goes after what AGENTS.md has', async () => {
    const garage = oldGarage()
    put(garage, 'chats/main/AGENTS.md', 'Sign off with a joke.\nNever use emoji.')
    await open(garage)
    expect(roleOf(garage)).toBe('Sign off with a joke.\nNever use emoji.\nAlways answer in French.\n')
  })

  it('is carried once: not again after 0.6.3 ran, unless it was edited there, and then only the new part', async () => {
    const garage = oldGarage()
    await open(garage)
    // Memory made it into learned rules (learned-migrate.ts), and the user may have deleted them since.
    fs.renameSync(join(garage, 'chats/main/AGENTS.md'), join(garage, 'chats/main/AGENTS.migrated.md'))
    backTo063(garage)
    await open(garage)
    expect(roleOf(garage)).toBeUndefined()

    backTo063(garage)
    const settings = JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8'))
    settings.prompts.home.role.text += '\nAsk before spending money.'
    put(garage, 'settings.json', settings)
    await open(garage)
    expect(roleOf(garage)).toBe('Ask before spending money.\n')
  })

  it('that can’t be written opens the chat anyway, says so, and is tried again at the next start', async () => {
    const garage = oldGarage()
    // Something else in its way.
    mkdirSync(join(garage, 'chats/main/AGENTS.md'))
    const t = start(garage)
    expect(t.chat()).toMatchObject({ name: 'General' })
    expect(t.chat()!.entries).toHaveLength(2)
    expect(t.core.startupProblems().join()).toContain('couldn\'t move your edited Home instructions into General')
    await t.close()
    rmSync(join(garage, 'chats/main/AGENTS.md'), { recursive: true })
    await open(garage)
    expect(roleOf(garage)).toBe(CARRIED)
  })
})

describe('back in 0.6.3, and up again', () => {
  it('is General again, with the name, folders and files the user gave it, and the messages from both', async () => {
    const garage = oldGarage()
    const folder = join(garage, 'project')
    mkdirSync(folder)
    put(garage, 'brief.md', 'The brief')
    const t = start(garage)
    t.handle({ type: 'chat.rename', chatId: 'main', name: 'Desk' })
    t.handle({ type: 'context.add', chatId: 'main', section: 'folders', path: folder })
    t.handle({ type: 'context.add', chatId: 'main', section: 'files', path: join(garage, 'brief.md') })
    t.handle({ type: 'chat.move', chatId: 'main', pinned: false, index: 2 })
    await t.close()

    backTo063(garage)
    fs.appendFileSync(join(garage, 'chats/main/log.jsonl'), said('Said in 0.6.3'))
    const again = start(garage)
    expect(again.chat()).toMatchObject({ name: 'Desk', folders: [folder], files: [join(garage, 'brief.md')] })
    expect(again.chat()).not.toHaveProperty('asSpace')
    expect(again.chat()!.entries.flatMap((e) => (e.type === 'user.message' ? [e.text] : []))).toEqual(['Remember the milk', 'Said in 0.6.3'])
    // Where the user put it, not back at the top.
    expect(again.chat()!.order!).toBeGreaterThan(again.chat('blog')!.order!)
  })

  it('a folder taken off since, or a name given back, doesn’t return', async () => {
    const garage = oldGarage()
    const t = start(garage)
    t.handle({ type: 'chat.rename', chatId: 'main', name: 'Desk' })
    t.handle({ type: 'chat.rename', chatId: 'main', name: 'General' })
    await t.close()
    backTo063(garage)
    expect((await open(garage)).info).toMatchObject({ name: 'General', folders: [] })
  })
})

describe('when something goes wrong', () => {
  it('a damaged chat.json is left as it is and named in the notice, with its history on disk, and nothing takes its place', async () => {
    const garage = oldGarage()
    const cut = readFileSync(join(garage, 'chats/main/chat.json'), 'utf8').slice(0, 60)
    put(garage, 'chats/main/chat.json', cut)
    const log = readFileSync(join(garage, 'chats/main/log.jsonl'), 'utf8')
    const t = start(garage)
    expect(t.core.chats().map((c) => c.id).sort()).toEqual(['blog', 'shop'])
    expect(t.core.damagedSpaces()).toMatchObject([{ id: 'main', name: 'General' }])
    await t.ask('blog', 'Still here')
    await t.close()
    expect(readFileSync(join(garage, 'chats/main/chat.json'), 'utf8')).toBe(cut)
    expect(readFileSync(join(garage, 'chats/main/log.jsonl'), 'utf8')).toBe(log)
    expect(roleOf(garage)).toBeUndefined()

    // Put right, it opens as General.
    put(garage, 'chats/main/chat.json', HOME)
    expect((await open(garage)).info).toMatchObject({ name: 'General' })
  })

  it('a lone damaged one doesn’t get a new General over it', async () => {
    const garage = oldGarage({ spaces: [] })
    rmSync(join(garage, 'chats/helper'), { recursive: true })
    put(garage, 'chats/main/chat.json', '{"id": "ma')
    const t = start(garage)
    expect(t.core.chats()).toEqual([])
    await t.close()
    expect(readFileSync(join(garage, 'chats/main/chat.json'), 'utf8')).toBe('{"id": "ma')
  })

  it('a log with no chat.json opens as General', async () => {
    const garage = oldGarage({ role: '' })
    rmSync(join(garage, 'chats/main/chat.json'))
    const { info } = await open(garage)
    expect(info).toMatchObject({ name: 'General' })
    expect(info.entries).toHaveLength(2)
  })

  // Every write from the nth on fails, as if Kothar had been quit there (or the disk filled up). Then a clean start.
  const WRITES = ['writeFileSync', 'appendFileSync', 'renameSync', 'rmSync', 'mkdirSync', 'openSync', 'ftruncateSync', 'truncateSync', 'writeSync'] as const
  const cutAt = async (garage: string, nth: number) => {
    const real = Object.fromEntries(WRITES.map((name) => [name, fs[name]])) as Record<string, (...args: unknown[]) => unknown>
    let writes = 0
    for (const name of WRITES)
      (fs as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
        if (name === 'openSync' && (args[1] ?? 'r') === 'r') return real[name]!(...args)
        if (++writes >= nth) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
        return real[name]!(...args)
      }
    syncBuiltinESMExports()
    try {
      await start(garage).close()
    } catch {
      // A full disk may keep Kothar from starting at all, as it did before.
    } finally {
      Object.assign(fs, real)
      syncBuiltinESMExports()
    }
    return writes
  }

  it('a quit between any two writes loses nothing: the next start finishes it, the role once', async () => {
    const total = await cutAt(oldGarage(), Infinity)
    expect(total).toBeGreaterThan(5)
    for (let nth = 1; nth <= total; nth++) {
      const garage = oldGarage()
      await cutAt(garage, nth)
      const { info, names } = await open(garage)
      expect(info, `cut at write ${nth}`).toMatchObject({ name: 'General', workDir: join(garage, 'work', 'home'), autoRunCommands: true })
      expect(info).not.toHaveProperty('upgrade')
      expect(info.entries.map((e) => e.type), `cut at write ${nth}`).toEqual(['user.message', 'turn.completed'])
      expect(roleOf(garage), `cut at write ${nth}`).toBe(CARRIED)
      expect(names.sort()).toEqual(['General', 'blog', 'shop'])
      expect(['main', 'blog', 'shop'].map((id) => infoOf(garage, id).order)).toEqual([0, 1, 2])
    }
  })
})

describe('Spaces can see each other', () => {
  it('stays as the user has it', async () => {
    for (const on of [true, false]) {
      const garage = oldGarage()
      const settings = JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8'))
      put(garage, 'settings.json', { ...settings, spacesSeeEachOther: on })
      await open(garage)
      expect(JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8')).spacesSeeEachOther).toBe(on)
    }
  })
})

describe('a fresh install', () => {
  it('starts with one space, General, once, and only where asked to', async () => {
    const garage = garageDir()
    const { info } = await open(garage)
    expect(info).toMatchObject({ id: 'main', name: 'General', folders: [], entries: [] })
    expect(info).not.toHaveProperty('extension')
    expect((await open(garage)).names).toEqual(['General'])
    expect(start(garageDir(), { firstSpace: false }).core.chats()).toEqual([])
  })

  it('works in a folder of its own, and can’t be archived or deleted while it’s the only space', async () => {
    const garage = garageDir()
    const t = start(garage)
    t.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
    expect(() => t.handle({ type: 'chat.archive', chatId: 'main', archived: true })).toThrow(LAST_SPACE)
    expect(() => t.handle({ type: 'chat.delete', chatId: 'main' })).toThrow(LAST_SPACE)
    t.handle({ type: 'workFolder.set', path: join(garage, 'work') })
    await t.ask('main', 'Hi')
    expect(t.cwds).toEqual([join(garage, 'work', 'main')])
  })

  it('isn’t what a main folder with any chat in it is, a damaged or uninstalled extension’s one too', async () => {
    for (const [id, text] of [['blog', JSON.stringify(space('blog'))], ['blog', '{"id'], ['desk', JSON.stringify({ ...HOME, id: 'desk', extension: 'desk' })]] as const) {
      const garage = garageDir()
      put(garage, `chats/${id}/chat.json`, text)
      const t = start(garage)
      expect(t.chat()).toBeUndefined()
      await t.close()
    }
  })

  it('finishes a General cut off as it was made', async () => {
    const garage = garageDir()
    mkdirSync(join(garage, 'chats/main'), { recursive: true })
    expect((await open(garage)).names).toEqual(['General'])
  })
})
