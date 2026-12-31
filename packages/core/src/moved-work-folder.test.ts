// A space whose work folder can't be used, such as after the main folder came from a Mac with another username: the
// send is refused in plain words that say what to do, what was typed comes back, and no saved path or folder changes.
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Extension, ExtensionHost } from '@kothar/extension-api'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import { workFolderError } from './fs-errors.ts'
import { saveQueue } from './queue-store.ts'
import type { ClientMessage, CoreMessage, Upload } from './shared.ts'
import { until } from './test-wait.ts'

const cores: Core[] = []
const roots: string[] = []
const locked: string[] = []
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close(true)))
  for (const dir of locked.splice(0)) chmodSync(dir, 0o755)
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
// No new folder can be made in it, as in /Users.
const lock = (dir: string) => {
  locked.push(dir)
  chmodSync(dir, 0o555)
}

const note: Upload = { name: 'note.txt', mimeType: 'text/plain', base64: Buffer.from('hi').toString('base64') }

function open(home: string) {
  let host: ExtensionHost | undefined
  const main: Extension = {
    id: 'main-extension',
    name: 'Main extension',
    description: '',
    enabledByDefault: true,
    chats: [{ id: 'main', name: 'Desk', instructions: 'DESK', seesAll: true }],
    onStart: (context) => void (host = context.host),
  }
  const adapter = createFakeAdapter([{ type: 'text.completed', text: 'Done' }], 0, { usage: () => ({ limits: [], text: 'Fine' }) })
  const core = openCore({ garage: join(home, 'Kothar'), home, adapters: [adapter], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [main] })
  cores.push(core)
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  const replies: CoreMessage[] = []
  const handle = (m: ClientMessage) => core.handle(m, (r) => replies.push(r))
  const chat = (id: string) => core.chats().find((c) => c.id === id)!
  const create = (name: string) => {
    handle({ type: 'chat.create', name })
    return core.chats().findLast((c) => c.name === name)!.id
  }
  const answered = async (id: string) => {
    const done = () => chat(id).entries.filter((e) => e.type === 'turn.completed').length
    const before = done()
    handle({ type: 'chat.send', chatId: id, text: 'Go', draft: true })
    await until(() => done() > before && chat(id).status === 'idle')
  }
  // What the composer gets back when the send is refused.
  const refused = (id: string, text = 'fix the header', attachments: Upload[] = []) => {
    const before = replies.length
    handle({ type: 'chat.send', chatId: id, text, attachments, draft: true })
    return replies.slice(before)
  }
  const errors = () => messages.flatMap((m) => (m.type === 'error' ? [m.message] : []))
  return { core, handle, chat, create, answered, refused, errors, host: async () => (await core.refreshEngines(), await until(() => host !== undefined), host!) }
}

// A main folder used by one user, now in another user's home: the same files, and no home folder of the old name.
async function moved() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-moved-')))
  roots.push(root)
  const users = join(root, 'Users')
  const [old, home] = [join(users, 'old'), join(users, 'new')]
  mkdirSync(join(old, 'Kothar'), { recursive: true })
  const before = open(old)
  before.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  before.handle({ type: 'workFolder.set', path: join(old, 'Kothar', 'work') })
  const id = before.create('Invoices')
  await before.answered(id)
  await cores.pop()!.close(true)
  renameSync(old, home)
  lock(users)
  return { users, old, home, id, workDir: join(old, 'Kothar', 'work', id), chatDir: join(home, 'Kothar', 'chats', id) }
}

const why = (whose: string, workDir: string, old: string, next: string) =>
  `Kothar can't use ${whose}'s work folder, ${workDir}, because this computer has no ${old}. This happens when Kothar's main folder came from another Mac or username. To carry on, ${next}.`
const CHOOSE = 'choose a new work folder in Settings → General'

