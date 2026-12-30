import { randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ChatSummary, ExtensionHost, ExtensionModelRole, ExtensionTool, ExtensionValues } from '@kothar/extension-api'
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node'
import { McpServer } from '@modelcontextprotocol/server'
import * as z from 'zod'
import { answersText, questionsFrom, QUESTIONS_SCHEMA } from './ask-user.ts'
import { isSpace, reaches, reachesAsSpace } from './reach.ts'
import { searchChats } from './search.ts'
import type { ModelPick } from './models.ts'
import { MAX_SPACE_HOPS } from './space-messages.ts'
import { subagentName, type Answers, type ChatInfo, type ChatState, type ModelRole, type Question } from './shared.ts'
import { type SessionCalls, sessionCalls } from './tool-calls.ts'
import { toolInputSchema } from './tool-schema.ts'
import { isRecord, messageOf } from './util.ts'

const READ_CHAT_DEFAULT_LAST = 20

type Hub = {
  chats(): ChatState[]
  // One of chats(), by its id, without building the others: looked up for every message and tool call.
  chat(chatId: string): ChatState | undefined
  seesAll(chatId: string): boolean
  // A worker below parentId, sent its task: as an extension's host.createChat makes with a parentId and a task. When the
  // task can't be sent, no worker is left and it throws why (start-child.ts).
  startChild(
    parentId: string,
    spec: { name: string; role?: ModelRole; engine?: string; model?: string; checkout?: 'own' | 'shared' },
    task: string,
  ): ChatInfo
  // With Settings → Subagents' Agents pick models on, the models this chat's spawn_subagent may name (subagentModels in
  // models.ts); undefined while it's off, so the tool takes no model.
  subagentModels?(chatId: string): ModelPick[] | undefined
  // The model roles extensions on for this chat declare (Extension.modelRoles): what its spawn_subagent may name.
  roles(chatId: string): ExtensionModelRole[]
  // Settings → Permissions → Spaces can see each other: a space reaches every other space (reach.ts). Absent: off.
  spacesSeeEachOther?(): boolean
  // A message from a space or Home to a space (space-messages.ts): it lands as "From <sender>", and the turn it starts
  // replies on its own. Throws, in words for the agent, once the chain is at its hop limit.
  message(fromId: string, toId: string, text: string, allowed?: true): 'sent' | 'queued'
  // Before send_message sends anything: true once the user said yes to it, where the chat it goes to is on Allow all;
  // undefined when no yes was needed. Throws, in words for the agent, when it can't be sent (send-consent.ts).
  mayMessage(fromId: string, toId: string, text: string): Promise<true | undefined>
  // A message for the caller's own subagent, as its composer sends one: steered in, queued or sent.
  deliver(chatId: string, text: string): 'sent' | 'steered' | 'queued'
  // What the chat's Stop button does.
  stop(chatId: string): void
  // Stop on an idle chat: whether it cleared one, a subagent kept after a restart cut it off or for its own subagents.
  clearIdle?(chatId: string): boolean
  // The forget tool: asks the user (or Allow all approves it), then removes the messages from the chat (message-edits.ts forget).
  forget(chatId: string, ids: unknown): Promise<string>
  // ask_user: the question card in the chat's running turn; undefined when it goes unanswered (turn-asks.ts).
  ask(chatId: string, questions: Question[]): Promise<Answers | undefined>
  // Whether the chat's engine has its own question tool on (Claude Code's AskUserQuestion), so ask_user isn't offered.
  asksItself(chatId: string): boolean
  // review_subagent: Keep, or Merge, Squash or Discard on the user's say (subagent-review.ts reviewWorkerFor).
  reviewWorker(chatId: string, workerId: string, action: 'merge' | 'squash' | 'discard' | 'keep' | 'done'): Promise<string>
  // Whether that chat's agent may start workers (Settings → Agents › Subagents, and its setup), and how many of its
  // children may run at once (-1: no limit).
  workers(chatId: string): { enabled: boolean; limit: number }
  // The tools of the extensions that shape this chat's sessions (its setup can leave some out).
  // listing: only counting them (Settings → Tools and context): start nothing to list them (Extension.toolsFor).
  extensionTools(chatId: string, listing?: boolean): { tool: ExtensionTool; values: ExtensionValues; host: ExtensionHost; extension?: string }[]
  // An extension tool's call returned: its page (ExtensionTool.frame), if it has one, is made before the agent hears back.
  frameMade?(chatId: string, call: { tool: ExtensionTool; values: ExtensionValues; host: ExtensionHost; extension: string }, input: Record<string, unknown>, result: unknown): Promise<void>
}

