// Pages extensions show under their tools' calls (ExtensionTool.frame), such as MCP Apps: each saved in the chat's
// folder (tool-frames/) when its call returns, named on the call's tool.completed entry, and read by the window when it
// draws the row. The page's own requests go to the extension that made it.
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ChatSummary, Extension, ExtensionHost, ExtensionTool, ExtensionValues, ToolFrame, ToolFrameRef, ToolFrameReply } from '@kothar/extension-api'
import type { Chat } from './chat.ts'
import type { ToolFramePage } from './shared.ts'
import { escapeRegExp, isRecord } from './util.ts'

const TOOL_FRAMES_DIR = 'tool-frames'
// The longest page kept, and how long render may take before the agent gets its result without one.
export const TOOL_FRAME_MAX_BYTES = 5 * 1024 * 1024
const TOOL_FRAME_RENDER_MS = 15_000

type Call = { tool: ExtensionTool; extension: string; values: ExtensionValues; host: ExtensionHost }

export type ToolFramesDeps = {
  chatFor: (chatId: string) => Chat | undefined
  summaryOf: (chat: Chat) => ChatSummary
  // The extension's tool by name, as the chat is offered it now; undefined when the extension or tool is off for it.
  toolOf: (chat: Chat, extension: string, name: string) => Call | undefined
  extensionOf: (id: string) => Extension | undefined
  error: (extension: Extension | undefined, error: unknown) => void
}

// Key order doesn't matter to JSON's meaning, so it doesn't to the match either.
const stable = (value: unknown): string =>
  Array.isArray(value)
    ? `[${value.map(stable).join(',')}]`
    : isRecord(value)
      ? `{${Object.keys(value)
          .sort()
          .map((key) => `${JSON.stringify(key)}:${stable(value[key])}`)
          .join(',')}}`
      : (JSON.stringify(value) ?? 'null')

/**
 * Whether an engine's name for a tool names Kothar's server too: mcp__kothar__<name> (Claude Code, Codex, pi),
 * kothar_<name> and the like. A bare <name> doesn't say whose tool it is, so it isn't one.
 */
export const namesKotharTool = (engineName: string, name: string) =>
  new RegExp(`kothar\\W*_*${escapeRegExp(name)}$`, 'i').test(engineName)

/** The same, taking a bare <name> as Kothar's: for matching a call Kothar's own server is answering. */
export const isKotharTool = (engineName: string, name: string) => engineName === name || namesKotharTool(engineName, name)

/**
 * The engine's id for the call Kothar's MCP server is answering: the latest call to that tool still open in the chat's
 * log, with the same input where one matches.
 */
export function openCallOf(entries: Chat['entries'], name: string, input: unknown): string | undefined {
  const done = new Set<string>()
  const open: { toolId: string; input: unknown }[] = []
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!
    if (entry.type === 'user.message') break
    if (entry.type === 'tool.completed') done.add(entry.toolId)
    if (entry.type === 'tool.started' && !done.has(entry.toolId) && isKotharTool(entry.name, name)) open.push(entry)
  }
  const want = stable(input)
  return (open.find((call) => stable(call.input) === want) ?? (open.length === 1 ? open[0] : undefined))?.toolId
}

const domains = (value: unknown) =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').slice(0, 50) : undefined

/** The frame as it's kept, from what an extension gave: anything malformed dropped, or undefined if it's not a page. */
export function frameOf(made: unknown): ToolFrame | undefined {
  if (!isRecord(made) || typeof made.html !== 'string' || !made.html.trim()) return undefined
  if (Buffer.byteLength(made.html) > TOOL_FRAME_MAX_BYTES) throw new Error(`The page is over ${TOOL_FRAME_MAX_BYTES / 1024 / 1024} MB`)
  const label = typeof made.label === 'string' && made.label.trim() ? made.label.trim().slice(0, 120) : 'Tool page'
  const csp = isRecord(made.csp) ? made.csp : undefined
  const tool = isRecord(made.tool) && typeof made.tool.name === 'string' ? made.tool : undefined
  return {
    html: made.html,
    label,
    ...(tool && {
      tool: {
        name: tool.name as string,
        ...(typeof tool.description === 'string' && { description: tool.description }),
        ...(isRecord(tool.inputSchema) && { inputSchema: tool.inputSchema }),
      },
    }),
    ...(csp && {
      csp: Object.fromEntries(
        (['connectDomains', 'resourceDomains', 'frameDomains', 'baseUriDomains'] as const).flatMap((key) => {
          const list = domains(csp[key])
          return list ? [[key, list]] : []
        }),
      ),
    }),
    ...(typeof made.border === 'boolean' && { border: made.border }),
    ...('result' in made && { result: made.result }),
  }
}

