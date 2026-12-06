import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { ExtensionHost, ExtensionListItem, ExtensionNoteOptions, ExtensionView } from '@kothar/extension-api'
import { createProcessesExtension, LIST_FILE, MAX_RUNNING, MOVED_BACKUP, OUTPUT, PANEL, SPACE_DIR } from './index.ts'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

type Exit = (code: number | null, tail: string) => void

// A garage folder that outlives each "run" of Kothar: every run is a fresh extension on a fake host over the same
// storage, whose spawned processes the test ends by hand.
function garage() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-processes-restart-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const space = { id: 's1', name: 'Shop', folders: [], checkouts: [], workDir: dir, archived: false }
  const store = join(dir, 'store')
  const notes: { text: string; options?: ExtensionNoteOptions }[] = []
  return { dir, store, space, notes, run: () => run(dir, store, space, notes) }
}

function run(dir: string, store: string, space: object, notes: { text: string; options?: ExtensionNoteOptions }[]) {
  const made = createProcessesExtension({ settleMs: 10, stopWaitMs: 200 })
  const procs: { exit: Exit; output: (chunk: string) => void; stops: number }[] = []
  const host = {
    space: () => space,
    spawn: async () => {
      const proc = { exit: (() => {}) as Exit, output: (_chunk: string) => {}, stops: 0 }
      procs.push(proc)
      return {
        stop: () => void proc.stops++,
        onOutput: (f: (chunk: string) => void) => void (proc.output = f),
        onExit: (f: Exit) => void (proc.exit = f),
      }
    },
    storage: { dir: store },
    chatStorage: (id: string) => ({ dir: join(dir, 'chats', id) }),
    chats: () => [space],
    chat: () => space,
    refresh: () => {},
    processes: () => [],
    note: (_chat: string, text: string, options?: ExtensionNoteOptions) => void notes.push({ text, ...(options && { options }) }),
  } as unknown as ExtensionHost
  const context = { values: {}, host } as never
  const caller = { id: 's1', name: 'Shop', engine: 'fake' }
  const tool = (name: string, input: Record<string, unknown>) =>
    made.extension.tools!.find((t) => t.name === name)!.run(input, { caller, values: {}, host } as never) as Promise<any>
  const chat = { id: 's1', name: 'Shop', engine: 'fake', status: 'idle', archived: false, keepsContext: true, folders: [], files: [], createdAt: '' } as never
  const panel = (id: string) => made.extension.panels!.find((p) => p.id === id)!
  const render = async (id = PANEL) => (await panel(id).render(chat, context)) as ExtensionView
  const act = (action: { name: string; value?: string }, id = PANEL) => panel(id).onAction!(action, chat, context)
  return { ...made, host, context, procs, tool, render, act, dir }
}

function partsOf(view: ExtensionView): ExtensionView[] {
  return view.type === 'stack' || view.type === 'row' ? view.children.flatMap(partsOf) : [view]
}
const rows = (view: ExtensionView): ExtensionListItem[] => partsOf(view).flatMap((part) => (part.type === 'list' ? part.items : []))
const texts = (view: ExtensionView) => partsOf(view).flatMap((part) => (part.type === 'text' ? [part.text] : []))

// One run with a dev server still running and a build that failed, ended as Kothar quitting ends it.
async function quitWithTwo(g: ReturnType<typeof garage>) {
  const first = g.run()
  await first.extension.onStart!(first.context)
  await first.tool('start_process', { command: 'npm run dev', name: 'web' })
  first.procs[0]!.output('ready on http://localhost:5173/\n')
  await first.tool('start_process', { command: 'npm run build', name: 'build' })
  first.procs[1]!.output('error TS2304\n')
  first.procs[1]!.exit(2, '')
  await first.extension.onStop!(first.context)
  first.procs[0]!.exit(null, '')
  return first
}

