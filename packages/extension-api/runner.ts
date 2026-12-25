// The extension side of the protocol (docs/extension-protocol.md): takes an extension's default export, says hello,
// gives it a host that calls the core over the connection, and answers the core's calls into its hooks. Step 2 of
// docs/plans/out-of-process-extensions.md runs it inside the core's own process over an in-memory pipe; step 4 runs the
// same code in a process of its own, over a socket. Imports nothing outside this package and no Node API. MIT.
//
// Synchronous host calls (decided for step 2):
// - reads the core keeps a snapshot of (chats, globalInstructions, home) are answered from it;
// - writes that return nothing (ONE_WAY_HOST_METHODS) go as notifications, never waited on;
// - any other synchronous read is asked for and answered before it returns: at once over the in-process pipe, and in
//   an extension's own process (node-runner.ts) by blocking until the core answers, up to SYNC_ANSWER_MS. If no answer
//   comes in that time, or over a transport that can neither, it throws a clear error and never hangs;
// - now() follows the core's clock from the hello's offset when the core can't answer at once.

import type { Extension, ExtensionHost, ExtensionProcess, ExtensionStorage, ExtensionValues } from './index.ts'
import {
  type Described,
  EXTENSION_METHODS,
  type HelloParams,
  type HelloResult,
  HOST_METHODS,
  type HostEntry,
  hostWireMethods,
  ONE_WAY_HOST_METHODS,
  PROTOCOL_METHODS,
  PROTOCOL_VERSION,
  ProtocolError,
  RPC_ERRORS,
  type RpcParams,
  type Snapshot,
} from './protocol.ts'
import { type LineTransport, type Peer, rpcPeer } from './rpc.ts'

type Fn = (...args: unknown[]) => unknown
type HookEntryLike = { params: readonly string[]; returns: string; item: string | null; local?: readonly string[] }

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date)

// An extension as data: every function replaced by true, as the hello carries it. Dates become ISO strings.
export function describeExtension(extension: Extension): Described<Extension> {
  const walk = (value: unknown): unknown => {
    if (typeof value === 'function') return true
    if (Array.isArray(value)) return value.map(walk)
    if (value instanceof Date) return value.toISOString()
    if (isPlainObject(value)) {
      const out: Record<string, unknown> = {}
      for (const [key, inner] of Object.entries(value)) if (inner !== undefined) out[key] = walk(inner)
      return out
    }
    return value
  }
  return walk(extension) as Described<Extension>
}

// The key an array of an extension's items is told apart by, per field: tools by name, panels by id, upgrades by
// version. From the hook table, so it stays in step with it.
export const ITEM_KEYS: ReadonlyMap<string, string> = new Map(
  Object.entries(EXTENSION_METHODS as Record<string, HookEntryLike>)
    .filter(([, entry]) => entry.item)
    .map(([method, entry]) => [method.split('.')[1]!, entry.item!]),
)

// The function at a hook's wire method in an extension, with what it's called on: extension.tools.frame.render with
// item 'weather' is extension.tools.find((t) => t.name === 'weather').frame.render.
export function hookAt(extension: Extension, method: string, item: unknown): { fn: Fn; self: unknown } | undefined {
  const [, field, ...rest] = method.split('.')
  if (!field) return undefined
  let self: unknown = extension
  let value: unknown = (extension as unknown as Record<string, unknown>)[field]
  if (Array.isArray(value)) {
    const key = ITEM_KEYS.get(field)
    if (!key) return undefined
    value = value.find((one) => isPlainObject(one) && one[key] === item)
  }
  for (const part of rest) {
    if (!isPlainObject(value)) return undefined
    self = value
    value = value[part]
  }
  return typeof value === 'function' ? { fn: value as Fn, self } : undefined
}

export type RunnerOptions = {
  manifest: HelloParams['manifest']
  transport: LineTransport
  runtime?: HelloParams['runtime']
  // The runner's clock; tests give their own.
  clock?: () => number
  // How long a synchronous host call waits for the core over a transport that can block (rpc.ts SYNC_ANSWER_MS).
  syncTimeoutMs?: number
}

export type Runner = {
  // Resolves with the core's answer to the hello; rejects if the core refused it.
  ready: Promise<HelloResult>
  // Closes the connection.
  close(): void
}

