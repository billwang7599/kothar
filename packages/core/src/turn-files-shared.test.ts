// Agents working in one folder at the same time share a git status (turn-files.ts sharedRuns), and still each list
// exactly what changed since they started: a shared answer is never older than the moment each asked.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineEvent } from '@kothar/extension-api'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import type { Adapter, ChangeItem, CoreMessage, Machine } from './shared.ts'
import { until } from './test-wait.ts'
import { sharedRuns } from './turn-files.ts'

const dirs: string[] = []
const cores: Core[] = []
afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(cores.splice(0).map((core) => core.close(true)))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('sharedRuns', () => {
  // Each run sees `now` as it is when it starts, and ends when the test says.
  const setup = (waitMs = 50) => {
    const world = { now: 0 }
    const runs: { key: string; end: () => void; fail: () => void }[] = []
    const ask = sharedRuns((key: string) => {
      const seen = world.now
      return new Promise<number>((resolve, reject) => runs.push({ key, end: () => resolve(seen), fail: () => reject(new Error('failed')) }))
    }, waitMs)
    return { world, runs, ask }
  }

  it('starts at once with none running', () => {
    const { runs, ask } = setup()
    void ask('a')
    expect(runs).toHaveLength(1)
  })

  it('never answers with a run that started before the question', async () => {
    const { world, runs, ask } = setup()
    const first = ask('a')
    world.now = 1
    const second = ask('a')
    runs[0]!.end()
    expect(await first).toBe(0)
    await until(() => runs.length === 2)
    // The second run has started: a change from here on is only in a third.
    world.now = 2
    const third = ask('a')
    runs[1]!.end()
    expect(await second).toBe(1)
    await until(() => runs.length === 3)
    runs[2]!.end()
    expect(await third).toBe(2)
  })

  it('gives everyone who asks while one runs the same next run', async () => {
    const { runs, ask } = setup()
    const all = Array.from({ length: 32 }, () => ask('a'))
    expect(runs).toHaveLength(1)
    runs[0]!.end()
    await until(() => runs.length === 2)
    runs[1]!.end()
    await Promise.all(all)
    expect(runs).toHaveLength(2)
  })

  it('never shares between folders, nor makes one wait for another', () => {
    const { runs, ask } = setup()
    void ask('a')
    void ask('b')
    expect(runs.map((r) => r.key)).toEqual(['a', 'b'])
  })

  it('waits only so long for a slow run', async () => {
    vi.useFakeTimers()
    const { runs, ask } = setup(50)
    void ask('a')
    void ask('a')
    await vi.advanceTimersByTimeAsync(49)
    expect(runs).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(runs).toHaveLength(2)
    // The first ending late changes nothing for who asks now: they wait for the second.
    runs[0]!.end()
    await vi.advanceTimersByTimeAsync(0)
    const third = ask('a')
    expect(runs).toHaveLength(2)
    runs[1]!.end()
    await vi.advanceTimersByTimeAsync(0)
    expect(runs).toHaveLength(3)
    runs[2]!.end()
    await third
  })

  it('fails only those who shared the failed run', async () => {
    const { runs, ask } = setup()
    const first = ask('a')
    const second = ask('a')
    runs[0]!.fail()
    await expect(first).rejects.toThrow('failed')
    await until(() => runs.length === 2)
    runs[1]!.end()
    await expect(second).resolves.toBe(0)
    void ask('a')
    expect(runs).toHaveLength(3)
  })
})

const tempDir = (prefix = 'kothar-shared-') => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  dirs.push(dir)
  return dir
}
const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args])
const repoWith = (files: Record<string, string>) => {
  const repo = tempDir()
  git(repo, 'init', '-q', '-b', 'main')
  for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text)
  git(repo, 'add', '-A')
  git(repo, 'commit', '-qm', 'start')
  return repo
}

// git looks at once, but the test may keep its answers back: what it saw is then older than what's there now.
function lateGit() {
  let holding = false
  let running = 0
  const waiting: (() => void)[] = []
  const statuses: string[] = []
  const machine: Machine = {
    ...sandboxingMachine,
    async run(command, args, options) {
      const status = command === 'git' && args.includes('status')
      if (status) statuses.push(args[1]!)
      running++
      try {
        const result = await sandboxingMachine.run(command, args, options)
        if (status && holding) await new Promise<void>((resolve) => waiting.push(resolve))
        return result
      } finally {
        running--
      }
    },
  }
  return {
    machine,
    statuses,
    hold: () => void (holding = true),
    held: () => waiting.length,
    release: () => {
      holding = false
      waiting.splice(0).forEach((resolve) => resolve())
    },
    quiet: () => running === 0,
  }
}

