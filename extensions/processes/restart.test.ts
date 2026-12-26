import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { ExtensionHost, ExtensionListItem, ExtensionNoteOptions, ExtensionView } from '@kothar/extension-api'
import { storageAt } from '../../packages/core/src/extension-host.ts'
import { createProcessesExtension, KEEP_ENDED, LIST_FILE, MAX_RUNNING, MOVED_BACKUP, OUTPUT, PANEL, SPACE_DIR } from './index.ts'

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
  // Each look at the clock is a moment later, so nothing ends at the same time as another.
  let clock = Date.now()
  const made = createProcessesExtension({ settleMs: 10, stopWaitMs: 200, now: () => clock++ })
  const procs: { exit: Exit; output: (chunk: string) => void; stops: number }[] = []
  // Makes saves fail as the test says, as on a full disk.
  const disk: { write?: string } = {}
  const chatStorage = (id: string) => {
    const real = storageAt(join(dir, 'chats', id), 'the chat')
    const write = (name: string, text: string) => {
      if (disk.write) throw Object.assign(new Error(disk.write), { code: disk.write })
      real.write(name, text)
    }
    return { ...real, write }
  }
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
    chatStorage,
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
  return { ...made, host, context, procs, tool, render, act, dir, disk }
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

// A space's processes folder with a list, as text, and logs left by an earlier run.
function saved(g: ReturnType<typeof garage>, list: string, logs: Record<string, string>) {
  const at = join(g.dir, 'chats', 's1', SPACE_DIR)
  mkdirSync(at, { recursive: true })
  writeFileSync(join(at, LIST_FILE), list)
  for (const [name, text] of Object.entries(logs)) writeFileSync(join(at, name), text)
  const asides = () => readdirSync(at).filter((name) => name.startsWith(`${LIST_FILE}.damaged-`))
  return { at, asides, read: (name: string) => readFileSync(join(at, name), 'utf8'), list: () => JSON.parse(readFileSync(join(at, LIST_FILE), 'utf8')) }
}
const ended = (id: string, name: string) => ({ id, name, command: `run ${name}`, cwd: '/', startedBy: 'Shop', status: 'exited', code: 0, startedAt: 1, endedAt: 2 })

it.each([
  ['cut short', '{"next":7,"processes":[{"id":"p3","na'],
  ['not a list', '{"next":7,"processes":{}}'],
  ['another kind of value', 'null'],
])('moves a damaged list aside (%s), keeps every log, says so once and never takes over an old log', async (_how, text) => {
  const g = garage()
  const files = saved(g, text, { 'p3.log': 'three\n', 'p7.log.1': 'seven\n' })
  const first = g.run()
  await first.extension.onStart!(first.context)
  expect(files.read('p3.log')).toBe('three\n')
  expect(files.read('p7.log.1')).toBe('seven\n')
  expect(files.asides().map(files.read)).toEqual([text])
  expect(g.notes.map((n) => n.text)).toEqual([expect.stringMatching(/list of processes was damaged.*kept in/)])
  expect(g.notes[0]!.text).toContain(files.at)
  expect((await first.tool('start_process', { command: 'npm run dev', name: 'web' })).id).toBe('p8')

  // The next start says nothing more, and a second damaged list leaves the first one kept.
  const second = g.run()
  await second.extension.onStart!(second.context)
  expect(g.notes.filter((n) => n.text.includes('damaged'))).toHaveLength(1)
  writeFileSync(join(files.at, LIST_FILE), 'broken again')
  const third = g.run()
  await third.extension.onStart!(third.context)
  expect(files.asides().map(files.read).toSorted()).toEqual([text, 'broken again'].toSorted())
  expect(files.read('p3.log')).toBe('three\n')
})

it('keeps the logs of a damaged list even when the new list could not be saved before the next start', async () => {
  const g = garage()
  const files = saved(g, '{', { 'p3.log': 'three\n' })
  const first = g.run()
  first.disk.write = 'ENOSPC'
  await first.extension.onStart!(first.context)
  expect(existsSync(join(files.at, LIST_FILE))).toBe(false)
  const second = g.run()
  await second.extension.onStart!(second.context)
  expect(files.read('p3.log')).toBe('three\n')
  expect((await second.tool('start_process', { command: 'npm run dev', name: 'web' })).id).toBe('p4')
})

it('says nothing about an empty list file with no logs', async () => {
  const g = garage()
  saved(g, '', {})
  const first = g.run()
  await first.extension.onStart!(first.context)
  expect(g.notes).toEqual([])
  expect((await first.tool('start_process', { command: 'npm run dev', name: 'web' })).id).toBe('p1')
})