const withTimeout = <T>(promise: Promise<T>, ms: number) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`It took over ${ms / 1000} s`)), ms)
    timer.unref?.()
    promise.then(resolve, reject).finally(() => clearTimeout(timer))
  })

export function openToolFrames(deps: ToolFramesDeps) {
  // Frames made for calls whose tool.completed hasn't arrived yet, by chat and the engine's tool id.
  const pending = new Map<string, ToolFrameRef>()
  const keyOf = (chatId: string, toolId: string) => `${chatId}\n${toolId}`
  const fileOf = (chat: Chat, id: string) => join(chat.dir, TOOL_FRAMES_DIR, `${id}.json`)

  return {
    /** Runs the tool's render once its call returned, and keeps the page for the call's row. Never throws. */
    async made(chatId: string, call: Call, input: Record<string, unknown>, result: unknown) {
      const source = call.tool.frame
      const chat = deps.chatFor(chatId)
      if (!source || !chat || (isRecord(result) && result.isError === true)) return
      const extension = deps.extensionOf(call.extension)
      try {
        const made = frameOf(
          await withTimeout(Promise.resolve(source.render(input, result, { caller: deps.summaryOf(chat), values: call.values, host: call.host })), TOOL_FRAME_RENDER_MS),
        )
        if (!made) return
        const toolId = openCallOf(chat.entries, call.tool.name, input)
        if (toolId === undefined) return
        const id = `${Date.now().toString(36)}-${randomBytes(6).toString('hex')}`
        const page: ToolFramePage = {
          html: made.html,
          label: made.label,
          extension: call.extension,
          input,
          result: 'result' in made ? made.result : result,
          tool: made.tool ?? { name: call.tool.name, description: call.tool.description, inputSchema: call.tool.inputSchema },
          ...(made.csp && { csp: made.csp }),
          ...(made.border !== undefined && { border: made.border }),
        }
        mkdirSync(join(chat.dir, TOOL_FRAMES_DIR), { recursive: true })
        writeFileSync(fileOf(chat, id), JSON.stringify({ ...page, toolName: call.tool.name }))
        pending.set(keyOf(chatId, toolId), { id, extension: call.extension, label: made.label })
      } catch (error) {
        deps.error(extension, error)
      }
    },
    /** The page made for the call, once: for its tool.completed entry. */
    take(chatId: string, toolId: string) {
      const key = keyOf(chatId, toolId)
      const ref = pending.get(key)
      pending.delete(key)
      return ref
    },
    /** A saved page, for the window to draw. */
    page(chat: Chat, id: string): ToolFramePage {
      if (!/^[a-z0-9]+-[0-9a-f]{12}$/.test(id)) throw new Error('No such page')
      const { toolName: _, ...page } = JSON.parse(readFileSync(fileOf(chat, id), 'utf8')) as ToolFramePage & { toolName: string }
      return page
    },
    /** A request the page made, answered by the extension that made it, as the chat is offered its tool now. */
    async request(chat: Chat, id: string, method: string, params: unknown, approved: boolean): Promise<ToolFrameReply> {
      if (method !== 'tools/call' && method !== 'resources/read') throw new Error(`Kothar doesn't answer ${method}`)
      if (!/^[a-z0-9]+-[0-9a-f]{12}$/.test(id)) throw new Error('No such page')
      const saved = JSON.parse(readFileSync(fileOf(chat, id), 'utf8')) as ToolFramePage & { toolName: string }
      const call = deps.toolOf(chat, saved.extension, saved.toolName)
      if (!call) throw new Error(`${deps.extensionOf(saved.extension)?.name ?? saved.extension} is off for this chat`)
      if (!call.tool.frame?.request) throw new Error(`${saved.label} can't make requests`)
      const reply: unknown = await call.tool.frame.request(method, isRecord(params) ? params : {}, {
        caller: deps.summaryOf(chat),
        values: call.values,
        host: call.host,
        approved,
      })
      if (isRecord(reply) && typeof reply.ask === 'string') return { ask: reply.ask.slice(0, 300) }
      if (isRecord(reply) && 'result' in reply) return { result: reply.result }
      throw new Error('The extension gave no answer')
    },
  }
}

export type ToolFrames = ReturnType<typeof openToolFrames>
