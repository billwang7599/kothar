// The user's global instructions (AGENTS.md), a project's own and attached files, when one is there but can't be read just now: never written over, and
// both the window and agents are told, rather than taking it for empty.
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Chat } from './chat.ts'
import { openContext } from './context.ts'
import { contextTextOf } from './instructions.ts'

const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const RULES = '- Never merge.\n- Use pnpm.\n'

function open(linkedInstructions: string[] = [], attached: { folders?: string[]; files?: string[] } = {}) {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-unread-')))
  dirs.push(garage)
  const kind = attached.folders || attached.files ? {} : { extension: 'home' }
  const chat = { info: { id: 'c1', ...kind, folders: [], files: [], ...attached } } as unknown as Chat
  const broadcast = vi.fn()
  const context = openContext({
    garage,
    home: garage,
    settings: { linkedInstructions },
    broadcast,
    chainOf: () => [chat],
    familyOf: () => [chat],
    extensionsOf: () => ({ type: 'chat.extensions' }),
  } as unknown as Parameters<typeof openContext>[0])
  return { garage, file: join(garage, 'AGENTS.md'), chat, context, broadcast }
}

describe.skipIf(process.getuid?.() === 0)('a global AGENTS.md that can’t be read just now', () => {
  it.each([
    ['a line added', (c: ReturnType<typeof open>['context']) => c.addInstruction('New rule')],
    ['a block from an old agent', (c: ReturnType<typeof open>['context']) => c.appendInstructions('## About me\nI like tea.')],
    ['a save over the empty text a window was given', (c: ReturnType<typeof open>['context']) => c.writeInstructions('New text', '')],
    ['a save with no base', (c: ReturnType<typeof open>['context']) => c.writeInstructions('New text')],
  ])('keeps every byte: %s is refused in plain words', (_, write) => {
    const { file, garage, context, broadcast } = open()
    writeFileSync(file, RULES)
    chmodSync(file, 0)
    expect(() => write(context)).toThrow(`Kothar can't read ${file} just now, so it left it as it is.`)
    chmodSync(file, 0o600)
    expect(readFileSync(file, 'utf8')).toBe(RULES)
    expect(readdirSync(garage)).toEqual(['AGENTS.md'])
    expect(broadcast).not.toHaveBeenCalled()
    // It reads again, and saves work at once.
    write({ ...context, writeInstructions: (text) => context.writeInstructions(text, RULES) })
    expect(readFileSync(file, 'utf8')).not.toBe(RULES)
  })

  it('through a link into a dotfiles folder: neither the link nor the file changes, even when the folder is closed', () => {
    const { file, garage, context } = open()
    const dotfiles = join(garage, 'dotfiles')
    mkdirSync(dotfiles)
    writeFileSync(join(dotfiles, 'AGENTS.md'), RULES)
    symlinkSync(join(dotfiles, 'AGENTS.md'), file)
    chmodSync(dotfiles, 0)
    try {
      expect(() => context.addInstruction('New rule')).toThrow(/can't read/)
      expect(context.globalInstructions()).toBeUndefined()
    } finally {
      chmodSync(dotfiles, 0o700)
    }
    expect(readFileSync(file, 'utf8')).toBe(RULES)
    context.addInstruction('New rule')
    expect(lstatSync(file).isSymbolicLink()).toBe(true)
    expect(readFileSync(join(dotfiles, 'AGENTS.md'), 'utf8')).toBe(`${RULES}- New rule\n`)
  })

  it('isn’t given to Settings as empty text, and agents are told they work without it', () => {
    const { file, chat, context, broadcast } = open()
    writeFileSync(file, RULES)
    chmodSync(file, 0)
    expect(context.globalInstructions()).toBeUndefined()
    const items = context.contextItems(chat)
    expect(items).toEqual([expect.objectContaining({ path: file, text: '', unreadable: true })])
    expect(contextTextOf(items)).toEqual([expect.stringContaining(`${file}, but Kothar can't read that file just now`)])
    // The next turn after it reads again tells the windows.
    chmodSync(file, 0o600)
    context.refreshMissing(chat)
    expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({ type: 'chat.context', items: [expect.objectContaining({ text: RULES })] }))
    expect(context.globalInstructions()).toEqual({ path: file, text: RULES })
  })

  it('a file linked from another app that can’t be read is told to agents too', () => {
    const other = open().file
    writeFileSync(other, RULES)
    chmodSync(other, 0)
    const { chat, context } = open([other])
    expect(contextTextOf(context.contextItems(chat))).toEqual([expect.stringContaining(other)])
  })

  it('a file linked from another app in a folder that can’t be looked in isn’t called gone', () => {
    const { garage: closed, file: other } = open()
    writeFileSync(other, RULES)
    const { chat, context } = open([other])
    chmodSync(closed, 0)
    try {
      expect(context.contextItems(chat)).toEqual([expect.anything(), expect.objectContaining({ path: other, unreadable: true })])
    } finally {
      chmodSync(closed, 0o700)
    }
  })
})