const spacesOn = (hub: Hub) => hub.spacesSeeEachOther?.() === true
const reachesFrom = (hub: Hub, caller: ChatState, chat: ChatState) => reaches(caller, chat, hub.seesAll(caller.id), spacesOn(hub))
// Reached only because both are spaces: never stopped.
const reachedAsSpace = (hub: Hub, caller: ChatState, chat: ChatState) =>
  reachesAsSpace(caller, chat, spacesOn(hub)) && !reaches(caller, chat, hub.seesAll(caller.id))
// How send_message says that a space on Allow all asks the user first (send-consent.ts).
const ALLOW_ALL_ASKS =
  ' If that space is on Allow all, the user is shown the message and says yes first, unless they always allow it or ' +
  'Allow all is on for this chat.'
// What the reach tools add about other spaces while Spaces can see each other is on for this caller.
const aboutSpaces = (hub: Hub, caller: ChatState) => spacesOn(hub) && isSpace(caller)

export const summaryOf = ({ id, name, engine, parentId, worker }: ChatInfo): ChatSummary => ({
  id,
  name,
  engine,
  ...(parentId !== undefined && { parentId }),
  ...(worker && { worker }),
})

// A new subagent's name, from its task: the one the task gives it, else the task cut at a word (subagentName).
export const workerName = (task: string) => subagentName(task).name

// A chat as read_chat gives it: its messages only. Tool calls come only when asked for (tools), as zoom gives them.
function messages(chat: ChatState, tools = false) {
  return chat.entries.flatMap((entry) => {
    if ('again' in entry && entry.again) return []
    if (entry.type === 'user.message') return [`User: ${entry.text}`]
    if (entry.type === 'worker.report' && entry.space) {
      return [`${entry.space.reply ? 'Reply from space' : 'Message from space'} "${entry.name}": ${entry.text || '(No reply)'}`]
    }
    if (entry.type === 'worker.report') return [`${entry.from === undefined ? 'Subagent' : 'Extension report'} "${entry.name}" reported: ${entry.text || '(No reply)'}`]
    if (entry.type === 'text.completed') return [`Assistant: ${entry.text}`]
    if (entry.type === 'tool.started') return tools ? [`Tool ${entry.name}: ${entry.summary}`] : []
    if (entry.type === 'turn.completed' && entry.error) return [`[Turn ended early: ${entry.error}]`]
    return []
  })
}

type Context = { hub: Hub; caller: ChatState; reachable: (chatId: string) => ChatState }

type Tool = {
  // all: every chat, its own chat being what it acts on.
  // review: as workers, but not for an extension's own chat (Home), whose workers never get checkouts of their own.
  // asks: every chat whose engine has no question tool of its own on.
  // spaces: a space or Home, while Spaces can see each other is on.
  for: 'reach' | 'workers' | 'review' | 'all' | 'asks' | 'spaces'
  // Or made for each chat, as its session lists the tools: the reach tools say more while spaces see each other.
  description: string | ((hub: Hub, caller: ChatState) => string)
  // Or made for each chat, as its session lists the tools, from what's on for it.
  input: z.ZodObject | ((hub: Hub, caller: ChatState) => z.ZodObject)
  run(context: Context, input: any): unknown
}

