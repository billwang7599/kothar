// Kothar's own connections to the user's MCP servers. Kothar is the only MCP client: engines see these servers' tools
// only as Kothar's (index.ts relays them), so every call passes through here, where it's checked, timed and recorded,
// and secrets never leave Kothar for an engine.
//
// A server starts on first use (a tool call, or Test connection) and stops after it's been idle a while. If it dies,
// the next call starts it again, after a pause that doubles with each crash in a row (1 s up to 30 s); after
// MAX_CRASHES in a row it stays stopped until the user restarts it. Each start, stop, crash and restart is recorded
// in the Activity.
import type { ActivityInput, McpToolResult } from '@kothar/extension-api'
import { Client, InsufficientScopeError, SSEClientTransport, StreamableHTTPClientTransport, UnauthorizedError } from '@modelcontextprotocol/client'
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { keysIn, maskedArgs, maskedParts, maskedText, withoutTokens } from './masking.ts'
import { counted } from './names.ts'
import type { RemoteAuth } from './oauth.ts'
import { masked, type CachedTool, type ServerConfig, type Store } from './store.ts'
import { messageOf } from './util.ts'

export const MAX_CRASHES = 5
export const CONNECT_TIMEOUT_MS = 60_000
export const CALL_TIMEOUT_MS = 10 * 60_000
export const RESULT_RECORDED_CHARS = 4000

// The MCP Apps extension (SEP-1865, spec 2026-01-26), which Kothar tells every server it supports.
export const MCP_APPS_EXTENSION = 'io.modelcontextprotocol/ui'
export const MCP_APP_MIME = 'text/html;profile=mcp-app'

// A tool's MCP Apps metadata (_meta.ui, or the older _meta["ui/resourceUri"]), as CachedTool keeps it.
export function uiOf(meta: unknown): { ui?: NonNullable<CachedTool['ui']> } {
  const record = meta && typeof meta === 'object' ? (meta as Record<string, unknown>) : {}
  const ui = record.ui && typeof record.ui === 'object' ? (record.ui as Record<string, unknown>) : {}
  const uri = typeof ui.resourceUri === 'string' ? ui.resourceUri : record['ui/resourceUri']
  const visibility = Array.isArray(ui.visibility) ? ui.visibility.filter((v): v is 'model' | 'app' => v === 'model' || v === 'app') : undefined
  const resourceUri = typeof uri === 'string' && uri.startsWith('ui://') ? uri : undefined
  if (!resourceUri && !visibility) return {}
  return { ui: { ...(resourceUri && { resourceUri }), ...(visibility && { visibility }) } }
}

export type State = 'stopped' | 'starting' | 'connected' | 'failed' | 'needs-sign-in'
export type Status = { state: State; error?: string; since?: number; crashes: number }

export type ClientsDeps = {
  store: Store
  // The user's home folder (host.home): where stdio servers start.
  home: string
  now: () => number
  // An Activity record (host.activity); the manager masks secrets before it calls this.
  record: (event: ActivityInput) => void
  idleMs: () => number
  // Runs a stdio server through the user's login shell, so it finds what their Terminal finds (npx, uvx, docker).
  // Tests leave it out to run the command as it is.
  shell?: string
  // Waits between restarts; tests make it instant.
  sleep?: (ms: number) => Promise<void>
  // An OAuth sign-in for a remote server, if it has one (oauth.ts).
  authProvider?: (server: ServerConfig) => RemoteAuth | undefined
  // Runs before each connection to a remote server: refreshes a sign-in that's expired or about to (oauth.ts).
  beforeConnect?: (server: ServerConfig) => Promise<void>
  // Runs before a local server starts: throws, in words, if what it runs (npx, uvx, docker) isn't there (runtime.ts).
  beforeLocalStart?: (server: ServerConfig) => Promise<void>
  // A server's tool list changed (it said so, or Kothar listed it again).
  toolsChanged?: (serverId: string) => void
  // A server's status changed (running, stopped, failed, …), for the Settings page to draw again.
  statusChanged?: (serverId: string) => void
}

