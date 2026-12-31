// Saves that don't hold the main thread for the disk (safe-save.ts writeFileLater) stay as safe as the ones that do:
// never half a file, never an older one over a newer one, seen by whoever reads next, and in place before Kothar quits.
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FakeStep } from './adapters/fake.ts'
import type { Core } from './core.ts'
import type { CoreMessage } from './shared.ts'
import { until } from './test-wait.ts'

// The disk: background flushes wait while held, each let go (or failed) by the test. Blocking ones are counted.
const disk = vi.hoisted(() => ({
  held: false,
  waiting: [] as ((error?: Error) => void)[],
  running: 0,
  blocking: 0,
  failBlocking: undefined as Error | undefined,
  did: [] as string[],
}))
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  const fsync = ((fd: number, then: (error: Error | null) => void) => {
    disk.running++
    const done = (error: Error | null) => {
      then(error)
      disk.running--
    }
    const go = (error?: Error) => {
      if (error) return done(error)
      fs.fsync(fd, (failure) => {
        disk.did.push('flushed')
        done(failure)
      })
    }
    if (disk.held) disk.waiting.push(go)
    else go()
  }) as typeof fs.fsync
  const fsyncSync = ((fd: number) => {
    disk.blocking++
    if (disk.failBlocking) throw disk.failBlocking
    fs.fsyncSync(fd)
  }) as typeof fs.fsyncSync
  const renameSync = ((from: string, to: string) => {
    fs.renameSync(from, to)
    disk.did.push('renamed')
  }) as typeof fs.renameSync
  const changed = { fsync, fsyncSync, renameSync }
  return { ...fs, default: { ...fs, ...changed }, ...changed }
})
const { landSaves, savedFile, writeFileAtomic, writeFileLater } = await import('./safe-save.ts')
const { storageAt } = await import('./extension-host.ts')
const { openCore } = await import('./core.ts')
const { createFakeAdapter } = await import('./adapters/fake.ts')
const { sandboxingMachine } = await import('./adapters/test-machine.ts')

const FULL = () => Object.assign(new Error('ENOSPC: no space left on device, fsync'), { code: 'ENOSPC' })
const letGo = () => disk.waiting.splice(0).forEach((go) => go())
const dirs: string[] = []
const cores: Core[] = []
afterEach(async () => {
  disk.held = false
  disk.failBlocking = undefined
  letGo()
  await Promise.all(cores.splice(0).map((core) => core.close(true)))
  landSaves()
  // A flush still running takes one of the two places the next test's saves need.
  await until(() => disk.running === 0)
  disk.did = []
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})
const folder = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-save-later-')))
  dirs.push(dir)
  return dir
}
const text = (file: string) => readFileSync(file, 'utf8')

