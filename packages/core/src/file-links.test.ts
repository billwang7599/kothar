import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { until } from './test-wait.ts'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import type { Chat } from './chat.ts'
import { openCore } from './core.ts'
import { appLaunch, customLaunch, editorLaunch, installedEditors, isCodeFile, splitCommand, systemLaunch } from './editors.ts'
import { openFileLinks } from './file-links.ts'
import type { CoreMessage, Machine, OpenWith } from './shared.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function tempDir() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-file-links-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const touch = (path: string) => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, '')
}

describe('editors', () => {
  const home = '/Users/me'
  const installed = new Set([
    '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
    '/Users/me/Applications/Zed.app/Contents/MacOS/cli',
  ])
  const exists = (path: string) => installed.has(path)

  it('lists the editors installed in either Applications folder, on macOS only', () => {
    expect(installedEditors('darwin', home, exists)).toEqual([
      { id: 'vscode', name: 'Visual Studio Code' },
      { id: 'zed', name: 'Zed' },
    ])
    expect(installedEditors('linux', home, exists)).toEqual([])
  })

  it("opens at the line with each editor's own tool, and the system's app without one", () => {
    const spot = { file: '/a/b.ts', line: 52, col: 3 }
    const at = (choice?: string) => editorLaunch(spot, { choice, platform: 'darwin', home, exists })
    expect(at('vscode')).toEqual({
      command: '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
      args: ['-g', '/a/b.ts:52:3'],
    })
    expect(at('zed')).toEqual({ command: '/Users/me/Applications/Zed.app/Contents/MacOS/cli', args: ['/a/b.ts:52:3'] })
    expect(at()).toEqual({ command: 'open', args: ['/a/b.ts'] })
    expect(at('system')).toEqual({ command: 'open', args: ['/a/b.ts'] })
    expect(() => at('cursor')).toThrow("Couldn't find Cursor. Is it installed?")
    expect(editorLaunch({ file: '/a/b.ts' }, { choice: 'vscode', platform: 'darwin', home, exists }).args).toEqual(['/a/b.ts'])
    expect(editorLaunch(spot, { choice: 'vscode', platform: 'linux', home, exists })).toEqual({ command: 'xdg-open', args: ['/a/b.ts'] })
  })

  it('fills a custom command without a shell, adding the file when the command never names it', () => {
    expect(customLaunch('nvim-open "+{line}" {file}', { file: '/a b/c.ts', line: 4 })).toEqual({
      command: 'nvim-open',
      args: ['+4', '/a b/c.ts'],
    })
    expect(customLaunch('idea --line {line}', { file: '/x.ts' })).toEqual({ command: 'idea', args: ['--line', '1', '/x.ts'] })
    expect(splitCommand(`a 'b c' "d\\"e" f\\ g ''`)).toEqual(['a', 'b c', 'd"e', 'f g', ''])
    expect(() => splitCommand('a "b')).toThrow('unclosed quote')
    expect(() => customLaunch('  ', { file: '/x' })).toThrow('Set a command')
  })

  it('counts source, docs, data, configs and dotfiles as code or text, and sniffs files with no extension', () => {
    const text = () => new TextEncoder().encode('#!/bin/sh\necho hi\n')
    const binary = () => new Uint8Array([0xcf, 0xfa, 0xed, 0xfe, 0, 0, 0, 1])
    for (const file of ['/a/b.ts', '/a/B.PY', '/a/README.md', '/a/x.json', '/a/c.yaml', '/a/Cargo.toml', '/a/n.txt', '/a/Makefile', '/a/Dockerfile', '/a/.env.local', '/a/.eslintrc.json']) {
      expect(isCodeFile(file, binary), file).toBe(true)
    }
    for (const file of ['/a/doc.pdf', '/a/pic.png', '/a/report.docx', '/a/clip.mov', '/a/sheet.xlsx', '/a/app.zip']) {
      expect(isCodeFile(file, text), file).toBe(false)
    }
    expect(isCodeFile('/a/bin/deploy', text)).toBe(true)
    expect(isCodeFile('/a/.gitignore', text)).toBe(true)
    expect(isCodeFile('/a/bin/tool', binary)).toBe(false)
    expect(isCodeFile('/a/.DS_Store', binary)).toBe(false)
  })
})

