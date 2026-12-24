// Real answers to the hard-recall turn (src/hardrecall.ts), one per side, recorded once like the summaries and
// replayed by hash: the replay never calls a model.
//
// - Plain Claude Code answers from its whole context at that turn (its compaction summary, then everything after),
//   with roles marked, as one call on the session's model.
// - Kothar answers from what Kothar sends at that turn: its memory instructions (memory, zoom and search, as Kothar
//   joins them for a chat with tools) and the stable part of the view in the system prompt, the seeded prompt as the
//   message. Kothar's sessions have its memory tools; a one-shot call has no tools, so they are offered by text, with
//   Kothar's own names, descriptions and input schemas: a reply of nothing but tool calls gets their results (Kothar's
//   own zoom and search, on the memory as it is at that turn) and the call is made again, up to TOOL_ROUNDS times.
//   Real sessions name no limit, so the model isn't told one until the last round.
// - run: a repeat of the same answer, to see the spread (0 is the first, recorded as it always was).
import { appendFileSync } from 'node:fs'
import type { KotharMemory, MemoryMessage } from './kothar.ts'
import type { CachedCall, openModelCache } from './model-cache.ts'

type Cache = ReturnType<typeof openModelCache>

export const TOOL_ROUNDS = 8
const CALLS_PER_ROUND = 10
const TOOL_RESULT_MAX_CHARS = 25_000

export const PLAIN_ANSWER_SYSTEM =
  'You are Claude Code, an AI coding agent, in a long session with the user. The session so far is below, oldest ' +
  'first: [user] marks the user\'s messages, [assistant] your replies, [tool_use] and [tool_result] your tool calls ' +
  'and their output, and a summary stands in for the part of the session that was compacted. Reply to the user\'s ' +
  'last message.'

export const KOTHAR_ANSWER_SYSTEM = 'You are Claude Code, an AI coding agent, in a long chat with the user.'

// How tools are called in a one-shot call, with each tool as Kothar describes it.
export const textTools = (tools: NonNullable<KotharMemory['tools']>) =>
  'This session calls tools by text: to call them, reply with nothing but tool calls, one per line, each the ' +
  'tool\'s name and then its input as JSON, such as zoom {"id": 64, "n": 32}. Their results come back, and you can ' +
  'call tools again before you answer. The tools:\n' +
  tools.map((tool) => `- ${tool.name}: ${tool.description} Input: ${JSON.stringify(tool.inputSchema)}`).join('\n')

export type Answer = { reply: string; calls: CachedCall[]; zooms: string[] }

export async function plainAnswer(cache: Cache, model: string, labelled: string[], run = 0): Promise<Answer> {
  const call = await cache.call({ model, system: PLAIN_ANSWER_SYSTEM, prompt: labelled.join('\n\n'), run, answer: true })
  return { reply: call.reply, calls: [call], zooms: [] }
}

type Summaries = Parameters<KotharMemory['zoom']>[1]
// One tool call by text: name {json}; or, as the instructions write zoom, zoom(id, n) and date(id).
const JSON_CALL = /^(zoom|search|date)\s*(\{.*\})$/
const PAREN_CALL = /^(zoom|date)\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?(?:,[^)]*)?\)$/
// As models write tool calls themselves (tags maybe namespaced, antml:invoke): <invoke name="search">{"query": "..."}</invoke>, maybe in a wrapper.
// The closing tag is sometimes left off.
const INVOKE_CALL = /^<(?:antml:)?invoke name="(zoom|search|date)">\s*(\{.*\})\s*(?:<\/(?:antml:)?invoke>)?$/
// Or the tool's name as the tag: <search>{"query": "..."}</search> (the leading < is already dropped below).
const TAG_CALL = /^(zoom|search|date)>\s*(\{.*\})\s*<\/\1>$/
// A closing </invoke> on a line of its own, after a call whose tag wasn't closed on its line, is a wrapper too.
const WRAPPER = /^<\/?(function_calls|antml:function_calls)>$|^<\/(?:antml:)?invoke>$/
type ToolCall = { name: string; input: Record<string, unknown> }

// Or with a tag per input: <invoke name="search"><parameter name="query">…</parameter></invoke>; a block whose opening
// tag went missing is named by its inputs (a query is a search).
const INVOKE_BLOCK = /(?:<(?:antml:)?invoke name="(\w+)">)?\s*((?:<(?:antml:)?parameter name="\w+">[\s\S]*?<\/(?:antml:)?parameter>\s*)+)<\/(?:antml:)?invoke>/g
const PARAMETER = /<(?:antml:)?parameter name="(\w+)">([\s\S]*?)<\/(?:antml:)?parameter>/g
const valueOf = (text: string) => (/^(-?\d+|true|false)$/.test(text.trim()) ? JSON.parse(text.trim()) : text)

// A reply that asks for tools may open with a sentence (I'll look this up first). That lead-in is let through only
// before the first call and only when the reply holds no answer (no <file> and no <notes>), so an answer is never
// mistaken for a look-up; text after a call still makes the reply an answer.
const ANSWER_PART = /<file\b|<notes>/

