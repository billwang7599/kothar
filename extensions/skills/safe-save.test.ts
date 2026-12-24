// A skill save that fails part way (a full disk) never loses the skill's old text or leaves a half-made skill behind,
// and a damaged state.json is kept aside and the user told instead of quietly turning skills back on.
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ExtensionContext, ExtensionView } from '@kothar/extension-api'

// While room is set, the disk holds that many more bytes of the next whole-file write and then is full.
const disk = vi.hoisted(() => ({ room: undefined as number | undefined }))
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  const writeFileSync = ((file: Parameters<typeof fs.writeFileSync>[0], data: string | NodeJS.ArrayBufferView, ...rest: unknown[]) => {
    if (disk.room === undefined) return (fs.writeFileSync as (...a: unknown[]) => void)(file, data, ...rest)
    const bytes = Buffer.from(typeof data === 'string' ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength))
    fs.writeFileSync(file, bytes.subarray(0, disk.room))
    disk.room = undefined
    throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
  }) as typeof fs.writeFileSync
  return { ...fs, default: { ...fs, writeFileSync }, writeFileSync }
})
const { createLibrary } = await import('./library.ts')
const { createSkillsExtension } = await import('./index.ts')

const dirs: string[] = []
afterEach(() => {
  disk.room = undefined
  vi.useRealTimers()
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})
const folder = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-skills-save-')))
  dirs.push(dir)
  return dir
}
const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
function library() {
  const dir = folder()
  const storage = {
    dir,
    read: (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : undefined),
    write: (name: string, text: string) => write(join(dir, name), text),
    remove: (name: string) => rmSync(join(dir, name), { force: true }),
  }
  return { dir, root: join(dir, 'skills'), lib: createLibrary(storage as never) }
}
const skillMd = (name: string, body: string) => `---\nname: ${name}\ndescription: Deploys\n---\n\n${body}\n`

describe('editing a skill', () => {
  it('keeps every byte of the old SKILL.md when the disk fills part way, and leaves no temp file', () => {
    const { root, lib } = library()
    const file = join(root, 'deploy', 'SKILL.md')
    const old = skillMd('deploy', 'Run the deploy script. '.repeat(400))
    write(file, old)
    disk.room = 200
    expect(() => lib.edit('deploy', 'Deploys', 'New steps. '.repeat(5000))).toThrow(/ENOSPC/)
    expect(readFileSync(file, 'utf8')).toBe(old)
    expect(readdirSync(join(root, 'deploy'))).toEqual(['SKILL.md'])
  })

  it('writes through a symlinked SKILL.md to the real file, keeping the link and its permissions', () => {
    const { root, lib } = library()
    const elsewhere = folder()
    const real = join(elsewhere, 'SKILL.md')
    write(real, skillMd('deploy', 'Old'))
    chmodSync(real, 0o600)
    mkdirSync(join(root, 'deploy'), { recursive: true })
    symlinkSync(real, join(root, 'deploy', 'SKILL.md'))
    lib.edit('deploy', 'Deploys', 'New')
    expect(lstatSync(join(root, 'deploy', 'SKILL.md')).isSymbolicLink()).toBe(true)
    expect(readFileSync(real, 'utf8')).toContain('New')
    expect(statSync(real).mode & 0o777).toBe(0o600)
    expect(readdirSync(elsewhere)).toEqual(['SKILL.md'])
  })
})

describe('creating a skill', () => {
  it('leaves nothing behind when the write fails, so trying again works', () => {
    const { root, lib } = library()
    disk.room = 10
    expect(() => lib.create('deploy', 'Deploys', 'Steps', 'an agent')).toThrow(/ENOSPC/)
    expect(existsSync(root) ? readdirSync(root) : []).toEqual([])
    expect(lib.create('deploy', 'Deploys', 'Steps', 'an agent')).toBe('deploy')
    expect(readFileSync(join(root, 'deploy', 'SKILL.md'), 'utf8')).toContain('Steps')
  })

  it('makes a skill over the empty folder an earlier failed save left', () => {
    const { root, lib } = library()
    mkdirSync(join(root, 'deploy'), { recursive: true })
    expect(lib.create('deploy', 'Deploys', 'Steps', 'an agent')).toBe('deploy')
    expect(() => lib.create('deploy', 'Deploys', 'Again', 'an agent')).toThrow(/already exists/)
  })
})

