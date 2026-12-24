// A save that fails part way (a full disk, or Kothar cut off mid-write) never loses what the file said before, and a
// safe save keeps a symlinked file linked and a private file private.
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
const { writeFileAtomic } = await import('./util.ts')
const { openContext } = await import('./context.ts')

const dirs: string[] = []
afterEach(() => {
  disk.room = undefined
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})
const folder = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-safe-save-')))
  dirs.push(dir)
  return dir
}
const contextAt = (garage: string) =>
  openContext({ garage, home: garage, settings: {}, broadcast: vi.fn() } as unknown as Parameters<typeof openContext>[0])

describe('global instructions (AGENTS.md)', () => {
  it('keep every byte of the old text when the disk fills part way through a save, and leave no temp file', () => {
    const garage = folder()
    const file = join(garage, 'AGENTS.md')
    const old = 'Global instruction\n' + 'Keep this. '.repeat(500)
    writeFileSync(file, old)
    disk.room = 100
    expect(() => contextAt(garage).writeInstructions('New text\n' + 'More rules. '.repeat(5000))).toThrow(/ENOSPC/)
    expect(readFileSync(file, 'utf8')).toBe(old)
    expect(readdirSync(garage)).toEqual(['AGENTS.md'])
  })

  it('also keep the old text when adding a line fails part way', () => {
    const garage = folder()
    const file = join(garage, 'AGENTS.md')
    writeFileSync(file, '- one\n')
    disk.room = 3
    expect(() => contextAt(garage).addInstruction('two')).toThrow(/ENOSPC/)
    expect(readFileSync(file, 'utf8')).toBe('- one\n')
  })

  it('write through a symlink to the real file (dotfiles) and keep the link', () => {
    const garage = folder()
    const dotfiles = folder()
    const real = join(dotfiles, 'AGENTS.md')
    writeFileSync(real, 'old')
    chmodSync(real, 0o640)
    symlinkSync(real, join(garage, 'AGENTS.md'))
    contextAt(garage).writeInstructions('new')
    expect(lstatSync(join(garage, 'AGENTS.md')).isSymbolicLink()).toBe(true)
    expect(readFileSync(real, 'utf8')).toBe('new')
    expect(statSync(real).mode & 0o777).toBe(0o640)
    expect(readdirSync(dotfiles)).toEqual(['AGENTS.md'])
  })

  it('make the missing file a dangling link points to, so the link works again', () => {
    const garage = folder()
    const dotfiles = folder()
    symlinkSync('../' + dotfiles.split('/').pop() + '/AGENTS.md', join(garage, 'AGENTS.md'))
    contextAt(garage).writeInstructions('made')
    expect(readFileSync(join(dotfiles, 'AGENTS.md'), 'utf8')).toBe('made')
    expect(lstatSync(join(garage, 'AGENTS.md')).isSymbolicLink()).toBe(true)
  })

  it("refuse, saying why, when a link points into a folder that isn't there, and leave the link alone", () => {
    const garage = folder()
    symlinkSync(join(garage, 'gone', 'AGENTS.md'), join(garage, 'AGENTS.md'))
    expect(() => contextAt(garage).writeInstructions('x')).toThrow(/links to .*gone\/AGENTS\.md, whose folder isn't there/)
    expect(readlinkSync(join(garage, 'AGENTS.md'))).toBe(join(garage, 'gone', 'AGENTS.md'))
  })
})

describe('writeFileAtomic', () => {
  it('keeps a private file private (0600), where a fresh temp file would have been readable by others', () => {
    const dir = folder()
    const file = join(dir, 'secrets.json')
    writeFileSync(file, '{}')
    chmodSync(file, 0o600)
    writeFileAtomic(file, '{"key":"x"}')
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(readFileSync(file, 'utf8')).toBe('{"key":"x"}')
  })

  it('replaces a symlink with the file unless asked to follow it, as before', () => {
    const dir = folder()
    mkdirSync(join(dir, 'real'))
    writeFileSync(join(dir, 'real', 'f'), 'old')
    symlinkSync(join(dir, 'real', 'f'), join(dir, 'f'))
    writeFileAtomic(join(dir, 'f'), 'new')
    expect(lstatSync(join(dir, 'f')).isFile()).toBe(true)
    expect(readFileSync(join(dir, 'real', 'f'), 'utf8')).toBe('old')
  })

  it('refuses a symlink loop', () => {
    const dir = folder()
    symlinkSync(join(dir, 'b'), join(dir, 'a'))
    symlinkSync(join(dir, 'a'), join(dir, 'b'))
    expect(() => writeFileAtomic(join(dir, 'a'), 'x', { followLink: true })).toThrow(/loops/)
  })
})
