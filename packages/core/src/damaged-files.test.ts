// A damaged saved file (cut off by a crash, power cut or full disk) never stops Kothar starting without saying which
// file it is, and never takes the other chats down with it. Damaged files are left as they are, so they can be
// recovered.
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter, type FakeStep } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import { saveChatFile } from './chat-store.ts'
import { openSettings } from './settings-file.ts'
import type { ChatEntry } from './shared.ts'
import { until } from './test-wait.ts'

const at = '2026-01-01T00:00:00.000Z'
const dirs: string[] = []
const cores: Core[] = []
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close(true)))
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})
const tempDir = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-damaged-')))
  dirs.push(dir)
  return dir
}

const waitScript: FakeStep[] = [
  { type: 'tool.started', toolId: 't1', name: 'Bash', kind: 'shell', summary: 'touch x', input: { command: 'touch x' } },
  { type: 'permission', toolId: 't1', name: 'Bash', kind: 'shell', summary: 'touch x', input: { command: 'touch x' }, output: 'created' },
  { type: 'text.completed', text: 'Done' },
]

const start = (garage: string, script: FakeStep[] = []) => {
  const core = openCore({ garage, adapters: [createFakeAdapter(script, 0)], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [] })
  cores.push(core)
  core.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true }, () => {})
  core.handle({ type: 'workFolder.set', path: join(garage, 'work') }, () => {})
  return core
}

const chatDir = (garage: string, id: string) => join(garage, 'chats', id)
const saveChat = (garage: string, id: string, fields: Record<string, unknown> = {}, log: ChatEntry[] = []) => {
  mkdirSync(chatDir(garage, id), { recursive: true })
  const info = { id, name: `Chat ${id}`, folders: [], files: [], engine: 'fake', archived: false, createdAt: at, ...fields }
  writeFileSync(join(chatDir(garage, id), 'chat.json'), JSON.stringify(info, null, 2) + '\n')
  writeFileSync(join(chatDir(garage, id), 'log.jsonl'), log.map((entry) => JSON.stringify(entry) + '\n').join(''))
}
const said = (text: string): ChatEntry => ({ at, type: 'user.message', text }) as ChatEntry
const replied = (text: string): ChatEntry => ({ at, type: 'text.completed', text }) as ChatEntry
const ended: ChatEntry = { at, type: 'turn.completed' } as ChatEntry
const entriesOf = (core: Core, id: string) => core.chats().find((c) => c.id === id)?.entries ?? []
const statusOf = (core: Core, id: string) => core.chats().find((c) => c.id === id)?.status