const TOOLS: Record<string, Tool> = {
  forget: {
    for: 'all',
    description:
      'Permanently remove messages from this chat and its memory, only when the user asks you to forget or remove ' +
      'something. ids are message ids from your memory: numbers, memory lines such as "120+8", or ranges such as ' +
      '"120-127". A reply goes whole, with its tool calls. The user is shown each message and confirms first, unless ' +
      "Allow all is on for this chat, which approves it at once; the turn that's running can't be forgotten. reason: a few words for yourself, never logged. Don't repeat what you " +
      'forgot.',
    input: z.object({
      ids: z.array(z.union([z.number().int(), z.string()])).min(1),
      reason: z.string().max(200).optional(),
    }),
    run({ hub, caller }: Context, { ids }: { ids: unknown }) {
      return hub.forget(caller.id, ids)
    },
  },
  ask_user: {
    for: 'asks',
    description:
      'Ask the user one to four multiple-choice questions and wait for the answers: when you need a decision, a ' +
      'preference or a missing fact to go on, not for things you can find out yourself. Each question has 2 to 6 ' +
      'options (a short label, and a description if it helps); the user can also type their own answer. multiSelect ' +
      'lets them pick several. header: a word or two shown above the question. Returns one line per question, ' +
      '"<question>" = <answers>, or that the user didn\'t answer (they stopped the turn); then carry on as they said.',
    input: z.object({ questions: QUESTIONS_SCHEMA }),
    async run({ hub, caller }: Context, { questions }: { questions: unknown }) {
      const asked = questionsFrom(questions)
      return answersText(asked, await hub.ask(caller.id, asked))
    },
  },
  list_chats: {
    for: 'reach',
    description: (hub, caller) =>
      aboutSpaces(hub, caller)
        ? 'List the chats this one can reach, with their status: the other spaces (top-level chats the user made, ' +
          'each with its own folders) and your own subagents. Read a space with read_chat, find words in spaces with ' +
          'search_chats, and ask one something with send_message.'
        : 'List the chats this one can reach, with their status.',
    input: z.object({}),
    run({ hub, caller }: Context) {
      return hub
        .chats()
        .filter((chat) => reachesFrom(hub, caller, chat))
        .map(({ id, name, folders, status, engine, archived }) => ({ id, name, folders, status, engine, archived }))
    },
  },
  read_chat: {
    for: 'reach',
    description: (hub, caller) =>
      `Read a chat this one can reach${aboutSpaces(hub, caller) ? ', such as another space' : ''}: its last messages ` +
      `(${READ_CHAT_DEFAULT_LAST} by default). Messages only; tools: true adds its tool calls, one line each, counted in last.`,
    input: z.object({ chatId: z.string(), last: z.number().int().positive().optional(), tools: z.boolean().optional() }),
    run({ reachable }: Context, { chatId, last = READ_CHAT_DEFAULT_LAST, tools }: { chatId: string; last?: number; tools?: boolean }) {
      return messages(reachable(chatId), tools === true).slice(-last).join('\n\n')
    },
  },
  send_message: {
    for: 'reach',
    description: (hub, caller) =>
      'Send a message to a chat this one can reach. An idle chat starts a turn with it. A running chat takes it in ' +
      'at its next step when its engine can steer, as Enter does in its composer; otherwise, or while it waits for ' +
      'an approval or is stopping, it is queued and sent when the turn ends. Returns how it was delivered.' +
      (aboutSpaces(hub, caller)
        ? ' To another space it goes as a message from this space, never as the user, and waits for its current turn ' +
          "to end. That space's final reply comes back to you as a message on its own when its turn ends, so don't " +
          `poll it or wait for it. A chain of messages between spaces stops after ${MAX_SPACE_HOPS} hops.${ALLOW_ALL_ASKS}`
        : hub.seesAll(caller.id)
          ? ` To a space it goes as a message from "${caller.name}", never as the user, and waits for its current turn ` +
            "to end. That space's final reply comes back to you as a message on its own when its turn ends, so don't " +
            `poll it or wait for it. A chain of such messages stops after ${MAX_SPACE_HOPS} hops.${ALLOW_ALL_ASKS}`
          : ''),
    input: z.object({ chatId: z.string(), text: z.string().min(1) }),
    async run({ hub, caller, reachable }: Context, { chatId, text }: { chatId: string; text: string }) {
      const chat = reachable(chatId)
      const allowed = await hub.mayMessage(caller.id, chatId, text)
      // Only the user speaks as the user: to anything but its own subagent, a chat's message is marked as its own.
      if (!chat.worker) return { delivered: hub.message(caller.id, chatId, text, allowed), replyComesBack: true }
      return { delivered: hub.deliver(chatId, text) }
    },
  },
  stop_chat: {
    for: 'reach',
    description:
      "Stop a chat this one can reach, such as one of your subagents, as its Stop button does. A stopped subagent's " +
      'report still comes back to you.',
    input: z.object({ chatId: z.string() }),
    run({ hub, caller, reachable }: Context, { chatId }: { chatId: string }) {
      const chat = reachable(chatId)
      if (reachedAsSpace(hub, caller, chat)) {
        throw new Error(`"${chat.name}" is another space: a space can't stop another space. Ask it with send_message instead.`)
      }
      const { status } = chat
      if (status === 'idle') {
        if (!hub.clearIdle?.(chatId)) return `Chat "${chatId}" is already idle`
        return `Cleared "${chat.name}": it wasn't running. Any changes in a worktree of its own wait for review_subagent.`
      }
      if (status === 'stopping') return `Chat "${chatId}" is already stopping`
      hub.stop(chatId)
      return `Stopping chat "${chatId}"`
    },
  },
  search_chats: {
    for: 'spaces',
    description:
      'Find words in the chats this one can reach: other spaces and your own subagents. Case-insensitive; the ' +
      'messages, replies and reports that hold the words, newest first, each with its chat, when it was said and a ' +
      'snippet. Give chatId to look in one chat only. Read more around a hit with read_chat.',
    input: z.object({
      query: z.string().min(1),
      chatId: z.string().optional(),
      limit: z.number().int().positive().max(50).optional(),
    }),
    run({ hub, caller, reachable }: Context, { query, chatId, limit = 10 }: { query: string; chatId?: string; limit?: number }) {
      const chats = chatId !== undefined ? [reachable(chatId)] : hub.chats().filter((chat) => reachesFrom(hub, caller, chat))
      const names = new Map(chats.map((chat) => [chat.id, chat.name]))
      return searchChats(chats, query, limit).map(({ chatId, at, kind, snippet }) => ({ chatId, chat: names.get(chatId), at, kind, snippet }))
    },
  },
  review_subagent: {
    for: 'review',
    description:
      "Act on a finished subagent's changes, which wait on its own branch after its report: merge or squash them into " +
      "your space's branch, discard them (worktree and branch removed), or keep them for later. Merge, squash and " +
      'discard ask the user first, unless Allow all is on for this chat, which approves them at once; a merge that ' +
      'conflicts is undone and reported, its branch left waiting. A subagent that moved its worktree onto a branch of ' +
      'its own to send for review (its report says so) is never merged here: once that branch is pushed, done removes ' +
      "its copy and keeps the branch, refusing while anything is uncommitted or unpushed. Give the subagent's id from " +
      'its report.',
    input: z.object({ workerId: z.string(), action: z.enum(['merge', 'squash', 'discard', 'keep', 'done']) }),
    run({ hub, caller }: Context, { workerId, action }: { workerId: string; action: 'merge' | 'squash' | 'discard' | 'keep' | 'done' }) {
      return hub.reviewWorker(caller.id, workerId, action)
    },
  },
  spawn_subagent: {
    for: 'workers',
    description:
      'Start a subagent: a new chat below this one that works on the task, in this folder, on the models the ' +
      'user picked for subagents. Its final reply comes back to you as a message when its turn ends, so ' +
      "don't poll it. Give a role, if any are listed, to run it on that role's models instead, or a model, if the " +
      'tool takes one, to run it on that model. It gets the same ' +
      'tools as this chat (deep research, notes, MCP servers and the rest), so it can run any of them for you. Returns ' +
      'its id. In a space with git folders it works on a branch and worktree of its own by default, and its changes ' +
      'wait in its report for review (review_subagent); give checkout "shared" for a task that only reads, so it works in ' +
      'your checkout instead.',
    // The roles are the ones extensions on for this chat declare (Plan's planning, Deep Research's searching); with
    // none, there's no role to give. The models are there only while Agents pick models is on and some engine that's
    // on and signed in lists models.
    input: (hub, caller) => {
      const roles = hub.roles(caller.id)
      const picks = hub.subagentModels?.(caller.id) ?? []
      const [first, ...rest] = roles.map((role) => role.id)
      const about = roles.map((role) => `${role.id}: ${role.label}${role.description ? ` (${role.description})` : ''}`)
      const [engine, ...engines] = [...new Set(picks.map((p) => p.engine))]
      return z.object({
        task: z.string().min(1),
        ...(first !== undefined && { role: z.enum([first, ...rest]).optional().describe(`Which models it runs on. ${about.join('; ')}.`) }),
        ...(engine !== undefined && {
          model: z
            .string()
            .optional()
            .describe(
              `The model it runs on, instead of the subagent models${first !== undefined ? ' (it wins over role)' : ''}. ` +
                `Leave it out to use those. One of: ${picks.map(pickText).join('; ')}.`,
            ),
          engine: z
            .enum([engine, ...engines])
            .optional()
            .describe("The model's engine: needed only when the model is on more than one engine."),
        }),
        checkout: z.enum(['own', 'shared']).optional(),
      })
    },
    run(
      { hub, caller }: Context,
      { task, role, model, engine, checkout }: { task: string; role?: ModelRole; model?: string; engine?: string; checkout?: 'own' | 'shared' },
    ) {
      // Picked before anything starts, so a bad model starts nothing. Off, a model or engine sent anyway is ignored.
      const picks = hub.subagentModels?.(caller.id)
      const pick = picks && (model !== undefined || engine !== undefined) ? pickFor(picks, model, engine) : undefined
      // Every running child counts, an extension's too (Deep Research's searches), so the user's limit holds.
      const { limit } = hub.workers(caller.id)
      const running = hub.chats().filter((c) => c.parentId === caller.id && c.worker && c.status !== 'idle').length
      if (limit !== -1 && running >= limit) {
        throw new Error(
          `This chat already has ${running} subagents running (yours and any its extensions started); the limit is ${limit}. ` +
            'Wait for one to report, or stop one with stop_chat.',
        )
      }
      const name = workerName(task)
      const spec = {
        name,
        ...(pick ? { engine: pick.engine, model: pick.model } : role && { role }),
        ...(checkout && { checkout }),
      }
      const chat = hub.startChild(caller.id, spec, task)
      return { chatId: chat.id }
    },
  },
}