describe('a damaged state.json', () => {
  it('is kept aside with a note for the user, and not written over by the next save', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-23T06:00:00.000Z'))
    const { dir, root, lib } = library()
    write(join(root, 'deploy', 'SKILL.md'), skillMd('deploy', 'Steps'))
    const cut = JSON.stringify({ off: ['deploy'], sources: { deploy: { from: 'an agent', at: 'x' } }, links: [], linkOff: {} }).slice(0, 30)
    write(join(dir, 'state.json'), cut)
    // One kept aside earlier at the same moment stays as it was.
    write(join(dir, 'state.json.damaged-2026-12-23T06-00-00-000Z'), 'earlier')
    lib.list()
    const note = lib.damagedNote()
    expect(note?.text).toMatch(/skills you'd turned off are on again.*state\.json\.damaged-2026-12-23T06-00-00-000Z-2/)
    lib.list()
    expect(lib.damagedNote()).toEqual(note)
    expect(readFileSync(join(dir, 'state.json.damaged-2026-12-23T06-00-00-000Z'), 'utf8')).toBe('earlier')
    expect(readFileSync(join(dir, 'state.json.damaged-2026-12-23T06-00-00-000Z-2'), 'utf8')).toBe(cut)
    lib.create('notes', 'Takes notes', 'Steps', 'an agent')
    expect(readFileSync(join(dir, 'state.json.damaged-2026-12-23T06-00-00-000Z-2'), 'utf8')).toBe(cut)
    lib.damagedTold()
    expect(lib.damagedNote()).toEqual({ ...note, told: true })
    lib.dismissDamaged()
    expect(lib.damagedNote()).toBeUndefined()
  })

  it("isn't moved or noted when it reads fine or isn't there", () => {
    const { dir, lib } = library()
    lib.list()
    write(join(dir, 'state.json'), JSON.stringify({ off: [] }))
    lib.list()
    expect(lib.damagedNote()).toBeUndefined()
    expect(readdirSync(dir)).toEqual(['state.json'])
  })
})

describe('telling the user about a damaged state.json', () => {
  // Kothar reads skills while it starts, before a window is open; the user hears with their next message, and in
  // Settings → Skills until they dismiss it.
  it('notes it once in the chat of the next message, even across a restart, and keeps it in Settings until dismissed', () => {
    const dir = folder()
    write(join(dir, 'state.json'), '{"off":["dep')
    const storage = {
      dir,
      read: (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : undefined),
      write: (name: string, text: string) => write(join(dir, name), text),
      remove: (name: string) => rmSync(join(dir, name), { force: true }),
    }
    const errors: string[] = []
    const context = { host: { storage, home: dir, refresh() {}, note: (chatId: string, text: string) => errors.push(`${chatId}: ${text}`) } } as unknown as ExtensionContext
    const start = () => createSkillsExtension({ home: dir, env: {} })
    const instructions = (extension: ReturnType<typeof start>) => extension.instructions!({ tools: true } as never, context)
    const send = (extension: ReturnType<typeof start>, chat: object = { id: 'space' }) => extension.transformMessage!('Hello', chat as never, context)
    const notices = (extension: ReturnType<typeof start>) => {
      const views = (view: ExtensionView): ExtensionView[] => [view, ...('children' in view ? view.children.flatMap(views) : [])]
      return views(extension.settingsView!.render(context) as ExtensionView).filter((v) => v.type === 'notice')
    }

    const first = start()
    // While starting: read (a session's instructions too), nobody told yet.
    instructions(first)
    first.settingsView!.render(context)
    expect(errors).toEqual([])
    // Not in a subagent's chat, which the user doesn't read.
    send(first, { id: 'sub', parentId: 'space', worker: true })
    expect(errors).toEqual([])
    send(first)
    send(first)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatch(/^space: .*skills you'd turned off are on again/)
    expect(notices(first)).toHaveLength(1)
    // After a restart: not said again, still in Settings until Dismiss.
    const again = start()
    send(again)
    expect(errors).toHaveLength(1)
    expect(notices(again)).toHaveLength(1)
    void again.settingsView!.onAction!({ name: 'dismiss-damaged' }, context)
    expect(notices(again)).toEqual([])
  })
})
