import { MEMORY_NAME } from './name.ts'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChatEntry, MemoryMessage, Extension, ExtensionHost } from '@kothar/extension-api'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { until as waitUntil } from '@kothar/core/test-wait'
import { startCore } from '@kothar/core/main'
import type { Adapter, CompleteOptions, CoreMessage, EngineEvent, SessionOptions } from '@kothar/core/shared'
import { sandboxingMachine } from '@kothar/core/test-machine'
import { createMemoryExtension } from './index.ts'
import { FULL_FILE, FULL_SETTING, fullOf } from './full-messages.ts'
import { PARENT_ZOOM_INSTRUCTIONS } from './prompts.ts'
import { NO_SUMMARY_ENGINE_TEXT } from './summaries-service.ts'
import { cappedText, FULL_HIGH, FULL_LABEL, FULL_LOW, FULL_LOW_TEXT, FULL_STEPS, FULL_WARNINGS_TYPICAL, fullWarnings } from './panel.ts'
import { ROLLING_FILE, ROLLING_INSTRUCTIONS } from './rolling.ts'
import { SEARCH_INSTRUCTIONS } from './search.ts'
import { FULL_MESSAGES, MEMORY_INSTRUCTIONS, MESSAGE_MAX_CHARS, openSummaries, ZOOM_INSTRUCTIONS } from './tree.ts'
import { COMPACT_MIN_CHARS, pendingOf } from './compactor.ts'
import { COMPLETE_TIMEOUT_MS } from './model-call.ts'

// The first model the core picks for summaries (SUMMARY_MODELS in the core's models.ts).
const SUMMARY_MODEL = 'claude-haiku-5-5'
const at = '2026-11-06T00:00:00.000Z'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const until = (check: () => boolean, timeoutMs = 5000) => waitUntil(check, { timeoutMs })

const tempGarage = () => {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-memory-')))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  return garage
}

const longReply = (id: number) => `reply ${id} `.padEnd((MESSAGE_MAX_CHARS * 3) / 4, '.')
const logOf = (count: number): ChatEntry[] =>
  Array.from({ length: count }, (_, i) =>
    i % 2 ? { at, type: 'text.completed', text: longReply(i) } : { at, type: 'user.message', text: `question ${i}` },
  )
const messagesOfLog = (entries: ChatEntry[]): MemoryMessage[] =>
  entries.map((e, id) => ({ id, at, kind: e.type === 'user.message' ? 'user' : 'talk', text: 'text' in e ? e.text : '' }))

function writeLog(garage: string, chatId: string, count: number) {
  const dir = join(garage, 'chats', chatId)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'log.jsonl'), logOf(count).map((e) => JSON.stringify(e) + '\n').join(''))
}

const summariesFile = (garage: string, chatId: string) => join(garage, 'chats', chatId, 'summaries.jsonl')
const treeOf = (garage: string, chatId: string) => {
  const path = summariesFile(garage, chatId)
  return openSummaries({ read: () => (existsSync(path) ? readFileSync(path, 'utf8') : undefined), append() {} })
}
// How the core heads the view's stable part at the end of a session's instructions (core memory.ts STABLE_VIEW_HEAD).
const STABLE_VIEW_HEAD = 'This is the conversation so far, up to the newest messages'

const summarized = (garage: string, chatId: string, count: number) =>
  pendingOf(messagesOfLog(logOf(count)), treeOf(garage, chatId)).length === 0