const pickText = (pick: ModelPick) => `${pick.model} (${pick.label}, ${pick.engineName})`

// The one model spawn_subagent's model (and engine, if given) names among the picks; else an error naming the choices,
// never a fallback to the subagent models.
function pickFor(picks: ModelPick[], model: string | undefined, engine: string | undefined): ModelPick {
  const choices = picks.length ? `Pick one of: ${picks.map(pickText).join('; ')}.` : 'No engine that is on and signed in lists models.'
  if (model === undefined) throw new Error(`Give a model with engine "${engine}". ${choices}`)
  const named = picks.filter((p) => p.model === model && (engine === undefined || p.engine === engine))
  if (named.length === 1) return named[0]!
  if (named.length > 1) {
    throw new Error(`Model "${model}" is on more than one engine (${named.map((p) => p.engine).join(', ')}): give engine too.`)
  }
  const where = engine === undefined ? '' : ` on engine "${engine}"`
  throw new Error(`Model "${model}" isn't available${where}. ${choices}`)
}

// Old names a tool still answers to: alias -> the tool's name today. Never listed (each listed tool costs every session
// context), but a tools/call to one runs the tool under its new name (callsUnderNewNames), so a client that kept the old
// name from an older session still gets an answer.
const TOOL_ALIASES: Record<string, string> = { spawn_worker: 'spawn_subagent', review_worker: 'review_subagent' }