describe('writeFileLater', () => {
  it('returns with the old file whole, and renames only once the new one is flushed', async () => {
    const dir = folder()
    const file = join(dir, 'f')
    writeFileSync(file, 'old')
    disk.held = true
    const before = disk.blocking
    const landed = vi.fn()
    writeFileLater(file, 'new', { landed })
    // What a crash now would leave.
    expect(text(file)).toBe('old')
    expect(disk.blocking).toBe(before)
    disk.did = []
    letGo()
    await until(() => landed.mock.calls.length > 0)
    expect(disk.did).toEqual(['flushed', 'renamed'])
    expect(text(file)).toBe('new')
    expect(readdirSync(dir)).toEqual(['f'])
  })

  it('lands saves of one file in order, and skips one that a newer save replaced while it waited', async () => {
    const dir = folder()
    const file = join(dir, 'f')
    disk.held = true
    const landed: string[] = []
    for (const next of ['one', 'two', 'three']) writeFileLater(file, next, { landed: () => landed.push(text(file)) })
    // One flush at a time for a file, so a newer one can't finish first.
    expect(disk.waiting).toHaveLength(1)
    letGo()
    await until(() => disk.waiting.length === 1)
    expect(text(file)).toBe('one')
    letGo()
    await until(() => landed.length === 2)
    expect(landed).toEqual(['one', 'three'])
    expect(readdirSync(dir)).toEqual(['f'])
  })

  it('never lands over a blocking save made after it', async () => {
    const dir = folder()
    const file = join(dir, 'f')
    disk.held = true
    writeFileLater(file, 'older')
    writeFileLater(file, 'old')
    writeFileAtomic(file, 'newest')
    disk.held = false
    letGo()
    // A later save of another file takes its turn after both.
    const landed = vi.fn()
    writeFileLater(join(dir, 'g'), 'g', { landed })
    await until(() => landed.mock.calls.length > 0)
    expect(text(file)).toBe('newest')
    expect(readdirSync(dir)).toEqual(['f', 'g'])
  })

  it('leaves the older save alone when a blocking one fails', async () => {
    const file = join(folder(), 'f')
    disk.held = true
    const landed = vi.fn()
    writeFileLater(file, 'older', { landed })
    disk.failBlocking = FULL()
    expect(() => writeFileAtomic(file, 'newer')).toThrow(/ENOSPC/)
    letGo()
    await until(() => landed.mock.calls.length > 0)
    expect(text(file)).toBe('older')
  })

  it('keeps the old file, says so and leaves no temp file when the flush fails', async () => {
    const dir = folder()
    const file = join(dir, 'f')
    writeFileSync(file, 'old')
    disk.held = true
    const failed = vi.fn()
    const landed = vi.fn()
    writeFileLater(file, 'new', { failed, landed })
    disk.waiting.splice(0).forEach((go) => go(FULL()))
    expect(failed).toHaveBeenCalledOnce()
    expect(landed).not.toHaveBeenCalled()
    expect(text(file)).toBe('old')
    expect(readdirSync(dir)).toEqual(['f'])
  })

  it('says so, and never throws where nobody can catch it, when the folder turned read-only meanwhile', async () => {
    const dir = folder()
    const file = join(dir, 'f')
    writeFileSync(file, 'old')
    disk.held = true
    const failed = vi.fn()
    writeFileLater(file, 'new', { failed })
    chmodSync(dir, 0o555)
    try {
      letGo()
      await until(() => failed.mock.calls.length > 0)
      expect(text(file)).toBe('old')
    } finally {
      chmodSync(dir, 0o755)
    }
  })

  it('says nothing of a failed save when a newer one is on its way', async () => {
    const file = join(folder(), 'f')
    disk.held = true
    const failed = vi.fn()
    const landed = vi.fn()
    writeFileLater(file, 'one', { failed })
    writeFileLater(file, 'two', { landed })
    disk.waiting.splice(0).forEach((go) => go(FULL()))
    letGo()
    await until(() => landed.mock.calls.length > 0)
    expect(failed).not.toHaveBeenCalled()
    expect(text(file)).toBe('two')
  })

  it('throws at once when the text itself can’t be written, leaving nothing behind', () => {
    const dir = folder()
    expect(() => writeFileLater(join(dir, 'gone', 'f'), 'x')).toThrow(/ENOENT/)
    expect(readdirSync(dir)).toEqual([])
  })

  it.each([0o600, 0o666])('keeps the file’s permission bits (%o)', async (mode) => {
    const file = join(folder(), 'f')
    writeFileSync(file, '')
    chmodSync(file, mode)
    const landed = vi.fn()
    writeFileLater(file, 'x', { landed })
    await until(() => landed.mock.calls.length > 0)
    expect(statSync(file).mode & 0o777).toBe(mode)
  })

  it('flushes at most two at once, so other file work still gets a thread', async () => {
    const dir = folder()
    disk.held = true
    let landed = 0
    for (let i = 0; i < 5; i++) writeFileLater(join(dir, `f${i}`), 'x', { landed: () => landed++ })
    for (const done of [2, 4, 5]) {
      expect(disk.waiting).toHaveLength(Math.min(2, 5 - landed))
      letGo()
      await until(() => landed === done)
    }
  })

  it('lands what waits, and what is being flushed, when asked', async () => {
    const dir = folder()
    const [a, b] = [join(dir, 'a'), join(dir, 'b')]
    disk.held = true
    writeFileLater(a, 'one')
    writeFileLater(a, 'two')
    writeFileLater(b, 'b')
    landSaves(dir)
    expect([text(a), text(b)]).toEqual(['two', 'b'])
    // The flush that was running ends after its file is in place, and changes nothing.
    letGo()
    const landed = vi.fn()
    disk.held = false
    writeFileLater(join(dir, 'c'), 'c', { landed })
    await until(() => landed.mock.calls.length > 0)
    expect([text(a), text(b)]).toEqual(['two', 'b'])
    expect(readdirSync(dir)).toEqual(['a', 'b', 'c'])
  })

  it('is in place even when the process exits at once', () => {
    const file = join(folder(), 'f')
    const module = JSON.stringify(new URL('./safe-save.ts', import.meta.url).href)
    execFileSync(process.execPath, ['--input-type=module', '-e', `import { writeFileLater } from ${module}; for (const t of ['one', 'two', 'three']) writeFileLater(${JSON.stringify(file)}, t); process.exit(0)`])
    expect(text(file)).toBe('three')
  })
})

