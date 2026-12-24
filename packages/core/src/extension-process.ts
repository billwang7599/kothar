// A community extension in a process of its own (step 4 of docs/plans/out-of-process-extensions.md), started through
// the Machine like an engine (design rule 6). Only with KOTHAR_EXTENSION_RPC=1, and only for extensions whose hooks can
// all wait for an answer (processBlocker in extension-rpc.ts); every other one stays in Kothar's process, as in step 2.
//
// Each start makes a private local socket (a Unix socket in a folder only this user can open, or a Windows named pipe),
// listens for exactly one connection, starts the Node runner (@kothar/extension-api/node-runner) with the socket's
// path, and stops listening once the runner connects. The connection is the protocol's: newline JSON-RPC, as in step 2.
// The runner's stdout and the tail of its stderr are logged with the extension's id.
//
// stop() closes the connection, which ends the runner, and stops its process through the Machine, so an old version's
// memory goes with it. Kothar quitting stops the Machine's processes too; if Kothar itself dies, the runner sees its
// connection close and exits.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { LOAD_ERROR, RUNNER_FILE } from '@kothar/extension-api/node-runner'
import type { HelloParams } from '@kothar/extension-api/protocol'
import { PROTOCOL_METHODS, validateHello } from '@kothar/extension-api/protocol'
import type { LineTransport } from '@kothar/extension-api/rpc'
import type { Launch } from './extension-rpc.ts'
import type { EngineProcess, Machine } from './shared.ts'

// The Node runner every Node extension's process runs, as TypeScript.
export const NODE_RUNNER = RUNNER_FILE

// The runner's files as plain JavaScript: a runner started from TypeScript loads Node's type stripper too, about 10 MB
// more per extension. Made once per user and version of the runner in <tmp>/kothar-runner-<user>-<hash>, a folder only
// this user can open (checked before it's used, so no one else's files run), and reused by later runs of Kothar. Falls
// back to the TypeScript if that can't be made.
//
// The user is in the name because /tmp is shared: with one name per version, whoever ran Kothar first owned the folder
// and every other user on the machine fell back to the TypeScript runner for good (+28 MB and +33 ms per extension; how
// the speed check's runner user, gha-perf on kothar-ci, read 89.6 MB where the baseline says 61.2).
const RUNNER_FILES = ['node-runner', 'runner', 'rpc', 'protocol']
let runnerScript: string | undefined
export function runnerEntry(): string {
  runnerScript ??= makeRunnerScript()
  return runnerScript
}

/** This user's name for the runner folder: the uid on Unix, the user name elsewhere. */
export const runnerUser = () => (typeof process.getuid === 'function' ? String(process.getuid()) : userInfo().username.replace(/[^\w.-]/g, '_'))

/** The runner as plain JavaScript in this user's folder under `base`, or the TypeScript runner if that can't be made. */
export function makeRunnerScript(base = tmpdir()): string {
  try {
    const from = dirname(RUNNER_FILE)
    const sources = RUNNER_FILES.map((name) => readFileSync(join(from, `${name}.ts`), 'utf8'))
    const dir = join(base, `kothar-runner-${runnerUser()}-${createHash('sha256').update(sources.join('\0')).digest('hex').slice(0, 16)}`)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const made = lstatSync(dir)
    const mine = typeof process.getuid !== 'function' || made.uid === process.getuid()
    if (!made.isDirectory() || !mine || (process.platform !== 'win32' && (made.mode & 0o077) !== 0)) throw new Error(`${dir} isn't a folder only this user can open`)
    const local = new RegExp(String.raw`(['"])\./(${RUNNER_FILES.join('|')})\.ts\1`, 'g')
    RUNNER_FILES.forEach((name, i) => {
      const file = join(dir, `${name}.mjs`)
      const js = stripTypeScriptTypes(sources[i]!).replace(local, '$1./$2.mjs$1')
      if (existsSync(file) && readFileSync(file, 'utf8') === js) return
      // Written aside and renamed, so a runner starting meanwhile (another Kothar) never reads half a file.
      const aside = `${file}.${process.pid}`
      writeFileSync(aside, js)
      renameSync(aside, file)
    })
    return join(dir, 'node-runner.mjs')
  } catch (error) {
    console.error(`Extensions start from TypeScript: ${error instanceof Error ? error.message : error}`)
    return RUNNER_FILE
  }
}
// How long a process may take to connect and say hello before its start counts as failed.
export const EXTENSION_START_MS = 15_000

