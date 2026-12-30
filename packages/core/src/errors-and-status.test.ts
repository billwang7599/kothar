import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { openContext } from './context.ts'
import { plainFsError } from './fs-errors.ts'
import { messageOf } from './util.ts'
import { placesOf } from './folder-modes.ts'
import { openProtocol, type ProtocolDeps } from './protocol.ts'
import type { Chat } from './chat.ts'

const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-errors-status-')))
afterAll(() => {
  chmodSync(join(garage, 'locked'), 0o755)
  rmSync(garage, { recursive: true, force: true })
})

describe('context items gone from disk', () => {
  const projects = join(garage, 'projects')
  const here = join(projects, 'here')
  const notes = join(projects, 'notes.md')
  mkdirSync(here, { recursive: true })
  writeFileSync(join(here, 'AGENTS.md'), 'RULES')
  writeFileSync(notes, 'NOTES')
  const fileNotFolder = join(projects, 'plan.md')
  writeFileSync(fileNotFolder, 'PLAN')
  const chat = {
    info: { id: 'c1', name: 'App', folders: [here, join(projects, 'gone'), fileNotFolder], files: [notes, join(projects, 'gone.md')] },
    dir: join(garage, 'chats', 'c1'),
  } as unknown as Chat
  const context = openContext({
    garage,
    home: garage,
    settings: {},
    broadcast: vi.fn(),
    chainOf: () => [chat],
    parentOf: () => undefined,
    copies: { savedCopy: () => undefined },
  } as unknown as Parameters<typeof openContext>[0])
  const items = context.contextItems(chat)
  const of = (path: string, section: string) => items.find((i) => i.path === path && i.section === section)!

  it('are marked missing, with no mode and no text, while the rest read as before', () => {
    expect(of(here, 'folders')).toMatchObject({ text: 'RULES', mode: 'edit' })
    expect(of(here, 'folders').missing).toBeUndefined()
    expect(of(join(projects, 'gone'), 'folders')).toEqual({ section: 'folders', path: join(projects, 'gone'), from: 'c1', text: '', missing: true, was: expect.stringMatching(/\/gone$/) })
    expect(of(fileNotFolder, 'folders')).toMatchObject({ missing: true })
    expect(of(notes, 'files')).toMatchObject({ text: 'NOTES' })
    expect(of(join(projects, 'gone.md'), 'files')).toMatchObject({ missing: true, text: '' })
  })

  it("a missing folder isn't a place agents may write in", () => {
    expect(placesOf(items).map((p) => p.path)).toEqual([here])
  })

  it("a chat's own AGENTS.md that isn't written yet is never missing", () => {
    expect(items.filter((i) => i.section === 'agents').every((i) => !i.missing)).toBe(true)
  })
})

describe('file-system errors in plain words', () => {
  const failure = (code: string, path?: string) => Object.assign(new Error(`${code}: raw, mkdir '${path}'`), { code, path })

  it.each([
    ['EACCES', "Kothar doesn't have permission to use /a/b."],
    ['EPERM', "Kothar doesn't have permission to use /a/b."],
    ['ENOENT', "/a/b doesn't exist."],
    ['EROFS', "/a/b is on a disk that can't be written to."],
    ['ENOTDIR', 'Part of /a/b is a file, not a folder.'],
    ['ENOSPC', 'The disk that holds /a/b is full.'],
  ])('%s', (code, sentence) => {
    expect(plainFsError(failure(code, '/a/b'))).toBe(sentence)
  })

  it('names the path given when the error has none, and leaves other errors alone', () => {
    expect(plainFsError(failure('EACCES'), '/typed')).toBe("Kothar doesn't have permission to use /typed.")
    expect(plainFsError(new Error('The path must be absolute: x'), '/typed')).toBeUndefined()
    expect(plainFsError(failure('EWHATEVER', '/a'))).toBeUndefined()
  })

  it('a full disk says what to do, even when the error names no path', () => {
    const full = Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
    expect(messageOf(full)).toBe('Your disk is full. Free some space, then try again.')
    // Linux gives the same code when it's out of file watchers, and an engine's own text stays as it came.
    const watchers = 'ENOSPC: System limit for number of file watchers reached, watch'
    expect(messageOf(Object.assign(new Error(watchers), { code: 'ENOSPC' }))).toBe(watchers)
    expect(messageOf(new Error('claude exited with code 1: Error: spawn ENOSPC'))).toBe('claude exited with code 1: Error: spawn ENOSPC')
  })

  it('the work-folder dialog gets a plain sentence for a folder Kothar can’t create', () => {
    const locked = join(garage, 'locked')
    mkdirSync(locked)
    chmodSync(locked, 0o555)
    const setWorkFolder = (path: unknown) => mkdirSync(String(path), { recursive: true })
    const handle = openProtocol({ setWorkFolder } as unknown as ProtocolDeps)
    const target = join(locked, 'work')
    expect(() => handle({ type: 'workFolder.set', path: target }, () => {})).toThrow(
      `Kothar doesn't have permission to use ${target}. Pick a folder Kothar can write to.`,
    )
    const refuse = () => {
      throw new Error("Use the folder's full path, like ~/Documents/garden")
    }
    expect(() => openProtocol({ setWorkFolder: refuse } as unknown as ProtocolDeps)({ type: 'workFolder.set', path: 'work' }, () => {})).toThrow(
      "Use the folder's full path, like ~/Documents/garden",
    )
  })
})