describe("an extension's storage with { later: true }", () => {
  const held = () => {
    const dir = folder()
    const storage = storageAt(dir, 'test files')
    storage.write('f', 'old')
    disk.held = true
    storage.write('f', 'newer', { later: true })
    expect(text(join(dir, 'f'))).toBe('old')
    return { dir, storage }
  }
  it('reads back what was just written', () => {
    expect(held().storage.read('f')).toBe('newer')
  })
  it('lists it at its new size, with no temp file', () => {
    expect(held().storage.list()).toEqual([{ name: 'f', size: 5 }])
  })
  it('appends after it', () => {
    const { dir, storage } = held()
    storage.append('f', '+')
    letGo()
    expect(text(join(dir, 'f'))).toBe('newer+')
  })
  it('never brings back a file removed since', async () => {
    const { dir, storage } = held()
    storage.remove('f')
    expect(storage.read('f')).toBeUndefined()
    disk.held = false
    letGo()
    const landed = vi.fn()
    writeFileLater(join(dir, 'g'), 'g', { landed })
    await until(() => landed.mock.calls.length > 0)
    expect(readdirSync(dir)).toEqual(['g'])
  })
  it('waits for the disk without it', () => {
    const { dir, storage } = held()
    storage.write('f', 'newest')
    expect(text(join(dir, 'f'))).toBe('newest')
  })
})