// Renames a tools/call to an old name (TOOL_ALIASES) as it arrives, before the server looks it up. A message is
// anything JSON-RPC; only a tools/call naming an alias changes.
const underNewName = (message: unknown) => {
  const call = message as { method?: unknown; params?: { name?: unknown } } | null
  if (!call || call.method !== 'tools/call' || !call.params || typeof call.params.name !== 'string') return message
  const name = TOOL_ALIASES[call.params.name]
  return name ? { ...call, params: { ...call.params, name } } : message
}
const callsUnderNewNames = (transport: { onmessage?: ((message: any, extra?: any) => void) | undefined }) => {
  const deliver = transport.onmessage
  if (deliver) transport.onmessage = (message, extra) => deliver(underNewName(message), extra)
}

// Hears the engine cancel a request. Each message is served on its own, so the SDK can't match one to the call it's about.
const hearCancels = (transport: { onmessage?: ((message: any, extra?: any) => void) | undefined }, calls: SessionCalls) => {
  const deliver = transport.onmessage
  if (!deliver) return
  transport.onmessage = (message, extra) => {
    if (message?.method === 'notifications/cancelled') calls.cancel(message.params?.requestId)
    deliver(message, extra)
  }
}

export const CORE_TOOL_NAMES = [...Object.keys(TOOLS), ...Object.keys(TOOL_ALIASES)]