describe('open with', () => {
  it("opens an app by path, an editor Kothar knows at the line through that app's own tool", () => {
    const apps = new Set(['/Applications/Obsidian.app', '/Opt/Cursor.app', '/Opt/Cursor.app/Contents/Resources/app/bin/cursor'])
    const exists = (path: string) => apps.has(path)
    const spot = { file: '/a/b.md', line: 7 }
    expect(appLaunch(spot, '/Applications/Obsidian.app', { platform: 'darwin', exists })).toEqual({
      command: 'open',
      args: ['-a', '/Applications/Obsidian.app', '/a/b.md'],
    })
    expect(appLaunch(spot, '/Opt/Cursor.app', { platform: 'darwin', exists })).toEqual({
      command: '/Opt/Cursor.app/Contents/Resources/app/bin/cursor',
      args: ['-g', '/a/b.md:7'],
    })
    expect(() => appLaunch(spot, '/Applications/Gone.app', { platform: 'darwin', exists })).toThrow("Couldn't find Gone")
    expect(appLaunch(spot, '/Applications/Obsidian.app', { platform: 'linux', exists })).toEqual({ command: 'xdg-open', args: ['/a/b.md'] })
  })
})

// A space with a context folder, a work folder holding one checkout of it, and a garage folder.
function space(editor: { choice?: string; command?: string } = {}) {
  let openWith: OpenWith | undefined
  const root = tempDir()
  const folder = join(root, 'code', 'app')
  const workDir = join(root, 'work', 'space')
  const checkout = join(workDir, 'app')
  const dir = join(root, 'garage', 'chats', 'space')
  const elsewhere = join(root, 'elsewhere')
  for (const d of [folder, checkout, dir, elsewhere]) mkdirSync(d, { recursive: true })
  const chat = {
    dir,
    info: { id: 'space', folders: [folder], files: [], workDir, worktrees: { [folder]: { path: checkout, branch: 'kothar/app' } } },
  } as unknown as Chat
  const ran: { command: string; args: string[]; cwd: string }[] = []
  const terminals: string[] = []
  let clock = 0
  let code = 0
  const links = openFileLinks({
    home: root,
    platform: 'darwin',
    machine: { run: async (command, args, { cwd }) => (ran.push({ command, args, cwd }), { code, stdout: '', stderr: code ? 'nope' : '' }) },
    now: () => new Date(clock),
    chainOf: (c) => [c],
    terminalRoots: () => [folder, workDir, checkout],
    openTerminalAt: async (d) => void terminals.push(d),
    editor: () => editor,
    openWith: () => openWith,
  })
  return {
    root, folder, workDir, checkout, dir, elsewhere, chat, ran, terminals, links,
    tick: (ms: number) => (clock += ms),
    fail: () => (code = 1),
    setOpenWith: (next: OpenWith) => (openWith = next),
  }
}

