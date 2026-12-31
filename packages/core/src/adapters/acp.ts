import type { McpServer } from '@kothar/extension-api'
import type { EditDiff, EngineEvent, EngineProcess, ImageInput, Session, ThinkingLevel, ToolKind, Usage } from '../shared.ts'
import { changed, diffOfTexts } from './edit-diff.ts'
import { cleanUsage } from '../usage.ts'
import { type RpcError, rpcClient } from './rpc.ts'
import { type EngineErrors, withKind } from './error-kind.ts'
import { withImages } from './tool-images.ts'
import { messageOf } from '../util.ts'
import { engineStopped } from './exit-words.ts'

// The Agent Client Protocol (agentclientprotocol.com): JSON-RPC 2.0 over an agent's stdio, one message per line. This
// module is the protocol half any ACP engine needs: one session mapped to Kothar's events, over the JSON-RPC client in
// rpc.ts. What differs between agents (how a tool is named and classed, what an agent reports outside the protocol)
// comes in as hooks; the OpenCode adapter is the first user.

const ACP_PROTOCOL_VERSION = 1

// Kothar offers the agent no file system or terminal of its own; the agent uses its own tools.
const INITIALIZE = {
  protocolVersion: ACP_PROTOCOL_VERSION,
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
}

// ACP's "Authentication required" error (session/new before the agent is signed in).
const AUTH_REQUIRED = -32000

const errorText = (error: RpcError) => {
  const data = error.data as any
  const detail = typeof data === 'string' ? data : (data?.message ?? (data && JSON.stringify(data)))
  return [error.message, typeof detail === 'string' && detail !== error.message ? detail : '']
    .filter(Boolean)
    .join(': ')
}

// ACP's tool kinds, as Kothar classes them; `think`, `delete`, `move` and `switch_mode` are other, or edit.
const ACP_KINDS: Record<string, ToolKind> = {
  execute: 'shell',
  edit: 'edit',
  delete: 'edit',
  move: 'edit',
  read: 'read',
  search: 'search',
  fetch: 'fetch',
}

export const kindOfAcp = (kind: unknown): ToolKind => ACP_KINDS[String(kind)] ?? 'other'

// What Kothar knows of one tool call, built from ACP's tool_call and tool_call_update and kept by id.
export type AcpToolCall = {
  id: string
  // The title the call first came with; agents often name the tool there before they have its input.
  firstTitle?: string
  title?: string
  kind?: string
  rawInput?: any
  locations: string[]
  // The tool's own name, from agents that send one beside ACP's fields (Antigravity's `name`).
  name?: string
  // What it changes: the latest diff blocks in its content, else what the agent's hook read from its input.
  diffs?: EditDiff[]
}

// diffs: what an edit call changes, from the agent's own input, when ACP's content doesn't say (diffsOfContent).
type AcpTool = { name: string; kind: ToolKind; summary: string; path?: string; command?: string; diffs?: EditDiff[] }

export type AcpHooks = {
  // How Kothar names and classes a call, from what ACP said of it.
  tool(call: AcpToolCall): AcpTool
  // Whether a call's input is complete enough to show its start; else it starts at its first permission request or
  // when it ends.
  hasInput?(call: AcpToolCall): boolean
  // A line on the agent's output that isn't JSON-RPC, such as a log line.
  line?(line: string, turn: AcpTurn): void
  // The turn's error when the agent ended it without saying why (ACP has no error stop reason).
  turnError?(): string | undefined
  // The agent's own wording for its errors, so each one says why it failed (see error-kind.ts).
  errors?: EngineErrors
  // A new turn starts.
  turnStarted?(): void
}

// What a hook may do to the running turn. `fail` ends one the agent would keep retrying in vain, with this error.
type AcpTurn = { limit(message: string, resetsAt?: string): void; fail(message: string): void; running: boolean }

// One of Kothar's thinking levels as the value an agent's thought_level option takes, if it takes one close enough.
export function effortFor(level: ThinkingLevel, values: string[]): string | undefined {
  if (values.includes(level)) return level
  if (level === 'off') return values.find((v) => v === 'none')
  if (level === 'low') return values.find((v) => v === 'minimal')
  return undefined
}

