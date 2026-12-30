import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineEvent } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import { countLines, unifiedPatch } from './line-diff.ts'
import { messagesOf } from './memory.ts'
import type { Adapter, ChangeItem, ChatEntry, CoreMessage, Machine } from './shared.ts'
import { MAX_FILE_BYTES, parsePorcelain } from './turn-files.ts'
import { until } from './test-wait.ts'

const dirs: string[] = []
const cores: Core[] = []
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close(true)))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const tempDir = (prefix = 'kothar-files-') => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  dirs.push(dir)
  return dir
}

const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8' }).trim()

// An engine whose turns run until the test ends them, so a test can change files between its events.
function testEngine() {
  const turns: ((event: EngineEvent) => void)[] = []
  const adapter: Adapter = {
    id: 'test',
    detect: async () => ({ installed: true, signedIn: true }),
    start(_machine, _options, emit) {
      return {
        prompt() {
          turns.push(emit)
          emit({ type: 'turn.started' })
        },
        interrupt: () => emit({ type: 'turn.completed', error: 'Interrupted', errorKind: 'interrupted' }),
        respond() {},
        close() {},
      }
    },
  }
  return { adapter, emit: (event: EngineEvent) => turns.at(-1)!(event), turns: () => turns.length }
}

// A core on the test engine with a space on folder, edited in place.
async function start(folder: string, on: Machine = sandboxingMachine) {
  // The git statuses that ask what changed (turn-files.ts), counted as they start and end.
  const statuses = { started: 0, ended: 0 }
  const machine: Machine = {
    ...on,
    async run(command, args, options) {
      if (command !== 'git' || !args.includes('status')) return on.run(command, args, options)
      statuses.started++
      try {
        return await on.run(command, args, options)
      } finally {
        statuses.ended++
      }
    },
  }
  const garage = tempDir('kothar-files-garage-')
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: {}, gitMode: 'folder' }))
  const engine = testEngine()
  const core = openCore({ garage, adapters: [engine.adapter], defaultEngine: 'test', machine, extensions: [] })
  cores.push(core)
  const errors: string[] = []
  core.onMessage((m) => m.type === 'error' && errors.push(m.message))
  const replies: CoreMessage[] = []
  const handle = (m: Parameters<Core['handle']>[0]) => core.handle(m, (r) => replies.push(r))
  handle({ type: 'engine.setEnabled', engine: 'test', enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  await core.refreshEngines()
  handle({ type: 'chat.create', name: 'Space', folders: [folder] })
  const chatId = core.chats().at(-1)!.id
  const chat = () => core.chats().find((c) => c.id === chatId)!
  let tools = 0
  const turn = async (during: (tool: (kind: 'edit' | 'shell', path?: string) => void) => void, expectLine = true) => {
    const turns = engine.turns()
    const logged = changesOf(chat().entries).length
    await until(() => statuses.ended === statuses.started)
    const looked = statuses.ended
    handle({ type: 'chat.send', chatId, text: 'Change things' })
    await until(() => engine.turns() > turns && chat().status === 'running')
    // A git folder is looked at as the session opens: only what changes after that is the turn's.
    if (existsSync(join(folder, '.git'))) await until(() => statuses.ended > looked && statuses.ended === statuses.started, { what: 'the opening git status' })
    during((kind, path) => engine.emit({ type: 'tool.started', toolId: `t${++tools}`, name: kind === 'edit' ? 'Edit' : 'Bash', kind, summary: kind, input: {}, ...(path && { path }) }))
    engine.emit({ type: 'text.completed', text: 'Done.' })
    engine.emit({ type: 'turn.completed' })
    await until(() => chat().status === 'idle')
    // The line comes a moment after the reply, once its files are read (a git status may run).
    if (expectLine) await until(() => changesOf(chat().entries).length > logged, { timeoutMs: 5000, what: 'the changes line' })
    // real-time: proving no line comes needs a pause as long as a git status could take
    else await new Promise((resolve) => setTimeout(resolve, 300))
    const entry = changesOf(chat().entries).slice(logged).at(0)
    return entry?.type === 'turn.changes' ? entry : undefined
  }
  const diff = async (key: string, index: number, name = 'file') => {
    const id = Math.floor(Math.random() * 1e9)
    handle({ type: 'changes.diff', id, chatId, key, diff: index, name })
    await until(() => replies.some((r) => r.type === 'changes.diffed' && r.id === id))
    const reply = replies.find((r) => r.type === 'changes.diffed' && r.id === id)
    return reply?.type === 'changes.diffed' ? reply : undefined
  }
  return { core, garage, chat, chatId, turn, diff, engine, handle, errors }
}

// A machine whose git commands wait while the test holds them, so a turn's changes line takes as long as the test says.
function heldGit() {
  let holding = false
  let running = 0
  let ran = 0
  const waiting: (() => void)[] = []
  const machine: Machine = {
    ...sandboxingMachine,
    async run(command, args, options) {
      if (command !== 'git') return sandboxingMachine.run(command, args, options)
      ran++
      running++
      try {
        if (holding) await new Promise<void>((resolve) => waiting.push(resolve))
        return await sandboxingMachine.run(command, args, options)
      } finally {
        running--
      }
    },
  }
  return {
    machine,
    hold: () => void (holding = true),
    release: () => {
      holding = false
      waiting.splice(0).forEach((resolve) => resolve())
    },
    held: () => waiting.length,
    // Every git command so far has finished, and at least one ran.
    settled: () => ran > 0 && running === 0,
  }
}

const changesOf = (entries: ChatEntry[]) => entries.filter((e) => e.type === 'turn.changes')
const files = (items: ChangeItem[] = []) => items.filter((i) => i.kind === 'file')

describe('line diff', () => {
  it('counts added and removed lines', () => {
    expect(countLines('a\nb\nc\n', 'a\nB\nc\nd\n')).toEqual({ added: 2, removed: 1 })
    expect(countLines('', 'one\ntwo\n')).toEqual({ added: 2, removed: 0 })
    expect(countLines('same\n', 'same\n')).toEqual({ added: 0, removed: 0 })
  })

  it('writes a unified patch with context, and new and deleted files', () => {
    const before = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n') + '\n'
    const after = before.replace('line 10\n', 'line ten\n')
    const patch = unifiedPatch('src/a.ts', before, after)
    expect(patch).toContain('--- a/src/a.ts\n+++ b/src/a.ts\n@@ -7,7 +7,7 @@')
    expect(patch).toContain('-line 10\n+line ten\n')
    expect(unifiedPatch('n.txt', undefined, 'x\n')).toContain('new file mode 100644\n--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1,1 @@\n+x')
    expect(unifiedPatch('d.txt', 'x\n', undefined)).toContain('deleted file mode 100644\n--- a/d.txt\n+++ /dev/null')
  })

  it('reads git status, renames by their new path', () => {
    const parsed = parsePorcelain(' M a.ts\0?? new.ts\0R  b.ts\0old.ts\0')
    expect([...parsed.keys()]).toEqual(['a.ts', 'new.ts', 'b.ts'])
  })
})

// Every core here runs with no extensions at all: no Git, no Notes. Files are the core's own.
describe('files on the changes line', () => {
  it('lists a file an edit tool changed, with counts and a diff of how it was when the reply ended', async () => {
    const folder = tempDir()
    const file = join(folder, 'pager.ts')
    writeFileSync(file, 'one\ntwo\nthree\n')
    const t = await start(folder)
    const entry = await t.turn((tool) => {
      tool('edit', file)
      writeFileSync(file, 'one\n2\nthree\nfour\n')
    })
    const [item] = files(entry?.items)
    expect(item).toMatchObject({ kind: 'file', label: 'pager.ts', path: file, added: 2, removed: 1, diff: 0 })
    expect(item!.folder).toBe(folder.split('/').at(-1))
    // Changed again after the reply: the diff still shows the reply's own change.
    writeFileSync(file, 'something else entirely\n')
    const diffed = await t.diff(entry!.key, 0, 'pager.ts')
    expect(diffed?.patch).toContain('-two\n+2\n three\n+four')
    expect(diffed?.patch).not.toContain('something else')
  })

  it('takes the copy only at the first edit, marks new and deleted files, and skips a file left as it was', async () => {
    const folder = tempDir()
    const kept = join(folder, 'kept.txt')
    const gone = join(folder, 'gone.txt')
    const made = join(folder, 'made.txt')
    writeFileSync(kept, 'k\n')
    writeFileSync(gone, 'g\nh\n')
    const t = await start(folder)
    const entry = await t.turn((tool) => {
      tool('edit', made)
      writeFileSync(made, 'a\nb\n')
      tool('edit', made)
      writeFileSync(made, 'a\nb\nc\n')
      tool('edit', gone)
      unlinkSync(gone)
      tool('edit', kept)
    })
    const items = files(entry?.items)
    expect(items.map((i) => [i.label, i.state, i.added, i.removed])).toEqual([
      ['made.txt', 'new', 3, 0],
      ['gone.txt', 'deleted', 0, 2],
    ])
    expect((await t.diff(entry!.key, 1, 'gone.txt'))?.patch).toContain('+++ /dev/null')
  })

  it('lists binary and too-big files with no counts and no diff', async () => {
    const folder = tempDir()
    const picture = join(folder, 'logo.png')
    const big = join(folder, 'big.txt')
    writeFileSync(picture, Buffer.from([1, 0, 2]))
    const t = await start(folder)
    const entry = await t.turn((tool) => {
      tool('edit', picture)
      writeFileSync(picture, Buffer.from([1, 0, 3]))
      tool('edit', big)
      writeFileSync(big, 'x'.repeat(MAX_FILE_BYTES + 1))
    })
    const items = files(entry?.items)
    expect(items.map((i) => [i.label, i.binary, i.big, i.added, i.diff])).toEqual([
      ['logo.png', true, undefined, undefined, undefined],
      ['big.txt', undefined, true, undefined, undefined],
    ])
    expect((await t.diff(entry!.key, 0))?.gone).toBe(true)
  })

  it.skipIf(process.getuid?.() === 0)('lists a file that can’t be read as changed, never as deleted or new', async () => {
    const repo = tempDir('kothar-files-repo-')
    const at = (name: string) => join(repo, name)
    git(repo, 'init', '-q', '-b', 'main')
    for (const name of ['locked.txt', 'opened.txt', 'command.txt', 'untouched.txt']) writeFileSync(at(name), 'a\n')
    git(repo, 'add', '-A')
    git(repo, 'commit', '-qm', 'start')
    chmodSync(at('opened.txt'), 0)
    chmodSync(at('untouched.txt'), 0)
    const t = await start(repo)
    const entry = await t.turn((tool) => {
      tool('edit', at('locked.txt'))
      writeFileSync(at('locked.txt'), 'b\n')
      chmodSync(at('locked.txt'), 0)
      tool('edit', at('opened.txt'))
      chmodSync(at('opened.txt'), 0o600)
      writeFileSync(at('opened.txt'), 'b\nc\n')
      tool('edit', at('untouched.txt'))
      tool('shell')
      writeFileSync(at('command.txt'), 'b\n')
      chmodSync(at('command.txt'), 0)
    })
    expect(files(entry?.items).map((i) => [i.label, i.state, i.added, i.diff])).toEqual([
      ['locked.txt', undefined, undefined, undefined],
      ['opened.txt', undefined, undefined, undefined],
      ['command.txt', undefined, undefined, undefined],
    ])
  })

  it('lists a file a command changed as changed, with no counts, when git can’t say in time how it was', async () => {
    const repo = tempDir('kothar-files-repo-')
    const at = (name: string) => join(repo, name)
    // A repo inside the repo: a folder, so never a file of its own.
    const inner = tempDir('kothar-files-inner-')
    for (const dir of [repo, inner]) git(dir, 'init', '-q', '-b', 'main')
    writeFileSync(join(inner, 'lib.ts'), 'v1\n')
    git(inner, 'add', '-A')
    git(inner, 'commit', '-qm', 'start')
    git(repo, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', inner, 'lib')
    for (const name of ['slow.ts', 'gone.ts', 'old-name.ts', 'quick.ts']) writeFileSync(at(name), `${name}\n`)
    git(repo, 'add', '-A')
    git(repo, 'commit', '-qm', 'start')
    // Every look into HEAD runs out of time, but quick.ts's.
    const machine: Machine = {
      ...sandboxingMachine,
      run: async (command, args, options) =>
        args.some((arg) => arg.startsWith('HEAD:') && arg !== 'HEAD:quick.ts')
          ? { code: null, stdout: '', stderr: 'git timed out after 5000ms' }
          : sandboxingMachine.run(command, args, options),
    }
    const t = await start(repo, machine)
    const entry = await t.turn((tool) => {
      tool('shell')
      writeFileSync(at('slow.ts'), 'b\nc\n')
      writeFileSync(at('quick.ts'), 'b\nc\n')
      unlinkSync(at('gone.ts'))
      git(repo, 'mv', 'old-name.ts', 'new-name.ts')
      writeFileSync(at('made.ts'), 'a\n')
      writeFileSync(at('staged.ts'), 'a\n')
      git(repo, 'add', 'staged.ts')
      writeFileSync(at('lib/lib.ts'), 'v2\n')
    })
    expect(files(entry?.items).map((i) => [i.label, i.state, i.added, i.removed, i.diff !== undefined]).sort()).toEqual([
      ['gone.ts', 'deleted', undefined, undefined, false],
      ['made.ts', 'new', 1, 0, true],
      ['new-name.ts', 'new', 1, 0, true],
      ['quick.ts', undefined, 2, 1, true],
      ['slow.ts', undefined, undefined, undefined, false],
      ['staged.ts', 'new', 1, 0, true],
    ])
  })

  it('logs no line for a turn that changed nothing, and keeps the line out of what agents see', async () => {
    const folder = tempDir()
    const file = join(folder, 'a.txt')
    writeFileSync(file, 'a\n')
    const t = await start(folder)
    expect(await t.turn(() => {}, false)).toBeUndefined()
    const entry = await t.turn((tool) => {
      tool('edit', file)
      writeFileSync(file, 'b\n')
    })
    expect(entry).toBeDefined()
    expect(JSON.stringify(messagesOf(t.chat().entries))).not.toContain('a.txt')
  })

  it('in a git folder, finds files a command changed, but not lockfiles, nor when no command ran', async () => {
    const repo = tempDir('kothar-files-repo-')
    git(repo, 'init', '-q', '-b', 'main')
    writeFileSync(join(repo, 'style.ts'), 'let a=1\n')
    writeFileSync(join(repo, 'dirty.ts'), 'v1\n')
    git(repo, 'add', '-A')
    git(repo, 'commit', '-qm', 'start')
    // Already changed before the turn, and left alone by it.
    writeFileSync(join(repo, 'dirty.ts'), 'v2\n')
    const t = await start(repo)
    const entry = await t.turn((tool) => {
      tool('shell')
      writeFileSync(join(repo, 'style.ts'), 'let a = 1\n')
      writeFileSync(join(repo, 'made.ts'), 'new\n')
      writeFileSync(join(repo, 'package-lock.json'), '{}\n')
    })
    const items = files(entry?.items)
    expect(items.map((i) => [i.label, i.by, i.state, i.added, i.removed]).sort()).toEqual([
      ['made.ts', 'command', 'new', 1, 0],
      ['style.ts', 'command', undefined, 1, 1],
    ])
    const style = items.find((i) => i.label === 'style.ts')!
    expect((await t.diff(entry!.key, style.diff!, 'style.ts'))?.patch).toContain('-let a=1\n+let a = 1')

    // A turn that ran no command: a file changed meanwhile (a subagent, the user) isn't this turn's.
    const quiet = await t.turn(() => writeFileSync(join(repo, 'style.ts'), 'let a = 2\n'), false)
    expect(quiet).toBeUndefined()
  })

  it('lists a file deleted before the turn and brought back by a command as new, with its diff; one still gone isn’t listed', async () => {
    const repo = tempDir('kothar-files-repo-')
    const at = (name: string) => join(repo, name)
    git(repo, 'init', '-q', '-b', 'main')
    for (const name of ['as-it-was.ts', 'other.ts', 'gone.ts', 'big.ts']) writeFileSync(at(name), 'a\n')
    git(repo, 'add', '-A')
    git(repo, 'commit', '-qm', 'start')
    for (const name of ['as-it-was.ts', 'other.ts', 'gone.ts']) unlinkSync(at(name))
    // Already changed, and too big to be remembered: how it was isn't known.
    writeFileSync(at('big.ts'), 'x'.repeat(MAX_FILE_BYTES + 1))
    const t = await start(repo)
    const entry = await t.turn((tool) => {
      tool('shell')
      git(repo, 'checkout', '--', 'as-it-was.ts')
      writeFileSync(at('other.ts'), 'b\nc\n')
      writeFileSync(at('big.ts'), 'small\n')
    })
    const items = files(entry?.items)
    expect(items.map((i) => [i.label, i.state, i.big, i.added, i.removed]).sort()).toEqual([
      ['as-it-was.ts', 'new', undefined, 1, 0],
      ['big.ts', undefined, true, undefined, undefined],
      ['other.ts', 'new', undefined, 2, 0],
    ])
    const back = items.find((i) => i.label === 'as-it-was.ts')!
    expect((await t.diff(entry!.key, back.diff!, 'as-it-was.ts'))?.patch).toContain('+a')
  })

  it('keeps copies in the chat folder, and a later turn’s line has its own', async () => {
    const folder = tempDir()
    const file = join(folder, 'a.txt')
    writeFileSync(file, '1\n')
    const t = await start(folder)
    const first = await t.turn((tool) => {
      tool('edit', file)
      writeFileSync(file, '2\n')
    })
    const second = await t.turn((tool) => {
      tool('edit', file)
      writeFileSync(file, '3\n')
    })
    expect(first!.key).not.toBe(second!.key)
    const kept = join(t.garage, 'chats', t.chatId, 'changes')
    expect(existsSync(kept) && readdirSync(kept).sort()).toEqual([first!.key, second!.key].sort())
    expect((await t.diff(first!.key, 0))?.patch).toContain('-1\n+2')
    expect((await t.diff(second!.key, 0))?.patch).toContain('-2\n+3')
    // A key that isn't one (a path) is refused.
    expect((await t.diff('../../x', 0))?.gone).toBe(true)
  })

  it('a message sent while the changes line is made waits for it, so the line stays under its own reply and nothing errs', async () => {
    const repo = tempDir('kothar-files-repo-')
    git(repo, 'init', '-q', '-b', 'main')
    writeFileSync(join(repo, 'a.ts'), 'v1\n')
    git(repo, 'add', '-A')
    git(repo, 'commit', '-qm', 'start')
    const gate = heldGit()
    const t = await start(repo, gate.machine)
    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'First' })
    await until(() => t.engine.turns() === 1 && t.chat().status === 'running')
    // The session's folders are looked at as it opens (a git status); let that finish first.
    await until(gate.settled, { what: 'the opening git status' })

    // The turn runs a command that changes a file, then ends while its git status is held.
    gate.hold()
    t.engine.emit({ type: 'tool.started', toolId: 't1', name: 'Bash', kind: 'shell', summary: 'shell', input: {} })
    writeFileSync(join(repo, 'a.ts'), 'v2\n')
    t.engine.emit({ type: 'text.completed', text: 'Done.' })
    t.engine.emit({ type: 'turn.completed' })
    await until(() => t.chat().status === 'idle' && gate.held() > 0, { what: 'the held git status' })

    // Two messages in the gap: neither starts a turn yet, both wait in the queue.
    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'Second' })
    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'Third' })
    expect(t.engine.turns()).toBe(1)
    expect(t.chat().queue.map((m) => m.text)).toEqual(['Second', 'Third'])

    gate.release()
    await until(() => t.engine.turns() === 2 && t.chat().status === 'running', { timeoutMs: 5000, what: 'the next turn' })
    const types = t.chat().entries.map((e) => e.type)
    const line = types.indexOf('turn.changes')
    expect(line).toBeGreaterThan(types.indexOf('turn.completed'))
    // The first turn's line comes before the messages that follow it, so it sits under its own reply.
    expect(line).toBeLessThan(types.indexOf('user.message', types.indexOf('turn.completed')))
    expect(files(changesOf(t.chat().entries)[0]?.type === 'turn.changes' ? changesOf(t.chat().entries)[0]!.items : []).map((i) => i.label)).toEqual(['a.ts'])
    // Both queued messages went together as the next turn, and no false "already running" error was shown.
    expect(t.chat().queue).toEqual([])
    expect(t.errors).toEqual([])
  })
})