describe('a cut-off log line', () => {
  it('skips only a half-written last line, keeps its bytes beside the log, and the next append starts clean', () => {
    const garage = tempDir()
    saveChat(garage, 'aaaa0001', {}, [said('hi'), replied('Hello'), ended])
    const log = join(chatDir(garage, 'aaaa0001'), 'log.jsonl')
    const torn = '{"at":"2026-01-01T00:00:01.000Z","type":"text.compl'
    writeFileSync(log, readFileSync(log, 'utf8') + torn)

    const core = start(garage)
    expect(entriesOf(core, 'aaaa0001').map((e) => e.type)).toEqual(['user.message', 'text.completed', 'turn.completed'])
    expect(core.startupProblems()).toEqual([])
    const kept = readdirSync(chatDir(garage, 'aaaa0001')).filter((name) => name.startsWith('log.jsonl.torn-'))
    expect(kept).toHaveLength(1)
    expect(readFileSync(join(chatDir(garage, 'aaaa0001'), kept[0]!), 'utf8')).toBe(torn)
    expect(readFileSync(log, 'utf8').endsWith('}\n')).toBe(true)
  })

  it('gives a last line that only lost its newline one back, so the next entry gets its own line', () => {
    const garage = tempDir()
    saveChat(garage, 'aaaa0001', {}, [said('hi'), ended])
    const log = join(chatDir(garage, 'aaaa0001'), 'log.jsonl')
    writeFileSync(log, readFileSync(log, 'utf8').trimEnd())

    const core = start(garage)
    expect(entriesOf(core, 'aaaa0001')).toHaveLength(2)
    expect(readFileSync(log, 'utf8').endsWith('\n')).toBe(true)
  })

  it('opens a chat whose cut-off write had a later entry land after it, keeping the cut-off part beside the log', () => {
    const garage = tempDir()
    const torn = '{"at":"2026-01-01T00:00:01.000Z","type":"text.compl'
    const lines = [said('hi'), replied('Hello'), ended].map((e) => JSON.stringify(e))
    const log = join(chatDir(garage, 'aaaa0001'), 'log.jsonl')
    saveChat(garage, 'aaaa0001')
    writeFileSync(log, `${lines[0]}\n${torn}${lines[1]}\n${lines[2]}\n`)

    const core = start(garage)
    expect(core.startupProblems()).toEqual([])
    expect(entriesOf(core, 'aaaa0001').map((e) => e.type)).toEqual(['user.message', 'text.completed', 'turn.completed'])
    expect(readFileSync(log, 'utf8')).toBe(lines.map((line) => line + '\n').join(''))
    const kept = readdirSync(chatDir(garage, 'aaaa0001')).filter((name) => name.startsWith('log.jsonl.torn-'))
    expect(kept.map((name) => readFileSync(join(chatDir(garage, 'aaaa0001'), name), 'utf8'))).toEqual([torn])
  })

  it('keeps a whole entry that lost its newline before the next one', () => {
    const garage = tempDir()
    const lines = [said('hi'), replied('Hello'), ended].map((e) => JSON.stringify(e))
    saveChat(garage, 'aaaa0001')
    writeFileSync(join(chatDir(garage, 'aaaa0001'), 'log.jsonl'), `${lines[0]}${lines[1]}\n${lines[2]}\n`)

    const core = start(garage)
    expect(entriesOf(core, 'aaaa0001').map((e) => e.type)).toEqual(['user.message', 'text.completed', 'turn.completed'])
  })

  it('still opens a chat with a cut-off last line when its folder is read-only', () => {
    const garage = tempDir()
    saveChat(garage, 'aaaa0001', {}, [said('hi'), ended])
    const dir = chatDir(garage, 'aaaa0001')
    const log = join(dir, 'log.jsonl')
    writeFileSync(log, readFileSync(log, 'utf8') + '{"at":"2026-01-01T00:00:01.000Z","type":"text.compl')
    chmodSync(log, 0o444)
    chmodSync(dir, 0o555)
    try {
      const core = start(garage)
      expect(core.startupProblems()).toEqual([])
      expect(entriesOf(core, 'aaaa0001').map((e) => e.type)).toEqual(['user.message', 'turn.completed'])
    } finally {
      chmodSync(dir, 0o755)
      chmodSync(log, 0o644)
    }
  })

  it('leaves out a chat with a bad line before its last, names the file, and loads the others', () => {
    const garage = tempDir()
    saveChat(garage, 'aaaa0001', {}, [said('hi'), ended])
    saveChat(garage, 'bbbb0002', {}, [said('fine'), ended])
    const log = join(chatDir(garage, 'aaaa0001'), 'log.jsonl')
    const damaged = `{"at":"${at}","type":"user.mess\n` + readFileSync(log, 'utf8')
    writeFileSync(log, damaged)

    const core = start(garage)
    expect(core.chats().map((c) => c.id)).toEqual(['bbbb0002'])
    // Its chat.json is whole, so the sidebar's row has its name.
    expect(core.damagedSpaces()).toEqual([expect.objectContaining({ id: 'aaaa0001', name: 'Chat aaaa0001', reason: expect.stringContaining(`${log} is damaged at line 1`) })])
    expect(readFileSync(log, 'utf8')).toBe(damaged)
  })
})

