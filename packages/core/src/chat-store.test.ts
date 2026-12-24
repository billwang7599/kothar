import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it } from 'vitest'
import { appendEntry, openSettings, quitMidTurn, readChat, readLog, rewriteLog, saveChatFile, shareWithStep, seedNewInstall, storedChatIds } from './chat-store.ts'
import { DEFAULT_WORKER_LIMIT, NEW_INSTALL_WORKER_LIMIT, openWorkers } from './workers.ts'
import type { ChatEntry, ChatInfo } from './shared.ts'

const temps: string[] = []
afterEach(() => temps.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const tempDir = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-store-')))
  temps.push(dir)
  return dir
}

const fallback = (id: string): ChatInfo =>
  ({ id, name: id, folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T00:00:00.000Z' }) as ChatInfo
const at = '2026-01-01T00:00:00.000Z'

describe('openSettings', () => {
  it('starts with no engines, and saves the same object it read', () => {
    const garage = tempDir()
    const { settings, save } = openSettings(garage)

    expect(settings.engines).toEqual({})
    expect(existsSync(join(garage, 'settings.json'))).toBe(false)
    settings.workFolder = '/work'
    save()
    expect(openSettings(garage).settings.workFolder).toBe('/work')
  })

  describe('the subagent limit', () => {
    const limitOf = (garage: string) => {
      const { settings, save } = openSettings(garage)
      return openWorkers({ settings, saveSettings: save, broadcast: () => {} }).limit()
    }

    it('starts a new install at 2', () => {
      expect(NEW_INSTALL_WORKER_LIMIT).toBe(2)
      const garage = tempDir()
      seedNewInstall(garage, 'always-ask')
      expect(limitOf(garage)).toBe(2)
      expect(JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8')).workers).toEqual({ limit: 2 })
    })

    it('keeps 4 for an install from before, which saved no limit, without rewriting its settings', () => {
      const garage = tempDir()
      const before = JSON.stringify({ engines: {}, workers: { start: false } })
      writeFileSync(join(garage, 'settings.json'), before)
      seedNewInstall(garage, 'always-ask')
      expect(limitOf(garage)).toBe(DEFAULT_WORKER_LIMIT)
      expect(DEFAULT_WORKER_LIMIT).toBe(4)
      expect(readFileSync(join(garage, 'settings.json'), 'utf8')).toBe(before)
    })

    it('keeps a limit an install saved, and saves one set to either default', () => {
      const garage = tempDir()
      writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: {}, workers: { limit: -1 } }))
      expect(limitOf(garage)).toBe(-1)
      const { settings, save } = openSettings(garage)
      openWorkers({ settings, saveSettings: save, broadcast: () => {} }).set({ limit: NEW_INSTALL_WORKER_LIMIT })
      expect(limitOf(garage)).toBe(NEW_INSTALL_WORKER_LIMIT)
      openWorkers({ settings, saveSettings: save, broadcast: () => {} }).set({ limit: DEFAULT_WORKER_LIMIT })
      expect(JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8')).workers).toEqual({ limit: 4 })
    })
  })
})

describe('old log entries', () => {
  // Logs are append-only history, so entries written before workers and extensions got their names keep the old types.
  it('reads subagent reports and mod notes under their names today', () => {
    const dir = tempDir()
    const lines = [
      { at: 'x', type: 'subagent.report', chatId: 'c2', name: 'Sub', text: 'Done' },
      { at: 'x', type: 'mod.note', mod: 'git', text: 'hi' },
    ]
    writeFileSync(join(dir, 'log.jsonl'), lines.map((l) => JSON.stringify(l) + '\n').join(''))
    expect(readChat(dir, fallback('c1')).entries).toEqual([
      { at: 'x', type: 'worker.report', chatId: 'c2', name: 'Sub', text: 'Done' },
      { at: 'x', type: 'extension.note', extension: 'git', text: 'hi' },
    ])
  })
})

describe('a long log in memory', () => {
  // A tool step's summary is often its command, and a permission request repeats both: read, each text is held once.
  const steps = (count: number) =>
    Array.from({ length: count }, (_, i) => {
      const command = `printf '${String(i).padStart(6, '0')}' && ${'echo long command text; '.repeat(800)}`
      return [
        { at, type: 'tool.started', toolId: `t${i}`, name: 'Bash', kind: 'shell', summary: command, input: { command, description: 'Runs it' } },
        { at, type: 'permission.requested', requestId: `r${i}`, toolId: `t${i}`, name: 'Bash', summary: command, command, input: { command } },
        { at, type: 'tool.completed', toolId: `t${i}`, output: `done ${i}`, isError: false },
      ]
    }).flat()

  it('reads back exactly what was written, and writes it again byte for byte', () => {
    const dir = tempDir()
    const lines = [...steps(3), { at, type: 'user.message', text: 'hi', attachments: [{ path: '/a/b.png', name: 'b.png' }] }]
    const text = lines.map((line) => JSON.stringify(line) + '\n').join('')
    writeFileSync(join(dir, 'log.jsonl'), text)
    const entries = readLog(join(dir, 'log.jsonl'))
    expect(entries).toEqual(lines)
    rewriteLog(dir, entries)
    expect(readFileSync(join(dir, 'log.jsonl'), 'utf8')).toBe(text)
  })

  it('holds a repeated command once rather than five times', () => {
    setFlagsFromString('--expose-gc')
    const gc = () => {
      for (let i = 0; i < 4; i++) (runInNewContext('gc') as () => void)()
    }
    const dir = tempDir()
    // 400 steps of ~20 KB commands: 8 MB of text, held five times over (about 37 MB) unless shared. Written from a
    // function of its own, so none of what was written is still held when the reading is measured.
    const write = () => writeFileSync(join(dir, 'log.jsonl'), steps(400).map((line) => JSON.stringify(line) + '\n').join(''))
    write()
    gc()
    const before = process.memoryUsage().heapUsed
    const entries = readLog(join(dir, 'log.jsonl'))
    gc()
    const held = process.memoryUsage().heapUsed - before
    expect(entries).toHaveLength(1200)
    expect(held).toBeLessThan(16 * 1024 * 1024)
  })

  it('holds the repeated command once for entries added while Kothar runs', () => {
    setFlagsFromString('--expose-gc')
    const gc = () => {
      for (let i = 0; i < 4; i++) (runInNewContext('gc') as () => void)()
    }
    // Each entry parsed on its own, as when it arrives from the engine, so equal texts start as separate strings.
    const lines = steps(400).map((line) => JSON.stringify(line))
    gc()
    const before = process.memoryUsage().heapUsed
    const entries: object[] = []
    for (const line of lines) {
      const entry = JSON.parse(line) as object
      shareWithStep(entries, entry)
      entries.push(entry)
    }
    gc()
    const held = process.memoryUsage().heapUsed - before
    expect(entries.map((entry) => JSON.stringify(entry))).toEqual(lines)
    expect(held).toBeLessThan(16 * 1024 * 1024)
  })
})

describe('chat files', () => {
  it('writes chat.json and reads it back', () => {
    const dir = tempDir()
    saveChatFile(dir, { ...fallback('c1'), name: 'Renamed' })
    const read = readChat(dir, fallback('c1'))
    expect(read.info.name).toBe('Renamed')
    expect(read.resave).toBe(false)
  })

  it('drops the old per-chat switches from a chat.json, asking for it to be written again', () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'chat.json'), JSON.stringify({ ...fallback('c1'), context: { '/a.md': false } }))
    const read = readChat(dir, fallback('c1'))
    expect(read.info).not.toHaveProperty('context')
    expect(read.resave).toBe(true)
  })

  it('makes a missing chat’s folder and asks for its chat.json to be written', () => {
    const dir = join(tempDir(), 'new')
    const read = readChat(dir, fallback('new'))

    expect(existsSync(dir)).toBe(true)
    expect(read).toEqual({ info: fallback('new'), entries: [], resave: true })
  })

  it('reads the log in order', () => {
    const dir = tempDir()
    saveChatFile(dir, fallback('c1'))
    const entries: ChatEntry[] = [
      { at, type: 'user.message', text: 'hi' } as ChatEntry,
      { at, type: 'turn.completed' } as ChatEntry,
    ]
    entries.forEach((entry) => appendEntry(dir, entry))

    expect(readChat(dir, fallback('c1')).entries).toEqual(entries)
  })

  it('gives an extension’s own chat its declared name and no folders or files', () => {
    const dir = tempDir()
    saveChatFile(dir, { ...fallback('main'), name: 'Old', folders: ['/x'] })

    const { info, resave } = readChat(dir, fallback('main'), { name: 'Home', extension: 'home' })

    expect(info).toMatchObject({ name: 'Home', extension: 'home', folders: [], files: [] })
    expect(resave).toBe(true)
  })

  it('keeps a parentId only on a worker', () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'chat.json'), JSON.stringify({ ...fallback('c1'), parentId: 'p' }))

    const { info, resave } = readChat(dir, fallback('c1'))

    expect(info.parentId).toBeUndefined()
    expect(resave).toBe(true)
  })

  it('lists only folders with a chat.json', () => {
    const chats = tempDir()
    mkdirSync(join(chats, 'a'))
    writeFileSync(join(chats, 'a', 'chat.json'), '{}')
    mkdirSync(join(chats, 'empty'))

    expect(storedChatIds(chats)).toEqual(['a'])
  })
})

describe('quitMidTurn', () => {
  const entry = (type: string) => ({ at, type }) as ChatEntry

  it('is true when the log stops inside a turn or on a message nothing answered', () => {
    expect(quitMidTurn([entry('turn.started'), entry('text.completed')])).toBe(true)
    expect(quitMidTurn([entry('user.message')])).toBe(true)
    expect(quitMidTurn([entry('worker.report')])).toBe(true)
  })

  it('is false once the turn ended, or for an empty log', () => {
    expect(quitMidTurn([])).toBe(false)
    expect(quitMidTurn([entry('user.message'), entry('turn.started'), entry('turn.completed')])).toBe(false)
    expect(quitMidTurn([entry('turn.started'), entry('session.ended')])).toBe(false)
  })

  it('is false for a quiet worker’s report shown after the turn ended, which starts no turn', () => {
    const shown = { at, type: 'worker.report', text: 'Found it', chatId: 'abc', name: 'Research', quiet: true } as ChatEntry
    expect(quitMidTurn([entry('user.message'), entry('turn.started'), entry('turn.completed'), shown])).toBe(false)
  })
})
