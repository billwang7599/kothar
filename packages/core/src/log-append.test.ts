// A write to a chat's log that fails part way (a full disk) leaves no half line behind: the log is cut back to where it
// ended, so the next append that works starts on a line of its own and the chat still opens.
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatEntry } from './shared.ts'

// While room is set, the disk holds that many more bytes and then is full.
const disk = vi.hoisted(() => ({ room: undefined as number | undefined }))
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  const full = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
  const writeSync = ((fd: number, data: Buffer | string, ...rest: unknown[]) => {
    if (disk.room === undefined || typeof data === 'string') return (fs.writeSync as (...a: unknown[]) => number)(fd, data, ...rest)
    if (disk.room === 0) throw full()
    const offset = typeof rest[0] === 'number' ? rest[0] : 0
    const wrote = fs.writeSync(fd, data, offset, Math.min(disk.room, data.length - offset))
    disk.room -= wrote
    return wrote
  }) as typeof fs.writeSync
  return { ...fs, default: { ...fs, writeSync }, writeSync }
})
const { appendEntries, readLog } = await import('./chat-store.ts')

const dirs: string[] = []
afterEach(() => {
  disk.room = undefined
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})
const at = '2026-01-01T00:00:00.000Z'
const said = (text: string): ChatEntry => ({ at, type: 'user.message', text }) as ChatEntry

describe('appendEntries', () => {
  it('cuts a write the disk filled part way through back off, so the next append starts clean', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-append-')))
    dirs.push(dir)
    const log = join(dir, 'log.jsonl')
    writeFileSync(log, JSON.stringify(said('one')) + '\n')
    const before = readFileSync(log, 'utf8')

    disk.room = 10
    expect(() => appendEntries(dir, [said('two')])).toThrow('ENOSPC')
    expect(readFileSync(log, 'utf8')).toBe(before)

    disk.room = undefined
    appendEntries(dir, [said('three')])
    expect(readLog(log).map((e) => (e.type === 'user.message' ? e.text : e.type))).toEqual(['one', 'three'])
  })
})