// The thinking levels an agent's effort values give, cheapest first.
export function levelsOfEfforts(values: string[]): ThinkingLevel[] {
  const all: ThinkingLevel[] = ['off', 'low', 'medium', 'high', 'xhigh', 'max']
  return all.filter((level) => effortFor(level, values) !== undefined)
}

export type AcpSessionOptions = {
  cwd: string
  mcpServers: AcpMcpServer[]
  model?: string
  thinking?: ThinkingLevel
  // How the agent is named in errors.
  name: string
  // Text sent ahead of the first prompt, for agents that take no instructions any other way (ACP has none in
  // session/new that every agent supports). OpenCode gets its instructions as a config file instead.
  instructions?: string
  // Leave out HTTP MCP servers unless the agent's initialize says it takes them (mcpCapabilities.http), as the
  // protocol asks. OpenCode takes them without saying so.
  httpIfOffered?: boolean
  // Extra fields for session/new's _meta, ACP's place for what an agent takes beyond the protocol (such as
  // Antigravity's appended system prompt).
  meta?: Record<string, unknown>
  // An auth method the agent offered (initialize's authMethods), picked with ACP's authenticate before session/new,
  // such as an API key the agent reads from its environment.
  authMethod?: string
}

export type AcpMcpServer =
  | { type: 'http'; name: string; url: string; headers: { name: string; value: string }[] }
  | { name: string; command: string; args: string[]; env: { name: string; value: string }[] }

/** Kothar's own MCP server, for session/new: that goes on the agent's stdin, so the token stays out of `ps`. */
export const acpKotharServer = ({ url, token }: { url: string; token: string }): AcpMcpServer => ({
  type: 'http',
  name: 'kothar',
  url,
  headers: [{ name: 'Authorization', value: `Bearer ${token}` }],
})

export const acpStdioServer = (server: McpServer): AcpMcpServer => ({
  name: server.name,
  command: server.command,
  args: server.args ?? [],
  env: Object.entries(server.env ?? {}).map(([name, value]) => ({ name, value })),
})

// The values a select config option offers: a flat list, or groups of them.
const optionValues = (option: any): string[] =>
  (Array.isArray(option?.options) ? option.options : [])
    .flatMap((o: any) => (Array.isArray(o?.options) ? o.options : [o]))
    .map((v: any) => v?.value)
    .filter((v: unknown): v is string => typeof v === 'string')

// What a new session offers: its models and thinking levels, from its config options (category model and
// thought_level), else from the older `models` state (availableModels, set with session/set_model).
function offeredBy(created: any): { models: string[]; current?: string; efforts: string[]; legacy: boolean } {
  const configOptions: any[] = Array.isArray(created?.configOptions) ? created.configOptions : []
  const option = (category: string) => configOptions.find((o) => o?.category === category || o?.id === category)
  const model = option('model')
  const efforts = optionValues(option('thought_level'))
  if (model) {
    const current = typeof model.currentValue === 'string' ? model.currentValue : undefined
    return { models: optionValues(model), ...(current && { current }), efforts, legacy: false }
  }
  const available: any[] = Array.isArray(created?.models?.availableModels) ? created.models.availableModels : []
  const models = available.map((m) => m?.modelId).filter((id): id is string => typeof id === 'string')
  const current = typeof created?.models?.currentModelId === 'string' ? created.models.currentModelId : undefined
  return { models, ...(current && { current }), efforts, legacy: models.length > 0 }
}

const textOf = (content: any): string =>
  (Array.isArray(content) ? content : [])
    .map((block: any) => (block?.type === 'content' ? block.content : block))
    .filter((block: any) => block?.type === 'text' && typeof block.text === 'string')
    .map((block: any) => block.text)
    .join('\n')

// What a call's ACP content says it changed: its diff blocks, each a file's whole text before (none for a new file) and
// after.
export function diffsOfContent(content: unknown): EditDiff[] {
  const diffs = (Array.isArray(content) ? content : []).map((block: any): EditDiff | undefined => {
    if (block?.type !== 'diff' || typeof block.path !== 'string' || typeof block.newText !== 'string') return undefined
    const before = typeof block.oldText === 'string' ? block.oldText : undefined
    return diffOfTexts(block.path, before, block.newText, { numbered: true, ...(before === undefined && { change: 'add' as const }) })
  })
  return changed(diffs) ?? []
}