describe.skipIf(process.getuid?.() === 0)('what a chat’s folders and files hold, when it can’t be read just now', () => {
  const folder = () => open().garage
  const told = (attached: { folders?: string[]; files?: string[] }) => {
    const { chat, context } = open([], attached)
    return contextTextOf(context.contextItems(chat))
  }

  it('agents are told once of a project’s AGENTS.md, and still get its other instruction files', () => {
    const project = folder()
    const agents = join(project, 'AGENTS.md')
    writeFileSync(agents, RULES)
    chmodSync(agents, 0)
    symlinkSync(agents, join(project, 'CLAUDE.md'))
    writeFileSync(join(project, 'GEMINI.md'), 'Use tabs.')
    expect(told({ folders: [project] })).toEqual([expect.stringContaining(`${agents} holds this project's instructions, but Kothar can't read`), 'Use tabs.'])
    chmodSync(agents, 0o600)
    expect(told({ folders: [project] })).toEqual([RULES.trim(), 'Use tabs.'])
  })

  it('two that can’t be read, or one beside an empty one, aren’t taken for copies of each other', () => {
    const project = folder()
    const at = (name: string) => join(project, name)
    writeFileSync(at('AGENTS.md'), '')
    for (const name of ['CLAUDE.md', 'GEMINI.md']) {
      writeFileSync(at(name), name)
      chmodSync(at(name), 0)
    }
    expect(told({ folders: [project] })).toEqual([expect.stringContaining(at('CLAUDE.md')), expect.stringContaining(at('GEMINI.md'))])
  })

  it('a project’s AGENTS.md that links into a folder that can’t be looked in is told too', () => {
    const [project, closed] = [folder(), folder()]
    writeFileSync(join(closed, 'rules.md'), RULES)
    symlinkSync(join(closed, 'rules.md'), join(project, 'AGENTS.md'))
    chmodSync(closed, 0)
    try {
      expect(told({ folders: [project] })).toEqual([expect.stringContaining(join(project, 'AGENTS.md'))])
    } finally {
      chmodSync(closed, 0o700)
    }
  })

  it('agents are told of an attached file, rather than given it as empty', () => {
    const file = join(folder(), 'notes.txt')
    writeFileSync(file, 'Notes')
    chmodSync(file, 0)
    expect(told({ files: [file] })).toEqual([expect.stringContaining(`The user attached ${file}, but Kothar can't read`)])
    chmodSync(file, 0o600)
    expect(told({ files: [file] })).toEqual([`<file path="${file}">\nNotes\n</file>`])
  })

  it('the window hears of both once they read again, at the next turn', () => {
    const project = folder()
    const [agents, file] = [join(project, 'AGENTS.md'), join(project, 'notes.txt')]
    for (const path of [agents, file]) {
      writeFileSync(path, RULES)
      chmodSync(path, 0)
    }
    const { chat, context, broadcast } = open([], { folders: [project], files: [file] })
    const items = () => broadcast.mock.lastCall![0].items.slice(1)
    context.contextItems(chat)
    context.refreshMissing(chat)
    expect(items()).toMatchObject([{ instructions: [{ unreadable: true }] }, { unreadable: true }])
    for (const path of [agents, file]) chmodSync(path, 0o600)
    context.refreshMissing(chat)
    expect(items()).toMatchObject([{ instructions: [{ text: RULES }] }, { text: RULES }])
    // Heard once: nothing is sent at the turns after it.
    broadcast.mockClear()
    context.refreshMissing(chat)
    expect(broadcast).not.toHaveBeenCalled()
  })

  it('nothing is said of files that are empty or not there', () => {
    const project = folder()
    symlinkSync(join(project, 'gone.md'), join(project, 'CLAUDE.md'))
    writeFileSync(join(project, 'AGENTS.md'), '')
    expect(told({ folders: [project], files: [join(project, 'gone.txt')] })).toEqual([])
  })
})

it('no global AGENTS.md is simply empty, and agents hear nothing of it', () => {
  const { file, chat, context } = open()
  expect(context.globalInstructions()).toEqual({ path: file, text: '' })
  expect(contextTextOf(context.contextItems(chat))).toEqual([])
  context.addInstruction('First rule')
  expect(readFileSync(file, 'utf8')).toBe('- First rule\n')
})