it('touches nothing while the list can’t be read, says so to the agent, and reads it once it can', async () => {
  const g = garage()
  const text = JSON.stringify({ next: 3, processes: [ended('p3', 'build')] })
  const files = saved(g, text, { 'p3.log': 'three\n' })
  const file = join(files.at, LIST_FILE)
  chmodSync(file, 0)
  const first = g.run()
  await first.extension.onStart!(first.context)
  await expect(async () => first.tool('start_process', { command: 'npm run dev', name: 'web' })).rejects.toThrow(/can’t read this space’s list of processes just now/)
  await first.extension.onProcessesChanged!('s1', first.context)
  await first.extension.onStop!(first.context)
  expect(first.procs).toHaveLength(0)
  expect(readdirSync(files.at).toSorted()).toEqual(['p3.log', LIST_FILE])
  expect(g.notes).toEqual([])

  await first.extension.onStart!(first.context)
  chmodSync(file, 0o644)
  expect(files.read(LIST_FILE)).toBe(text)
  expect(rows(await first.render()).map((r) => r.label)).toEqual(['build'])
  expect((await first.tool('start_process', { command: 'npm run dev', name: 'web' })).id).toBe('p4')
})

it('keeps an entry it can’t make out, with its log, beside the good ones', async () => {
  const g = garage()
  const odd = { id: 'p5', name: 'web', startedAt: 'yesterday' }
  const files = saved(g, JSON.stringify({ processes: [null, ended('p1', 'build'), odd] }), { 'p1.log': 'one\n', 'p5.log': 'five\n' })
  const first = g.run()
  await first.extension.onStart!(first.context)
  expect(first.processes('s1').map((p) => p.name)).toEqual(['build'])
  expect((await first.tool('start_process', { command: 'npm run dev', name: 'web' })).id).toBe('p6')
  expect(files.list().processes).toEqual([expect.objectContaining({ id: 'p1' }), expect.objectContaining({ id: 'p6' }), odd])
  expect(files.read('p5.log')).toBe('five\n')
  expect(g.notes).toEqual([])
})

it('leaves the saved list whole when a save fails, and saves it at the next change', async () => {
  const g = garage()
  const first = g.run()
  await first.extension.onStart!(first.context)
  await first.tool('start_process', { command: 'npm run dev', name: 'web' })
  const file = join(g.dir, 'chats', 's1', SPACE_DIR, LIST_FILE)
  const before = readFileSync(file, 'utf8')
  first.disk.write = 'ENOSPC'
  await first.tool('start_process', { command: 'npm test', name: 'tests' })
  expect(readFileSync(file, 'utf8')).toBe(before)
  delete first.disk.write
  await first.extension.onProcessesChanged!('s1', first.context)
  expect(JSON.parse(readFileSync(file, 'utf8')).processes.map((p: { name: string }) => p.name)).toEqual(['web', 'tests'])
})

it('makes a move into the space’s folder again when the last one was cut short', async () => {
  const g = garage()
  mkdirSync(join(g.store, 's1'), { recursive: true })
  writeFileSync(join(g.store, 's1', LIST_FILE), JSON.stringify({ next: 1, processes: [ended('p1', 'web')] }))
  writeFileSync(join(g.store, 's1', 'p1.log'), 'ready\n')
  const at = join(g.dir, 'chats', 's1', SPACE_DIR)
  // What a copy that never finished leaves.
  mkdirSync(`${at}.moving`, { recursive: true })
  writeFileSync(join(`${at}.moving`, 'p1.log'), 'rea')
  const first = g.run()
  await first.extension.onStart!(first.context)
  expect(first.processes('s1')).toMatchObject([{ id: 'p1', lines: ['ready'] }])
  expect(existsSync(`${at}.moving`)).toBe(false)
})

// A dev server started first, then as many finished runs as a space keeps.
async function serverAndRuns(t: ReturnType<ReturnType<typeof garage>['run']>) {
  await t.extension.onStart!(t.context)
  await t.tool('start_process', { command: 'npm run dev', name: 'web' })
  t.procs[0]!.output('ready\n')
  for (let n = 1; n <= KEEP_ENDED; n++) {
    await t.tool('start_process', { command: `npm test ${n}`, name: `test ${n}` })
    t.procs[n]!.output(`run ${n}\n`)
    t.procs[n]!.exit(0, '')
  }
}

it('keeps a process listed, with its log, when it’s restarted after many others ended', async () => {
  const g = garage()
  const t = g.run()
  await serverAndRuns(t)
  const restarted = t.act({ name: 'restart', value: 'p1' })
  t.procs[0]!.exit(null, '')
  await restarted
  expect(t.processes('s1').find((p) => p.id === 'p1')).toMatchObject({ status: 'running', lines: ['ready', '--- restarted ---'] })
  expect(readFileSync(join(g.dir, 'chats', 's1', SPACE_DIR, 'p1.log'), 'utf8')).toBe('ready\n--- restarted ---\n')
})

it('drops the process that ended longest ago, not the one started first', async () => {
  const g = garage()
  const t = g.run()
  await serverAndRuns(t)
  t.procs[0]!.exit(1, '')
  const listed = t.processes('s1').map((p) => p.name)
  expect(listed).toHaveLength(KEEP_ENDED)
  expect(listed).toContain('web')
  expect(listed).not.toContain('test 1')
})