// Serves one extension over a transport: hello first, then the core's calls into it until kothar.shutdown.
export function serveExtension(extension: Extension, options: RunnerOptions): Runner {
  const clock = options.clock ?? (() => Date.now())
  let hello: HelloResult | undefined
  let clockOffset = 0
  const snapshot: Snapshot = {}
  // APIs this extension provides (host.provide), by name.
  const provided = new Map<string, Record<string, unknown>>()
  // Processes it spawned, by handle.
  const processes = new Map<string, { output: ((chunk: string) => void)[]; exit: ((code: number | null, tail: string) => void)[] }>()
  let shuttingDown = false

  const peer: Peer = rpcPeer(
    options.transport,
    {
    onRequest: (method, params, request) => {
      if (!hello || shuttingDown) throw new ProtocolError(RPC_ERRORS.NotReady, 'Not ready')
      if (method === PROTOCOL_METHODS.shutdown) {
        shuttingDown = true
        return null
      }
      if (method === PROTOCOL_METHODS.providedCall) {
        const api = provided.get(String(params.name))
        const fn = api?.[String(params.method)]
        if (typeof fn !== 'function') throw new ProtocolError(RPC_ERRORS.MethodNotFound, `No such provided method: ${String(params.name)}.${String(params.method)}`)
        return (fn as Fn).apply(api, Array.isArray(params.args) ? params.args : [])
      }
      return callHook(method, params, request.progress)
    },
    onNotification: (method, params) => {
      if (method === PROTOCOL_METHODS.snapshot) Object.assign(snapshot, params)
      else if (method === PROTOCOL_METHODS.processOutput) {
        for (const listener of processes.get(String(params.process))?.output ?? []) listener(String(params.chunk))
      } else if (method === PROTOCOL_METHODS.processExit) {
        const found = processes.get(String(params.process))
        processes.delete(String(params.process))
        for (const listener of found?.exit ?? []) listener((params.code as number | null) ?? null, String(params.stderrTail ?? ''))
      }
    },
    },
    options.syncTimeoutMs !== undefined ? { syncTimeoutMs: options.syncTimeoutMs } : {},
  )

  // A host call the grant doesn't cover throws at once, as the in-process guard does: the core is asked, so its words
  // (and its refusal) come back when it can answer at once; otherwise the runner says so itself. The core refuses it
  // anyway; this only keeps the error where the extension's code expects it.
  const wire = hostWireMethods()
  const guard = (method: string) => {
    const use = wire.get(method)
    if (!hello || !use || hello.granted.includes(use)) return
    const answer = peer.requestSync(method, {})
    if (!answer.answered) answer.promise.catch(() => {})
    throw new Error(`${extension.name} needs an update (${method} needs "${use}" in its manifest's uses)`)
  }

  // A synchronous host read: answered at once, or (over a transport that can't) an error saying so.
  const readSync = (method: string, params?: RpcParams): unknown => {
    guard(method)
    const answer = peer.requestSync(method, params)
    if (answer.answered) return answer.result
    answer.promise.catch(() => {})
    if (peer.blocks) throw new Error(`Kothar didn't answer ${method} in time (${extension.name} asked for it synchronously)`)
    throw new Error(`${method} needs an answer at once, which this connection can't give yet`)
  }

  const storageOn = (method: string, dir: string, first: RpcParams = {}): ExtensionStorage => ({
    dir,
    read: (name) => readSync(`${method}.read`, { ...first, name }) as string | undefined,
    write: (name, text, options) => void readSync(`${method}.write`, { ...first, name, text, ...(options && { options }) }),
    append: (name, text) => void readSync(`${method}.append`, { ...first, name, text }),
    remove: (name) => void readSync(`${method}.remove`, { ...first, name }),
    list: (folder) => readSync(`${method}.list`, { ...first, ...(folder !== undefined && { folder }) }) as ReturnType<ExtensionStorage['list']>,
  })

  const named = (names: readonly string[], args: unknown[]): RpcParams => {
    const params: RpcParams = {}
    names.forEach((name, i) => {
      if (args[i] !== undefined) params[name] = args[i]
    })
    return params
  }

  // The host the extension's code gets: the same shape as the in-process one.
  const host = {} as Record<string, unknown>
  for (const [name, raw] of Object.entries(HOST_METHODS) as [keyof ExtensionHost, HostEntry<keyof ExtensionHost>][]) {
    const method = `host.${name}`
    if (raw.kind === 'value') {
      // home: from the snapshot, which the core fills only when files is granted.
      Object.defineProperty(host, name, {
        enumerable: true,
        get: () => {
          if (snapshot.home !== undefined) return snapshot.home
          if (hello?.home !== undefined) return hello.home
          throw new Error(`host.${name} needs "${raw.use}" in the manifest's uses`)
        },
      })
      continue
    }
    if (raw.kind === 'words') {
      const words: Record<string, Fn> = {}
      for (const [word, names] of Object.entries(raw.methods)) words[word] = (...args) => readSync(`${method}.${word}`, named(names as readonly string[], args))
      host[name] = words
      continue
    }
    if (raw.kind === 'storage') {
      if (raw.scope === 'own') Object.defineProperty(host, name, { enumerable: true, get: () => storageOn(method, hello?.storageDir ?? '') })
      else if (raw.scope === 'chat') {
        host[name] = (chatId: string) => {
          const dir = String(readSync(`${method}.dir`, { chatId }))
          return storageOn(method, dir, { chatId })
        }
      } else {
        host[name] = () =>
          (readSync(method) as { chatId: string; dir: string }[]).map(({ chatId, dir }) => ({ chatId, storage: storageOn('host.chatStorage', dir, { chatId }) }))
      }
      continue
    }
    const entry = raw as { kind: 'call'; params: readonly string[]; returns: string; bridge?: string; handle?: string; stream?: string }
    if (name === 'now') {
      host.now = () => {
        const answer = peer.requestSync(method)
        if (answer.answered) return new Date(String(answer.result))
        answer.promise.catch(() => {})
        return new Date(clock() + clockOffset)
      }
      continue
    }
    if (name === 'chats' || name === 'globalInstructions') {
      host[name] = () => {
        const kept = snapshot[name]
        return kept !== undefined ? kept : readSync(method)
      }
      continue
    }
    if (entry.bridge === 'provide') {
      host.provide = (provideName: string, api: Record<string, unknown>) => {
        provided.set(provideName, api)
        const methods = Object.keys(api).filter((key) => typeof api[key] === 'function')
        peer.notify(method, { name: provideName, methods } as RpcParams)
      }
      continue
    }
    if (entry.bridge === 'use') {
      host.use = (useName: string) => {
        const found = readSync(method, { name: useName }) as { methods: string[] } | undefined
        if (!found) return undefined
        const api: Record<string, Fn> = {}
        for (const one of found.methods) api[one] = (...args) => peer.request(PROTOCOL_METHODS.useCall, { name: useName, method: one, args })
        return api
      }
      continue
    }
    if (entry.handle === 'process') {
      host.spawn = async (...args: unknown[]): Promise<ExtensionProcess> => {
        const { process } = (await peer.request(method, named(entry.params, args))) as { process: string }
        const listeners = { output: [] as ((chunk: string) => void)[], exit: [] as ((code: number | null, tail: string) => void)[] }
        processes.set(process, listeners)
        return {
          onOutput: (listener) => void listeners.output.push(listener),
          onExit: (listener) => void listeners.exit.push(listener),
          stop: () => void peer.request(PROTOCOL_METHODS.processStop, { process }).catch(() => {}),
        }
      }
      continue
    }
    if (entry.stream === 'stdout') {
      host.run = (command: string, args: string[], runOptions?: { onStdout?: (chunk: string) => void } & Record<string, unknown>) => {
        const { onStdout, ...rest } = runOptions ?? {}
        const params = named(entry.params, [command, args, runOptions && rest])
        if (onStdout) params.stdout = true
        return peer.request(method, params, onStdout ? { onProgress: (value) => onStdout(String(value)) } : {})
      }
      continue
    }
    if (entry.returns === 'async') {
      host[name] = (...args: unknown[]) => peer.request(method, named(entry.params, args))
      continue
    }
    if (name in ONE_WAY_HOST_METHODS) {
      host[name] = (...args: unknown[]) => peer.notify(method, named(entry.params, args))
      continue
    }
    host[name] = (...args: unknown[]) => readSync(method, named(entry.params, args))
  }
  // Every call-kind member checks the grant first (readSync's do already; this covers the rest).
  for (const [name, entry] of Object.entries(HOST_METHODS) as [string, { kind: string }][]) {
    if (entry.kind !== 'call') continue
    const fn = host[name]
    if (typeof fn !== 'function') continue
    host[name] = (...args: unknown[]) => {
      guard(`host.${name}`)
      return (fn as Fn)(...args)
    }
  }
  const extensionHost = host as unknown as ExtensionHost

  // A context as the hook expects it, from its wire form.
  const contextOf = (wire: unknown) => ({ values: ((wire as { values?: ExtensionValues } | undefined)?.values ?? {}) as ExtensionValues, host: extensionHost })

  // progress sends part of the answer ($/progress): it stands in for setup.install's report and an upgrade's progress.
  const callHook = (method: string, params: RpcParams, progress: (value: unknown) => void): unknown => {
    const entry = (EXTENSION_METHODS as Record<string, HookEntryLike>)[method]
    if (!entry) throw new ProtocolError(RPC_ERRORS.MethodNotFound, `No such method: ${method}`)
    const found = hookAt(extension, method, params.item)
    if (!found) throw new ProtocolError(RPC_ERRORS.MethodNotFound, `${extension.name} has no ${method}`)
    const args = entry.params.map((name) => {
      if (name === 'context') return contextOf(params.context)
      if (name === 'call') return { ...(params.call as object), host: extensionHost }
      if (name === 'run') return extensionHost.run
      if (entry.local?.includes(name)) return progress
      return params[name]
    })
    return found.fn.apply(found.self, args)
  }

  const accept = (result: unknown) => {
    hello = result as HelloResult
    clockOffset = Date.parse(hello.now) - clock()
    if (hello.home !== undefined) snapshot.home = hello.home
    return hello
  }
  // Accepted as the answer arrives, so the core's first call, right behind it, finds the runner ready; over a
  // synchronous transport, before this returns.
  let ready: Promise<HelloResult>
  try {
    const answer = peer.requestSync(
      PROTOCOL_METHODS.hello,
      {
        protocol: PROTOCOL_VERSION,
        manifest: options.manifest,
        extension: describeExtension(extension),
        ...(options.runtime && { runtime: options.runtime }),
      } satisfies HelloParams as unknown as RpcParams,
      (outcome) => {
        if (outcome.ok) accept(outcome.result)
      },
    )
    ready = answer.answered ? Promise.resolve(hello!) : answer.promise.then(() => hello!)
  } catch (error) {
    ready = Promise.reject(error)
  }
  ready.catch(() => {})

  return { ready, close: () => peer.close() }
}