describe('a main folder from another username', () => {
  it('refuses the send in plain words, gives back what was typed, and changes no saved path', async () => {
    const { users, old, id, workDir, chatDir, home } = await moved()
    const t = open(home)
    const saved = readFileSync(join(chatDir, 'chat.json'), 'utf8')
    const entries = t.chat(id).entries.length
    expect(entries).toBeGreaterThan(0)
    expect(t.refused(id, 'fix the header', [note])).toEqual([
      { type: 'chat.refused', chatId: id, text: 'fix the header', attachments: [note], error: why('this space', workDir, old, `${CHOOSE}, then make a new space`) },
    ])
    expect(t.chat(id)).toMatchObject({ status: 'idle', queue: [], workDir })
    expect(t.chat(id).entries).toHaveLength(entries)
    expect(JSON.parse(readFileSync(join(chatDir, 'chat.json'), 'utf8'))).toEqual(JSON.parse(saved))
    expect(readdirSync(users)).toEqual(['new'])
  })

  it('works as the message says: choose a work folder, then a new space; the old one says only what is left to do', async () => {
    const { old, id, workDir, home } = await moved()
    const t = open(home)
    t.handle({ type: 'workFolder.set', path: join(home, 'Kothar', 'work') })
    await t.answered(t.create('Invoices again'))
    expect(t.refused(id)).toMatchObject([{ error: why('this space', workDir, old, 'make a new space') }])
  })

  it('works again in the same space once the old folder can be made', async () => {
    const { users, id, home } = await moved()
    const t = open(home)
    expect(t.refused(id)).toMatchObject([{ type: 'chat.refused' }])
    chmodSync(users, 0o755)
    await t.answered(id)
  })

  it('asks only for a work folder in an extension’s own chat, which then works', async () => {
    const { old, home } = await moved()
    const t = open(home)
    expect(t.refused('main')).toMatchObject([{ error: why('Desk', join(old, 'Kothar', 'work', 'scratch'), old, CHOOSE) }])
    t.handle({ type: 'workFolder.set', path: join(home, 'Kothar', 'work') })
    await t.answered('main')
  })

  it('says the same for /usage, a subagent and an extension’s command, and leaves no subagent behind', async () => {
    const { old, id, workDir, home } = await moved()
    const t = open(home)
    const error = why('this space', workDir, old, `${CHOOSE}, then make a new space`)
    const host = await t.host()
    t.handle({ type: 'chat.send', chatId: id, text: '/usage' })
    await until(() => t.chat(id).entries.at(-1)?.type === 'usage.report')
    expect(t.chat(id).entries.at(-1)).toMatchObject({ error })
    const chats = t.core.chats().length
    expect(() => host.createChat({ parentId: id, name: 'Task', task: 'Do it' })).toThrow(error)
    expect(t.core.chats()).toHaveLength(chats)
    await expect(host.spawn('true', [], { chat: id })).rejects.toThrow(error)
  })

  it('refuses Edit and Try again before anything is removed or queued', async () => {
    const { old, id, workDir, chatDir, home } = await moved()
    appendFileSync(join(chatDir, 'log.jsonl'), [
      { at: '2030-01-01T00:00:00.000Z', type: 'user.message', text: 'And again' },
      { at: '2030-01-01T00:00:01.000Z', type: 'turn.completed', error: 'Overloaded', errorKind: 'overloaded' },
    ].map((entry) => `${JSON.stringify(entry)}\n`).join(''))
    const t = open(home)
    const error = why('this space', workDir, old, `${CHOOSE}, then make a new space`)
    const { entries } = t.chat(id)
    const first = entries.findIndex((e) => e.type === 'user.message')
    expect(() => t.handle({ type: 'chat.editMessage', chatId: id, entry: first, text: 'Go on' })).toThrow(error)
    expect(() => t.handle({ type: 'chat.retry', chatId: id, entry: entries.length - 1 })).toThrow(error)
    expect(t.chat(id)).toMatchObject({ queue: [], entries })
  })

  it('keeps a message that was waiting, and says why it waits', async () => {
    const { old, id, workDir, chatDir, home } = await moved()
    saveQueue(chatDir, [{ id: 'q1', text: 'still here', byUser: true }])
    const t = open(home)
    t.core.resume()
    expect(t.errors()).toEqual([why('this space', workDir, old, `${CHOOSE}, then make a new space`)])
    expect(t.chat(id).queue).toMatchObject([{ text: 'still here' }])
  })
})

describe('other causes are not blamed on moving', () => {
  const settle = () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-work-')))
    roots.push(home)
    mkdirSync(join(home, 'Kothar'))
    const t = open(home)
    t.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
    const work = join(home, 'Kothar', 'work')
    t.handle({ type: 'workFolder.set', path: work })
    const id = t.create('Invoices')
    return { ...t, id, work, workDir: join(work, id) }
  }

  it('a folder Kothar may not write in', () => {
    const { refused, id, work, workDir } = settle()
    lock(work)
    expect(refused(id)).toMatchObject([
      { text: 'fix the header', error: `Kothar can't use this space's work folder. Kothar doesn't have permission to use ${workDir}.` },
    ])
  })

  it('a file where the folder should be', () => {
    const { refused, id, workDir } = settle()
    writeFileSync(workDir, '')
    expect(refused(id)).toMatchObject([{ error: `Kothar can't use this space's work folder. Part of ${workDir} is a file, not a folder.` }])
    expect(existsSync(workDir)).toBe(true)
  })

  const at = (there: string[] = []) => ({ whose: 'this space', follows: false, chosen: '/Users/me/work', home: '/Users/me', exists: (path: string) => there.includes(path) })
  const failed = (code: string) => Object.assign(new Error(code), { code })

  it('a disk that is not connected, one that is full, and one that is read-only', () => {
    expect(workFolderError(failed('EACCES'), '/Volumes/Big Disk/work/a1', at())).toBe(
      'Kothar can\'t use this space\'s work folder, /Volumes/Big Disk/work/a1, because the disk "Big Disk" isn\'t connected.',
    )
    expect(workFolderError(failed('EACCES'), '/Volumes/Big Disk/work/a1', at(['/Volumes/Big Disk']))).toContain("doesn't have permission")
    expect(workFolderError(failed('ENOSPC'), '/Users/me/work/a1', at())).toBe("Kothar can't use this space's work folder. The disk that holds /Users/me/work/a1 is full.")
    // Even with no such user here: what the disk said is why.
    expect(workFolderError(failed('ENOSPC'), '/Users/old/work/a1', at())).toContain('is full')
    expect(workFolderError(failed('EROFS'), '/Volumes/Big Disk/work/a1', at(['/Volumes/Big Disk']))).toContain("can't be written to")
  })

  it('a home folder that is there: the user’s own, or another account’s', () => {
    expect(workFolderError(failed('EACCES'), '/Users/me/work/a1', at())).toContain("doesn't have permission")
    expect(workFolderError(failed('EACCES'), '/Users/old/work/a1', at(['/Users/old']))).toContain("doesn't have permission")
  })

  it('an error that is not about files is left as it is', () => {
    expect(workFolderError(new Error('No'), '/Users/old/work/a1', at())).toBeUndefined()
  })
})
