// A skill save that fails part way (a full disk) never loses the skill's old text or leaves a half-made skill behind.
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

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

const dirs: string[] = []
afterEach(() => {
  disk.room = undefined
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