it('lists processes Kothar quitting stopped after a restart, with one note per space, and starts nothing', async () => {
  const g = garage()
  await quitWithTwo(g)
  g.notes.length = 0
  const second = g.run()
  await second.extension.onStart!(second.context)
  expect(second.processes('s1')).toMatchObject([
    { id: 'p1', name: 'web', status: 'stopped', quit: true },
    { id: 'p2', name: 'build', status: 'exited', code: 2 },
  ])
  expect(second.processes('s1')[1]!.quit).toBeUndefined()
  expect(second.procs).toHaveLength(0)
  expect(g.notes).toEqual([{ text: 'web stopped when Kothar quit', options: { panel: PANEL } }])
  // Output from before the restart is read back from the logs.
  expect((await second.tool('read_output', { id: 'build' })).output).toBe('error TS2304')
  expect(await second.tool('list_processes', {})).toEqual([
    expect.objectContaining({ name: 'web', status: 'stopped', stoppedWhen: 'Kothar quit' }),
    expect.not.objectContaining({ stoppedWhen: expect.anything() }),
  ])
  // Turning Processes off and on again, or the next restart, notes nothing more.
  await second.extension.onStop!(second.context)
  await second.extension.onStart!(second.context)
  const third = g.run()
  await third.extension.onStart!(third.context)
  expect(g.notes).toHaveLength(1)
  expect(third.processes('s1')[0]).toMatchObject({ status: 'stopped', quit: true })
})

it('names how many stopped when more than one did', async () => {
  const g = garage()
  const first = g.run()
  await first.extension.onStart!(first.context)
  await first.tool('start_process', { command: 'npm run dev', name: 'web' })
  await first.tool('start_process', { command: 'npm test -- --watch', name: 'tests' })
  await first.extension.onStop!(first.context)
  const second = g.run()
  await second.extension.onStart!(second.context)
  expect(g.notes.map((n) => n.text)).toEqual(['2 processes stopped when Kothar quit: web, tests'])
})

it('counts a process still listed as running, after Kothar was killed, as stopped when it quit', async () => {
  const g = garage()
  const first = g.run()
  await first.extension.onStart!(first.context)
  await first.tool('start_process', { command: 'npm run dev', name: 'web' })
  first.procs[0]!.output('line one\nline two\n')
  // No onStop: Kothar was killed.
  const second = g.run()
  await second.extension.onStart!(second.context)
  const [web] = second.processes('s1')
  expect(web).toMatchObject({ status: 'stopped', quit: true, lines: ['line one', 'line two'] })
  expect(web!.endedAt).toBeGreaterThanOrEqual(web!.startedAt)
  expect(g.notes.map((n) => n.text)).toEqual(['web stopped when Kothar quit'])
})

it('shows a stopped row with Run again at the row’s end, which runs it under the same id only when clicked', async () => {
  const g = garage()
  await quitWithTwo(g)
  const second = g.run()
  await second.extension.onStart!(second.context)
  const [web, build] = rows(await second.render())
  expect(web).toMatchObject({
    label: 'web',
    badges: [expect.objectContaining({ text: 'stopped when Kothar quit' })],
    button: { label: 'Run again', action: { name: 'restart', value: 'p1' } },
  })
  // A stopped server's old address isn't offered.
  expect(web!.description).toBeUndefined()
  expect(web!.link).toBeUndefined()
  expect(build!.button).toBeUndefined()
  await second.act({ name: 'restart', value: 'p1' })
  expect(second.procs).toHaveLength(1)
  expect(second.processes('s1')[0]).toMatchObject({ id: 'p1', status: 'running' })
  expect(second.processes('s1')[0]!.quit).toBeUndefined()
  expect(rows(await second.render())[0]!.button).toMatchObject({ label: 'Stop' })
  // New ids carry on from the last run's.
  expect((await second.tool('start_process', { command: 'npm run lint', name: 'lint' })).id).toBe('p3')
})

it('keeps Run again inside the running limit, and says why inline', async () => {
  const g = garage()
  await quitWithTwo(g)
  const second = g.run()
  await second.extension.onStart!(second.context)
  for (let n = 0; n < MAX_RUNNING; n++) await second.tool('start_process', { command: `sleep ${600 + n}`, name: `job ${n}` })
  await second.act({ name: 'restart', value: 'p1' })
  expect(second.processes('s1')[0]).toMatchObject({ status: 'stopped', quit: true })
  expect(texts(await second.render())).toContain(`This space already runs ${MAX_RUNNING} processes. Stop one with stop_process first.`)
})

