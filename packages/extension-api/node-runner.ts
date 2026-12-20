// An extension's own process (step 4 of docs/plans/out-of-process-extensions.md): the core starts this file with Node,
// and it imports the extension's main.mjs and serves it over the protocol (runner.ts) on a local socket the core made
// for it alone. Unlike the rest of this package it uses Node's APIs: it's the Node runner, the paved path. An extension
// in another language speaks the same protocol on the same socket (docs/extension-protocol.md).
//
// The core passes, in the environment:
// - KOTHAR_EXTENSION_SOCKET: the socket (a Unix socket path, or a Windows named pipe) to connect to;
// - KOTHAR_EXTENSION_MAIN: the extension's main.mjs;
// - KOTHAR_EXTENSION_MANIFEST: the approved manifest's id, version, api, uses and background, as JSON;
// - KOTHAR_EXTENSION_SYNC_MS (optional): how long a synchronous host call waits for the core.
//
// Synchronous host calls (host.chat, host.read, host.storage.read, …) must answer before they return, but a socket
// answers later. So a thread of its own does the socket's reading and writing, and a synchronous call blocks this thread
// (Atomics.wait) until that thread hands it the answer, or until the wait runs out, when the call throws a clear error.
// Nothing else on the connection runs during the wait: lines that arrive meanwhile are delivered after it, in order.
// stdout and stderr are free for the extension's own logs; the core tags them with its id.

import { realpathSync } from 'node:fs'
import { MessageChannel, receiveMessageOnPort, Worker } from 'node:worker_threads'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Extension } from './index.ts'
import type { HelloParams, RpcId } from './protocol.ts'
import type { LineTransport } from './rpc.ts'
import { serveExtension } from './runner.ts'

// The line an extension that didn't load ends its stderr with: LOAD_ERROR {"message", "code"?}.
export const LOAD_ERROR = 'KOTHAR_LOAD_ERROR'

// This file, for the core to start.
export const RUNNER_FILE = fileURLToPath(import.meta.url)

// The socket thread, as plain JavaScript so it loads the same under any runtime that runs this file. It connects,
// writes what this thread posts, and posts back every line it reads, except the answer this thread is blocked on,
// which goes on the sync port with the flag set to 1 (2: the connection closed).
const SOCKET_THREAD = `
const { workerData } = require('node:worker_threads')
const net = require('node:net')
const { socket: path, flag, lines, sync } = workerData
let waitId = null
let closed = false
let buffer = ''
const wake = (value) => { Atomics.store(flag, 0, value); Atomics.notify(flag, 0) }
const answers = (line, id) => {
  try {
    const message = JSON.parse(line)
    return message !== null && typeof message === 'object' && message.id === id && !('method' in message)
  } catch { return false }
}
const socket = net.connect(path)
socket.setEncoding('utf8')
socket.on('data', (chunk) => {
  buffer += chunk
  let at
  while ((at = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, at)
    buffer = buffer.slice(at + 1)
    if (!line.trim()) continue
    if (waitId !== null && answers(line, waitId)) {
      waitId = null
      sync.postMessage(line)
      wake(1)
      continue
    }
    lines.postMessage({ line })
  }
})
socket.on('error', () => {})
socket.on('close', () => {
  closed = true
  lines.postMessage({ closed: true })
  wake(2)
})
lines.on('message', (message) => {
  if (message.cancel !== undefined) { if (waitId === message.cancel) waitId = null; return }
  if (message.end) { socket.end(); return }
  if (message.wait !== undefined) {
    if (closed) return wake(2)
    waitId = message.wait
  }
  if (!closed) socket.write(message.line)
})
`

