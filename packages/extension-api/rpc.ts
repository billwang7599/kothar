// One end of a protocol connection (docs/extension-protocol.md): requests, notifications, responses, cancelling and
// progress over a line transport. Both sides use it: the runner in an extension's process and the core. Like
// protocol.ts it imports nothing outside this package and no Node API, so it runs wherever JavaScript does. MIT.
//
// A transport carries whole lines. The in-memory pipe (memoryPipe) hands each line to the other end at once, inside
// the send: that's step 2's in-process transport, and it lets a synchronous call be answered synchronously
// (requestSync). A real process's socket answers later; requestSync then says it wasn't answered and the caller falls
// back (a snapshot, a cached answer). Nothing here waits a fixed time.

import {
  encodeMessage,
  isNotification,
  isRequest,
  parseLine,
  PROTOCOL_METHODS,
  ProtocolError,
  RPC_ERRORS,
  type RpcError,
  type RpcId,
  type RpcMessage,
  type RpcParams,
  type RpcRequest,
} from './protocol.ts'

// Lines in and out. send takes a line ending in '\n' (encodeMessage's); onLine gets one without it. close ends the
// connection for both ends: each end's onClose runs once.
export type LineTransport = {
  send(line: string): void
  onLine(listener: (line: string) => void): void
  onClose(listener: () => void): void
  close(): void
  // Sends a request's line and blocks until the answer to id comes back, then returns that answer's line; undefined if
  // none came within timeoutMs or the connection closed. Only a transport that can block has it (an extension's own
  // process: node-runner.ts, with a thread doing the socket's work). Other lines that arrive meanwhile are delivered
  // through onLine afterwards, in order, never inside the wait.
  exchange?(line: string, id: RpcId, timeoutMs: number): string | undefined
}

// How long a synchronous host call over a blocking transport waits for the core before it's an error.
export const SYNC_ANSWER_MS = 5_000

// Two connected ends in this process. sync (the default): a line sent reaches the other end before send returns, so a
// request whose handler answers at once is answered before request returns. sync: false delivers on a later microtask,
// as a socket would, for tests that need a real process's timing.
export function memoryPipe(options: { sync?: boolean } = {}): [LineTransport, LineTransport] {
  const sync = options.sync ?? true
  let closed = false
  const make = () => {
    const lines: ((line: string) => void)[] = []
    const closes: (() => void)[] = []
    return { lines, closes }
  }
  const a = make()
  const b = make()
  const closeBoth = () => {
    if (closed) return
    closed = true
    for (const listener of [...a.closes, ...b.closes]) listener()
  }
  const end = (own: ReturnType<typeof make>, other: ReturnType<typeof make>): LineTransport => ({
    send(line) {
      if (closed) return
      const text = line.endsWith('\n') ? line.slice(0, -1) : line
      const deliver = () => {
        if (!closed) for (const listener of other.lines) listener(text)
      }
      if (sync) deliver()
      else queueMicrotask(deliver)
    },
    onLine: (listener) => void own.lines.push(listener),
    onClose: (listener) => void own.closes.push(listener),
    close: closeBoth,
  })
  return [end(a, b), end(b, a)]
}

// What a request's handler gets besides its params: progress sends part of the answer before it ($/progress), and
// cancelled says whether the other side has given up on it ($/cancelRequest).
export type RequestContext = { id: RpcId; progress(value: unknown): void; readonly cancelled: boolean }

export type PeerHandlers = {
  // A request: its result, or a promise of one. Throw a ProtocolError for a protocol error, anything else for Failed.
  onRequest(method: string, params: RpcParams, context: RequestContext): unknown
  // A notification other than $/cancelRequest and $/progress.
  onNotification?(method: string, params: RpcParams): void
  // A line the other side sent that couldn't be read, or an answer to nothing; for logs.
  onBadLine?(error: ProtocolError, line: string): void
  // The connection closed.
  onClose?(): void
  // Nothing is in flight either way any more: called after an answer is sent or received that leaves none.
  onQuiet?(): void
}

// A remote error, rethrown: the message is the other side's, code and data come along, and kind (from data.kind) labels
// it as the error it came from was labelled (a CompletionErrorKind, say).
export class RemoteError extends Error {
  readonly code: number
  readonly data?: unknown
  readonly kind?: string
  constructor(error: RpcError) {
    super(error.message)
    this.name = 'RemoteError'
    this.code = error.code
    if (error.data !== undefined) this.data = error.data
    const kind = (error.data as { kind?: unknown } | undefined)?.kind
    if (typeof kind === 'string') this.kind = kind
  }
}