const LINES_KEPT = 20

/**
 * What a turn used, from session/prompt's usage (its tokens; thoughtTokens counted as output, as Kothar counts
 * thinking) and the change in the session's cost (usage_update's cost.amount, a running total, in US dollars only).
 */
function acpUsage(tokens: any, cost: number | undefined, model?: string): Usage | undefined {
  const num = (value: unknown) => (typeof value === 'number' ? value : undefined)
  const output = num(tokens?.outputTokens)
  const thought = num(tokens?.thoughtTokens)
  return cleanUsage({
    inputTokens: num(tokens?.inputTokens),
    outputTokens: output === undefined && thought === undefined ? undefined : (output ?? 0) + (thought ?? 0),
    cacheReadTokens: num(tokens?.cachedReadTokens),
    cacheWriteTokens: num(tokens?.cachedWriteTokens),
    costUsd: cost,
    ...(model && { model }),
  })
}

// One ACP session on a started agent process: initialize, session/new, then a prompt per turn. Each Kothar session
// is one ACP session; nothing is loaded or resumed.
export function startAcpSession(
  proc: EngineProcess,
  options: AcpSessionOptions,
  hooks: AcpHooks,
  emit: (event: EngineEvent) => void,
): Session {
  const tools = new Map<string, AcpToolCall>()
  const started = new Set<string>()
  // Permission requests not yet answered: Kothar's request id to the JSON-RPC id and the options offered.
  const asked = new Map<string, { rpcId: string | number; options: any[] }>()
  // The latest lines that weren't JSON-RPC, for the error when the agent exits.
  let otherLines: string[] = []
  let sessionId: string | undefined
  let failure: string | undefined
  let closed = false
  let running = false
  let interrupted = false
  let limited = false
  let failed: string | undefined
  let reply = { messageId: undefined as string | undefined, text: '' }
  let queued: { text: string; images: ImageInput[] } | undefined
  // The session's cost so far (usage_update), and what of it the turns before have reported.
  let sessionCost: number | undefined
  let costReported = 0

  const turn: AcpTurn = {
    limit(message, resetsAt) {
      if (limited || !running || interrupted) return
      limited = true
      emit({ type: 'limit.reached', message, ...(resetsAt && { resetsAt }) })
    },
    fail(message) {
      if (failed !== undefined || !running || interrupted || sessionId === undefined) return
      failed = message
      cancelAsked()
      client.notify('session/cancel', { sessionId })
    },
    get running() {
      return running
    },
  }

  const flushReply = () => {
    if (reply.text) emit({ type: 'text.completed', text: reply.text })
    reply = { messageId: undefined, text: '' }
  }

  const cancelAsked = () => {
    for (const { rpcId } of asked.values()) client.respond(rpcId, { outcome: { outcome: 'cancelled' } })
    asked.clear()
  }

  const endTurn = (error?: string, tokens?: unknown) => {
    if (!running) return
    flushReply()
    cancelAsked()
    running = false
    const reason = interrupted ? 'Interrupted' : (failed ?? error ?? hooks.turnError?.())
    interrupted = false
    failed = undefined
    const cost = sessionCost === undefined ? undefined : sessionCost - costReported
    if (sessionCost !== undefined) costReported = sessionCost
    const usage = acpUsage(tokens, cost, options.model)
    if (usage) emit({ type: 'turn.usage', usage })
    emit({ type: 'turn.completed', ...withKind(reason, hooks.errors) })
  }

  const startTool = (call: AcpToolCall, fallbackInput?: unknown) => {
    if (started.has(call.id)) return
    started.add(call.id)
    flushReply()
    const { name, kind, summary, path, diffs: fromInput } = hooks.tool(call)
    const input = call.rawInput ?? fallbackInput ?? {}
    if (!call.diffs?.length && fromInput?.length) call.diffs = fromInput
    emit({ type: 'tool.started', toolId: call.id, name, kind, summary, input, ...(path !== undefined && { path }), ...(call.diffs?.length && { diffs: call.diffs }) })
  }

  const track = (update: any): AcpToolCall => {
    const id = String(update.toolCallId)
    const call = tools.get(id) ?? { id, locations: [] }
    if (call.firstTitle === undefined && typeof update.title === 'string') call.firstTitle = update.title
    if (typeof update.title === 'string') call.title = update.title
    if (typeof update.kind === 'string') call.kind = update.kind
    if (typeof update.name === 'string') call.name = update.name
    if (update.rawInput !== undefined) call.rawInput = update.rawInput
    const diffs = diffsOfContent(update.content)
    if (diffs.length) call.diffs = diffs
    if (Array.isArray(update.locations)) {
      const paths = update.locations.map((l: any) => l?.path).filter((p: unknown) => typeof p === 'string')
      if (paths.length) call.locations = paths
    }
    tools.set(id, call)
    return call
  }

  const hasInput = (call: AcpToolCall) =>
    hooks.hasInput ? hooks.hasInput(call) : call.rawInput !== undefined && Object.keys(call.rawInput).length > 0

  const onUpdate = (update: any) => {
    // The session's cost, a running total, whenever the agent sends it (ACP's usage_update).
    if (update?.sessionUpdate === 'usage_update') {
      const { amount, currency } = update.cost ?? {}
      if (typeof amount === 'number' && Number.isFinite(amount) && (currency === undefined || currency === 'USD')) sessionCost = amount
      return
    }
    if (!running) return
    switch (update?.sessionUpdate) {
      case 'agent_message_chunk': {
        const text = update.content?.type === 'text' ? update.content.text : undefined
        if (typeof text !== 'string' || !text) return
        if (reply.messageId !== undefined && update.messageId !== undefined && update.messageId !== reply.messageId) {
          flushReply()
        }
        reply.messageId ??= update.messageId
        reply.text += text
        emit({ type: 'text.delta', text })
        return
      }
      case 'agent_thought_chunk': {
        const text = update.content?.type === 'text' ? update.content.text : undefined
        if (typeof text === 'string' && text) emit({ type: 'thinking.delta', text })
        return
      }
      case 'tool_call':
      case 'tool_call_update': {
        const call = track(update)
        const done = update.status === 'completed' || update.status === 'failed'
        if (done || hasInput(call)) startTool(call)
        if (!done) return
        tools.delete(call.id)
        started.delete(call.id)
        const output = textOf(update.content) || textOf(update.rawOutput?.content) || stringOf(update.rawOutput?.output)
        const images = withImages(update.content)
        const diffs = update.status === 'failed' ? undefined : call.diffs
        emit({
          type: 'tool.completed',
          toolId: call.id,
          output,
          isError: update.status === 'failed',
          ...(images.images ? images : withImages(update.rawOutput?.content)),
          ...(diffs?.length && { diffs }),
        })
      }
    }
  }

  const onPermission = (rpcId: string | number, params: any) => {
    if (!running || interrupted) return client.respond(rpcId, { outcome: { outcome: 'cancelled' } })
    const asking = params?.toolCall ?? {}
    const id = String(asking.toolCallId ?? rpcId)
    const call = tools.get(id) ?? { id, locations: [] }
    tools.set(id, call)
    // The request describes what is asked (its title and input can differ from the call's own); the call's name wins.
    const request: AcpToolCall = {
      id,
      firstTitle: call.firstTitle ?? asking.title,
      title: asking.title ?? call.title,
      kind: asking.kind ?? call.kind,
      rawInput: asking.rawInput ?? call.rawInput,
      ...((call.name ?? asking.name) && { name: call.name ?? asking.name }),
      locations: (asking.locations ?? []).map((l: any) => l?.path).filter((p: unknown) => typeof p === 'string'),
    }
    if (!request.locations.length) request.locations = call.locations
    const proposed = diffsOfContent(asking.content)
    if (proposed.length) call.diffs = proposed
    if (!started.has(id)) {
      if (call.rawInput === undefined) call.rawInput = request.rawInput
      if (!call.locations.length) call.locations = request.locations
      startTool(call)
    }
    const { name, kind, summary, path, command } = hooks.tool(request)
    const requestId = `acp-${String(rpcId)}`
    asked.set(requestId, { rpcId, options: Array.isArray(params?.options) ? params.options : [] })
    emit({
      type: 'permission.requested',
      requestId,
      toolId: id,
      name,
      kind,
      summary,
      ...(path !== undefined && { path }),
      ...(command !== undefined && { command }),
      input: request.rawInput ?? {},
    })
  }

  // Lines that aren't JSON-RPC (an agent's logs) go to onOther.
  const client = rpcClient(proc, {
    jsonrpc: true,
    errorText,
    onRequest(rpcId, method, params) {
      if (method === 'session/request_permission') return onPermission(rpcId, params)
      // Kothar offers no file system or terminal to the agent; it uses its own tools.
      client.fail(rpcId, { code: -32601, message: `Method not found: ${method}` })
    },
    onNotification(method, params) {
      if (method === 'session/update' && params?.sessionId === sessionId) onUpdate(params.update)
    },
    onOther(line) {
      otherLines = [...otherLines, line].slice(-LINES_KEPT)
      hooks.line?.(line, turn)
    },
  })

  let instructed = !options.instructions
  const send = async (text: string, images: ImageInput[]) => {
    if (!instructed) {
      instructed = true
      text = `<instructions>\n${options.instructions}\n</instructions>\n\n${text}`
    }
    const prompt = [{ type: 'text', text }, ...images.map(({ mimeType, base64 }) => ({ type: 'image', mimeType, data: base64 }))]
    try {
      const result = await client.request('session/prompt', { sessionId, prompt })
      endTurn(result?.stopReason === 'refusal' ? `${options.name} refused to go on` : undefined, result?.usage)
    } catch (error) {
      endTurn(messageOf(error))
    }
  }

  // The model and thinking level, through the session's config options (ACP's model and thought_level categories).
  const configure = async (created: any) => {
    let configOptions: any[] = Array.isArray(created?.configOptions) ? created.configOptions : []
    const option = (category: string) => configOptions.find((o) => o?.category === category || o?.id === category)
    const values = optionValues
    const set = async (o: any, value: string) => {
      if (o.currentValue === value) return o
      const result = await client.request('session/set_config_option', { sessionId, configId: o.id, value })
      return result?.configOptions ?? configOptions
    }
    const offered = offeredBy(created)
    if (options.model && offered.legacy) {
      if (!offered.models.includes(options.model)) throw new Error(`${options.name} doesn't offer the model ${options.model}`)
      if (offered.current !== options.model) await client.request('session/set_model', { sessionId, modelId: options.model })
    } else if (options.model) {
      const model = option('model')
      if (!model) throw new Error(`${options.name} doesn't let Kothar pick a model`)
      if (!values(model).includes(options.model)) throw new Error(`${options.name} doesn't offer the model ${options.model}`)
      const next = await set(model, options.model)
      if (Array.isArray(next)) configOptions = next
    }
    if (options.thinking) {
      const effort = option('thought_level')
      const value = effort && effortFor(options.thinking, values(effort))
      if (value) await set(effort, value)
    }
  }

  const ready = (async () => {
    try {
      const initialized = await client.request('initialize', INITIALIZE)
      const http = initialized?.agentCapabilities?.mcpCapabilities?.http === true
      const mcpServers = options.httpIfOffered && !http ? options.mcpServers.filter((s) => !('type' in s)) : options.mcpServers
      if (options.authMethod) await client.request('authenticate', { methodId: options.authMethod })
      const meta = options.meta && { _meta: options.meta }
      const created = await client.request('session/new', { cwd: options.cwd, mcpServers, ...meta })
      sessionId = created?.sessionId
      if (typeof sessionId !== 'string') throw new Error(`${options.name} started no session`)
      await configure(created)
    } catch (error) {
      failure = messageOf(error)
    }
    const waiting = queued
    queued = undefined
    if (!waiting) return
    if (failure) return endTurn(failure)
    if (interrupted) return endTurn()
    void send(waiting.text, waiting.images)
  })()
  void ready

  proc.onExit((code, stderrTail) => {
    client.flush()
    client.abandon(`${options.name} exited`)
    const error = code === 0 || closed ? undefined : stderrTail.trim() || otherLines.join('\n').trim() || engineStopped(options.name, code)
    if (running) endTurn(error ?? `${options.name} exited`)
    emit({ type: 'session.ended', ...withKind(error, hooks.errors) })
  })

  return {
    prompt(text, images = []) {
      running = true
      interrupted = false
      limited = false
      reply = { messageId: undefined, text: '' }
      hooks.turnStarted?.()
      emit({ type: 'turn.started' })
      if (failure) return endTurn(failure)
      if (sessionId === undefined) {
        queued = { text, images }
        return
      }
      void send(text, images)
    },
    interrupt() {
      if (!running) return
      interrupted = true
      cancelAsked()
      if (sessionId === undefined) {
        queued = undefined
        return endTurn()
      }
      client.notify('session/cancel', { sessionId })
    },
    respond(requestId, allow) {
      const waiting = asked.get(requestId)
      if (!waiting) return
      asked.delete(requestId)
      const wanted = allow ? 'allow_once' : 'reject_once'
      const picked =
        waiting.options.find((o) => o?.kind === wanted) ??
        waiting.options.find((o) => String(o?.kind).startsWith(allow ? 'allow' : 'reject'))
      if (!picked) return client.respond(waiting.rpcId, { outcome: { outcome: 'cancelled' } })
      client.respond(waiting.rpcId, { outcome: { outcome: 'selected', optionId: picked.optionId } })
    },
    close() {
      closed = true
      proc.closeStdin()
      proc.kill()
    },
  }
}