describe("a chat's end-of-turn save", () => {
  const at = '2026-01-01T00:00:00.000Z'
  const reply: FakeStep[] = [{ type: 'text.completed', text: 'Done' }]
  const open = (garage: string) => {
    const core = openCore({ garage, adapters: [createFakeAdapter(reply, 0)], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [] })
    cores.push(core)
    const errors: string[] = []
    core.onMessage((message: CoreMessage) => void (message.type === 'error' && errors.push(message.message)))
    return { core, errors }
  }
  // A space that has had one turn, so its work folder is saved, on a disk that holds flushes from here on.
  const start = async () => {
    const garage = folder()
    const dir = join(garage, 'chats', 'aaaa0001')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'chat.json'), JSON.stringify({ id: 'aaaa0001', name: 'Space', folders: [], files: [], engine: 'fake', archived: false, createdAt: at }))
    writeFileSync(join(dir, 'log.jsonl'), '')
    const { core, errors } = open(garage)
    core.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true }, () => {})
    core.handle({ type: 'workFolder.set', path: join(garage, 'work') }, () => {})
    const chat = () => core.chats().find((c) => c.id === 'aaaa0001')
    const saved = () => JSON.parse(text(join(dir, 'chat.json')))
    let turns = 0
    const turn = async () => {
      core.handle({ type: 'chat.send', chatId: 'aaaa0001', text: 'go' }, () => {})
      turns++
      await until(() => chat()!.status === 'idle' && chat()!.entries.filter((e) => e.type === 'turn.completed').length === turns)
    }
    await turn()
    await until(() => saved().doneAt !== undefined && saved().doneAt === chat()!.doneAt)
    disk.held = true
    return { garage, dir, core, errors, chat, saved, turn }
  }

  it('never makes the main thread wait for the disk', async () => {
    const { turn, chat, saved } = await start()
    const before = disk.blocking
    const was = saved().doneAt
    await turn()
    expect(disk.blocking).toBe(before)
    expect(saved().doneAt).toBe(was)
    disk.held = false
    letGo()
    await until(() => saved().doneAt === chat()!.doneAt)
  })

  it('is in place once Kothar has quit, and the next start reads it', async () => {
    const { garage, core, turn, chat, saved } = await start()
    await turn()
    const { doneAt } = chat()!
    expect(saved().doneAt).not.toBe(doneAt)
    cores.splice(cores.indexOf(core), 1)
    await core.close()
    expect(saved().doneAt).toBe(doneAt)
    expect(open(garage).core.chats().find((c) => c.id === 'aaaa0001')!.doneAt).toBe(doneAt)
  })

  it('is in place as soon as Kothar starts quitting, before it waits for anything', async () => {
    const { core, turn, chat, saved } = await start()
    await turn()
    const closing = core.close()
    expect(saved().doneAt).toBe(chat()!.doneAt)
    await closing
  })

  it('says so when a save waiting at the quit can’t be made, after trying once more', async () => {
    const { core, errors, turn, chat, saved } = await start()
    await turn()
    disk.failBlocking = FULL()
    const closing = core.close()
    expect(errors).toHaveLength(1)
    disk.failBlocking = undefined
    await closing
    expect(saved().doneAt).toBe(chat()!.doneAt)
  })

  it('never undoes a change saved after it', async () => {
    const { core, turn, chat, saved } = await start()
    await turn()
    core.handle({ type: 'chat.rename', chatId: 'aaaa0001', name: 'Renamed' }, () => {})
    disk.held = false
    letGo()
    await turn()
    await until(() => saved().doneAt === chat()!.doneAt)
    expect(saved().name).toBe('Renamed')
  })

  it('tells the user once when the disk fails it, and goes with the next save that works', async () => {
    const { errors, turn, chat, saved } = await start()
    await turn()
    const { doneAt } = chat()!
    disk.failBlocking = FULL()
    disk.waiting.splice(0).forEach((go) => go(FULL()))
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatch(/^Your disk is full, so "Space" isn't saved yet\. /)
    // Still failing: not told again, and nothing lost.
    await turn()
    expect(errors).toHaveLength(1)
    expect(saved().doneAt).not.toBe(doneAt)

    // Working again: the next message brings what couldn't be saved with it, and that turn's own save still waits.
    disk.failBlocking = undefined
    const missed = chat()!.doneAt
    await turn()
    expect(saved().doneAt).toBe(missed)
    expect(errors).toHaveLength(1)
  })

  it('never brings back the folder of a space deleted meanwhile, nor reports it', async () => {
    const { core, dir, errors, turn } = await start()
    await turn()
    core.handle({ type: 'chat.create', name: 'Another' }, () => {})
    core.handle({ type: 'chat.delete', chatId: 'aaaa0001' }, () => {})
    disk.held = false
    letGo()
    const landed = vi.fn()
    writeFileLater(join(folder(), 'f'), 'x', { landed })
    await until(() => landed.mock.calls.length > 0)
    expect(existsSync(dir)).toBe(false)
    expect(errors).toEqual([])
  })

  it('stops the next turn when the folder was removed under it', async () => {
    const { core, dir, chat, turn } = await start()
    await turn()
    rmSync(dir, { recursive: true, force: true })
    disk.held = false
    letGo()
    expect(() => core.handle({ type: 'chat.send', chatId: 'aaaa0001', text: 'go' }, () => {})).toThrow(/ENOENT/)
    expect(chat()?.status ?? 'idle').toBe('idle')
    const file = join(dir, 'chat.json')
    await until(() => savedFile(file) === file)
    expect(existsSync(dir)).toBe(false)
  })
})