// A relayed tool's result (ExtensionTool.result 'mcp'), checked: content blocks pass as they are, anything else is
// sent as text.
function mcpResultOf(result: unknown) {
  const value = result as { content?: unknown; isError?: unknown; structuredContent?: unknown } | null
  const blocks = value && typeof value === 'object' && Array.isArray(value.content) ? value.content : undefined
  if (!blocks || !blocks.every((block) => block && typeof block === 'object' && typeof (block as any).type === 'string')) {
    return { content: [{ type: 'text' as const, text: typeof result === 'string' ? result : JSON.stringify(result) ?? '' }] }
  }
  const structured = value!.structuredContent
  return {
    content: blocks,
    ...(value!.isError === true && { isError: true }),
    ...(isRecord(structured) && { structuredContent: structured }),
  }
}

export function openKotharMcp(hub: Hub) {
  const callers = new Map<string, string>()
  // Each session's running tool calls, by its token (tool-calls.ts).
  const sessions = new Map<string, SessionCalls>()

  const offers = (caller: ChatState, tool: Tool) => {
    const spawns = !caller.worker && hub.workers(caller.id).enabled
    if (tool.for === 'all') return true
    if (tool.for === 'asks') return !hub.asksItself(caller.id)
    if (tool.for === 'workers') return spawns
    if (tool.for === 'review') return spawns && !caller.extension
    if (tool.for === 'spaces') return spacesOn(hub) && (isSpace(caller) || hub.seesAll(caller.id))
    return spawns || hub.seesAll(caller.id) || (spacesOn(hub) && isSpace(caller))
  }
  const extensionToolsFor = (caller: ChatState, listing = false) =>
    (listing ? hub.extensionTools(caller.id, true) : hub.extensionTools(caller.id)).filter(({ tool }) => tool.offered(summaryOf(caller)))

  const inputOf = (tool: Tool, caller: ChatState) => (typeof tool.input === 'function' ? tool.input(hub, caller) : tool.input)
  const describe = (tool: Tool, caller: ChatState) => (typeof tool.description === 'function' ? tool.description(hub, caller) : tool.description)

  const serverFor = (callerId: string, calls: SessionCalls, response: ServerResponse) => {
    const server = new McpServer({ name: 'kothar', version: '0.0.0' })
    const caller = hub.chat(callerId)
    if (!caller) return server
    const answer = async (run: (caller: ChatState) => unknown, raw = false): Promise<any> => {
      const current = hub.chat(callerId)
      try {
        if (!current) throw new Error('This chat no longer exists')
        const result = await run(current)
        if (raw) return mcpResultOf(result)
        const text = typeof result === 'string' ? result : JSON.stringify(result)
        return { content: [{ type: 'text' as const, text }] }
      } catch (error) {
        const text = messageOf(error)
        return { isError: true, content: [{ type: 'text' as const, text }] }
      }
    }
    const register = (name: string, tool: Tool, description: string) =>
      server.registerTool(name, { description, inputSchema: inputOf(tool, caller) }, (input: any) =>
        answer((caller) => {
          const reachable = (chatId: string) => {
            const chat = hub.chat(chatId)
            if (!chat || !reachesFrom(hub, caller, chat)) throw new Error(`No chat "${chatId}" this chat can reach`)
            return chat
          }
          return tool.run({ hub, caller, reachable }, input)
        }),
      )
    for (const [name, tool] of Object.entries(TOOLS)) {
      if (offers(caller, tool)) register(name, tool, describe(tool, caller))
    }
    const taken = new Set(CORE_TOOL_NAMES)
    for (const { tool, values, host, extension } of extensionToolsFor(caller)) {
      // A name already offered, or a schema the SDK can't read, leaves the tool out rather than the whole server.
      if (taken.has(tool.name)) {
        console.error(`Kothar left out ${extension ?? 'an extension'}'s tool "${tool.name}": another tool has that name`)
        continue
      }
      try {
        const inputSchema = toolInputSchema(tool.inputSchema)
        server.registerTool(tool.name, { description: tool.description, inputSchema }, (input, request) =>
          answer(async (caller) => {
            const result = await calls.run(request.mcpReq.id, response, async (signal) => tool.run(input, { caller: summaryOf(caller), values, host, signal }))
            if (tool.frame && extension) await hub.frameMade?.(caller.id, { tool, values, host, extension }, input, result)
            return result
          }, tool.result === 'mcp'),
        )
        taken.add(tool.name)
      } catch (error) {
        console.error(`Kothar left out ${extension ?? 'an extension'}'s tool "${tool.name}":`, error)
      }
    }
    return server
  }

  return {
    grant(chatId: string) {
      const chat = hub.chat(chatId)
      const offered = chat && (Object.values(TOOLS).some((tool) => offers(chat, tool)) || extensionToolsFor(chat).length)
      if (!offered) return undefined
      const token = randomBytes(32).toString('base64url')
      callers.set(token, chatId)
      sessions.set(token, sessionCalls())
      return token
    },
    // The session is over, and so is every call it has running.
    revoke(token: string) {
      callers.delete(token)
      sessions.get(token)?.stop()
      sessions.delete(token)
    },
    // Stop was pressed: the chat's running calls hear it now, not once its engine has wound down.
    stopCalls(chatId: string) {
      for (const [token, caller] of callers) if (caller === chatId) sessions.get(token)?.stop()
    },
    // The tools the chat's session is offered, as it sees them, with the extension each is from (none: Kothar's own).
    // Old names (TOOL_ALIASES) aren't offered, only answered.
    // listing: only counting them (Settings → Tools and context), so extensions start nothing to list theirs.
    toolsFor(chatId: string, options: { listing?: boolean } = {}) {
      const chat = hub.chat(chatId)
      if (!chat) return []
      return [
        ...Object.entries(TOOLS)
          .filter(([, tool]) => offers(chat, tool))
          .map(([name, tool]) => ({ name, description: describe(tool, chat), schema: z.toJSONSchema(inputOf(tool, chat)) })),
        ...extensionToolsFor(chat, options.listing === true).map(({ tool, extension }) => ({
          name: tool.name,
          description: tool.description,
          schema: tool.inputSchema,
          ...(extension && { extension }),
          ...(tool.group && { group: tool.group }),
        })),
      ]
    },
    async handle(request: IncomingMessage, response: ServerResponse) {
      const token = request.headers.authorization?.match(/^Bearer (.+)$/)?.[1]
      const callerId = token === undefined ? undefined : callers.get(token)
      const calls = token === undefined ? undefined : sessions.get(token)
      if (callerId === undefined || !calls) return response.writeHead(401).end()
      const transport = new NodeStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      })
      await serverFor(callerId, calls, response).connect(transport)
      callsUnderNewNames(transport)
      hearCancels(transport, calls)
      await transport.handleRequest(request, response)
    },
  }
}
