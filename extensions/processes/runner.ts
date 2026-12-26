// Starts, stops and restarts processes, and drops the ones that ended longest ago.
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ExtensionHost, SpaceDetail } from '@kothar/extension-api'
import type { Lists } from './lists.ts'
import { addLines, logWriter, removeLogs, tail } from './output.ts'
import { PANEL } from './panel-ids.ts'
import { endable, endNote, exitMessage, NOTIFY_LINES, type Proc } from './proc.ts'

export const MAX_RUNNING = 8
// Exited and stopped processes a space keeps listed, newest first; older ones go with their logs.
export const KEEP_ENDED = 10

export type Changed = (host: ExtensionHost, spaceId: string, now?: boolean) => void

export const waitFor = (promise: Promise<unknown>, ms: number) =>
  Promise.race([promise, new Promise((resolve) => setTimeout(resolve, ms))])

export type Runner = ReturnType<typeof openRunner>

export function openRunner({ spaces, counters, listOf, logDir }: Lists, changed: Changed, options: { now: () => number; stopWaitMs: number; logMaxBytes: number }) {
  const { now, stopWaitMs } = options
  const writeLog = logWriter(options.logMaxBytes)
  // Set from onStop to onStart: Kothar is quitting or Processes was turned off, so whatever ends was stopped by Kothar.
  let ending = false

  // Ended processes beyond KEEP_ENDED go, the longest ended first. One being restarted is about to run again.
  const prune = (spaceId: string) => {
    const list = listOf(spaceId)
    const ended = list.filter((p) => p.status !== 'running' && !p.restarting).toSorted((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0))
    for (const proc of ended.slice(0, Math.max(0, ended.length - KEEP_ENDED))) {
      removeLogs(proc)
      list.splice(list.indexOf(proc), 1)
    }
  }

  const launch = async (host: ExtensionHost, proc: Proc) => {
    // stderr joins stdout, so the log reads as a terminal would.
    const handle = await host.spawn('/bin/sh', ['-c', `exec 2>&1\n${proc.command}`], {
      cwd: proc.cwd,
      chat: proc.spaceId,
    })
    proc.handle = handle
    handle.onOutput((chunk) => {
      writeLog(proc, chunk)
      const port = proc.port
      addLines(proc, chunk)
      changed(host, proc.spaceId, proc.port !== port)
    })
    handle.onExit((code, stderrTail) => {
      if (proc.handle !== handle) return
      if (proc.partial) addLines(proc, '\n')
      if (stderrTail.trim()) addLines(proc, `${stderrTail.trimEnd()}\n`)
      // Kothar quitting, or Processes turned off, stops it too (onStop runs before the core kills what it spawned).
      proc.status = proc.stopping || ending ? 'stopped' : 'exited'
      proc.code = code
      proc.endedAt = now()
      delete proc.handle
      delete proc.stopping
      proc.end()
      prune(proc.spaceId)
      changed(host, proc.spaceId)
      // A process that failed on its own, or was killed from outside Kothar (out of memory, kill -9), is worth a line
      // in the space. One Kothar stopped isn't.
      const line = proc.status === 'exited' && host.chat(proc.spaceId) ? endNote(proc.name, code) : undefined
      if (line) host.note(proc.spaceId, line, { panel: PANEL, action: { name: 'open', value: proc.id } })
      // notify: 'exit' wakes the chat that asked, with what it printed, as a worker's report wakes its lead: on its own
      // exit, not when someone stopped it, and only while that chat is still there.
      if (proc.notify && proc.status === 'exited' && host.chat(proc.notify)) {
        host.send(proc.notify, exitMessage(proc, code, tail(proc, NOTIFY_LINES)))
      }
    })
    // Stopped while it was starting (its space deleted or archived, Stop pressed): it goes now.
    if (proc.stopping) handle.stop()
  }

  const newProc = (spaceId: string, fields: Pick<Proc, 'name' | 'command' | 'cwd' | 'startedBy' | 'notify' | 'log' | 'id'>) => {
    const proc: Proc = { ...fields, spaceId, status: 'running', startedAt: now(), lines: [], partial: '', ...endable() }
    return proc
  }

  // A running process that would do the same as one about to start.
  const checkFree = (spaceId: string, spec: Pick<Proc, 'name' | 'command' | 'cwd'>, self?: Proc) => {
    const running = listOf(spaceId).filter((p) => p.status === 'running' && p !== self)
    const same = running.find((p) => p.name === spec.name || (p.command === spec.command && p.cwd === spec.cwd))
    if (same) {
      throw new Error(
        `"${same.name}" (${same.id}) is already running ${same.command} in ${same.cwd}. Use it, or stop it with ` +
          'stop_process first.',
      )
    }
    if (running.length >= MAX_RUNNING) {
      throw new Error(`This space already runs ${MAX_RUNNING} processes. Stop one with stop_process first.`)
    }
  }

  type Spec = Pick<Proc, 'command' | 'cwd' | 'name' | 'startedBy' | 'notify'>
  const start = async (host: ExtensionHost, space: SpaceDetail, spec: Spec) => {
    const list = listOf(space.id)
    checkFree(space.id, spec)
    mkdirSync(logDir(host, space.id), { recursive: true })
    const n = (counters.get(space.id) ?? 0) + 1
    counters.set(space.id, n)
    const id = `p${n}`
    const proc = newProc(space.id, { id, ...spec, log: join(logDir(host, space.id), `${id}.log`) })
    spaces.set(space.id, [...list, proc])
    try {
      await launch(host, proc)
    } catch (error) {
      spaces.set(space.id, listOf(space.id).filter((p) => p !== proc))
      // Nothing waiting on it (a space being deleted) waits forever.
      proc.end()
      throw error
    }
    changed(host, space.id)
    return proc
  }

  const stop = (proc: Proc) => {
    if (proc.status !== 'running') return
    proc.stopping = true
    proc.handle?.stop()
  }

  const stopSpace = (spaceId: string) => listOf(spaceId).forEach(stop)

  // The same command again, under the same id, with its output so far kept above a line that says so.
  // A second Restart while one is under way does nothing, rather than stopping the new run or failing.
  const restart = async (host: ExtensionHost, proc: Proc) => {
    if (proc.restarting) return
    proc.restarting = true
    try {
      if (proc.status === 'running') {
        stop(proc)
        changed(host, proc.spaceId)
        await waitFor(proc.ended, stopWaitMs)
        if (proc.status === 'running') throw new Error(`${proc.name} hasn’t stopped yet`)
      }
      checkFree(proc.spaceId, proc, proc)
      mkdirSync(dirname(proc.log), { recursive: true })
      const mark = '--- restarted ---\n'
      writeLog(proc, mark)
      addLines(proc, mark)
      for (const key of ['code', 'endedAt', 'port', 'url', 'exact', 'quit', 'halted'] as const) delete proc[key]
      Object.assign(proc, { status: 'running', startedAt: now(), ...endable() })
      try {
        await launch(host, proc)
      } catch (error) {
        Object.assign(proc, { status: 'exited', code: null, endedAt: now() })
        proc.end()
        throw error
      }
    } finally {
      delete proc.restarting
      changed(host, proc.spaceId)
    }
  }

  // ending: whether Kothar is quitting or Processes is turned off.
  const setEnding = (value: boolean) => void (ending = value)

  return { start, stop, stopSpace, restart, setEnding }
}