describe('a damaged chat.json', () => {
  it('leaves out that chat and its subagents untouched, names the file, and loads the others', () => {
    const garage = tempDir()
    saveChat(garage, 'aaaa0001', {}, [said('hi'), ended])
    saveChat(garage, 'aaaa0002', { parentId: 'aaaa0001', worker: true }, [said('task'), replied('done'), ended])
    saveChat(garage, 'bbbb0002', {}, [said('fine'), ended])
    const file = join(chatDir(garage, 'aaaa0001'), 'chat.json')
    const cut = readFileSync(file, 'utf8').slice(0, 60)
    writeFileSync(file, cut)
    const subagentFiles = readFileSync(join(chatDir(garage, 'aaaa0002'), 'log.jsonl'), 'utf8')

    const core = start(garage)
    expect(core.chats().map((c) => c.id)).toEqual(['bbbb0002'])
    expect(entriesOf(core, 'bbbb0002')).toHaveLength(2)
    // A space isn't a passing toast: it's listed for the sidebar, by the name its file still shows, until it opens.
    expect(core.startupProblems()).toEqual([])
    const [space] = core.damagedSpaces()
    expect(space).toMatchObject({ id: 'aaaa0001', name: 'Chat aaaa0001', dir: chatDir(garage, 'aaaa0001') })
    expect(space!.reason).toContain(`${file} is damaged`)
    expect(readFileSync(file, 'utf8')).toBe(cut)
    // Its subagent isn't taken away for having no lead: it's left with it.
    expect(readFileSync(join(chatDir(garage, 'aaaa0002'), 'log.jsonl'), 'utf8')).toBe(subagentFiles)
  })

  it('calls a space whose name was cut off "Unnamed space", and a damaged subagent alone stays a problem', () => {
    const garage = tempDir()
    saveChat(garage, 'aaaa0001', {}, [said('hi'), ended])
    saveChat(garage, 'aaaa0002', { worker: true, parentId: 'aaaa0001' }, [said('task'), ended])
    saveChat(garage, 'bbbb0002', {}, [said('fine'), ended])
    writeFileSync(join(chatDir(garage, 'bbbb0002'), 'chat.json'), '{"id":"bbbb0002","na')
    const subagent = join(chatDir(garage, 'aaaa0002'), 'chat.json')
    writeFileSync(subagent, readFileSync(subagent, 'utf8').replace(/}\s*$/, ''))

    const core = start(garage)
    expect(core.damagedSpaces().map((s) => [s.id, s.name])).toEqual([['bbbb0002', 'Unnamed space']])
    expect(core.startupProblems()).toEqual([expect.stringContaining(`${subagent} is damaged`)])
    expect(core.chats().map((c) => c.id)).toEqual(['aaaa0001'])
  })

  it('says a message sent to it waits there, in plain words, but not for a space that is gone', () => {
    const garage = tempDir()
    saveChat(garage, 'aaaa0001', {}, [said('hi'), ended])
    writeFileSync(join(chatDir(garage, 'aaaa0001'), 'chat.json'), '{"id":"aaaa0001","name":"Website","na')
    const core = start(garage)
    const refused = (chatId: string) => {
      const replies: unknown[] = []
      core.handle({ type: 'chat.send', chatId, text: 'fix the header', draft: true }, (m) => replies.push(m))
      return replies
    }
    expect(refused('aaaa0001')).toEqual([{
      type: 'chat.refused', chatId: 'aaaa0001', text: 'fix the header', attachments: [], error: '“Website” can’t be opened just now',
      detail: 'Your message wasn’t sent. It waits in the message box there until it opens again.',
    }])
    expect(refused('gone')).toEqual([{ type: 'chat.refused', chatId: 'gone', text: 'fix the header', attachments: [], error: 'Unknown chat "gone"' }])
  })

  it('Try again opens the space and its subagents once its file reads, and says why while it doesn’t', () => {
    const garage = tempDir()
    saveChat(garage, 'aaaa0001', {}, [said('hi'), replied('Hello'), ended])
    saveChat(garage, 'aaaa0002', { parentId: 'aaaa0001', worker: true }, [said('task'), ended])
    const file = join(chatDir(garage, 'aaaa0001'), 'chat.json')
    const whole = readFileSync(file, 'utf8')
    writeFileSync(file, whole.slice(0, 60))
    const core = start(garage)
    const sent: { type: string }[] = []
    core.onMessage((m) => sent.push(m))

    expect(() => core.handle({ type: 'chat.reopen', chatId: 'aaaa0001' }, () => {})).toThrow('Chat aaaa0001 still can’t be opened')
    expect(core.damagedSpaces()).toHaveLength(1)
    expect(core.chats()).toEqual([])
    expect(readFileSync(file, 'utf8')).toBe(whole.slice(0, 60))

    // The user put back a good copy.
    writeFileSync(file, whole)
    core.handle({ type: 'chat.reopen', chatId: 'aaaa0001' }, () => {})
    expect(core.damagedSpaces()).toEqual([])
    expect(core.chats().map((c) => c.id).sort()).toEqual(['aaaa0001', 'aaaa0002'])
    expect(entriesOf(core, 'aaaa0001')).toHaveLength(3)
    expect(sent).toContainEqual({ type: 'spaces.damaged', spaces: [] })
    expect(sent.filter((m) => m.type === 'chat.added')).toHaveLength(2)
    expect(() => core.handle({ type: 'chat.reopen', chatId: 'aaaa0001' }, () => {})).toThrow('already open')
  })
})