describe('file links', () => {
  it('finds relative paths in the checkout first, then the work folder, the folder and the garage folder', () => {
    const t = space()
    touch(join(t.checkout, 'src', 'a.ts'))
    touch(join(t.folder, 'src', 'a.ts'))
    touch(join(t.folder, 'only-here.md'))
    touch(join(t.workDir, 'notes.txt'))
    touch(join(t.dir, 'attachments', 'pic.png'))
    expect(t.links.checkPaths(t.chat, ['src/a.ts', 'only-here.md', 'notes.txt', 'app/src/a.ts', 'attachments/pic.png', 'nope.ts'])).toEqual({
      'src/a.ts': join(t.checkout, 'src', 'a.ts'),
      'only-here.md': join(t.folder, 'only-here.md'),
      'notes.txt': join(t.workDir, 'notes.txt'),
      'app/src/a.ts': join(t.checkout, 'src', 'a.ts'),
      'attachments/pic.png': join(t.dir, 'attachments', 'pic.png'),
      'nope.ts': null,
    })
  })

  it("finds absolute and ~ paths inside the chat's places, through symlinks and ..; absolute ones elsewhere only as outside", () => {
    const t = space()
    touch(join(t.folder, 'a.ts'))
    touch(join(t.elsewhere, 'secret.txt'))
    symlinkSync(join(t.elsewhere, 'secret.txt'), join(t.folder, 'link.txt'))
    expect(t.links.check(t.chat, [
      join(t.folder, 'a.ts'),
      '~/code/app/a.ts',
      join(t.elsewhere, 'secret.txt'),
      '~/elsewhere/secret.txt',
      join(t.elsewhere, 'gone.pdf'),
      '../../../elsewhere/secret.txt',
      'link.txt',
      42,
    ])).toEqual({
      paths: {
        [join(t.folder, 'a.ts')]: join(t.folder, 'a.ts'),
        '~/code/app/a.ts': join(t.folder, 'a.ts'),
        [join(t.elsewhere, 'secret.txt')]: join(t.elsewhere, 'secret.txt'),
        '~/elsewhere/secret.txt': join(t.elsewhere, 'secret.txt'),
        [join(t.elsewhere, 'gone.pdf')]: null,
        // Relative paths are only ever looked for in the chat's places.
        '../../../elsewhere/secret.txt': null,
        'link.txt': null,
      },
      outside: [join(t.elsewhere, 'secret.txt'), '~/elsewhere/secret.txt'],
    })
  })

  it('shows a file outside the places in Finder, and opens it only when the user said yes', async () => {
    const t = space()
    const pdf = join(t.elsewhere, 'Tax Reduction.pdf')
    touch(pdf)
    const shown: string[] = []
    const links = openFileLinks({
      home: t.root,
      platform: 'darwin',
      machine: { run: async (command, args, { cwd }) => (t.ran.push({ command, args, cwd }), { code: 0, stdout: '', stderr: '' }) },
      now: () => new Date(0),
      chainOf: (c) => [c],
      terminalRoots: () => [t.folder, t.workDir, t.checkout],
      openTerminalAt: async (d) => void t.terminals.push(d),
      show: async (path) => void shown.push(path),
      editor: () => ({}),
    })
    await links.revealFile(t.chat, pdf)
    expect(shown).toEqual([pdf])
    await expect(links.revealFile(t.chat, join(t.elsewhere, 'gone.pdf'))).rejects.toThrow("doesn't exist")
    await expect(links.revealFile(t.chat, 'Tax Reduction.pdf')).rejects.toThrow("isn't in")
    // Silently, it's still refused; once confirmed it opens.
    await expect(links.openFile(t.chat, pdf)).rejects.toThrow("isn't in this chat's folders")
    await expect(links.openTerminalAtFile(t.chat, pdf)).rejects.toThrow("isn't in")
    expect(t.ran).toEqual([])
    await links.openFile(t.chat, pdf, undefined, undefined, undefined, true)
    expect(t.ran).toEqual([{ command: 'open', args: [pdf], cwd: t.elsewhere }])
  })

  it('keeps an answer for a few seconds, then looks again', () => {
    const t = space()
    expect(t.links.checkPaths(t.chat, ['late.ts'])).toEqual({ 'late.ts': null })
    touch(join(t.checkout, 'late.ts'))
    expect(t.links.checkPaths(t.chat, ['late.ts'])).toEqual({ 'late.ts': null })
    t.tick(10_000)
    expect(t.links.checkPaths(t.chat, ['late.ts'])).toEqual({ 'late.ts': join(t.checkout, 'late.ts') })
  })

  it('opens a file through the Machine at its folder, and a terminal at its folder', async () => {
    const t = space()
    touch(join(t.checkout, 'src', 'a.ts'))
    await t.links.openFile(t.chat, join(t.checkout, 'src', 'a.ts'), 52, 3)
    expect(t.ran).toEqual([{ command: 'open', args: [join(t.checkout, 'src', 'a.ts')], cwd: join(t.checkout, 'src') }])
    await t.links.openTerminalAtFile(t.chat, join(t.checkout, 'src', 'a.ts'))
    await t.links.openTerminalAtFile(t.chat, t.folder)
    expect(t.terminals).toEqual([join(t.checkout, 'src'), t.folder])
  })

  it("opens code and text with the setting, at the line, and every other file in the system's default app", async () => {
    const t = space({ choice: 'custom', command: 'myedit {file}:{line}' })
    const code = join(t.checkout, 'src', 'a.ts')
    const pdf = join(t.checkout, 'docs', 'spec.pdf')
    const script = join(t.checkout, 'bin', 'deploy')
    touch(code)
    touch(pdf)
    mkdirSync(join(t.checkout, 'bin'))
    writeFileSync(script, '#!/bin/sh\n')
    await t.links.openFile(t.chat, code, 52, 3)
    await t.links.openFile(t.chat, pdf, 4)
    await t.links.openFile(t.chat, script)
    await t.links.openFile(t.chat, t.folder)
    await t.links.openFile(t.chat, code, 1, 1, 'default')
    expect(t.ran.map(({ command, args }) => [command, ...args])).toEqual([
      ['myedit', `${code}:52`],
      ['open', pdf],
      ['myedit', `${script}:1`],
      ['myedit', `${t.folder}:1`],
      ['open', code],
    ])
  })

  it('opens each kind with its row, an added type before code and text, and an editor app at the line', async () => {
    const t = space({ choice: 'terminal' })
    const app = (name: string) => join(t.root, 'Applications', `${name}.app`)
    mkdirSync(app('Obsidian'), { recursive: true })
    mkdirSync(app('Skim'), { recursive: true })
    touch(join(app('Zed'), 'Contents', 'MacOS', 'cli'))
    t.setOpenWith({ pdf: app('Skim'), other: app('Gone'), types: { '.md': app('Obsidian'), '.json': app('Zed'), '.csv': 'system' } })
    const file = (name: string) => (touch(join(t.checkout, name)), join(t.checkout, name))
    await t.links.openFile(t.chat, file('notes.md'), 3)
    await t.links.openFile(t.chat, file('data.json'), 9, 2)
    await t.links.openFile(t.chat, file('table.csv'))
    await t.links.openFile(t.chat, file('spec.pdf'))
    await t.links.openFile(t.chat, file('shot.png'))
    await t.links.openFile(t.chat, file('a.ts'))
    await expect(t.links.openFile(t.chat, file('clip.mov'))).rejects.toThrow("Couldn't find Gone. Is it installed?")
    // Open in default app still means the default app, whatever the rows say.
    await t.links.openFile(t.chat, join(t.checkout, 'notes.md'), undefined, undefined, 'default')
    expect(t.ran.map(({ command, args }) => [command, ...args])).toEqual([
      ['open', '-a', app('Obsidian'), join(t.checkout, 'notes.md')],
      [join(app('Zed'), 'Contents', 'MacOS', 'cli'), `${join(t.checkout, 'data.json')}:9:2`],
      ['open', join(t.checkout, 'table.csv')],
      ['open', '-a', app('Skim'), join(t.checkout, 'spec.pdf')],
      ['open', join(t.checkout, 'shot.png')],
      ['open', join(t.checkout, 'notes.md')],
    ])
    // The code file went to the Terminal choice, as before.
    expect(t.terminals).toEqual([t.checkout])
  })

  it('opens a terminal at the folder of a code or text file when the setting is Terminal, never for other files', async () => {
    const t = space({ choice: 'terminal' })
    touch(join(t.checkout, 'src', 'a.ts'))
    touch(join(t.checkout, 'docs', 'spec.pdf'))
    await t.links.openFile(t.chat, join(t.checkout, 'src', 'a.ts'), 3)
    await t.links.openFile(t.chat, t.folder)
    await t.links.openFile(t.chat, join(t.checkout, 'docs', 'spec.pdf'))
    expect(t.terminals).toEqual([join(t.checkout, 'src'), t.folder])
    expect(t.ran).toEqual([{ command: 'open', args: [join(t.checkout, 'docs', 'spec.pdf')], cwd: join(t.checkout, 'docs') }])
  })

  it('refuses paths outside, relative ones, missing ones, and says when the app fails', async () => {
    const t = space()
    touch(join(t.elsewhere, 'x.ts'))
    touch(join(t.folder, 'a.ts'))
    await expect(t.links.openFile(t.chat, join(t.elsewhere, 'x.ts'))).rejects.toThrow("isn't in this chat's folders")
    await expect(t.links.openFile(t.chat, 'a.ts')).rejects.toThrow("isn't in this chat's folders")
    await expect(t.links.openFile(t.chat, join(t.folder, '..', '..', 'elsewhere', 'x.ts'))).rejects.toThrow("isn't in")
    await expect(t.links.openFile(t.chat, join(t.folder, 'gone.ts'))).rejects.toThrow("doesn't exist")
    await expect(t.links.openTerminalAtFile(t.chat, join(t.elsewhere, 'x.ts'))).rejects.toThrow("isn't in")
    expect(t.ran).toEqual([])
    expect(t.terminals).toEqual([])
    t.fail()
    await expect(t.links.openFile(t.chat, join(t.folder, 'a.ts'))).rejects.toThrow('nope')
  })
})