// Why a server is stopped. After 'changed' a start under way starts over with the settings as they are now; after the
// others it ends.
type Why = 'idle' | 'user' | 'changed' | 'removed' | 'quit'
// A connection being made: by a start, or by a test. close ends what it opened. Once it's to stop: why, stopped rejects,
// and closing settles when its process is gone.
type Attempt = { why?: Why; stopped: PromiseWithResolvers<never>; close: () => Promise<void>; closing?: Promise<void> }
class StoppedStarting extends Error {}
class GaveUp extends Error {}

type Live = { client: Client; config: ServerConfig; closing: boolean; idle?: ReturnType<typeof setTimeout>; calls: number }

// An HTTP error's status, the SDK's or a cause's.
const httpStatus = (error: unknown): number | undefined => {
  const value = error as { status?: unknown; code?: unknown; cause?: unknown } | undefined
  if (typeof value?.status === 'number') return value.status
  if (value?.cause) return httpStatus(value.cause)
  return undefined
}
const signInNeeded = (error: unknown) =>
  error instanceof UnauthorizedError || error instanceof InsufficientScopeError || [401, 403].includes(httpStatus(error) ?? 0) || /\b401\b|unauthori[sz]ed/i.test(messageOf(error))
// The SDK's HTTP errors can end in an empty status text; say the status then.
const httpMessage = (error: unknown) => {
  const status = httpStatus(error)
  const text = messageOf(error).replace(/:\s*$/, '')
  return status && !text.includes(String(status)) ? `${text} (HTTP ${status})` : text
}