it('puts each process’s status and run time under the output popup’s heading', async () => {
  const g = garage()
  const first = await quitWithTwo(g)
  void first
  const second = g.run()
  await second.extension.onStart!(second.context)
  await second.tool('start_process', { command: 'npm run storybook', name: 'storybook' })
  second.procs[0]!.output('Local: http://localhost:6006/\n')
  const statusOf = async (id: string) => {
    await second.act({ name: 'open', value: id })
    const view = await second.render(OUTPUT)
    const [head] = view.type === 'stack' ? view.children : []
    return partsOf(head!).filter((part) => part.type !== 'heading')
  }
  const running = await statusOf('p3')
  expect(running).toEqual([
    expect.objectContaining({ type: 'badge', text: 'running', tone: 'success' }),
    expect.objectContaining({ type: 'elapsed', since: second.processes('s1')[2]!.startedAt }),
    { type: 'link', text: 'localhost:6006', url: 'http://localhost:6006/' },
  ])
  expect(await statusOf('p2')).toEqual([
    expect.objectContaining({ type: 'badge', text: 'exit 2', tone: 'error' }),
    expect.objectContaining({ type: 'text', text: expect.stringMatching(/^ran \d+s$/) }),
  ])
  const quit = await statusOf('p1')
  expect(quit[0]).toMatchObject({ type: 'badge', text: 'stopped when Kothar quit' })
  expect(partsOf(await second.render(OUTPUT)).flatMap((p) => (p.type === 'button' ? [p.label] : []))).toEqual(['Run again', 'Open in Terminal'])
})

it('links a failure note to its row, and says so when that process is no longer listed', async () => {
  const g = garage()
  const first = g.run()
  await first.extension.onStart!(first.context)
  await first.tool('start_process', { command: 'npm run build', name: 'build' })
  first.procs[0]!.exit(2, '')
  expect(g.notes).toEqual([{ text: 'build exited with code 2', options: { panel: PANEL, action: { name: 'open', value: 'p1' } } }])
  await first.act({ name: 'open', value: 'p1' })
  expect(rows(await first.render())[0]).toMatchObject({ selected: true })
  await first.act({ name: 'open', value: 'p9' })
  expect(texts(await first.render())).toContain('That process is no longer listed.')
})

it('keeps the list in the space’s own folder beside the logs, and drops logs left with no list', async () => {
  const g = garage()
  const at = join(g.dir, 'chats', 's1', SPACE_DIR)
  mkdirSync(at, { recursive: true })
  writeFileSync(join(at, 'p1.log'), 'from an old run\n')
  const first = g.run()
  await first.extension.onStart!(first.context)
  expect(existsSync(join(at, 'p1.log'))).toBe(false)
  await first.tool('start_process', { command: 'npm run dev', name: 'web' })
  const saved = JSON.parse(readFileSync(join(at, LIST_FILE), 'utf8'))
  expect(saved).toMatchObject({ next: 1, processes: [{ id: 'p1', name: 'web', command: 'npm run dev', status: 'running' }] })
  expect(saved.processes[0].lines).toBeUndefined()
  expect(existsSync(join(g.store, 's1'))).toBe(false)
})

it('moves a space’s list and logs from the extension’s storage into the space’s folder once, keeping a backup', async () => {
  const g = garage()
  mkdirSync(join(g.store, 's1'), { recursive: true })
  const list = { next: 1, processes: [{ id: 'p1', name: 'web', command: 'npm run dev', cwd: g.dir, status: 'exited', code: 0, startedAt: 1, endedAt: 2 }] }
  writeFileSync(join(g.store, 's1', LIST_FILE), JSON.stringify(list))
  writeFileSync(join(g.store, 's1', 'p1.log'), 'ready\n')
  // A space Kothar no longer has is left alone.
  mkdirSync(join(g.store, 'gone'), { recursive: true })
  writeFileSync(join(g.store, 'gone', 'p1.log'), 'kept\n')
  const first = g.run()
  await first.extension.onStart!(first.context)
  const at = join(g.dir, 'chats', 's1', SPACE_DIR)
  expect(readFileSync(join(at, 'p1.log'), 'utf8')).toBe('ready\n')
  expect(first.processes('s1')).toMatchObject([{ id: 'p1', name: 'web', status: 'exited' }])
  expect(existsSync(join(g.store, 's1'))).toBe(false)
  expect(readFileSync(join(g.store, MOVED_BACKUP, 's1', 'p1.log'), 'utf8')).toBe('ready\n')
  expect(readFileSync(join(g.store, 'gone', 'p1.log'), 'utf8')).toBe('kept\n')
  // A second start moves nothing again.
  const second = g.run()
  await second.extension.onStart!(second.context)
  expect(readFileSync(join(at, 'p1.log'), 'utf8')).toBe('ready\n')
})