describe('in the core', () => {
  function start() {
    const garage = tempDir()
    const folder = tempDir()
    const ran: string[][] = []
    const machine: Machine = {
      ...sandboxingMachine,
      run: async (command, args) => (ran.push([command, ...args]), { code: 0, stdout: '', stderr: '' }),
    }
    const opened: string[] = []
    const core = openCore({
      garage,
      adapters: [createFakeAdapter([], 0)],
      defaultEngine: 'fake',
      machine,
      openTerminal: async (dir) => void opened.push(dir),
    })
    cleanups.push(() => core.close(true))
    const replies: CoreMessage[] = []
    const broadcasts: CoreMessage[] = []
    core.onMessage((m) => broadcasts.push(m))
    const handle = (m: Parameters<typeof core.handle>[0]) => core.handle(m, (r) => replies.push(r))
    handle({ type: 'workFolder.set', path: join(garage, 'work') })
    handle({ type: 'chat.create', name: 'Space', folders: [folder] })
    const chatId = core.chats().find((c) => c.name === 'Space')!.id
    const settings = () => broadcasts.findLast((m) => m.type === 'workFolder.updated')
    return { garage, folder, ran, opened, replies, handle, chatId, settings }
  }

  it('answers files.check, opens with file.open, and refuses others with an error', async () => {
    const t = start()
    touch(join(t.folder, 'README.md'))
    t.handle({ type: 'files.check', chatId: t.chatId, paths: ['README.md', 'nope.md'] })
    const checked = t.replies.find((r) => r.type === 'files.checked')
    expect(checked).toMatchObject({ chatId: t.chatId, paths: { 'nope.md': null } })
    const path = (checked as { paths: Record<string, string> }).paths['README.md']!
    expect(path.endsWith('README.md')).toBe(true)
    t.handle({ type: 'file.open', chatId: t.chatId, path, line: 3 })
    t.handle({ type: 'file.open', chatId: t.chatId, path, in: 'terminal' })
    t.handle({ type: 'file.open', chatId: t.chatId, path: '/etc/hosts' })
    const system = systemLaunch(path, process.platform)
    await until(() => t.ran.some((run) => run[0] === system.command) && t.opened.length > 0 && t.replies.some((r) => r.type === 'error'))
    expect(t.ran).toContainEqual([system.command, ...system.args])
    expect(t.opened).toEqual([join(path, '..')])
    expect(t.replies.filter((r) => r.type === 'error')).toEqual([
      { type: 'error', message: "/etc/hosts isn't in this chat's folders, checkouts or work folder" },
    ])
  })

  it('answers a file outside the folders as outside, shows it in Finder, and opens it only with outside', async () => {
    const t = start()
    const elsewhere = tempDir()
    const pdf = join(elsewhere, 'report.pdf')
    touch(pdf)
    t.handle({ type: 'files.check', chatId: t.chatId, paths: [pdf, join(elsewhere, 'gone.pdf')] })
    expect(t.replies.find((r) => r.type === 'files.checked')).toEqual({
      type: 'files.checked',
      chatId: t.chatId,
      paths: { [pdf]: pdf, [join(elsewhere, 'gone.pdf')]: null },
      outside: [pdf],
    })
    t.handle({ type: 'file.open', chatId: t.chatId, path: pdf })
    await until(() => t.replies.some((r) => r.type === 'error'))
    expect(t.ran).toEqual([])
    t.handle({ type: 'file.open', chatId: t.chatId, path: pdf, in: 'finder' })
    await until(() => t.ran.length > 0)
    expect(t.ran).toEqual([['open', '-R', pdf]])
    t.handle({ type: 'file.open', chatId: t.chatId, path: pdf, outside: true })
    const system = systemLaunch(pdf, process.platform)
    await until(() => t.ran.length > 1)
    expect(t.ran[1]).toEqual([system.command, ...system.args])
    expect(t.replies.filter((r) => r.type === 'error')).toEqual([
      { type: 'error', message: `${pdf} isn't in this chat's folders, checkouts or work folder` },
    ])
  })

  it('saves the editor and a custom command in settings.json', () => {
    const t = start()
    t.handle({ type: 'editor.set', editor: 'custom', command: 'myedit {file}:{line}' })
    expect(t.settings()).toMatchObject({ workFolder: { editor: 'custom', editorCommand: 'myedit {file}:{line}' } })
    t.handle({ type: 'editor.set', editor: 'terminal' })
    expect(t.settings()).toMatchObject({ workFolder: { editor: 'terminal' } })
    t.handle({ type: 'editor.set', editor: 'system' })
    expect(t.settings()).toMatchObject({ workFolder: { editorCommand: 'myedit {file}:{line}' } })
    expect(t.settings()).not.toHaveProperty('workFolder.editor')
    expect(() => t.handle({ type: 'editor.set', editor: 'notepad' })).toThrow('Unknown editor "notepad"')
    expect(() => t.handle({ type: 'editor.set', editor: 'custom', command: 'a "b' })).toThrow('unclosed quote')
  })

  it('saves Open files with rows and added file types in settings.json', async () => {
    const t = start()
    const openWith = () => (t.settings() as { workFolder: { openWith?: OpenWith } } | undefined)?.workFolder.openWith
    t.handle({ type: 'openWith.set', row: 'pdf', app: '/Applications/Skim.app/' })
    expect(openWith()).toEqual({ pdf: '/Applications/Skim.app' })
    t.handle({ type: 'openWith.add', ext: 'MD' })
    t.handle({ type: 'openWith.add', ext: '.csv' })
    expect(openWith()).toEqual({ pdf: '/Applications/Skim.app', types: { '.md': 'system', '.csv': 'system' } })
    expect(() => t.handle({ type: 'openWith.add', ext: 'md' })).toThrow('.md already has a row')
    t.handle({ type: 'openWith.set', row: '.md', app: '/Applications/Obsidian.app' })
    // Renaming keeps the app and the row's place.
    t.handle({ type: 'openWith.rename', from: '.md', to: 'markdown' })
    expect(Object.entries(openWith()!.types!)).toEqual([['.markdown', '/Applications/Obsidian.app'], ['.csv', 'system']])
    expect(() => t.handle({ type: 'openWith.rename', from: '.markdown', to: 'csv' })).toThrow('.csv already has a row')
    expect(() => t.handle({ type: 'openWith.set', row: '.txt', app: 'system' })).toThrow("There's no row for .txt")
    expect(() => t.handle({ type: 'openWith.set', row: 'pdf', app: 'Skim' })).toThrow('Not an app')
    expect(() => t.handle({ type: 'openWith.remove', ext: 'pdf' })).toThrow('Only a row added for a file type')
    t.handle({ type: 'openWith.remove', ext: '.csv' })
    t.handle({ type: 'openWith.set', row: 'pdf', app: 'system' })
    expect(openWith()).toEqual({ types: { '.markdown': '/Applications/Obsidian.app' } })
    const saved = JSON.parse(readFileSync(join(t.garage, 'settings.json'), 'utf8')) as { openWith?: OpenWith; editor?: string }
    expect(saved.openWith).toEqual({ types: { '.markdown': '/Applications/Obsidian.app' } })
    // The Code and text files keys are untouched.
    expect(saved.editor).toBeUndefined()
    t.handle({ type: 'openWith.remove', ext: '.markdown' })
    expect(openWith()).toBeUndefined()
    expect(JSON.parse(readFileSync(join(t.garage, 'settings.json'), 'utf8'))).not.toHaveProperty('openWith')
  })
})