async function start(
  options: {
    garage?: string
    work?: boolean
    complete?: Adapter['complete']
    extensions?: Extension[]
    memory?: Extension
    // A mode the user saved in Settings; without one the extension's default (Summary tree) applies.
    mode?: 'tree' | 'rolling'
  } = {},
) {
  const garage = options.garage ?? tempGarage()
  if (options.mode) writeFileSync(join(garage, 'settings.json'), JSON.stringify({ extensions: { memory: { mode: options.mode } } }))
  const memory = options.memory ?? createMemoryExtension({ debounceMs: 0 })
  const sessions: { options: SessionOptions; prompt?: string; end(reply?: string): void; tool(command: string, output: string): void }[] = []
  const completions: CompleteOptions[] = []
  // The core can ask for a summary while it's still starting. Answered only once the test hears its messages: a failure
  // is said once, and one said before that was missed.
  let heard = () => {}
  const listening = new Promise<void>((resolve) => (heard = resolve))
  const held: Adapter = {
    id: 'held',
    kotharMcp: true,
    detect: async () => ({ installed: true, signedIn: true, models: ['large', SUMMARY_MODEL] }),
    async complete(machine, request) {
      completions.push(request)
      await listening
      if (options.complete) return options.complete(machine, request)
      const keys = [...request.prompt.matchAll(/<item key="([^"]+)"/g)].map(([, key]) => key)
      if (!keys.length) return `rolled ${completions.length}`
      return JSON.stringify({ summaries: keys.map((key) => ({ key, text: `summary of ${key}` })) })
    },
    start(_machine, sessionOptions, emit: (event: EngineEvent) => void) {
      const session: (typeof sessions)[number] = {
        options: sessionOptions,
        end(reply) {
          if (reply !== undefined) emit({ type: 'text.completed', text: reply })
          emit({ type: 'turn.completed' })
        },
        // One shell call and its output, as an engine streams them.
        tool(command, output) {
          const toolId = `t${Math.random()}`
          emit({ type: 'tool.started', toolId, name: 'Bash', kind: 'shell', summary: command, input: { command } })
          emit({ type: 'tool.completed', toolId, output, isError: false })
        },
      }
      sessions.push(session)
      return {
        // What the session gets of its memory: the view's stable part, which ends its instructions, then its prompt.
        prompt(text) {
          const instructions = sessionOptions.instructions ?? ''
          const at = instructions.indexOf(STABLE_VIEW_HEAD)
          session.prompt = at >= 0 ? `${instructions.slice(at)}\n\n${text}` : text
          emit({ type: 'turn.started' })
        },
        interrupt: () => emit({ type: 'turn.completed', error: 'Interrupted' }),
        respond() {},
        close() {},
      }
    },
  }
  const env = {
    KOTHAR_ENGINE: 'held',
    KOTHAR_GARAGE: garage,
    KOTHAR_PORT: '0',
    ...(options.work !== false && { KOTHAR_WORK: join(garage, 'work') }),
  }
  const messages: CoreMessage[] = []
  const kothar = await startCore({ env, adapters: [held], extensions: [...(options.extensions ?? []), memory], machine: sandboxingMachine })
  kothar.core.onMessage((m) => messages.push(m))
  heard()
  cleanups.push(() => kothar.close(true))
  const handle = (message: Parameters<typeof kothar.core.handle>[0]) => kothar.core.handle(message, () => {})
  const send = (chatId: string, text: string) => {
    handle({ type: 'chat.send', chatId, text })
    return sessions.at(-1)!
  }
  const rpc = async (token: string, method: string, params: object) => {
    const response = await fetch(`http://127.0.0.1:${kothar.port}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    return response.json()
  }
  const tool = async (token: string, name: string, args: object = {}) => {
    const { result, error } = await rpc(token, 'tools/call', { name, arguments: args })
    if (error) return { isError: true, text: String(error.message) }
    return { isError: result.isError === true, text: result.content[0].text as string }
  }
  const names = async (token: string) =>
    (await rpc(token, 'tools/list', {})).result.tools.map((t: { name: string }) => t.name).sort()
  const space = (name = 'App') => {
    handle({ type: 'chat.create', name })
    return kothar.core.chats().find((c) => c.name === name)!.id
  }
  return { ...kothar, garage, sessions, completions, messages, handle, send, tool, names, space }
}

describe('Summary tree mode, saved by the user', () => {
  it('seeds every session with the zoomable view and its instructions, and zoom brings a cut message back', async () => {
    const t = await start({ mode: 'tree' })
    const chatId = t.space()
    const long = 'x'.repeat(MESSAGE_MAX_CHARS + 10)
    t.send(chatId, long).end('ok')
    const next = t.send(chatId, 'next')
    expect(next.options.instructions.split('\n\n')).toEqual(expect.arrayContaining([MEMORY_INSTRUCTIONS, ZOOM_INSTRUCTIONS]))
    expect(next.prompt).toContain(`cut at ${MESSAGE_MAX_CHARS} of ${long.length} chars; zoom(0) for the rest`)
    const token = next.options.kotharMcp!.token
    expect(await t.names(token)).toEqual(expect.arrayContaining(['date', 'zoom']))
    expect((await t.tool(token, 'zoom', { id: 0 })).text).toMatch(new RegExp(`\\n\\n${long}$`))
    expect((await t.tool(token, 'date', { id: 0 })).isError).toBe(false)
    expect((await t.tool(token, 'zoom', { id: 9 })).text).toBe('No message 9; this chat has messages 0 to 2')
  })

  it('summarizes a backlog at start with the summary model, in the scratch folder, and the next prompt shows the lines', async () => {
    const garage = tempGarage()
    writeLog(garage, 'aaaa0001', 40)
    writeFileSync(join(garage, 'chats', 'aaaa0001', 'chat.json'), JSON.stringify({ id: 'aaaa0001', name: 'Old', folders: [], files: [], engine: 'held', archived: false, createdAt: at }))
    const t = await start({ garage, mode: 'tree' })
    await until(() => summarized(garage, 'aaaa0001', 40))
    expect(t.completions[0]).toMatchObject({ cwd: join(garage, 'work', 'scratch'), model: SUMMARY_MODEL, timeoutMs: COMPLETE_TIMEOUT_MS })
    expect(t.completions[0]?.prompt).toContain('<item key="39+1" kind="talk"')
    const next = t.send('aaaa0001', 'next')
    const prompt = next.prompt ?? ''
    // The view's stable part ends the instructions, where engines cache it; the prompt has only what's new.
    const instructions = next.options.instructions ?? ''
    expect(instructions.slice(instructions.lastIndexOf('\n\nThis is the conversation so far') + 2).startsWith(STABLE_VIEW_HEAD)).toBe(true)
    expect(instructions.endsWith('</message>')).toBe(true)
    // Older messages as lines, then the latest FULL_MESSAGES (Messages in full's default) in full.
    expect(prompt).toContain('\n0+2|user: question 0 talk: summary of 1+1\n')
    const first = 40 - FULL_MESSAGES
    expect(prompt).toContain(`\n${first - 1}+1|talk: summary of ${first - 1}+1\n\n<message id="${first}" kind="user">`)
    expect(prompt.match(/<message id=/g)).toHaveLength(FULL_MESSAGES)
    expect(prompt).toContain('<message id="39" kind="talk">')
    expect(prompt.endsWith('New message from the user:\n\nnext')).toBe(true)
  })

  it('waits for a work folder before summarizing', async () => {
    const garage = tempGarage()
    writeLog(garage, 'aaaa0001', 40)
    writeFileSync(join(garage, 'chats', 'aaaa0001', 'chat.json'), JSON.stringify({ id: 'aaaa0001', name: 'Old', folders: [], files: [], engine: 'held', archived: false, createdAt: at }))
    const t = await start({ garage, work: false, mode: 'tree' })
    // real-time: absence check: no summary before there is a work folder
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(t.completions).toHaveLength(0)
    t.handle({ type: 'workFolder.set', path: join(garage, 'work') })
    await until(() => summarized(garage, 'aaaa0001', 40))
    const scratch = join(garage, 'work', 'scratch')
    expect(t.completions[0]).toMatchObject({ cwd: scratch, sandbox: { writable: [scratch], tmpDir: join(scratch, '.tmp') } })
  })

  it('summarizes after a turn ends, once the chat passes COMPACT_MIN_CHARS', async () => {
    const t = await start({ mode: 'tree' })
    const chatId = t.space()
    t.send(chatId, 'q').end('r'.repeat(COMPACT_MIN_CHARS / 2))
    // real-time: absence check: no summary below COMPACT_MIN_CHARS
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(t.completions).toHaveLength(0)
    t.send(chatId, 'q').end('r'.repeat(COMPACT_MIN_CHARS / 2))
    await until(() => t.completions.length > 0)
  })

  it('shows one error, under its name, when summaries keep failing on a usage limit, Debug mode off (the user must act)', async () => {
    const garage = tempGarage()
    writeLog(garage, 'aaaa0001', 40)
    writeFileSync(join(garage, 'chats', 'aaaa0001', 'chat.json'), JSON.stringify({ id: 'aaaa0001', name: 'Old', folders: [], files: [], engine: 'held', archived: false, createdAt: at }))
    const t = await start({
      garage,
      memory: createMemoryExtension({ debounceMs: 30, retryBaseMs: 5 }),
      complete: async () => {
        throw new Error('usage limit reached')
      },
    })
    await until(() => t.completions.length >= 3)
    expect(t.messages.filter((m) => m.type === 'error')).toEqual([
      { type: 'error', message: `${MEMORY_NAME}: summaries paused and will retry. Usage limit reached.` },
    ])
  })

  it('says what to do, with one colon and a way to Settings, when no engine that is on can write summaries', async () => {
    const garage = tempGarage()
    writeLog(garage, 'aaaa0001', 40)
    writeFileSync(join(garage, 'chats', 'aaaa0001', 'chat.json'), JSON.stringify({ id: 'aaaa0001', name: 'Old', folders: [], files: [], engine: 'held', archived: false, createdAt: at }))
    const t = await start({
      garage,
      memory: createMemoryExtension({ debounceMs: 30, retryBaseMs: 5 }),
      complete: async () => {
        throw new Error('No engine that is on can write summaries')
      },
    })
    await until(() => t.completions.length >= 3)
    const errors = t.messages.filter((m) => m.type === 'error')
    expect(errors).toEqual([{ type: 'error', message: `${MEMORY_NAME}: ${NO_SUMMARY_ENGINE_TEXT}`, settings: 'kothar:settings/models#setting-models-summaries' }])
    const message = (errors[0] as { message: string }).message
    expect(message.match(/:/g)).toHaveLength(1)
    expect(message).not.toMatch(/on their own|will retry/)
  })

  // Debug mode (debug-notice.ts): a reply that isn't JSON retries on its own, so it shows only while Debug mode is on.
  const badReplies = async (debugMode: boolean) => {
    const garage = tempGarage()
    writeLog(garage, 'aaaa0001', 40)
    writeFileSync(join(garage, 'chats', 'aaaa0001', 'chat.json'), JSON.stringify({ id: 'aaaa0001', name: 'Old', folders: [], files: [], engine: 'held', archived: false, createdAt: at }))
    if (debugMode) writeFileSync(join(garage, 'settings.json'), JSON.stringify({ debugMode: true }))
    const warnings: unknown[] = []
    const warn = console.warn
    console.warn = (...args: unknown[]) => void warnings.push(args.join(' '))
    cleanups.push(() => void (console.warn = warn))
    const reply = `{"summaries":[{"key":"0+1","text":"LeetCode 269 test ["abc","ab"] expects "". ${'x'.repeat(400)}`
    const t = await start({ garage, memory: createMemoryExtension({ debounceMs: 30, retryBaseMs: 5 }), complete: async () => reply })
    await until(() => t.completions.length >= 3)
    return { errors: t.messages.filter((m) => m.type === 'error'), warnings }
  }

  it('retries a reply that is not JSON quietly with Debug mode off, and logs it', async () => {
    const { errors, warnings } = await badReplies(false)
    expect(errors).toEqual([])
    expect(warnings.some((w) => String(w).includes("summaries paused and will retry. The reply wasn't JSON"))).toBe(true)
  })

  it('shows a reply that is not JSON in Debug mode, with the whole error', async () => {
    const { errors } = await badReplies(true)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({ type: 'error', message: expect.stringContaining(`${MEMORY_NAME}: summaries paused and will retry. The reply wasn't JSON ({"summaries"`) })
  })

  it("gives a subagent its parent's view frozen at launch, with read-only zoom and date into it", async () => {
    const t = await start({ mode: 'tree' })
    const chatId = t.space()
    const lead = t.send(chatId, 'Plan the release')
    await t.tool(lead.options.kotharMcp!.token, 'spawn_subagent', { task: 'Check the changelog' })
    const first = t.sessions.at(-1)!
    expect(first.options.instructions).toContain(
      `Your parent chat's memory when it started you:\n\n<message id="0" kind="user">\nPlan the release\n</message>`,
    )
    expect(first.options.instructions).toContain(PARENT_ZOOM_INSTRUCTIONS)
    const token = first.options.kotharMcp!.token
    expect((await t.tool(token, 'zoom', { id: 0, parent: true })).text).toMatch(/\n\nPlan the release$/)
    expect((await t.tool(token, 'date', { id: 0, parent: true })).isError).toBe(false)
    expect(await t.tool(token, 'zoom', { id: 1, parent: true })).toEqual({
      isError: true,
      text: 'No message 1; this chat has messages 0 to 0',
    })
    expect(await t.tool(lead.options.kotharMcp!.token, 'zoom', { id: 0, parent: true })).toEqual({
      isError: true,
      text: "Only a subagent can read its parent chat's memory",
    })
    first.end('Checked')
  })

  it("gives a subagent its parent's view without tool calls, and the tools flag reaches them in the parent", async () => {
    const t = await start({ mode: 'tree' })
    const chatId = t.space()
    const lead = t.send(chatId, 'Build the DMG')
    lead.tool('npm run package', 'Operation not permitted')
    lead.end('The DMG failed: operation not permitted')
    await until(() => t.sessions.length === 1)
    const next = t.send(chatId, 'Ask a subagent to look')
    await t.tool(next.options.kotharMcp!.token, 'spawn_subagent', { task: 'Look at the DMG error' })
    const sub = t.sessions.at(-1)!
    // The parent's view: its conversation, none of its tool calls (ids 1 and 2).
    expect(sub.options.instructions).toContain('<message id="0" kind="user">\nBuild the DMG\n</message>')
    expect(sub.options.instructions).toContain('<message id="3" kind="talk">')
    expect(sub.options.instructions).not.toContain('npm run package')
    const token = sub.options.kotharMcp!.token
    const plain = (await t.tool(token, 'zoom', { id: 3, parent: true })).text
    expect(plain).not.toContain('npm run package')
    const withTools = (await t.tool(token, 'zoom', { id: 3, parent: true, tools: true })).text
    expect(withTools).toContain('1|tool: Bash')
    expect(withTools).toContain('2|echo: Operation not permitted')
    const found = (await t.tool(token, 'search', { query: 'npm', parent: true })).text
    expect(found).toContain('|tool call 1 under reply 3')
    expect(found).toContain('zoom(3, 1, tools=true)')
    sub.end('Done')
    next.end('ok')
  })

  it('offers search over the chat, and over the parent only as it was at launch', async () => {
    const t = await start({ mode: 'tree' })
    const chatId = t.space()
    const lead = t.send(chatId, 'The DMG fails with Operation not permitted')
    const leadToken = lead.options.kotharMcp!.token
    expect(lead.options.instructions.split('\n\n')).toContain(SEARCH_INSTRUCTIONS)
    expect(await t.names(leadToken)).toContain('search')
    expect((await t.tool(leadToken, 'search', { query: 'dmg "operation not"' })).text).toMatch(/\n0\|user, .*: The DMG fails/)
    await t.tool(leadToken, 'spawn_subagent', { task: 'Check the DMG' })
    const sub = t.sessions.at(-1)!
    expect(await t.tool(leadToken, 'search', { query: 'DMG', parent: true })).toEqual({
      isError: true,
      text: "Only a subagent can read its parent chat's memory",
    })
    lead.end('Started a subagent')
    t.send(chatId, 'The DMG works now').end('Good')
    const token = sub.options.kotharMcp!.token
    const parent = (await t.tool(token, 'search', { query: 'DMG', parent: true })).text
    expect(parent).toContain('1 match for "DMG" in messages 0–0')
    expect(parent).not.toContain('works now')
    expect((await t.tool(token, 'search', { query: 'DMG' })).text).toMatch(/\n0\|user, .*Check the DMG/)
    sub.end('Checked')
  })
})

describe('Memory extension off', () => {
  it('sends the window, offers no zoom, and leaves summaries.jsonl as it was for when it is on again', async () => {
    const garage = tempGarage()
    writeLog(garage, 'aaaa0001', 40)
    writeFileSync(join(garage, 'chats', 'aaaa0001', 'chat.json'), JSON.stringify({ id: 'aaaa0001', name: 'Old', folders: [], files: [], engine: 'held', archived: false, createdAt: at }))
    const t = await start({ garage, mode: 'tree' })
    await until(() => summarized(garage, 'aaaa0001', 40))
    const saved = readFileSync(summariesFile(garage, 'aaaa0001'), 'utf8')
    const callsBefore = t.completions.length

    t.handle({ type: 'extension.setEnabled', extensionId: 'memory', enabled: false })
    const off = t.send('aaaa0001', 'next')
    expect(off.prompt).not.toMatch(/^\d+\+\d+\|/m)
    expect(off.prompt).toContain('<message id="0" kind="user">\nquestion 0\n</message>')
    expect(off.options.instructions).not.toContain(MEMORY_INSTRUCTIONS)
    expect(off.options.instructions).not.toContain('zoom')
    expect(await t.names(off.options.kotharMcp!.token)).not.toContain('zoom')
    off.end('fine')
    // real-time: absence check: no summary with memory off
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(t.completions).toHaveLength(callsBefore)
    expect(readFileSync(summariesFile(garage, 'aaaa0001'), 'utf8')).toBe(saved)

    t.handle({ type: 'extension.setEnabled', extensionId: 'memory', enabled: true })
    const on = t.send('aaaa0001', 'again')
    expect(on.prompt).toMatch(/\n\d+\+\d+\|[^\n]*talk: summary of 1\+1\n/)
    expect(on.options.instructions).toContain(MEMORY_INSTRUCTIONS)
  })

  it("gives a subagent its parent's latest messages frozen at launch, with no zoom", async () => {
    const t = await start({ mode: 'tree' })
    t.handle({ type: 'extension.setEnabled', extensionId: 'memory', enabled: false })
    const chatId = t.space()
    const lead = t.send(chatId, 'Plan the release')
    await t.tool(lead.options.kotharMcp!.token, 'spawn_subagent', { task: 'Check the changelog' })
    const first = t.sessions.at(-1)!
    expect(first.options.instructions).toContain(
      `Your parent chat's memory when it started you:\n\n<message id="0" kind="user">\nPlan the release\n</message>`,
    )
    expect(first.options.instructions).not.toContain('zoom')
    // Kothar's own forget is all it's offered: no zoom into the parent.
    expect(await t.names(first.options.kotharMcp!.token)).toEqual(['ask_user', 'forget'])
    first.end('Checked')
  })
})

describe('Summary tree, the default', () => {
  it('summarizes into the tree when no mode was saved', async () => {
    const garage = tempGarage()
    writeLog(garage, 'aaaa0001', 120)
    writeFileSync(join(garage, 'chats', 'aaaa0001', 'chat.json'), JSON.stringify({ id: 'aaaa0001', name: 'Old', folders: [], files: [], engine: 'held', archived: false, createdAt: at }))
    const t = await start({ garage })
    await until(() => existsSync(summariesFile(garage, 'aaaa0001')) && t.completions.length >= 1)
    expect(t.completions.some((c) => c.prompt.includes('<item key='))).toBe(true)
    expect(existsSync(join(garage, 'chats', 'aaaa0001', ROLLING_FILE))).toBe(false)
    const next = t.send('aaaa0001', 'next')
    expect(next.options.instructions).toContain(MEMORY_INSTRUCTIONS)
    expect(next.options.instructions).not.toContain(ROLLING_INSTRUCTIONS)
  })
})

describe('Rolling summary mode, saved by the user', () => {
  it('folds what leaves the tail into one summary, shown before the latest messages', async () => {
    const garage = tempGarage()
    writeLog(garage, 'aaaa0001', 120)
    writeFileSync(join(garage, 'chats', 'aaaa0001', 'chat.json'), JSON.stringify({ id: 'aaaa0001', name: 'Old', folders: [], files: [], engine: 'held', archived: false, createdAt: at }))
    // A saved 'rolling' keeps the rolling summary, though the default is now the tree.
    const t = await start({ garage, mode: 'rolling' })
    const rolling = join(garage, 'chats', 'aaaa0001', ROLLING_FILE)
    await until(() => existsSync(rolling) && t.completions.length >= 2)
    // real-time: absence check: no tree pass in rolling mode
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(t.completions.every((c) => !c.prompt.includes('<item key='))).toBe(true)
    expect(existsSync(summariesFile(garage, 'aaaa0001'))).toBe(false)
    const { upTo, text } = JSON.parse(readFileSync(rolling, 'utf8'))
    const next = t.send('aaaa0001', 'next')
    expect(next.prompt).toContain(`<summary of="0-${upTo - 1}">\n${text}\n</summary>`)
    expect(next.prompt).toContain('<message id="119" kind="talk">')
    expect(next.options.instructions).toContain(ROLLING_INSTRUCTIONS)
    expect(next.options.instructions).not.toContain(MEMORY_INSTRUCTIONS)
  })
})

describe('Storage: where summaries live, and cleaning them up', () => {
  const oldChat = (garage: string, chatId: string, count: number) => {
    writeLog(garage, chatId, count)
    writeFileSync(join(garage, 'chats', chatId, 'chat.json'), JSON.stringify({ id: chatId, name: chatId, folders: [], files: [], engine: 'held', archived: false, createdAt: at }))
  }
  const rollingFile = (garage: string, chatId: string) => join(garage, 'chats', chatId, ROLLING_FILE)
  const memoryInfo = (t: Awaited<ReturnType<typeof start>>) => {
    t.handle({ type: 'extension.settingsView.get', extensionId: 'memory' })
    const updates = t.messages.filter((m) => m.type === 'extension.updated' && m.extension.id === 'memory')
    const last = updates.at(-1) as Extract<CoreMessage, { type: 'extension.updated' }>
    return last.extension
  }
  const texts = (view: unknown): string[] => JSON.stringify(view).match(/"text":"[^"]*"/g)!.map((t) => t.slice(8, -1))
  const deleteButton = (view: unknown, mode: string) => {
    const find = (node: any): any =>
      node?.type === 'button' && node.action?.value === mode ? node : (node?.children ?? []).map(find).find(Boolean)
    return find(view)
  }

  it('catches up every chat on a mode switch at once, without waiting for a turn, and drops the old queue', async () => {
    const garage = tempGarage()
    oldChat(garage, 'aaaa0001', 40)
    oldChat(garage, 'aaaa0002', 40)
    const t = await start({ garage, mode: 'rolling' })
    await until(() => existsSync(rollingFile(garage, 'aaaa0001')) && existsSync(rollingFile(garage, 'aaaa0002')))
    expect(existsSync(summariesFile(garage, 'aaaa0001'))).toBe(false)

    t.handle({ type: 'extension.setValue', extensionId: 'memory', key: 'mode', value: 'tree' })
    await until(() => summarized(garage, 'aaaa0001', 40) && summarized(garage, 'aaaa0002', 40))
    expect(t.sessions).toHaveLength(0)
  })

  it('shows the chats folder, each mode file and its disk use, with only the mode not in use deletable', async () => {
    const garage = tempGarage()
    oldChat(garage, 'aaaa0001', 40)
    // Home's chat, whose extension isn't loaded here, so it isn't shown: its summaries count all the same.
    mkdirSync(join(garage, 'chats', 'main'), { recursive: true })
    writeFileSync(join(garage, 'chats', 'main', 'chat.json'), JSON.stringify({ id: 'main', name: 'Home', extension: 'home', folders: [], files: [], createdAt: at }))
    writeFileSync(join(garage, 'chats', 'main', 'summaries.jsonl'), 'x'.repeat(1500))
    const memory = createMemoryExtension({ debounceMs: 0 })
    const t = await start({ garage, mode: 'rolling', memory })
    await until(() => existsSync(rollingFile(garage, 'aaaa0001')))
    await memory.whenIdle()
    const { view, error, advanced } = memoryInfo(t).settingsView!
    expect(error).toBeUndefined()
    // Where summaries are kept is a readout few need: it waits in the page's More fold, as does all but Learned.
    expect(advanced).toBe(true)
    expect(memoryInfo(t).settings.filter((s) => s.advanced).map((s) => s.key)).toEqual(['mode', 'summariesAtOnce', FULL_SETTING, 'learnedOpen', 'learnedNotice'])
    const shown = texts(view)
    expect(shown).toContain(join(garage, 'chats'))
    expect(shown).toContain(join('<id>', 'summaries.jsonl'))
    expect(shown).toContain(join('<id>', ROLLING_FILE))
    expect(shown).toContain('1.5 KB in 1 chat')
    expect(shown).toContain('In use')
    expect(deleteButton(view, 'rolling').disabled).toBe(true)
    expect(deleteButton(view, 'tree').disabled).toBe(false)
    expect(deleteButton(view, 'tree').confirm.body).toContain('model calls on your logins')
  })

  it("deletes only the unused mode's files, refuses the mode in use, and never touches logs", async () => {
    const garage = tempGarage()
    oldChat(garage, 'aaaa0001', 40)
    const t = await start({ garage, mode: 'rolling' })
    await until(() => existsSync(rollingFile(garage, 'aaaa0001')))
    t.handle({ type: 'extension.setValue', extensionId: 'memory', key: 'mode', value: 'tree' })
    await until(() => summarized(garage, 'aaaa0001', 40))
    const log = readFileSync(join(garage, 'chats', 'aaaa0001', 'log.jsonl'), 'utf8')

    await t.core.handle({ type: 'extension.settingsView.action', extensionId: 'memory', action: { name: 'delete', value: 'tree' } }, () => {})
    expect(t.messages.some((m) => m.type === 'error' && m.message.includes("can't be deleted"))).toBe(true)
    expect(existsSync(summariesFile(garage, 'aaaa0001'))).toBe(true)

    await t.core.handle({ type: 'extension.settingsView.action', extensionId: 'memory', action: { name: 'delete', value: 'rolling' } }, () => {})
    expect(existsSync(rollingFile(garage, 'aaaa0001'))).toBe(false)
    expect(existsSync(summariesFile(garage, 'aaaa0001'))).toBe(true)
    expect(readFileSync(join(garage, 'chats', 'aaaa0001', 'log.jsonl'), 'utf8')).toBe(log)
    expect(texts(memoryInfo(t).settingsView!.view)).toContain('No files')
  })

  it('with Memory off, deletes either mode and forgets the summaries it had read', async () => {
    const garage = tempGarage()
    oldChat(garage, 'aaaa0001', 40)
    let hold = false
    const t = await start({
      garage,
      mode: 'tree',
      complete: async (_machine, request) => {
        if (hold) return new Promise<string>(() => {})
        const keys = [...request.prompt.matchAll(/<item key="([^"]+)"/g)].map(([, key]) => key)
        return JSON.stringify({ summaries: keys.map((key) => ({ key, text: `summary of ${key}` })) })
      },
    })
    await until(() => summarized(garage, 'aaaa0001', 40))
    const before = t.send('aaaa0001', 'next')
    expect(before.prompt).toContain('summary of 1+1')
    before.end('fine')

    t.handle({ type: 'extension.setEnabled', extensionId: 'memory', enabled: false })
    expect(deleteButton(memoryInfo(t).settingsView!.view, 'tree').disabled).toBe(false)
    await t.core.handle({ type: 'extension.settingsView.action', extensionId: 'memory', action: { name: 'delete', value: 'tree' } }, () => {})
    expect(existsSync(summariesFile(garage, 'aaaa0001'))).toBe(false)

    hold = true
    t.handle({ type: 'extension.setEnabled', extensionId: 'memory', enabled: true })
    const after = t.send('aaaa0001', 'again')
    expect(after.prompt).not.toContain('summary of')
  })
})

describe('messages the user deletes', () => {
  const SECRET = 'sk-SECRET-123'
  // Each message a second apart, so a summary left over from the old numbering is told apart by its time.
  const secretLog = (count: number): ChatEntry[] =>
    Array.from({ length: count }, (_, i) => {
      const at = new Date(Date.UTC(2026, 10, 6, 0, 0, i)).toISOString()
      return i % 2
        ? { at, type: 'text.completed', text: longReply(i) }
        : { at, type: 'user.message', text: i === 10 ? `my key is ${SECRET}` : `question ${i}` }
    })
  // A summarizer that quotes the secret whenever it reads it, as a real one might.
  const quoting: Adapter['complete'] = async (_machine, request) => {
    const items = [...request.prompt.matchAll(/<item key="([^"]+)"[^>]*>([\s\S]*?)<\/item>/g)]
    if (!items.length) return `rolled${request.prompt.includes(SECRET) ? ` ${SECRET}` : ''}`
    const summaries = items.map(([, key, body]) => ({ key, text: `summary of ${key}${body!.includes(SECRET) ? ` ${SECRET}` : ''}` }))
    return JSON.stringify({ summaries })
  }
  const read = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8') : '')

  it.each(['tree', 'rolling'] as const)(
    '%s: drops every summary that covers a deleted message, then writes them again without it',
    async (mode) => {
      const garage = tempGarage()
      const dir = join(garage, 'chats', 'aaaa0001')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'log.jsonl'), secretLog(40).map((e) => JSON.stringify(e) + '\n').join(''))
      writeFileSync(join(dir, 'chat.json'), JSON.stringify({ id: 'aaaa0001', name: 'Old', folders: [], files: [], engine: 'held', archived: false, createdAt: at }))
      const memory = createMemoryExtension({ debounceMs: 0 })
      const t = await start({ garage, mode, complete: quoting, memory })
      const file = join(dir, mode === 'tree' ? 'summaries.jsonl' : ROLLING_FILE)
      await until(() => read(file).includes(SECRET))
      await memory.whenIdle()

      t.handle({ type: 'chat.deleteMessage', chatId: 'aaaa0001', entry: 10 })

      expect(read(file)).not.toContain(SECRET)
      if (mode === 'tree') {
        const left = read(file).split('\n').filter(Boolean).map((line) => JSON.parse(line) as { id: number; n: number })
        expect(left.every(({ id, n }) => id + n <= 10)).toBe(true)
      }
      await until(() => t.completions.length > 0 && read(file).length > 0)
      await memory.whenIdle()
      expect(read(file)).not.toContain(SECRET)
      if (mode === 'tree') {
        const rebuilt = read(file).split('\n').filter(Boolean).map((line) => JSON.parse(line) as { id: number; n: number })
        expect(rebuilt.some(({ id, n }) => id + n > 10)).toBe(true)
      }
      expect(t.send('aaaa0001', 'next').prompt).not.toContain(SECRET)
    },
  )

  it('drops summaries left from before messages were deleted while it was off, as it opens a chat', async () => {
    const garage = tempGarage()
    const dir = join(garage, 'chats', 'aaaa0001')
    mkdirSync(dir, { recursive: true })
    const log = secretLog(40)
    // Message 10 went while Memory was off: the summaries still number the old messages.
    const old = (id: number, n: number) => ({ id, n, text: `old ${id}+${n} ${SECRET}`, at: log[id + n - 1]!.at })
    writeFileSync(join(dir, 'summaries.jsonl'), [old(0, 8), old(8, 8), old(16, 16)].map((s) => JSON.stringify(s) + '\n').join(''))
    log[10] = { at: log[10]!.at, type: 'entry.removed' }
    writeFileSync(join(dir, 'log.jsonl'), log.map((e) => JSON.stringify(e) + '\n').join(''))
    writeFileSync(join(dir, 'chat.json'), JSON.stringify({ id: 'aaaa0001', name: 'Old', folders: [], files: [], engine: 'held', archived: false, createdAt: at }))
    const memory = createMemoryExtension({ debounceMs: 0 })
    const t = await start({ garage, mode: 'tree', memory })
    await memory.whenIdle()
    const kept = read(join(dir, 'summaries.jsonl'))
    expect(kept).toContain('old 0+8')
    expect(kept).not.toContain('old 8+8')
    expect(kept).not.toContain('old 16+16')
    expect(t.send('aaaa0001', 'next').prompt).not.toContain(SECRET)
  })
})

// A finished worker's chat is removed right after its session ends, while its summary job is still debouncing or
// running. The job must drop quietly: no error escapes to take the core down, and its folder isn't made again.
describe('A chat removed while its summaries are queued', () => {
  const oldChat = (garage: string, chatId: string, count: number) => {
    writeLog(garage, chatId, count)
    writeFileSync(join(garage, 'chats', chatId, 'chat.json'), JSON.stringify({ id: chatId, name: chatId, folders: [], files: [], engine: 'held', archived: false, createdAt: at }))
  }
  const unhandled = () => {
    const errors: unknown[] = []
    const listener = (error: unknown) => errors.push(error)
    process.on('unhandledRejection', listener)
    cleanups.push(() => void process.off('unhandledRejection', listener))
    return errors
  }

  it.each(['tree', 'rolling'] as const)('%s: before the debounce fires', async (mode) => {
    const errors = unhandled()
    const garage = tempGarage()
    oldChat(garage, 'aaaa0001', 40)
    const memory = createMemoryExtension({ debounceMs: 50 })
    // The debounce starts as the core does, so it runs on the test's clock: however long the start takes, the chat goes first.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const t = await start({ garage, mode, memory })
      expect(vi.getTimerCount()).toBeGreaterThan(0)
      t.handle({ type: 'chat.create', name: 'Another' })
      t.handle({ type: 'chat.delete', chatId: 'aaaa0001' })
      await vi.advanceTimersByTimeAsync(150)
      await memory.whenIdle()
      expect(t.completions).toEqual([])
      expect(t.messages.filter((m) => m.type === 'error')).toEqual([])
    } finally {
      vi.useRealTimers()
    }
    expect(errors).toEqual([])
    expect(existsSync(join(garage, 'chats', 'aaaa0001'))).toBe(false)
  })

  it.each(['tree', 'rolling'] as const)('%s: while the summary call is running', async (mode) => {
    const errors = unhandled()
    const garage = tempGarage()
    oldChat(garage, 'aaaa0001', 40)
    // Every call still running (the tree may split a chat's items across a few at once), answered after the delete.
    const replies: (() => void)[] = []
    const memory = createMemoryExtension({ debounceMs: 0, retryBaseMs: 10 })
    const t = await start({
      garage,
      mode,
      memory,
      complete: (_machine, request) =>
        new Promise((resolve) => {
          const keys = [...request.prompt.matchAll(/<item key="([^"]+)"/g)].map(([, key]) => key)
          replies.push(() => resolve(keys.length ? JSON.stringify({ summaries: keys.map((key) => ({ key, text: `s ${key}` })) }) : 'rolled'))
        }),
    })
    await until(() => t.completions.length >= 1)
    // real-time: lets the split calls all start; how many is not known
    await new Promise((resolve) => setTimeout(resolve, 20))
    const calls = t.completions.length
    t.handle({ type: 'chat.create', name: 'Another' })
    t.handle({ type: 'chat.delete', chatId: 'aaaa0001' })
    replies.splice(0).forEach((reply) => reply())
    // real-time: absence check: no new call after the chat is deleted
    await new Promise((resolve) => setTimeout(resolve, 100))
    await memory.whenIdle()
    expect(errors).toEqual([])
    expect(t.completions).toHaveLength(calls)
    expect(existsSync(join(garage, 'chats', 'aaaa0001'))).toBe(false)
  })
})

