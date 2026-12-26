// The tools agents call: start_process, list_processes, read_output and stop_process.
import { existsSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve, sep } from 'node:path'
import type { ChatSummary, Extension, ExtensionHost, SpaceDetail } from '@kothar/extension-api'
import { LIST_FILE } from './list-file.ts'
import type { Lists } from './lists.ts'
import { tail } from './output.ts'
import { duration, type Proc } from './proc.ts'
import { type Runner, waitFor } from './runner.ts'

export const READ_DEFAULT_LINES = 100
export const READ_MAX_LINES = 500
// How long start_process waits to report a process that fails at once, or the port it opened.
export const SETTLE_MS = 2000
// How long stop_process waits for it to go; the Machine kills what ignores SIGTERM after its own grace.
export const STOP_WAIT_MS = 7000

const within = (inner: string, outer: string) => inner === outer || inner.startsWith(outer.replace(/\/?$/, sep))
const real = (path: string) => {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

export function processTools({ listOf, logDir, load }: Lists, { start, stop }: Runner, options: { now: () => number; settleMs: number; stopWaitMs: number }): Extension['tools'] {
  const { now, settleMs, stopWaitMs } = options

  // Home's chat id: the one space with no work folder of its own.
  const HOME = 'main'

  const spaceOf = (host: ExtensionHost, caller: ChatSummary): SpaceDetail & { workDir: string } => {
    const space = host.space(caller.id)
    // The first line is what the chat's row shows for the failed call, and what the agent passes on: say it plainly.
    if (!space?.workDir)
      throw new Error(
        space?.id === HOME
          ? 'Home has no work folder, so processes can’t run here. Open a space with a folder, or make one, and start it there.'
          : 'This space has no work folder, so processes can’t run in it.',
      )
    if (!load(host, space.id)) {
      const file = join(logDir(host, space.id), LIST_FILE)
      throw new Error(`Kothar can’t read this space’s list of processes just now (${file}), so nothing was changed. Try again in a moment.`)
    }
    return space as SpaceDetail & { workDir: string }
  }

  const find = (spaceId: string, ref: unknown) => {
    const wanted = text(ref)
    const list = listOf(spaceId)
    const proc =
      list.find((p) => p.id === wanted) ??
      list.findLast((p) => p.name === wanted && p.status === 'running') ??
      list.findLast((p) => p.name === wanted)
    if (!proc) throw new Error(`No process "${wanted}" in this space. list_processes shows them.`)
    return proc
  }

  // Where a command may run: the space's work folder or one of its checkouts. Relative paths start where the agent's
  // shell does, the first checkout, else the work folder.
  const cwdOf = (space: SpaceDetail & { workDir: string }, asked: string) => {
    const roots = [space.workDir, ...space.checkouts.map((c) => c.path)]
    const start = space.checkouts.find((c) => existsSync(c.path))?.path ?? space.workDir
    const cwd = asked ? (isAbsolute(asked) ? asked : resolve(start, asked)) : start
    if (!roots.some((root) => within(real(cwd), real(root)))) {
      throw new Error(`cwd must be inside the space’s work folder (${space.workDir}) or one of its checkouts`)
    }
    if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new Error(`No such folder: ${cwd}`)
    return cwd
  }

  const summary = (proc: Proc) => ({
    id: proc.id,
    name: proc.name,
    status: proc.status,
    ...(proc.code !== undefined && proc.status === 'exited' && { exitCode: proc.code }),
    command: proc.command,
    cwd: proc.cwd,
    startedBy: proc.startedBy,
    [proc.status === 'running' ? 'uptime' : 'ran']: duration((proc.endedAt ?? now()) - proc.startedAt),
    ...(proc.url && { url: proc.url }),
    ...(proc.quit && proc.status === 'stopped' && { stoppedWhen: 'Kothar quit' }),
  })

  return [
    {
      name: 'start_process',
      description:
        'Start a long-running command (a dev server, a watcher) for this space. It keeps running after your turn ' +
        'ends, until stop_process, and its output is kept. Runs with sh -c in cwd (default: where your shell ' +
        'starts; it must be inside the space’s work folder or a checkout). Refuses a duplicate of one already ' +
        'running. Returns its id, status, the first lines it printed, and its address once it opens a port. ' +
        "With notify: 'exit', a message with its exit code and last lines wakes you once it exits on its own, so " +
        'you can start a command that finishes (a CI watch, a long build or test run), carry on, and not poll. ' +
        'Home has no work folder, so it can’t start processes: there, tell the user to open or make a space instead.',
      inputSchema: {
        type: 'object',
        properties: {
          command: { type: 'string', minLength: 1, description: 'The shell command, e.g. npm run dev' },
          cwd: { type: 'string', description: 'Folder to run it in, absolute or relative' },
          name: { type: 'string', description: 'A short name to know it by, e.g. web' },
          notify: {
            type: 'string',
            enum: ['exit'],
            description: "'exit': wake this chat with its exit code and last lines when it exits on its own",
          },
        },
        required: ['command'],
      },
      offered: () => true,
      async run(input, { caller, host }) {
        const command = text(input.command)
        if (!command) throw new Error('command is empty')
        const space = spaceOf(host, caller)
        const cwd = cwdOf(space, text(input.cwd))
        const name = text(input.name) || (command.length > 40 ? `${command.slice(0, 39)}…` : command)
        if (input.notify !== undefined && input.notify !== 'exit') throw new Error("notify is 'exit' or left out")
        const notify = input.notify === 'exit' ? { notify: caller.id } : {}
        const proc = await start(host, space, { command, cwd, name, startedBy: caller.name, ...notify })
        // Long enough to catch a command that fails at once, or the port a server opens.
        const ready = new Promise<void>((resolve) => {
          const check = setInterval(() => (proc.port !== undefined || proc.status !== 'running') && done(), 50)
          const done = () => (clearInterval(check), resolve())
          void proc.ended.then(done)
          setTimeout(done, settleMs)
        })
        await ready
        return { ...summary(proc), output: tail(proc, 20) }
      },
    },
    {
      name: 'list_processes',
      description:
        'List this space’s processes from start_process, running ones and recently ended ones, with their ids, ' +
        'status, uptime and address.',
      inputSchema: { type: 'object', properties: {} },
      offered: () => true,
      run(_input, { caller, host }) {
        const list = listOf(spaceOf(host, caller).id)
        return list.length ? list.map(summary) : 'No processes in this space.'
      },
    },
    {
      name: 'read_output',
      description:
        'The last lines a process printed, stdout and stderr together ' +
        `(default ${READ_DEFAULT_LINES}, at most ${READ_MAX_LINES}).`,
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Its id or name' },
          lines: { type: 'integer', minimum: 1, maximum: READ_MAX_LINES },
        },
        required: ['id'],
      },
      offered: () => true,
      run(input, { caller, host }) {
        const proc = find(spaceOf(host, caller).id, input.id)
        const asked = Number(input.lines ?? READ_DEFAULT_LINES)
        const lines = Number.isFinite(asked) ? Math.min(READ_MAX_LINES, Math.max(1, Math.floor(asked))) : 0
        const output = tail(proc, lines || READ_DEFAULT_LINES)
        return { ...summary(proc), output: output || '(no output yet)' }
      },
    },
    {
      name: 'stop_process',
      description: 'Stop a process from start_process, with everything it started.',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string', description: 'Its id or name' } },
        required: ['id'],
      },
      offered: () => true,
      async run(input, { caller, host }) {
        const proc = find(spaceOf(host, caller).id, input.id)
        if (proc.status !== 'running') return { ...summary(proc), note: 'It had already ended.' }
        stop(proc)
        await waitFor(proc.ended, stopWaitMs)
        return summary(proc)
      },
    },
  ]
}