// What the work gives, or the signal's reason as soon as it's aborted; the work itself goes on.
async function unlessStopped<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work
  const stopped = Promise.withResolvers<never>()
  const stop = () => stopped.reject(signal.reason)
  signal.addEventListener('abort', stop, { once: true })
  try {
    return await Promise.race([work, stopped.promise])
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

export function openClients(deps: ClientsDeps) {
  const { store } = deps
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const live = new Map<string, Live>()
  const starting = new Map<string, Promise<Live>>()
  const attempts = new Map<string, Set<Attempt>>()
  // Servers being deleted: a call that comes meanwhile doesn't start them again.
  const removing = new Set<string>()
  const statuses = new Map<string, Status>()
  const lastCrash = new Map<string, number>()

  const statusOf = (id: string): Status => statuses.get(id) ?? { state: 'stopped', crashes: 0 }
  const setStatus = (id: string, change: Partial<Status>) => {
    statuses.set(id, { ...statusOf(id), ...change })
    deps.statusChanged?.(id)
  }
  // Text with every saved secret, and anything else shaped like a key, masked; the secrets are read once per use.
  const hider = () => {
    const secrets = store.secretValues()
    return (text: string) => withoutTokens(masked(text, secrets))
  }
  // Why a server failed, in its own words or the connection's, which may repeat its command line or address.
  // keys: the secrets it was started with, which may have been changed or deleted since.
  const failure = (server: ServerConfig, text: string, keys: string[] = []) => {
    const own = keysIn(server.transport === 'stdio' ? [server.command!, ...(server.args ?? [])] : [server.url!])
    return maskedText(masked(text, [...store.secretValues(), ...keys, ...own]))
  }
  const record = (event: ActivityInput) => {
    const hide = hider()
    deps.record({
      ...event,
      title: hide(event.title),
      ...(event.detail !== undefined && { detail: hide(event.detail) }),
      ...(event.result !== undefined && { result: hide(event.result) }),
      ...(event.error !== undefined && { error: hide(event.error) }),
      ...(event.sections && { sections: event.sections.map((s) => ({ label: s.label, text: hide(s.text) })) }),
    })
  }

  // What a server runs or reaches, as the user and the Activity see it (secrets masked by record).
  // Words with spaces or quotes are quoted, as a shell would need them, so the command reads as it runs.
  // Secrets in its own arguments or address are masked here too (masking.ts maskedArgs), since they aren't stored secrets.
  const quote = (word: string) => (/^[\w@%+=:,./•-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`)
  const describe = (server: ServerConfig) =>
    server.transport === 'stdio' ? maskedArgs([server.command!, ...(server.args ?? [])]).map(quote).join(' ') : `${server.transport.toUpperCase()} ${maskedParts([server.url!])}`

  const transportOf = (server: ServerConfig) => {
    const secrets = store.secrets(server.id)
    if (server.transport === 'stdio') {
      const env = { ...getDefaultEnvironment(), ...server.env, ...secrets.env }
      const [command, args] = deps.shell
        ? [deps.shell, ['-lc', 'exec "$@"', 'mcp-server', server.command!, ...(server.args ?? [])]]
        : [server.command!, server.args ?? []]
      return new StdioClientTransport({ command, args, env, stderr: 'pipe', cwd: deps.home })
    }
    const headers = { ...server.headers, ...secrets.headers }
    const authProvider = deps.authProvider?.(server)
    const options = { requestInit: { headers }, ...(authProvider && { authProvider, fetch: authProvider.fetch }) }
    const url = new URL(server.url!)
    return server.transport === 'sse' ? new SSEClientTransport(url, options) : new StreamableHTTPClientTransport(url, options)
  }

  const listAll = async (client: Client) => {
    const tools: CachedTool[] = []
    let cursor: string | undefined
    do {
      const page = await client.listTools(cursor === undefined ? undefined : { cursor })
      for (const tool of page.tools) {
        tools.push({
          name: tool.name,
          ...(tool.description !== undefined && { description: tool.description }),
          inputSchema: tool.inputSchema as CachedTool['inputSchema'],
          ...(tool.annotations && { annotations: tool.annotations as CachedTool['annotations'] }),
          ...uiOf(tool._meta),
        })
      }
      cursor = page.nextCursor
    } while (cursor)
    return tools
  }

  // A fresh client, connected and with its tools listed; stderr's tail goes into a failure's message.
  const connect = async (server: ServerConfig, attempt: Attempt) => {
    if (server.transport !== 'stdio') await deps.beforeConnect?.(server)
    else await deps.beforeLocalStart?.(server)
    const transport = transportOf(server)
    let stderr = ''
    const pipe = (transport as { stderr?: NodeJS.ReadableStream | null }).stderr
    pipe?.on('data', (chunk: Buffer) => (stderr = (stderr + chunk.toString()).slice(-2000)))
    // Checked as the process is about to start, so one stopped before then never starts; after, close ends it.
    const begin = transport.start.bind(transport)
    transport.start = async () => {
      if (attempt.why) throw new StoppedStarting()
      await begin()
    }
    attempt.close = () => transport.close()
    const client = new Client({ name: 'kothar', version: '1.0.0' }, { capabilities: { extensions: { [MCP_APPS_EXTENSION]: { mimeTypes: [MCP_APP_MIME] } } } })
    try {
      await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS })
      const tools = await listAll(client)
      return { client, tools }
    } catch (error) {
      await client.close().catch(() => {})
      const tail = stderr.trim().split('\n').slice(-5).join('\n')
      throw tail ? new Error(`${messageOf(error)}\n${tail}`, { cause: error }) : error
    }
  }

  // Runs open (a connect, and what goes before it) so that stop can end it. If the server's settings or keys change
  // meanwhile, it starts over with the new ones; if it's stopped, switched off or deleted, it rejects with why.
  // opened: runs in the same step as it stops being an attempt, so a stop always finds one or the other.
  type Opened = Awaited<ReturnType<typeof connect>>
  const stoppable = async (given: ServerConfig, open: (server: ServerConfig, attempt: Attempt) => Promise<Opened>, opened?: (done: Opened) => void) => {
    const { id, name } = given
    const saved = !!store.server(id)
    let server = given
    for (;;) {
      const attempt: Attempt = { stopped: Promise.withResolvers(), close: async () => {} }
      attempt.stopped.promise.catch(() => {})
      const others = attempts.get(id) ?? new Set()
      attempts.set(id, others.add(attempt))
      try {
        // Not every transport ends its start when it's closed, so a stop doesn't wait for it to.
        const done = await Promise.race([open(server, attempt), attempt.stopped.promise])
        if (!attempt.why && (!saved || store.server(id))) {
          opened?.(done)
          return done
        }
        await done.client.close().catch(() => {})
      } catch (error) {
        if (!attempt.why) throw error
      } finally {
        others.delete(attempt)
        if (!others.size) attempts.delete(id)
      }
      await attempt.closing
      const now = store.server(id)
      if ((saved && !now) || attempt.why === 'removed') throw new StoppedStarting(`${name} was removed`)
      if (attempt.why !== 'changed') throw new StoppedStarting(`${name} was stopped while it was starting`)
      if (given.enabled && now?.enabled === false) throw new StoppedStarting(`${name} was switched off`)
      server = now ?? server
    }
  }

  const saveTools = (id: string, tools: CachedTool[]) => {
    store.setTools(id, tools, new Date(deps.now()).toISOString())
    deps.toolsChanged?.(id)
  }

  const stopIdle = (entry: Live) => {
    if (entry.idle) clearTimeout(entry.idle)
    entry.idle = setTimeout(() => {
      if (entry.calls > 0) return stopIdle(entry)
      void stop(entry.config.id, 'idle')
    }, deps.idleMs())
    entry.idle.unref?.()
  }

  // After a crash the next start waits, longer each time in a row; after too many it doesn't start.
  const pauseAfterCrash = async (server: ServerConfig, attempt: Attempt, chatId?: string) => {
    const { crashes } = statusOf(server.id)
    if (crashes >= MAX_CRASHES) {
      throw new GaveUp(`${server.name} stopped ${crashes} times in a row, so Kothar left it stopped. Restart it in Settings → MCP servers.`)
    }
    if (!crashes) return
    const wait = Math.min(30_000, 1000 * 2 ** (crashes - 1)) - (deps.now() - (lastCrash.get(server.id) ?? 0))
    if (wait > 0) await sleep(wait)
    if (attempt.why) throw new StoppedStarting()
    record({ kind: 'retry', title: `Restarted MCP server ${server.name} (crash ${crashes} in a row)`, ...(chatId && { chatId }) })
  }

  const start = async (given: ServerConfig, chatId?: string): Promise<Live> => {
    let server = given
    let started = deps.now()
    let keys: string[] = []
    let entry!: Live
    let connected: Opened
    try {
      connected = await stoppable(given, async (now, attempt) => {
        server = now
        await pauseAfterCrash(server, attempt, chatId)
        setStatus(server.id, { state: 'starting', since: deps.now() })
        started = deps.now()
        keys = store.secretValues()
        return connect(server, attempt)
      }, ({ client }) => {
        entry = { client, config: server, closing: false, calls: 0 }
        live.set(server.id, entry)
      })
    } catch (error) {
      // Not a failure of the server's: its status is what the stop left.
      if (error instanceof StoppedStarting || error instanceof GaveUp) throw error
      const signIn = signInNeeded(error)
      const why = failure(server, httpMessage(error), keys)
      setStatus(server.id, { state: signIn ? 'needs-sign-in' : 'failed', error: why, since: deps.now() })
      record({
        kind: 'other',
        title: signIn ? `MCP server ${server.name} needs you to sign in` : `Couldn't start MCP server ${server.name}`,
        detail: describe(server),
        error: why,
        ...(chatId && { chatId }),
      })
      throw signIn ? new Error(`${server.name} needs you to sign in: Settings → MCP servers`, { cause: error }) : error
    }
    connected.client.onclose = () => {
      if (live.get(server.id) !== entry) return
      live.delete(server.id)
      if (entry.idle) clearTimeout(entry.idle)
      if (entry.closing) return
      const count = statusOf(server.id).crashes + 1
      lastCrash.set(server.id, deps.now())
      setStatus(server.id, { state: count >= MAX_CRASHES ? 'failed' : 'stopped', crashes: count, since: deps.now(), error: 'It stopped unexpectedly' })
      record({ kind: 'other', title: `MCP server ${server.name} stopped unexpectedly`, detail: `${count} in a row` })
    }
    // A server that changes its tools says so; Kothar lists them again for the next session.
    connected.client.setNotificationHandler('notifications/tools/list_changed' as never, (async () => {
      try {
        saveTools(server.id, await listAll(connected.client))
      } catch {
        // It's listed again on its next start.
      }
    }) as never)
    // Stopped in that instant: its status is what the stop left.
    if (entry.closing) throw new StoppedStarting(`${server.name} was stopped while it was starting`)
    setStatus(server.id, { state: 'connected', since: deps.now(), error: undefined })
    saveTools(server.id, connected.tools)
    record({
      kind: 'other',
      title: `Started MCP server ${server.name}`,
      detail: `${describe(server)}\n${counted(connected.tools.length, 'tool')}, ${deps.now() - started} ms`,
      ...(chatId && { chatId }),
    })
    stopIdle(entry)
    return entry
  }

  const ensure = (server: ServerConfig, chatId?: string) => {
    const running = live.get(server.id)
    if (running) return Promise.resolve(running)
    if (removing.has(server.id)) return Promise.reject(new StoppedStarting(`${server.name} was removed`))
    let pending = starting.get(server.id)
    if (!pending) {
      pending = start(server, chatId).finally(() => starting.delete(server.id))
      starting.set(server.id, pending)
    }
    return pending
  }

  // Stops a server, or one that's starting (or being tested), and returns once its process is gone.
  const stop = async (id: string, why: Why) => {
    const entry = live.get(id)
    // An idle server's test goes on: it has a process of its own.
    const under = why === 'idle' ? [] : [...(attempts.get(id) ?? [])].filter((attempt) => !attempt.why)
    if (!entry && !under.length) return
    if (entry) {
      entry.closing = true
      if (entry.idle) clearTimeout(entry.idle)
      live.delete(id)
    }
    for (const attempt of under) {
      attempt.why = why
      attempt.closing = attempt.close().catch(() => {})
      attempt.stopped.reject(new StoppedStarting())
    }
    setStatus(id, { state: 'stopped', since: deps.now(), error: undefined })
    if (why !== 'quit') {
      const words = { idle: 'it was idle', user: 'you asked', changed: 'its settings changed', removed: 'you deleted it' }[why]
      record({ kind: 'other', title: `Stopped MCP server ${entry?.config.name ?? store.server(id)?.name ?? id}`, detail: `Because ${words}` })
    }
    await Promise.all([entry?.client.close().catch(() => {}), ...under.map((attempt) => attempt.closing)])
  }

  return {
    // Records an event with every secret masked (sign-ins use it too).
    record,
    status: statusOf,
    running: (id: string) => live.has(id),
    // Running, starting or being tested.
    active: (id: string) => live.has(id) || attempts.has(id),
    tools: (id: string) => store.tools(id)?.tools ?? [],
    describe,
    // Calls a tool, starting the server first if it isn't running. Recorded in the Activity with its input, result
    // (cut to RESULT_RECORDED_CHARS) and time, secrets masked. signal: once it's aborted (ExtensionTool.run), a call not
    // sent yet isn't, and one under way is cancelled at the server, which goes on running for the next call.
    async call(server: ServerConfig, tool: string, input: Record<string, unknown>, chatId: string, signal?: AbortSignal): Promise<McpToolResult> {
      const started = deps.now()
      const sections = [{ label: 'Input', text: JSON.stringify(input, null, 2) }]
      const title = `Called ${tool} on MCP server ${server.name}`
      let entry: Live | undefined
      try {
        signal?.throwIfAborted()
        const ready = await unlessStopped(ensure(server, chatId), signal)
        signal?.throwIfAborted()
        entry = ready
        entry.calls++
        const result = (await entry.client.callTool({ name: tool, arguments: input }, { timeout: CALL_TIMEOUT_MS, resetTimeoutOnProgress: true, ...(signal && { signal }) })) as McpToolResult
        // A call that worked shows the server is healthy again.
        setStatus(server.id, { crashes: 0 })
        const text = result.content.map((block) => (block.type === 'text' ? String(block.text) : `[${block.type}]`)).join('\n')
        record({
          kind: 'tool',
          chatId,
          title,
          detail: `${deps.now() - started} ms${result.isError ? ', the server answered with an error' : ''}`,
          sections,
          result: text.length > RESULT_RECORDED_CHARS ? `${text.slice(0, RESULT_RECORDED_CHARS)}… (${text.length} characters)` : text,
        })
        return result
      } catch (error) {
        if (signal?.aborted) {
          const detail = entry ? `Stopped after ${deps.now() - started} ms, and the server was told to stop it too` : 'Stopped before it was sent to the server'
          record({ kind: 'tool', chatId, title: `Stopped ${tool} on MCP server ${server.name}`, detail, sections })
          throw signal.reason
        }
        const why = failure(server, messageOf(error))
        record({ kind: 'tool', chatId, title, detail: `${deps.now() - started} ms`, sections, error: why })
        throw new Error(why, { cause: error })
      } finally {
        if (entry) {
          entry.calls--
          stopIdle(entry)
        }
      }
    },
    // Reads a resource (an MCP App's ui:// page), starting the server first if it isn't running.
    async read(server: ServerConfig, uri: string, chatId: string) {
      const entry = await ensure(server, chatId)
      entry.calls++
      try {
        return (await entry.client.readResource({ uri }, { timeout: CONNECT_TIMEOUT_MS })) as { contents: Record<string, unknown>[] }
      } catch (error) {
        throw new Error(failure(server, messageOf(error)), { cause: error })
      } finally {
        entry.calls--
        stopIdle(entry)
      }
    },
    // Test connection: a separate, short-lived client, so it never disturbs one in use. Saves the tools it lists.
    async test(server: ServerConfig) {
      const started = deps.now()
      let keys: string[] = []
      try {
        const { client, tools } = await stoppable(server, (now, attempt) => {
          keys = store.secretValues()
          return connect(now, attempt)
        })
        await client.close().catch(() => {})
        saveTools(server.id, tools)
        if (!live.has(server.id)) setStatus(server.id, { state: 'stopped', error: undefined, crashes: 0, since: deps.now() })
        record({ kind: 'other', title: `Tested MCP server ${server.name}`, detail: `${describe(server)}\n${counted(tools.length, 'tool')}, ${deps.now() - started} ms` })
        return { tools }
      } catch (error) {
        if (error instanceof StoppedStarting) throw error
        const signIn = signInNeeded(error)
        const why = failure(server, httpMessage(error), keys)
        setStatus(server.id, { state: signIn ? 'needs-sign-in' : 'failed', error: why, since: deps.now() })
        record({ kind: 'other', title: `Testing MCP server ${server.name} failed`, detail: describe(server), error: why })
        throw new Error(signIn ? `It needs you to sign in. ${why}` : why, { cause: error })
      }
    },
    // Restart after crashes, or after its settings or keys changed: stops it and clears the crash count. One that's
    // starting starts over.
    async reset(id: string) {
      setStatus(id, { crashes: 0 })
      await stop(id, 'changed')
      // One starting over, or started by a call meanwhile, says itself how it's doing.
      if (!live.has(id) && !attempts.has(id)) setStatus(id, { state: 'stopped', error: undefined })
    },
    // Before the server is deleted: stops it for good, and forgets how it was.
    async remove(id: string) {
      removing.add(id)
      await stop(id, 'removed')
      removing.delete(id)
      statuses.delete(id)
      lastCrash.delete(id)
    },
    stop: (id: string) => stop(id, 'user'),
    async stopAll() {
      await Promise.all([...new Set([...live.keys(), ...attempts.keys()])].map((id) => stop(id, 'quit')))
    },
  }
}

export type Clients = ReturnType<typeof openClients>