describe('Messages in full', () => {
  type Drawn = {
    type: string
    text?: string
    label?: string
    hint?: string
    disabled?: boolean
    value?: number
    steps?: number[]
    warn?: { from?: number; upTo?: number; text: string }[]
    action?: string | { name: string; value?: unknown }
    children?: Drawn[]
    under?: Drawn[]
  }
  const draws = (t: Awaited<ReturnType<typeof start>>, chatId: string) =>
    t.messages.filter((m) => m.type === 'extension.panel' && m.chatId === chatId && m.panel === 'memory').length
  const tab = async (t: Awaited<ReturnType<typeof start>>, chatId: string) => {
    const before = draws(t, chatId)
    t.handle({ type: 'extension.panel.get', chatId, extension: 'memory', panel: 'memory' } as never)
    await until(() => draws(t, chatId) > before)
    return ([...t.messages].reverse().find((m) => m.type === 'extension.panel' && m.chatId === chatId && m.panel === 'memory') as { view?: Drawn }).view!
  }
  const act = async (t: Awaited<ReturnType<typeof start>>, chatId: string, action: { name: string; value?: unknown }) => {
    const before = draws(t, chatId)
    t.handle({ type: 'extension.panel.action', chatId, extension: 'memory', panel: 'memory', action } as never)
    await until(() => draws(t, chatId) > before)
  }
  const flat = (view: Drawn): Drawn[] => [view, ...[...(view.children ?? []), ...(view.under ?? [])].flatMap(flat)]
  // The row's views: the slider, where the number comes from under its name, and the note after it.
  const row = async (t: Awaited<ReturnType<typeof start>>, chatId: string) => {
    const views = flat(await tab(t, chatId))
    const at = views.findIndex((v) => v.type === 'slider' && v.label === FULL_LABEL)
    expect(at).toBeGreaterThan(-1)
    return views.slice(at, at + 8)
  }
  const slider = async (t: Awaited<ReturnType<typeof start>>, chatId: string) => (await row(t, chatId))[0]!
  const fullIn = (prompt = '') => prompt.match(/<message id=/g)?.length ?? 0
  const settings = (garage: string, values: object) =>
    writeFileSync(join(garage, 'settings.json'), JSON.stringify({ extensions: { memory: { mode: 'tree', ...values } } }))

  it('sends the default from Settings, a chat’s own number once picked, and the default again after Use default', async () => {
    const garage = tempGarage()
    settings(garage, { fullMessages: 10 })
    writeLog(garage, 'aaaa0001', 40)
    writeFileSync(join(garage, 'chats', 'aaaa0001', 'chat.json'), JSON.stringify({ id: 'aaaa0001', name: 'Old', folders: [], files: [], engine: 'held', archived: false, createdAt: at }))
    const t = await start({ garage })
    expect(fullIn(t.send('aaaa0001', 'one').prompt)).toBe(10)
    t.sessions.at(-1)!.end('ok')
    let shown = await row(t, 'aaaa0001')
    expect(shown.map((v) => v.text)).toContain('From Settings')
    expect(shown[0]).toMatchObject({ type: 'slider', value: 10, min: 2, max: 100, steps: FULL_STEPS, action: 'full-set' })

    await act(t, 'aaaa0001', { name: 'full-set', value: 15 })
    expect(JSON.parse(readFileSync(join(garage, 'chats', 'aaaa0001', FULL_FILE), 'utf8'))).toEqual({ full: 15 })
    shown = await row(t, 'aaaa0001')
    expect(shown.map((v) => v.text)).toContain('This chat only')
    expect(shown[0]!.value).toBe(15)
    expect(shown.find((v) => v.label === 'Use default')).toMatchObject({ type: 'button', action: { name: 'full-default' } })
    // The new number reaches the very next session: its stable part is made again.
    expect(fullIn(t.send('aaaa0001', 'two').prompt)).toBe(15)
    t.sessions.at(-1)!.end('ok')

    await act(t, 'aaaa0001', { name: 'full-default' })
    expect(existsSync(join(garage, 'chats', 'aaaa0001', FULL_FILE))).toBe(false)
    expect(fullIn(t.send('aaaa0001', 'three').prompt)).toBe(10)
    t.sessions.at(-1)!.end('ok')
    // Picking the default follows it again, so a later change in Settings reaches the chat.
    await act(t, 'aaaa0001', { name: 'full-set', value: 8 })
    expect(existsSync(join(garage, 'chats', 'aaaa0001', FULL_FILE))).toBe(true)
    await act(t, 'aaaa0001', { name: 'full-set', value: 10 })
    expect(existsSync(join(garage, 'chats', 'aaaa0001', FULL_FILE))).toBe(false)
  })

  it('ignores a number off the slider’s range', async () => {
    const garage = tempGarage()
    writeLog(garage, 'aaaa0001', 40)
    writeFileSync(join(garage, 'chats', 'aaaa0001', 'chat.json'), JSON.stringify({ id: 'aaaa0001', name: 'Old', folders: [], files: [], engine: 'held', archived: false, createdAt: at }))
    const t = await start({ garage })
    await tab(t, 'aaaa0001')
    for (const value of [1, 101, 4.5, '6']) t.handle({ type: 'extension.panel.action', chatId: 'aaaa0001', extension: 'memory', panel: 'memory', action: { name: 'full-set', value } } as never)
    // real-time: the check is that nothing happens, so there is no event to wait for.
    await new Promise((r) => setTimeout(r, 50))
    expect(existsSync(join(garage, 'chats', 'aaaa0001', FULL_FILE))).toBe(false)
  })

  it('warns under the slider at both ends: too few is forgetful, too many costs more on every message', async () => {
    const garage = tempGarage()
    writeLog(garage, 'aaaa0001', 120)
    writeFileSync(join(garage, 'chats', 'aaaa0001', 'chat.json'), JSON.stringify({ id: 'aaaa0001', name: 'Old', folders: [], files: [], engine: 'held', archived: false, createdAt: at }))
    const t = await start({ garage })
    const { warn = [], hint } = await slider(t, 'aaaa0001')
    expect(hint).toMatch(/forgetful/)
    expect(hint).toMatch(/costs more/)
    const at4 = (n: number) => warn.find((w) => (w.from ?? -Infinity) <= n && n <= (w.upTo ?? Infinity))?.text
    expect(at4(FULL_LOW)).toBe(FULL_LOW_TEXT)
    for (const quiet of [3, 4, 10]) expect(at4(quiet)).toBeUndefined()
    expect(at4(FULL_HIGH)).toMatch(/^Every message here sends about (\d+% more memory than|\d+(\.5)?× the memory it does) with 4\.$/)
    expect(at4(100)).toBeDefined()
  })

  it('measures the high warning on the chat’s own messages: longer messages, a bigger rise', () => {
    const chat = (chars: number) =>
      Array.from({ length: 80 }, (_, i) => ({ id: i, kind: i % 2 ? 'talk' : 'user', text: 'x'.repeat(chars), at }) as MemoryMessage)
    const textAt = (warns: ReturnType<typeof fullWarnings>, n: number) => warns.find((w) => w.from === n)!.text
    // "about 40% more" or, from double, "about 2.5× the memory": as a ratio either way.
    const percent = (text: string) => {
      const times = text.match(/about ([\d.]+)×/)?.[1]
      return times ? Number(times) * 100 : 100 + Number(text.match(/(\d+)%/)?.[1] ?? 0)
    }
    // A chat whose summaries come to 20,000 chars and whose 4 latest come to 4 × 300.
    const short = fullWarnings(chat(300), 20_000 + 4 * 300, 4)
    const long = fullWarnings(chat(1_000), 20_000 + 4 * 1_000, 4)
    expect(percent(textAt(long, 20))).toBeGreaterThan(percent(textAt(short, 20)))
    expect(percent(textAt(short, 15))).toBeLessThanOrEqual(percent(textAt(short, 30)))
    // Long messages that more than double what each message sends read as a multiple, not "110% more".
    const huge = fullWarnings(chat(1_500), 1_000 + 4 * 1_500, 4)
    expect(textAt(huge, 20)).toMatch(/^Every message here sends about \d+(\.5)?× the memory it does with 4\.$/)
    expect(huge.every((w) => !/\d{3}%/.test(w.text))).toBe(true)
    // Tiny messages: nothing measurable yet.
    expect(textAt(fullWarnings(chat(5), 20_000, 4), 15)).toBe('Every message will cost more as this chat grows.')
  })

  it('Settings draws the default on a slider with typical-chat warnings at both ends', () => {
    const setting = createMemoryExtension().settings!.find((s) => s.key === FULL_SETTING)!
    expect(setting).toMatchObject({ type: 'number', slider: { steps: FULL_STEPS }, warn: FULL_WARNINGS_TYPICAL })
    expect(FULL_WARNINGS_TYPICAL[0]).toEqual({ upTo: FULL_LOW, text: FULL_LOW_TEXT })
    expect(FULL_WARNINGS_TYPICAL.find((w) => w.from === FULL_HIGH)?.text).toMatch(/30% more memory/)
  })

  it('says so under the row when long messages cut the number', async () => {
    const garage = tempGarage()
    settings(garage, { fullMessages: 100 })
    writeLog(garage, 'aaaa0001', 120)
    writeFileSync(join(garage, 'chats', 'aaaa0001', 'chat.json'), JSON.stringify({ id: 'aaaa0001', name: 'Old', folders: [], files: [], engine: 'held', archived: false, createdAt: at }))
    const t = await start({ garage })
    const sent = fullIn(t.send('aaaa0001', 'one').prompt)
    t.sessions.at(-1)!.end('ok')
    expect(sent).toBeLessThan(100)
    expect((await row(t, 'aaaa0001')).map((v) => v.text)).toContain(cappedText(sent))
  })

  it('the slider’s stops go one at a time while small, then in bigger steps', () => {
    expect(FULL_STEPS.slice(0, 9)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(FULL_STEPS.at(-1)).toBe(100)
    // 2…10 take almost half the slider.
    expect(FULL_STEPS.indexOf(10) / (FULL_STEPS.length - 1)).toBeGreaterThan(0.4)
  })

  it('a subagent takes the number of the chat that started it, unless it has its own', () => {
    const files = new Map<string, string>()
    const storage = (chatId: string) => ({
      read: (name: string) => files.get(`${chatId}/${name}`),
      write: (name: string, text: string) => void files.set(`${chatId}/${name}`, text),
      remove: (name: string) => void files.delete(`${chatId}/${name}`),
    })
    const chats = { lead: { id: 'lead' }, sub: { id: 'sub', worker: true, parentId: 'lead' } }
    const host = { chatStorage: storage, chat: (id: string) => chats[id as keyof typeof chats] } as unknown as ExtensionHost
    expect(fullOf(host, { fullMessages: 8 }, chats.sub)).toEqual({ value: 8, from: 'lead' })
    storage('lead').write(FULL_FILE, JSON.stringify({ full: 20 }))
    expect(fullOf(host, {}, chats.sub)).toEqual({ value: 20, from: 'lead' })
    storage('sub').write(FULL_FILE, JSON.stringify({ full: 3 }))
    expect(fullOf(host, {}, chats.sub)).toEqual({ value: 3, from: 'own' })
    // Out of range or broken: clamped, or the default.
    storage('lead').write(FULL_FILE, JSON.stringify({ full: 500 }))
    expect(fullOf(host, {}, chats.lead)).toEqual({ value: 100, from: 'own' })
    storage('lead').write(FULL_FILE, '{')
    expect(fullOf(host, { fullMessages: 7 }, chats.lead)).toEqual({ value: 7, from: 'default' })
  })
})