describe('a damaged settings.json or accounts file', () => {
  it('stops with an error naming settings.json, and leaves it as it is', () => {
    const garage = tempDir()
    const file = join(garage, 'settings.json')
    writeFileSync(file, '{\n  "engines": {},\n  "workFol')
    expect(() => start(garage)).toThrow(`${file} is damaged`)
    expect(() => start(garage)).toThrow(/Kothar left it as it is/)
    expect(readFileSync(file, 'utf8')).toBe('{\n  "engines": {},\n  "workFol')
  })

  it("stops with an error naming the engine's accounts file, and leaves it as it is", () => {
    const garage = tempDir()
    const file = join(garage, 'accounts', 'fake.json')
    mkdirSync(join(garage, 'accounts'))
    writeFileSync(file, '{"active":"wo')
    expect(() => start(garage)).toThrow(`${file} is damaged`)
    expect(readFileSync(file, 'utf8')).toBe('{"active":"wo')
  })
})

describe('safe saves', () => {
  // A file written in place keeps its inode; one written beside it and renamed over it gets a new one, so a crash
  // midway leaves the old file whole.
  const inode = (file: string) => statSync(file).ino

  it('writes settings.json and chat.json beside the old file and renames them over it, leaving no temp files', () => {
    const garage = tempDir()
    const { settings, save } = openSettings(garage)
    save()
    const settingsFile = join(garage, 'settings.json')
    const before = inode(settingsFile)
    settings.workFolder = '/work'
    save()
    expect(inode(settingsFile)).not.toBe(before)

    saveChat(garage, 'aaaa0001')
    const chatFile = join(chatDir(garage, 'aaaa0001'), 'chat.json')
    const chatBefore = inode(chatFile)
    saveChatFile(chatDir(garage, 'aaaa0001'), { id: 'aaaa0001', name: 'Renamed', folders: [], files: [], engine: 'fake', archived: false, createdAt: at })
    expect(inode(chatFile)).not.toBe(chatBefore)
    expect(JSON.parse(readFileSync(chatFile, 'utf8')).name).toBe('Renamed')
    expect(readdirSync(garage).filter((name) => name.endsWith('.tmp'))).toEqual([])
    expect(readdirSync(chatDir(garage, 'aaaa0001')).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  it("writes an engine's accounts file the same way", () => {
    const garage = tempDir()
    const file = join(garage, 'accounts', 'fake.json')
    mkdirSync(join(garage, 'accounts'))
    writeFileSync(file, JSON.stringify({ active: 'default', accounts: [{ id: 'k1', kind: 'apiKey' }] }))
    const before = inode(file)
    const core = start(garage)
    core.handle({ type: 'account.use', engine: 'fake', accountId: 'k1' }, () => {})
    expect(inode(file)).not.toBe(before)
    expect(JSON.parse(readFileSync(file, 'utf8')).active).toBe('k1')
    expect(readdirSync(join(garage, 'accounts')).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })
})

describe('removing a space while its subagent works', () => {
  it('names the running subagent, not "the running chat"', async () => {
    const garage = tempDir()
    saveChat(garage, 'aaaa0001')
    saveChat(garage, 'aaaa0002', { name: 'Fix the tests', parentId: 'aaaa0001', worker: true })
    const core = start(garage, waitScript)
    core.handle({ type: 'chat.send', chatId: 'aaaa0002', text: 'go' }, () => {})
    await until(() => statusOf(core, 'aaaa0002') === 'waiting')
    expect(statusOf(core, 'aaaa0001')).toBe('idle')

    const expected = 'Stop the subagent "Fix the tests" first: it\'s still working'
    expect(() => core.handle({ type: 'chat.delete', chatId: 'aaaa0001' }, () => {})).toThrow(expected)
    expect(() => core.handle({ type: 'chat.archive', chatId: 'aaaa0001', archived: true }, () => {})).toThrow(expected)
    // The running chat itself still says it plainly.
    expect(() => core.handle({ type: 'chat.delete', chatId: 'aaaa0002' }, () => {})).toThrow('Stop the running chat first')
  })
})