// The connection to the core, for serveExtension: lines through the socket thread, and exchange that blocks.
export function socketTransport(socket: string): LineTransport {
  const lines = new MessageChannel()
  const sync = new MessageChannel()
  const flag = new Int32Array(new SharedArrayBuffer(4))
  const thread = new Worker(SOCKET_THREAD, {
    eval: true,
    workerData: { socket, flag, lines: lines.port2, sync: sync.port2 },
    transferList: [lines.port2, sync.port2],
  })
  thread.unref()
  const onLine: ((line: string) => void)[] = []
  const onClose: (() => void)[] = []
  let closed = false
  const deliver = (line: string) => {
    for (const listener of onLine) listener(line)
  }
  const ended = () => {
    if (closed) return
    closed = true
    lines.port1.close()
    sync.port1.close()
    for (const listener of onClose) listener()
  }
  lines.port1.on('message', (message: { line?: string; closed?: true }) => {
    if (message.line !== undefined) deliver(message.line)
    else if (message.closed) ended()
  })
  // An answer that came after its wait ran out: an ordinary line now, after whatever is running.
  const late = () => {
    for (let found = receiveMessageOnPort(sync.port1); found; found = receiveMessageOnPort(sync.port1)) {
      const line = found.message as string
      queueMicrotask(() => deliver(line))
    }
  }
  return {
    send(line) {
      if (!closed) lines.port1.postMessage({ line })
    },
    onLine: (listener) => void onLine.push(listener),
    onClose: (listener) => void onClose.push(listener),
    close() {
      if (closed) return
      lines.port1.postMessage({ end: true })
    },
    exchange(line: string, id: RpcId, timeoutMs: number) {
      if (closed) return undefined
      late()
      Atomics.store(flag, 0, 0)
      lines.port1.postMessage({ line, wait: id })
      const woke = Atomics.wait(flag, 0, 0, timeoutMs)
      const found = receiveMessageOnPort(sync.port1)
      if (found) return found.message as string
      if (woke === 'timed-out') lines.port1.postMessage({ cancel: id })
      return undefined
    },
  }
}

// What the core passed, read and checked.
function fromEnvironment(env: NodeJS.ProcessEnv) {
  const socket = env.KOTHAR_EXTENSION_SOCKET
  const main = env.KOTHAR_EXTENSION_MAIN
  const manifest = env.KOTHAR_EXTENSION_MANIFEST
  if (!socket || !main || !manifest) throw new Error('Kothar starts this runner itself: it needs KOTHAR_EXTENSION_SOCKET, KOTHAR_EXTENSION_MAIN and KOTHAR_EXTENSION_MANIFEST')
  const syncMs = Number(env.KOTHAR_EXTENSION_SYNC_MS)
  return { socket, main, manifest: JSON.parse(manifest) as HelloParams['manifest'], ...(syncMs > 0 && { syncMs }) }
}

export async function runExtensionProcess(env: NodeJS.ProcessEnv = process.env) {
  const { socket, main, manifest, syncMs } = fromEnvironment(env)
  // Imported before connecting: an extension that doesn't load says why on stderr, which the core shows, and never
  // reaches the hello.
  const extension: Extension | undefined = (await import(pathToFileURL(main).href)).default
  if (!extension || typeof extension !== 'object') throw new Error('main.mjs has no default export')
  const transport = socketTransport(socket)
  // The core closed the connection (it stopped this extension, or quit, or crashed): nothing more will be asked.
  transport.onClose(() => process.exit(0))
  serveExtension(extension, {
    manifest,
    transport,
    runtime: { name: 'node', version: process.versions.node },
    ...(syncMs !== undefined && { syncTimeoutMs: syncMs }),
  })
}

// Run as the process's entry, not when imported (tests import socketTransport). Node names this module by its real
// path (macOS's /var is /private/var), so the entry is compared as one too.
const entry = (() => {
  try {
    return process.argv[1] && realpathSync(process.argv[1])
  } catch {
    return process.argv[1]
  }
})()
if (entry === RUNNER_FILE) {
  runExtensionProcess().catch((error) => {
    // The stack for the logs, then why, as the core reads it (LOAD_ERROR), last so it's in the tail the core keeps.
    const message = error instanceof Error ? error.message : String(error)
    const code = (error as { code?: unknown } | null)?.code
    process.stderr.write(`${error instanceof Error ? (error.stack ?? message) : message}\n${LOAD_ERROR} ${JSON.stringify({ message, ...(typeof code === 'string' && { code }) })}\n`)
    // Not process.exit: stderr to a pipe is written later, and it must get there.
    process.exitCode = 1
  })
}