const stringOf = (value: unknown) => (typeof value === 'string' ? value : '')

export type AcpProbe = {
  models: string[]
  current?: string
  efforts: string[]
  // The agent wants a sign-in first (session/new failed with auth_required), and the ways it offers. error then holds
  // what the agent said.
  needsAuth?: string[]
  // Why the probe failed, if it did for another reason.
  error?: string
}

// Starts a session on a started agent only to read what it offers (initialize, session/new with no MCP servers),
// then closes it. Detection uses it: ACP has no way to list models without a session.
// authMethod: as in AcpSessionOptions.
export function probeAcp(proc: EngineProcess, cwd: string, timeoutMs: number, authMethod?: string): Promise<AcpProbe> {
  let lastCode: number | undefined
  const client = rpcClient(proc, {
    jsonrpc: true,
    errorText: (error: RpcError) => {
      lastCode = error.code
      return errorText(error)
    },
    onRequest: (id) => client.fail(id, { code: -32601, message: 'Method not found' }),
    onNotification: () => {},
  })
  let stderr = ''
  const exited = new Promise<never>((_, reject) =>
    proc.onExit((code, tail) => {
      client.flush()
      stderr = tail.trim()
      const why = stderr || (code === 0 ? 'it stopped before it answered' : `it stopped with an error (${code})`)
      client.abandon(why)
      reject(new Error(why))
    }),
  )
  exited.catch(() => {})
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${Math.round(timeoutMs / 1000)}s`)), timeoutMs)
  })
  let authMethods: string[] = []
  const run = async (): Promise<AcpProbe> => {
    const initialized = await client.request('initialize', INITIALIZE)
    authMethods = (Array.isArray(initialized?.authMethods) ? initialized.authMethods : [])
      .map((m: any) => (typeof m?.name === 'string' ? m.name : m?.id))
      .filter((m: unknown): m is string => typeof m === 'string')
    if (authMethod) await client.request('authenticate', { methodId: authMethod })
    const created = await client.request('session/new', { cwd, mcpServers: [] })
    const { legacy: _, ...offered } = offeredBy(created)
    return offered
  }
  return Promise.race([run(), exited, timeout])
    .catch((error): AcpProbe => {
      if (lastCode === AUTH_REQUIRED) return { models: [], efforts: [], needsAuth: authMethods, error: messageOf(error) }
      return { models: [], efforts: [], error: messageOf(error) }
    })
    .finally(() => {
      clearTimeout(timer)
      proc.closeStdin()
      proc.kill()
    })
}