export function parseCalls(reply: string): ToolCall[] | undefined {
  const calls: ToolCall[] = []
  const leadIn = !ANSWER_PART.test(reply)
  reply = reply.replace(INVOKE_BLOCK, (_, name: string | undefined, params: string) => {
    const input = Object.fromEntries([...params.matchAll(PARAMETER)].map(([, key, value]) => [key, valueOf(value!)]))
    calls.push({ name: name ?? ('query' in input ? 'search' : 'zoom'), input })
    return '\n'
  })
  // Stray backticks or a stray < or > around a call (models slip into tag-like forms) are dropped.
  const lines = reply.split('\n').map((line) => line.trim().replace(/^`+|`+$/g, '').replace(/^<(?:antml:)?(?=(zoom|search|date)\b)/, '').replace(/(?<=[)}])\s*\/?>$/, '').trim()).filter((line) => line && !/^`+\w*$/.test(line))
  for (const line of lines) {
    if (WRAPPER.test(line)) continue
    const json = JSON_CALL.exec(line) ?? INVOKE_CALL.exec(line) ?? TAG_CALL.exec(line)
    if (json) {
      try {
        calls.push({ name: json[1]!, input: JSON.parse(json[2]!) })
        continue
      } catch {
        return undefined
      }
    }
    const paren = PAREN_CALL.exec(line)
    if (!paren) {
      if (!leadIn || calls.length) return undefined
      continue
    }
    calls.push({ name: paren[1]!, input: paren[1] === 'zoom' ? { id: Number(paren[2]), n: paren[3] === undefined ? 1 : Number(paren[3]) } : { id: Number(paren[2]) } })
  }
  return calls.length ? calls : undefined
}

const num = (value: unknown) => (typeof value === 'number' ? value : undefined)

// A call as Kothar's tool runs it (extensions/memory/index.ts): the same code, on the memory at that turn.
function runCall(memory: KotharMemory, messages: MemoryMessage[], summaries: Summaries, { name, input }: ToolCall) {
  if (name === 'zoom') return memory.zoom(messages, summaries, Number(input.id), num(input.n), num(input.offset), num(input.limit), input.tools === true)
  if (name === 'search') {
    if (!memory.search || typeof input.query !== 'string') throw new Error('search needs a query')
    return memory.search(messages, summaries, input.query, { limit: num(input.limit), from: num(input.from), to: num(input.to) })
  }
  if (name !== 'date' || !memory.dateOf) throw new Error(`no tool named ${name}`)
  return memory.dateOf(messages, Number(input.id))
}

const callText = ({ name, input }: ToolCall) =>
  name === 'search' ? `search ${JSON.stringify(input.query)}` : name === 'zoom' ? `zoom ${input.id}+${input.n ?? 1}${input.tools ? ' tools' : ''}${input.offset ? ` @${input.offset}` : ''}` : `date ${input.id}`

export async function kotharAnswer(cache: Cache, model: string, memory: KotharMemory, extra: string, prompt: string, messages: MemoryMessage[], summaries: Summaries, run = 0): Promise<Answer> {
  const tools = memory.tools?.length ? memory.tools : [{ name: 'zoom', description: 'Open a line of your memory.', inputSchema: { type: 'object', properties: { id: { type: 'integer' }, n: { type: 'integer' } }, required: ['id'] } }]
  // As Kothar joins its memory instructions for a summary-tree chat with tools (no Learned, not a subagent).
  const instructions = [memory.MEMORY_INSTRUCTIONS, memory.ZOOM_INSTRUCTIONS, tools.some((t) => t.name === 'search') ? memory.SEARCH_INSTRUCTIONS : undefined]
  const system = [KOTHAR_ANSWER_SYSTEM, ...instructions, textTools(tools), extra].filter(Boolean).join('\n\n')
  const calls: CachedCall[] = []
  const zooms: string[] = []
  let transcript = prompt
  for (let round = 0; ; round++) {
    const call = await cache.call({ model, system, prompt: transcript, run, answer: true })
    calls.push(call)
    if (process.env.ANSWER_LOG) appendFileSync(process.env.ANSWER_LOG, `===== run ${run} round ${round}\n----- reply\n${call.reply}\n`)
    // A reply that is only tool calls asks for them; anything else is the answer.
    const asked = parseCalls(call.reply)?.slice(0, CALLS_PER_ROUND)
    if (!asked) return { reply: call.reply, calls, zooms }
    const results = asked.map((asked) => {
      zooms.push(callText(asked))
      let out: string
      try {
        out = runCall(memory, messages, summaries, asked)
      } catch (error) {
        out = `error: ${(error as Error).message}`
      }
      return `${asked.name} ${JSON.stringify(asked.input)}:\n${out.slice(0, TOOL_RESULT_MAX_CHARS)}`
    })
    const last = round + 1 >= TOOL_ROUNDS
    transcript += `\n\n[your reply]\n${call.reply}\n\n[tool results]\n${results.join('\n\n')}${last ? '\n\nThat was your last tool call: answer now.' : ''}`
    if (process.env.ANSWER_LOG) appendFileSync(process.env.ANSWER_LOG, `----- results\n${results.join('\n\n')}\n`)
    if (last) {
      const final = await cache.call({ model, system, prompt: transcript, run, answer: true })
      calls.push(final)
      return { reply: final.reply, calls, zooms }
    }
  }
}