export type ProcessOptions = {
  machine: Machine
  // The extension's id, for logs.
  id: string
  // Its main.mjs.
  main: string
  // The approved manifest, as the hello must repeat it.
  manifest: HelloParams['manifest']
  // Where it runs: its storage folder.
  cwd: string
  // Logs the runner's output; console.error by default.
  log?(line: string): void
  startMs?: number
  // Extra environment for the runner (tests: KOTHAR_EXTENSION_SYNC_MS).
  env?: Record<string, string>
}

// Where the runner connects: a fresh name each start, so a stale one never gets in the way.
function socketPlace(): { path: string; cleanup(): void } {
  if (process.platform === 'win32') return { path: `\\\\.\\pipe\\kothar-extension-${randomBytes(12).toString('hex')}`, cleanup() {} }
  // mkdtemp makes the folder readable by this user only, so no one else can connect. A short base keeps the path under
  // the Unix socket limit (~104 bytes on macOS).
  const dir = mkdtempSync(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'kx-'))
  return { path: join(dir, 's'), cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

// The Node to run the runner with: this one, or Electron's own as Node in the desktop app.
function nodeCommand(): { command: string; env: Record<string, string> } {
  return { command: process.execPath, env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {} }
}

// A Launch whose runner is a process of its own: what rpcExtension starts on the first call.
export function processLaunch(options: ProcessOptions): Launch & { readonly pid: number | undefined } {
  const log = options.log ?? ((line: string) => console.error(line))
  const lineListeners: ((line: string) => void)[] = []
  const closeListeners: (() => void)[] = []
  const queue: string[] = []
  let socket: Socket | undefined
  let server: Server | undefined
  let proc: EngineProcess | undefined
  let place: { path: string; cleanup(): void } | undefined
  let startTimer: ReturnType<typeof setTimeout> | undefined
  let closed = false
  let heard = false
  let buffer = ''

  const close = () => {
    if (closed) return
    closed = true
    clearTimeout(startTimer)
    server?.close()
    socket?.end()
    socket?.destroy()
    proc?.kill()
    place?.cleanup()
    for (const listener of closeListeners) listener()
  }

  const attach = (connection: Socket) => {
    if (socket || closed) return void connection.destroy()
    socket = connection
    // One connection only: no one else gets in once the runner has.
    server?.close()
    place?.cleanup()
    connection.setEncoding('utf8')
    connection.on('data', (chunk: string) => {
      if (!heard) {
        heard = true
        clearTimeout(startTimer)
      }
      buffer += chunk
      let at: number
      while ((at = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, at)
        buffer = buffer.slice(at + 1)
        if (line.trim()) for (const listener of lineListeners) listener(line)
      }
    })
    connection.on('error', () => {})
    connection.on('close', close)
    for (const line of queue.splice(0)) connection.write(line)
  }

  const transport: LineTransport = {
    send(line) {
      if (closed) return
      if (socket) socket.write(line)
      else queue.push(line)
    },
    onLine: (listener) => void lineListeners.push(listener),
    onClose: (listener) => void closeListeners.push(listener),
    close,
  }

  const run = () => {
    place = socketPlace()
    server = createServer(attach)
    server.on('error', (error) => {
      log(`${options.id}: couldn't open its connection: ${error.message}`)
      close()
    })
    server.listen(place.path)
    const node = nodeCommand()
    proc = options.machine.spawn(node.command, [runnerEntry()], {
      cwd: options.cwd,
      env: {
        ...node.env,
        ...options.env,
        KOTHAR_EXTENSION_SOCKET: place.path,
        KOTHAR_EXTENSION_MAIN: options.main,
        KOTHAR_EXTENSION_MANIFEST: JSON.stringify(options.manifest),
      },
    })
    let out = ''
    proc.onStdout((chunk) => {
      out += chunk
      let at: number
      while ((at = out.indexOf('\n')) >= 0) {
        log(`${options.id}: ${out.slice(0, at)}`)
        out = out.slice(at + 1)
      }
    })
    proc.onExit((code, stderrTail) => {
      // Stopped by Kothar: expected. Otherwise a crash, or it never loaded: say why.
      if (!closed && (code !== 0 || !heard)) log(`${options.id} stopped unexpectedly (exit ${code ?? 'signal'})${stderrTail.trim() ? `: ${stderrTail.trim()}` : ''}`)
      lastExit = { code, stderrTail }
      close()
    })
    startTimer = setTimeout(() => {
      log(`${options.id} didn't start within ${Math.round((options.startMs ?? EXTENSION_START_MS) / 1000)} s`)
      close()
    }, options.startMs ?? EXTENSION_START_MS)
    ;(startTimer as { unref?: () => void }).unref?.()
  }

  let lastExit: { code: number | null; stderrTail: string } | undefined
  return {
    transport,
    run,
    stop: close,
    get pid() {
      return proc?.pid
    },
    // Why the process ended, once it has: for a load error in Settings.
    get exit() {
      return lastExit
    },
  } as Launch & { readonly pid: number | undefined; readonly exit: typeof lastExit }
}

// Why a runner didn't load its extension, from the end of its stderr: the error it threw, with its code (so a missing
// package reads as one), or what it printed last.
export function loadErrorFrom(stderrTail: string): Error {
  const lines = stderrTail.trim().split('\n').filter(Boolean)
  const said = lines.findLast((line) => line.startsWith(`${LOAD_ERROR} `))
  if (said) {
    try {
      const { message, code } = JSON.parse(said.slice(LOAD_ERROR.length + 1)) as { message: string; code?: string }
      return Object.assign(new Error(message), code !== undefined && { code })
    } catch {
      // Not as written: fall through.
    }
  }
  return new Error(lines.length ? `it didn't start: ${lines.at(-1)}` : "it didn't start")
}

// Starts the extension's process only to hear its hello: what it is (its described default export) without running it
// in Kothar's process. The answer is never sent, so the runner sees its connection close and exits. Rejects with why it
// didn't say hello: its load error, from stderr.
export function describeInProcess(options: ProcessOptions): Promise<HelloParams> {
  return new Promise((resolve, reject) => {
    const launch = processLaunch({ ...options, log: options.log ?? (() => {}) }) as ReturnType<typeof processLaunch> & {
      exit?: { code: number | null; stderrTail: string }
    }
    let done = false
    launch.transport.onLine((line) => {
      if (done) return
      done = true
      try {
        const message = JSON.parse(line) as { method?: string; params?: unknown }
        if (message.method !== PROTOCOL_METHODS.hello) throw new Error(`it sent ${message.method ?? 'an answer'} before its hello`)
        // Said as a load error is, not as the protocol's.
        const said = (message.params as { extension?: { id?: unknown } } | undefined)?.extension?.id
        if (said !== options.manifest.id) throw new Error(`its id "${String(said)}" is not its manifest's "${options.manifest.id}"`)
        resolve(validateHello(message.params as Record<string, unknown>))
      } catch (error) {
        reject(error)
      }
      launch.stop()
    })
    launch.transport.onClose(() => {
      if (done) return
      done = true
      // The exit may come just after the connection closes: its stderr says why.
      const why = () => reject(loadErrorFrom(launch.exit?.stderrTail ?? ''))
      if (launch.exit) why()
      else setImmediate(why)
    })
    launch.run()
  })
}