// A space on each folder, edited in place, on an engine whose turns the test runs.
async function agentsOn(folders: string[], machine: Machine) {
  const garage = tempDir('kothar-shared-garage-')
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: {}, gitMode: 'folder' }))
  const started: ((event: EngineEvent) => void)[] = []
  const adapter: Adapter = {
    id: 'test',
    detect: async () => ({ installed: true, signedIn: true }),
    start: (_machine, _options, emit) => ({
      prompt() {
        started.push(emit)
        emit({ type: 'turn.started' })
      },
      interrupt: () => emit({ type: 'turn.completed', error: 'Interrupted', errorKind: 'interrupted' }),
      respond() {},
      close() {},
    }),
  }
  const core = openCore({ garage, adapters: [adapter], defaultEngine: 'test', machine, extensions: [] })
  cores.push(core)
  const replies: CoreMessage[] = []
  const handle = (m: Parameters<Core['handle']>[0]) => core.handle(m, (r) => replies.push(r))
  handle({ type: 'engine.setEnabled', engine: 'test', enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  await core.refreshEngines()
  return Promise.all(
    folders.map(async (folder, i) => {
      handle({ type: 'chat.create', name: `Space ${i}`, folders: [folder] })
      const chatId = core.chats().at(-1)!.id
      const chat = () => core.chats().find((c) => c.id === chatId)!
      let emit: ((event: EngineEvent) => void) | undefined
      const line = () => chat().entries.find((e) => e.type === 'turn.changes')
      return {
        send: () => handle({ type: 'chat.send', chatId, text: 'Go' }),
        // Its session has opened; one agent is started at a time, or all at once in order.
        opened: async (nth: number) => {
          await until(() => started.length > nth)
          emit = started[nth]
        },
        command: () => emit!({ type: 'tool.started', toolId: `t${i}`, name: 'Bash', kind: 'shell', summary: 'shell', input: {} }),
        end: () => emit!({ type: 'turn.completed' }),
        items: async (): Promise<ChangeItem[]> => {
          await until(() => line() !== undefined, { what: 'the changes line' })
          const entry = line()
          return entry?.type === 'turn.changes' ? [...entry.items].sort((a, b) => a.label.localeCompare(b.label)) : []
        },
        patch: async (item: ChangeItem) => {
          const entry = line()
          if (entry?.type !== 'turn.changes') throw new Error('no line')
          const id = Math.floor(Math.random() * 1e9)
          handle({ type: 'changes.diff', id, chatId, key: entry.key!, diff: item.diff!, name: item.label })
          await until(() => replies.some((r) => r.type === 'changes.diffed' && r.id === id))
          const reply = replies.find((r) => r.type === 'changes.diffed' && r.id === id)
          return reply?.type === 'changes.diffed' ? reply.patch : undefined
        },
      }
    }),
  )
}
const labels = (items: ChangeItem[]) => items.map((i) => i.label)

describe('agents in one folder at once', () => {
  it('share a git status as they start and as they end, each with its own whole list', async () => {
    const repo = repoWith({ 'a.ts': 'a\n', 'dirty.ts': 'v1\n' })
    // Changed before anyone started: its text then is what each counts from.
    writeFileSync(join(repo, 'dirty.ts'), 'v2\n')
    const late = lateGit()
    const agents = await agentsOn(Array.from({ length: 8 }, () => repo), late.machine)
    const before = late.statuses.length
    for (const agent of agents) agent.send()
    await Promise.all(agents.map((agent, i) => agent.opened(i)))
    await until(late.quiet)
    expect(late.statuses.length - before).toBeLessThanOrEqual(2)

    for (const agent of agents) agent.command()
    writeFileSync(join(repo, 'a.ts'), 'a\nb\n')
    writeFileSync(join(repo, 'dirty.ts'), 'version 3\n')
    writeFileSync(join(repo, 'new.ts'), 'n\n')
    const ending = late.statuses.length
    for (const agent of agents) agent.end()
    for (const agent of agents) {
      const items = await agent.items()
      expect(items.map((i) => [i.label, i.state, i.added, i.removed])).toEqual([
        ['a.ts', undefined, 1, 0],
        ['dirty.ts', undefined, 1, 1],
        ['new.ts', 'new', 1, 0],
      ])
      expect(await agent.patch(items[1]!)).toContain('-v2\n+version 3')
    }
    expect(late.statuses.length - ending).toBeLessThanOrEqual(2)
  })

  it("one that starts while another's status is on its way isn't given changes from before it started", async () => {
    const repo = repoWith({ 'theirs.ts': 'a\n', 'mine.ts': 'a\n' })
    const late = lateGit()
    const [first, second] = await agentsOn([repo, repo], late.machine)
    late.hold()
    first!.send()
    await first!.opened(0)
    await until(() => late.held() === 1)
    // Already there when the second starts, but not in what git saw for the first.
    writeFileSync(join(repo, 'theirs.ts'), 'changed\n')
    second!.send()
    await second!.opened(1)
    late.release()
    await until(late.quiet)
    second!.command()
    writeFileSync(join(repo, 'mine.ts'), 'changed\n')
    second!.end()
    expect(labels(await second!.items())).toEqual(['mine.ts'])
  })

  it("one that ends while another's status is on its way still lists its last change", async () => {
    const repo = repoWith({ 'a.ts': 'a\n', 'b.ts': 'b\n' })
    const late = lateGit()
    const [first, second] = await agentsOn([repo, repo], late.machine)
    first!.send()
    await first!.opened(0)
    second!.send()
    await second!.opened(1)
    await until(late.quiet)
    first!.command()
    second!.command()
    writeFileSync(join(repo, 'a.ts'), 'changed\n')
    late.hold()
    first!.end()
    await until(() => late.held() === 1)
    writeFileSync(join(repo, 'b.ts'), 'changed\n')
    second!.end()
    late.release()
    expect(labels(await second!.items())).toEqual(['a.ts', 'b.ts'])
  })

  it('look at each worktree by itself', async () => {
    const repo = repoWith({ 'a.ts': 'a\n' })
    const other = join(tempDir(), 'tree')
    git(repo, 'worktree', 'add', '-q', other)
    const late = lateGit()
    const [here, there] = await agentsOn([repo, other], late.machine)
    here!.send()
    there!.send()
    await here!.opened(0)
    await there!.opened(1)
    await until(late.quiet)
    here!.command()
    there!.command()
    writeFileSync(join(repo, 'here.ts'), 'x\n')
    writeFileSync(join(other, 'there.ts'), 'x\n')
    here!.end()
    there!.end()
    expect(labels(await here!.items())).toEqual(['here.ts'])
    expect(labels(await there!.items())).toEqual(['there.ts'])
    expect(new Set(late.statuses)).toEqual(new Set([repo, other]))
  })
})