// An error as a response's: ProtocolErrors keep their code; anything else is Failed, with its kind when it has one.
export function errorOf(error: unknown): RpcError {
  if (error instanceof ProtocolError) return error.toRpc()
  if (error instanceof RemoteError) return { code: error.code, message: error.message, ...(error.data !== undefined && { data: error.data }) }
  const message = error instanceof Error ? error.message : String(error)
  const kind = (error as { kind?: unknown } | null)?.kind
  return { code: RPC_ERRORS.Failed, message, ...(typeof kind === 'string' && { data: { kind } }) }
}

export type { Outcome }

// A request's answer, or that it hasn't come yet.
export type SyncAnswer = { answered: true; result: unknown } | { answered: false; promise: Promise<unknown> }

type Outcome = { ok: true; result: unknown } | { ok: false; error: Error }
type Waiting = {
  resolve(result: unknown): void
  reject(error: Error): void
  onProgress?: (value: unknown) => void
  // Called as the answer arrives, before anything after it on the connection is read.
  onAnswer?: (outcome: Outcome) => void
  outcome?: Outcome
}

export type Peer = ReturnType<typeof rpcPeer>

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof (value as { then?: unknown } | null)?.then === 'function'

// One end of a connection. ids are this end's own: prefix keeps them apart from the other end's in logs ('c' for the
// core, numbers for the runner).
// syncTimeoutMs: how long requestSync blocks on a transport that can (exchange); SYNC_ANSWER_MS by default.
export function rpcPeer(transport: LineTransport, handlers: PeerHandlers, options: { prefix?: string; syncTimeoutMs?: number } = {}) {
  const waiting = new Map<RpcId, Waiting>()
  // Requests from the other side still being handled, so a $/cancelRequest can answer them Cancelled.
  const handling = new Map<RpcId, { cancelled: boolean; answered: boolean }>()
  let next = 1
  let closed = false
  const nextId = (): RpcId => (options.prefix ? `${options.prefix}${next++}` : next++)

  const quiet = () => {
    if (!closed && waiting.size === 0 && handling.size === 0) handlers.onQuiet?.()
  }
  const write = (message: RpcMessage) => {
    if (!closed) transport.send(encodeMessage(message))
  }
  const respond = (id: RpcId, result: unknown) => write({ jsonrpc: '2.0', id, result: result === undefined ? null : result })
  const fail = (id: RpcId | null, error: RpcError) => write({ jsonrpc: '2.0', id, error })

  const answer = (request: RpcRequest) => {
    const state = { cancelled: false, answered: false }
    handling.set(request.id, state)
    const finish = (send: () => void) => {
      if (state.answered) return
      state.answered = true
      handling.delete(request.id)
      send()
      quiet()
    }
    const context: RequestContext = {
      id: request.id,
      progress: (value) => {
        if (!state.answered) write({ jsonrpc: '2.0', method: PROTOCOL_METHODS.progress, params: { id: request.id, value } })
      },
      get cancelled() {
        return state.cancelled
      },
    }
    let result: unknown
    try {
      result = handlers.onRequest(request.method, request.params ?? {}, context)
    } catch (error) {
      finish(() => fail(request.id, errorOf(error)))
      return
    }
    if (!isThenable(result)) {
      finish(() => respond(request.id, result))
      return
    }
    result.then(
      (value) => finish(() => respond(request.id, value)),
      (error) => finish(() => fail(request.id, errorOf(error))),
    )
  }

  const settle = (id: RpcId, outcome: { result: unknown } | { error: RpcError }) => {
    const found = waiting.get(id)
    if (!found) return false
    waiting.delete(id)
    // Kept on the entry too, for requestSync: a promise's callbacks run later even when it's already settled.
    found.outcome = 'error' in outcome ? { ok: false, error: new RemoteError(outcome.error) } : { ok: true, result: outcome.result === null ? undefined : outcome.result }
    found.onAnswer?.(found.outcome)
    if (found.outcome.ok) found.resolve(found.outcome.result)
    else found.reject(found.outcome.error)
    quiet()
    return true
  }

  const receive = (line: string) => {
    let message: RpcMessage
    try {
      message = parseLine(line)
    } catch (error) {
      const problem = error as ProtocolError
      handlers.onBadLine?.(problem, line)
      fail(null, problem.toRpc())
      return
    }
    if (isRequest(message)) return answer(message)
    if (isNotification(message)) {
      const params = message.params ?? {}
      if (message.method === PROTOCOL_METHODS.cancel) {
        const state = handling.get(params.id as RpcId)
        if (state && !state.answered) {
          state.cancelled = true
          state.answered = true
          handling.delete(params.id as RpcId)
          fail(params.id as RpcId, { code: RPC_ERRORS.Cancelled, message: 'Cancelled' })
          quiet()
        }
        return
      }
      if (message.method === PROTOCOL_METHODS.progress) {
        waiting.get(params.id as RpcId)?.onProgress?.(params.value)
        return
      }
      handlers.onNotification?.(message.method, params)
      return
    }
    const answered = 'error' in message ? { error: message.error } : { result: message.result }
    if (message.id === null || !settle(message.id, answered)) {
      handlers.onBadLine?.(new ProtocolError(RPC_ERRORS.InvalidRequest, `An answer to no request (${String(message.id)})`), line)
    }
  }
  transport.onLine(receive)

  transport.onClose(() => {
    if (closed) return
    closed = true
    for (const found of waiting.values()) found.reject(new RemoteError({ code: RPC_ERRORS.InternalError, message: 'The connection closed' }))
    waiting.clear()
    handling.clear()
    handlers.onClose?.()
  })

  const send = (
    method: string,
    params: RpcParams | undefined,
    onProgress?: (value: unknown) => void,
    onAnswer?: (outcome: Outcome) => void,
    blocking = false,
  ) => {
    const id = nextId()
    if (closed) {
      const error = new RemoteError({ code: RPC_ERRORS.InternalError, message: 'The connection closed' })
      const promise = Promise.reject(error)
      promise.catch(() => {})
      return { id, promise, entry: { resolve() {}, reject() {}, outcome: { ok: false, error } } as Waiting }
    }
    let entry!: Waiting
    const promise = new Promise<unknown>((resolve, reject) => {
      entry = { resolve, reject, ...(onProgress && { onProgress }), ...(onAnswer && { onAnswer }) }
      waiting.set(id, entry)
    })
    const message: RpcMessage = { jsonrpc: '2.0', id, method, ...(params && { params }) }
    // A transport that can block waits here for the answer, which settles the entry before this returns.
    if (blocking && transport.exchange) {
      const answer = transport.exchange(encodeMessage(message), id, options.syncTimeoutMs ?? SYNC_ANSWER_MS)
      if (answer !== undefined) receive(answer)
    } else write(message)
    return { id, promise, entry }
  }

  return {
    // A request; resolves with its result (undefined for null), rejects with a RemoteError.
    request(method: string, params?: RpcParams, options: { onProgress?: (value: unknown) => void } = {}): Promise<unknown> {
      return send(method, params, options.onProgress).promise
    },
    // A request with its id, so it can be cancelled.
    start(method: string, params?: RpcParams, options: { onProgress?: (value: unknown) => void } = {}) {
      const { id, promise } = send(method, params, options.onProgress)
      return { id, promise }
    },
    // A request answered before this returns when the other side answers at once over a synchronous transport, or
    // within syncTimeoutMs over one that can block (exchange); otherwise its promise. A synchronous error answer throws
    // its RemoteError.
    // onAnswer runs as the answer arrives, before the next line is read: for what must be in place before it (the hello).
    requestSync(method: string, params?: RpcParams, onAnswer?: (outcome: Outcome) => void): SyncAnswer {
      const { promise, entry } = send(method, params, undefined, onAnswer, true)
      const outcome = entry.outcome
      if (!outcome) return { answered: false, promise }
      // Settled already: its rejection is thrown here, so the promise's own is handled.
      promise.catch(() => {})
      if (outcome.ok) return { answered: true, result: outcome.result }
      throw outcome.error
    },
    notify(method: string, params?: RpcParams) {
      write({ jsonrpc: '2.0', method, ...(params && { params }) })
    },
    // Gives up on one of this end's requests: the other side is told, and the request rejects with Cancelled.
    cancel(id: RpcId) {
      const found = waiting.get(id)
      if (!found) return
      waiting.delete(id)
      write({ jsonrpc: '2.0', method: PROTOCOL_METHODS.cancel, params: { id } })
      found.reject(new RemoteError({ code: RPC_ERRORS.Cancelled, message: 'Cancelled' }))
      quiet()
    },
    // Requests this end sent that haven't been answered, and requests it's still handling.
    get busy(): number {
      return waiting.size + handling.size
    },
    get closed(): boolean {
      return closed
    },
    // Whether requestSync can block for an answer: the transport has exchange.
    get blocks(): boolean {
      return !!transport.exchange
    },
    close() {
      transport.close()
    },
  }
}
