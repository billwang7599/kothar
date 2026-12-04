// Pinned: rules the model keeps for itself. Fixtures and a scripted summary model only; no real model is called.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startCore } from '@kothar/core/main'
import type { Adapter, CompleteOptions, CoreMessage, EngineEvent, SessionOptions } from '@kothar/core/shared'
import { sandboxingMachine } from '@kothar/core/test-machine'
import { createMemoryExtension } from './index.ts'
import { firstLine, LEARNED_ROW_HINT } from './pinned-panel.ts'
import {
  EXTRACT_INSTRUCTIONS,
  extractInstructions,
  fitPinned,
  MESSAGE_PIN_MAX_CHARS,
  messagePin,
  migratePinned,
  PINNED_FILE,
  PINNED_MAX_CHARS,
  PINNED_STATE_FILE,
  PINNED_TOO_LONG,
  PIN_DESCRIPTION,
  PIN_RULE,
  PIN_TOOL_INSTRUCTIONS,
  parsePinned,
  pinnedText,
  remapUserPins,
  SHORT_PIN_CHARS,
} from './pinned.ts'

const SUMMARY_MODEL = 'claude-haiku-5-5'
const SECRET = 'sk-SECRET-123456'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function until(check: () => boolean, timeoutMs = 5000) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

// What the scripted model gets for Pinned: the extractor's prompt (<messages>) or the fold's (<list>).
type Script = (request: CompleteOptions) => string | Promise<string>

// notice: Notice rules' switch, off for a new install; these tests turn it on unless they say otherwise.
async function start(options: { learn?: Script; settings?: object; garage?: string; notice?: boolean } = {}) {
  const garage = options.garage ?? realpathSync(mkdtempSync(join(tmpdir(), 'kothar-pinned-')))
  if (!options.garage) cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  if (options.settings) writeFileSync(join(garage, 'settings.json'), JSON.stringify({ extensions: { memory: options.settings } }))
  const memory = createMemoryExtension({ debounceMs: 0, pinnedDebounceMs: 0, pinnedRetryBaseMs: 5 })
  const sessions: { options: SessionOptions; prompt?: string; end(reply?: string): void }[] = []
  const learnCalls: CompleteOptions[] = []
  const held: Adapter = {
    id: 'held',
    kotharMcp: true,
    detect: async () => ({ installed: true, signedIn: true, models: ['large', SUMMARY_MODEL] }),
    async complete(_machine, request) {
      if (request.prompt.includes('<messages>') || request.prompt.includes('<list>')) {
        learnCalls.push(request)
        if (options.learn) return options.learn(request)
        return JSON.stringify({ lines: [] })
      }
      const keys = [...request.prompt.matchAll(/<item key="([^"]+)"/g)].map(([, key]) => key)
      return keys.length ? JSON.stringify({ summaries: keys.map((key) => ({ key, text: `summary of ${key}` })) }) : 'rolled'
    },
    start(_machine, sessionOptions, emit: (event: EngineEvent) => void) {
      const session: (typeof sessions)[number] = {
        options: sessionOptions,
        end(reply) {
          if (reply !== undefined) emit({ type: 'text.completed', text: reply })
          emit({ type: 'turn.completed' })
        },
      }
      sessions.push(session)
      return {
        prompt(text) {
          session.prompt = text
          emit({ type: 'turn.started' })
        },
        interrupt: () => emit({ type: 'turn.completed', error: 'Interrupted' }),
        respond() {},
        close() {},
      }
    },
  }
  const env = { KOTHAR_ENGINE: 'held', KOTHAR_GARAGE: garage, KOTHAR_PORT: '0', KOTHAR_WORK: join(garage, 'work') }
  const messages: CoreMessage[] = []
  const kothar = await startCore({ env, adapters: [held], extensions: [memory], machine: sandboxingMachine })
  kothar.core.onMessage((m) => messages.push(m))
  cleanups.push(() => kothar.close(true))
  const handle = (message: Parameters<typeof kothar.core.handle>[0]) => kothar.core.handle(message, () => {})
  if (options.notice !== false) handle({ type: 'extension.setValue', extensionId: 'memory', key: 'learnedNotice', value: true })
  const send = (chatId: string, text: string) => {
    handle({ type: 'chat.send', chatId, text })
    return sessions.at(-1)!
  }
  const tool = async (token: string, name: string, args: object = {}) => {
    const response = await fetch(`http://127.0.0.1:${kothar.port}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    })
    const { result, error } = await response.json()
    if (error) return { isError: true, text: String(error.message) }
    return { isError: result.isError === true, text: result.content[0].text as string }
  }
  const space = (name = 'App') => {
    handle({ type: 'chat.create', name })
    return kothar.core.chats().find((c) => c.name === name)!.id
  }
  const dir = (chatId: string) => join(garage, 'chats', chatId)
  const lines = (chatId: string) => parsePinned(existsSync(join(dir(chatId), PINNED_FILE)) ? readFileSync(join(dir(chatId), PINNED_FILE), 'utf8') : '')
  const writePinned = (chatId: string, text: string) => writeFileSync(join(dir(chatId), PINNED_FILE), text)
  // Pinned's actions come from the Context tab, Learned's from the Memory tab (where they're sent as 'memory').
  const panelAction = async (chatId: string, action: { name: string; value?: unknown }, panel: 'pinned' | 'memory' = 'pinned') => {
    handle({ type: 'extension.panel.action', chatId, extension: 'memory', panel, action } as never)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  type Section = { type: string; title?: string; badges?: { text: string; hint?: string }[]; children: { type: string; text?: string; items?: { key?: string; label: string; detail?: string; hint?: string; action?: { name: string }; button?: { label: string } }[]; children?: { type: string; label?: string; text?: string; hint?: string }[] }[] }
  const drawn = async (chatId: string, panel: string) => {
    handle({ type: 'extension.panel.get', chatId, extension: 'memory', panel } as never)
    await new Promise((resolve) => setTimeout(resolve, 20))
    const shown = [...messages].reverse().find((m) => m.type === 'extension.panel' && m.chatId === chatId && m.panel === panel)
    return (shown as { view?: Section }).view!
  }
  // Every section of a drawn view, in order, however deep its stacks go.
  const sections = (view: Section): Section[] =>
    view.type === 'section' ? [view] : (view.children ?? []).flatMap((child) => sections(child as unknown as Section))
  // The Pinned section as the Context tab draws it, or the Learned section as the Memory tab draws it.
  const view = async (chatId: string, panel: 'pinned' | 'learned' = 'pinned') =>
    sections(await drawn(chatId, panel === 'pinned' ? 'pinned' : 'memory')).find((s) => s.title === (panel === 'pinned' ? 'Pinned' : 'Learned'))!
  // Learned's one row in the Context tab, under Pinned.
  const learnedRow = async (chatId: string) => {
    const pinned = await drawn(chatId, 'pinned')
    return pinned.children.find((c) => c.type === 'list' && (c as { label?: string }).label === 'Learned')!.items![0]!
  }
  // Where a message is in the chat's log (its entry), by its type and text.
  const entryOf = (chatId: string, type: string, text: string) =>
    readFileSync(join(dir(chatId), 'log.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .findIndex((line) => {
        const entry = JSON.parse(line) as { type?: string; text?: string }
        return entry.type === type && entry.text === text
      })
  const pinMessage = async (chatId: string, entry: number) => {
    handle({ type: 'extension.message.action', chatId, extension: 'memory', action: 'pin', entry })
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  const marked = (chatId: string) => {
    const ui = [...messages].reverse().find((m) => m.type === 'chat.extensions' && (m as { chatId?: string }).chatId === chatId) as
      | { messageActions?: { extension: string; id: string; marked?: number[] }[] }
      | undefined
    return ui?.messageActions?.find((a) => a.extension === 'memory' && a.id === 'pin')?.marked ?? []
  }
  return { ...kothar, garage, memory, sessions, learnCalls, messages, handle, send, tool, space, dir, lines, writePinned, panelAction, drawn, view, learnedRow, entryOf, pinMessage, marked }
}

// The extractor's reply: the current lines kept as they are, plus these, minus these numbers.
const reply = (request: CompleteOptions, add: { text: string; from: number[] }[] = [], removed: number[] = []) => {
  const current = request.prompt.match(/<current>\n([\s\S]*?)\n<\/current>/)![1]!
  const kept = [...current.matchAll(/^(\d+)\. (.*?)(?: \(from ([\d, ]+)\))?$/gm)].map(([, , text, from]) => ({
    text: text!,
    from: from ? from.split(', ').map(Number) : [],
  }))
  return JSON.stringify({ lines: [...kept, ...add], removed })
}

describe('pin', () => {
  it('writes a line with the message it came from, and goes into the next session', async () => {
    const t = await start()
    const chatId = t.space()
    const first = t.send(chatId, 'Always stack PRs on the open stack')
    const result = await t.tool(first.options.kotharMcp!.token, 'pin', { text: 'Always stack PRs on the open stack' })
    expect(result.isError).toBe(false)
    expect(readFileSync(join(t.dir(chatId), PINNED_FILE), 'utf8')).toBe('- Always stack PRs on the open stack (from 0)\n')
    first.end('ok')
    const next = t.send(chatId, 'next')
    expect(next.options.instructions).toContain('- Always stack PRs on the open stack (from 0)')
  })

  it('replaces an earlier line, and unpin removes one', async () => {
    const t = await start()
    const chatId = t.space()
    t.writePinned(chatId, '- Never merge PRs (from 0)\n- Use tabs (from 0)\n')
    const s = t.send(chatId, 'Actually, you may merge #621')
    const token = s.options.kotharMcp!.token
    await t.tool(token, 'pin', { text: 'PR #621 may be merged', replaces: 'Never merge PRs' })
    expect(t.lines(chatId).map((l) => l.text)).toEqual(['Use tabs', 'PR #621 may be merged'])
    await t.tool(token, 'unpin', { line: '1' })
    expect(t.lines(chatId).map((l) => l.text)).toEqual(['PR #621 may be merged'])
  })

  it('never pins a secret', async () => {
    const t = await start()
    const chatId = t.space()
    const s = t.send(chatId, `my key is ${SECRET}`)
    const result = await t.tool(s.options.kotharMcp!.token, 'pin', { text: `The API key is ${SECRET}` })
    expect(result).toMatchObject({ isError: true, text: expect.stringMatching(/secret/) })
    expect(existsSync(join(t.dir(chatId), PINNED_FILE))).toBe(false)
  })
})

describe('injection', () => {
  it('goes right after the chat’s own AGENTS.md, before its files', async () => {
    const t = await start()
    const chatId = t.space()
    writeFileSync(join(t.dir(chatId), 'AGENTS.md'), 'SPACE RULES')
    const file = join(t.garage, 'notes.md')
    writeFileSync(file, 'FILE TEXT')
    t.handle({ type: 'context.add', chatId, section: 'files', path: file })
    t.writePinned(chatId, '- Always run the tests (from 0)\n')
    const instructions = t.send(chatId, 'hi').options.instructions
    const agents = instructions.indexOf('SPACE RULES')
    const pinned = instructions.indexOf('- Always run the tests')
    expect(agents).toBeGreaterThan(-1)
    expect(pinned).toBeGreaterThan(agents)
    expect(instructions.indexOf('FILE TEXT')).toBeGreaterThan(pinned)
    // Nothing between AGENTS.md and Pinned.
    expect(instructions.slice(agents + 'SPACE RULES'.length, pinned).trim()).toMatch(/^Pinned in this chat/)
  })

  it('a worker gets its lead’s Pinned, then its own', async () => {
    const t = await start()
    const chatId = t.space()
    t.writePinned(chatId, '- Never merge anything (from 0)\n')
    const lead = t.send(chatId, 'Plan the release')
    await t.tool(lead.options.kotharMcp!.token, 'spawn_subagent', { task: 'Check the changelog' })
    const worker = t.sessions.at(-1)!
    expect(worker.options.instructions).toContain("Pinned in your lead's chat")
    expect(worker.options.instructions).toContain('- Never merge anything (from 0)')
    worker.end('Checked')
  })

  it('the off switch leaves it out, and the default in Settings applies', async () => {
    const t = await start()
    const chatId = t.space()
    t.writePinned(chatId, '- Always run the tests (from 0)\n')
    writeFileSync(join(t.dir(chatId), PINNED_STATE_FILE), JSON.stringify({ on: false }))
    const off = t.send(chatId, 'hi')
    expect(off.options.instructions).not.toContain('Always run the tests')
    expect(off.options.instructions).not.toContain('Note to Learned with pin on your own')
    off.end('ok')

    const d = await start({ settings: { learned: false } })
    const other = d.space()
    d.writePinned(other, '- Always run the tests (from 0)\n')
    expect(d.send(other, 'hi').options.instructions).not.toContain('Always run the tests')
  })
})

describe('what gets pinned', () => {
  const TEST = "would a session that doesn't know this get something wrong, even though the user never mentions it?"

  it('the background pass and the pin tool share one rule: the test, what to leave in memory, and examples', () => {
    expect(PIN_RULE).toContain(TEST)
    expect(PIN_RULE).toContain('Never merge PRs')
    expect(PIN_RULE).toContain('The project is a TypeScript desktop app')
    expect(PIN_RULE).toMatch(/not "Started a Spotify\sFamily plan/)
    for (const word of ['events', 'purchases', 'plans', 'dates', 'one-time personal details', 'status', 'secrets']) {
      expect(PIN_RULE).toContain(word)
    }
    expect(EXTRACT_INSTRUCTIONS).toContain(PIN_RULE)
    expect(PIN_TOOL_INSTRUCTIONS).toContain(PIN_RULE)
    expect(PIN_DESCRIPTION).toContain("doesn't know it would get something wrong")
    expect(`${EXTRACT_INSTRUCTIONS}\n${PIN_TOOL_INSTRUCTIONS}\n${PIN_DESCRIPTION}`).not.toMatch(/lasting facts? about the user/)
  })

  it('stays compact, since the pin rule goes into every session', () => {
    expect(PIN_TOOL_INSTRUCTIONS.length).toBeLessThan(1200)
    expect(PIN_DESCRIPTION.length).toBeLessThan(450)
  })

  it('every session gets the rule, and the background pass sends it as its system prompt', async () => {
    const t = await start({ learn: (r) => reply(r, []) })
    const chatId = t.space()
    t.send(chatId, 'I started a Spotify Premium Family plan today').end('Nice')
    await until(() => t.learnCalls.length === 1)
    expect(t.learnCalls[0]!.system).toContain(TEST)
    expect(t.lines(chatId)).toEqual([])
    expect(t.send(chatId, 'next').options.instructions).toContain(TEST)
  })
})

describe('the background pass', () => {
  it('adds "always X" from a user message, on its own', async () => {
    const t = await start({ learn: (r) => reply(r, r.prompt.includes('always run the tests') ? [{ text: 'Always run the tests first', from: [0] }] : []) })
    const chatId = t.space()
    t.send(chatId, 'From now on, always run the tests first').end('Will do')
    await until(() => t.lines(chatId).length > 0)
    expect(t.lines(chatId)).toEqual([{ text: 'Always run the tests first', from: [0] }])
    expect(t.send(chatId, 'next').options.instructions).toContain('- Always run the tests first (from 0)')
  })

  it('a later contradiction replaces the old line', async () => {
    const t = await start({
      learn: (r) =>
        r.prompt.includes('do merge #621') ? reply(r, [{ text: 'PR #621 may be merged', from: [2] }], [1]) : reply(r, [{ text: 'Never merge PRs', from: [0] }]),
    })
    const chatId = t.space()
    t.send(chatId, 'Never merge PRs').end('ok')
    await until(() => t.lines(chatId).length === 1)
    t.send(chatId, 'Actually, do merge #621').end('ok')
    await until(() => t.lines(chatId)[0]?.text === 'PR #621 may be merged')
    expect(t.lines(chatId)).toEqual([{ text: 'PR #621 may be merged', from: [2] }])
  })

  it('keeps a line the reply left out without removing it', async () => {
    const t = await start({ learn: () => JSON.stringify({ lines: [{ text: 'Use pnpm', from: [0] }] }) })
    const chatId = t.space()
    t.writePinned(chatId, '- Never merge PRs (from 0)\n')
    t.send(chatId, 'Use pnpm').end('ok')
    await until(() => t.lines(chatId).length === 2)
    expect(t.lines(chatId).map((l) => l.text)).toEqual(['Never merge PRs', 'Use pnpm'])
  })

  it("doesn't add back a line the user deleted", async () => {
    const t = await start({ learn: (r) => reply(r, [{ text: 'Always use tabs', from: [0] }]) })
    const chatId = t.space()
    t.send(chatId, 'Always use tabs').end('ok')
    await until(() => t.lines(chatId).length === 1)
    await t.panelAction(chatId, { name: 'pinned-pick', value: 0 })
    await t.panelAction(chatId, { name: 'pinned-delete' })
    expect(t.lines(chatId)).toEqual([])
    expect(JSON.parse(readFileSync(join(t.dir(chatId), PINNED_STATE_FILE), 'utf8')).dismissed).toEqual(['Always use tabs'])

    t.send(chatId, 'Something else').end('ok')
    await until(() => t.learnCalls.length === 2)
    await t.memory.whenPinned()
    expect(t.learnCalls[1]!.prompt).toContain('<deleted>\n- Always use tabs\n</deleted>')
    expect(t.lines(chatId)).toEqual([])
    // Nor can the agent pin it again.
    const s = t.send(chatId, 'again')
    expect((await t.tool(s.options.kotharMcp!.token, 'pin', { text: 'Always use tabs' })).text).toMatch(/forgot/)
    expect(t.lines(chatId)).toEqual([])
  })

  it('never sends or pins a secret', async () => {
    const t = await start({ learn: (r) => reply(r, [{ text: `Deploy with key ${SECRET}`, from: [0] }, { text: 'Deploy on Fridays', from: [0] }]) })
    const chatId = t.space()
    t.send(chatId, `Deploy with key ${SECRET}, and always deploy on Fridays`).end('ok')
    await until(() => t.lines(chatId).length > 0)
    expect(t.learnCalls[0]!.prompt).not.toContain(SECRET)
    expect(readFileSync(join(t.dir(chatId), PINNED_FILE), 'utf8')).not.toContain(SECRET)
    expect(t.lines(chatId).map((l) => l.text)).toEqual(['Deploy on Fridays'])
  })

  it('reads each message once', async () => {
    const t = await start({ learn: (r) => reply(r) })
    const chatId = t.space()
    t.send(chatId, 'first message').end('reply one')
    await until(() => t.learnCalls.length === 1)
    await t.memory.whenPinned()
    t.send(chatId, 'second message').end('reply two')
    await until(() => t.learnCalls.length === 2)
    await t.memory.whenPinned()
    expect(t.learnCalls[0]!.prompt).toContain('first message')
    expect(t.learnCalls[1]!.prompt).toContain('second message')
    expect(t.learnCalls[1]!.prompt).not.toContain('first message')
    expect(t.learnCalls[1]!.prompt).not.toContain('reply one')
    expect(JSON.parse(readFileSync(join(t.dir(chatId), PINNED_STATE_FILE), 'utf8')).cursor).toBe(4)
  })

  it('gives up on a batch after a few failed calls and moves on', async () => {
    const t = await start({ learn: () => 'not json' })
    const chatId = t.space()
    t.send(chatId, 'Always do X').end('ok')
    await until(() => t.learnCalls.length === 3)
    await t.memory.whenPinned()
    expect(t.learnCalls).toHaveLength(3)
    expect(JSON.parse(readFileSync(join(t.dir(chatId), PINNED_STATE_FILE), 'utf8')).cursor).toBe(2)
  })

  it('folds a list over the cap into fewer lines and drops none', async () => {
    const long = Array.from({ length: 30 }, (_, i) => `- Rule number ${i} says to do thing ${i} the careful way, every single time, and check it twice (from ${i})`)
    // A fold that merges in fives but loses rule 29, which must come back.
    const t = await start({
      learn: (r) => {
        if (!r.prompt.includes('<list>')) return reply(r)
        const lines = Array.from({ length: 6 }, (_, g) => ({
          text: `Rules ${g * 5}–${g * 5 + 4}: do each thing carefully`,
          from: Array.from({ length: 5 }, (_, k) => g * 5 + k).filter((id) => id !== 29),
        }))
        return JSON.stringify({ lines })
      },
    })
    const chatId = t.space()
    for (let i = 0; i < 31; i++) t.send(chatId, `message ${i}`).end('ok')
    await t.memory.whenPinned()
    t.writePinned(chatId, long.join('\n') + '\n')
    expect(readFileSync(join(t.dir(chatId), PINNED_FILE), 'utf8').length).toBeGreaterThan(PINNED_MAX_CHARS)
    const s = t.send(chatId, 'Also, always lint')
    await t.tool(s.options.kotharMcp!.token, 'pin', { text: 'Always lint' })
    await until(() => readFileSync(join(t.dir(chatId), PINNED_FILE), 'utf8').length <= PINNED_MAX_CHARS)
    const after = t.lines(chatId)
    const sources = new Set(after.flatMap((l) => l.from))
    for (let i = 0; i < 30; i++) expect(sources.has(i)).toBe(true)
    expect(after.some((l) => l.text === 'Always lint')).toBe(true)
    expect(after.some((l) => l.text.startsWith('Rule number 29'))).toBe(true)
    s.end('ok')
  })

  it("a list that can't be shortened warns once, isn't tried again as it grows, and new messages are still checked", async () => {
    // The fold's reply drops every line, so they all come back: the list stays as long as it was.
    const t = await start({ learn: (r) => (r.prompt.includes('<list>') ? JSON.stringify({ lines: [] }) : reply(r)) })
    const folds = () => t.learnCalls.filter((c) => c.prompt.includes('<list>')).length
    const checks = () => t.learnCalls.filter((c) => c.prompt.includes('<messages>')).length
    const errors = () => t.messages.flatMap((m) => (m.type === 'error' ? [m.message] : []))
    const rules = (n: number) => Array.from({ length: n }, (_, i) => `- Rule number ${i} says to do thing ${i} the careful way, every single time, and check it twice (from 0)`).join('\n') + '\n'
    const chatId = t.space()
    mkdirSync(t.dir(chatId), { recursive: true })
    t.writePinned(chatId, rules(30))
    t.send(chatId, 'first message').end('ok')
    await until(() => checks() >= 1)
    await t.memory.whenPinned()
    expect(folds()).toBe(1)
    expect(errors()).toHaveLength(1)
    expect(errors()[0]).toContain(PINNED_TOO_LONG)
    expect(errors()[0]).not.toContain("couldn't check new messages")
    expect(t.lines(chatId)).toHaveLength(30)

    // A new pin makes it longer: no second try, no second warning, and the new message is still checked.
    const s = t.send(chatId, 'Also, always lint')
    await t.tool(s.options.kotharMcp!.token, 'pin', { text: 'Always lint' })
    s.end('ok')
    await until(() => checks() >= 2)
    await t.memory.whenPinned()
    expect(folds()).toBe(1)
    expect(errors()).toHaveLength(1)
    expect(t.lines(chatId).some((l) => l.text === 'Always lint')).toBe(true)

    // Shortened, though still over the cap: it's tried again.
    t.writePinned(chatId, rules(25))
    t.send(chatId, 'third message').end('ok')
    await until(() => folds() === 2)
    await t.memory.whenPinned()
    expect(checks()).toBeGreaterThanOrEqual(3)
  })
})

describe('Move to…', () => {
  it('moves a Learned item into Space instructions or About you, out of Learned', async () => {
    const t = await start()
    const chatId = t.space()
    mkdirSync(t.dir(chatId), { recursive: true })
    writeFileSync(join(t.dir(chatId), 'AGENTS.md'), 'Mine')
    t.writePinned(chatId, '- Always stack PRs (from 0)\n- Use tabs (from 0)\n')
    await t.panelAction(chatId, { name: 'pinned-pick', value: 0 })
    await t.panelAction(chatId, { name: 'pinned-move', value: 'chat' })
    expect(readFileSync(join(t.dir(chatId), 'AGENTS.md'), 'utf8')).toBe('Mine\n- Always stack PRs\n')
    await t.panelAction(chatId, { name: 'pinned-pick', value: 0 })
    await t.panelAction(chatId, { name: 'pinned-move', value: 'global' })
    expect(readFileSync(join(t.garage, 'AGENTS.md'), 'utf8')).toBe('- Use tabs\n')
    expect(t.lines(chatId)).toEqual([])
  })
})

describe('messages the user pins', () => {
  it('pins and unpins a message into the same list, marked, and every session gets it', async () => {
    const t = await start()
    const chatId = t.space()
    const first = t.send(chatId, 'The staging box is at 10.0.0.7')
    first.end('Noted')
    const entry = t.entryOf(chatId, 'user.message', 'The staging box is at 10.0.0.7')
    expect(entry).toBeGreaterThanOrEqual(0)
    await t.pinMessage(chatId, entry)
    expect(t.lines(chatId)).toEqual([{ text: 'The staging box is at 10.0.0.7', from: [0], by: 'user' }])
    expect(readFileSync(join(t.dir(chatId), PINNED_FILE), 'utf8')).toBe('- The staging box is at 10.0.0.7 (you pinned 0)\n')
    expect(t.marked(chatId)).toEqual([entry])
    expect(t.send(chatId, 'next').options.instructions).toContain('- The staging box is at 10.0.0.7 (you pinned 0)')
    await t.pinMessage(chatId, entry)
    expect(t.lines(chatId)).toEqual([])
  })

  it('cuts a long pinned message, with its number to open it whole', async () => {
    const t = await start()
    const chatId = t.space()
    const long = `Release steps: ${'x'.repeat(2000)}`
    t.send(chatId, long).end('ok')
    await t.pinMessage(chatId, t.entryOf(chatId, 'user.message', long))
    const [line] = t.lines(chatId)
    expect(line!.text.length).toBe(MESSAGE_PIN_MAX_CHARS)
    expect(line!.text.endsWith('…')).toBe(true)
    expect(line!.from).toEqual([0])
  })

  it('the background pass and its fold never change a message the user pinned', async () => {
    const t = await start({
      learn: (request) =>
        request.prompt.includes('<list>')
          ? JSON.stringify({ lines: [{ text: 'Folded', from: [0] }] })
          : JSON.stringify({ lines: [], removed: [1, 2, 3] }),
    })
    const chatId = t.space()
    t.send(chatId, 'Keep this message').end('ok')
    await t.pinMessage(chatId, t.entryOf(chatId, 'user.message', 'Keep this message'))
    t.send(chatId, 'more').end('ok')
    await t.memory.whenPinned()
    expect(t.learnCalls.length).toBeGreaterThan(0)
    // The model's list (<current>) has only the agent's lines: the user's pin isn't offered for removal.
    for (const call of t.learnCalls) expect(call.prompt.match(/<current>[\s\S]*?<\/current>/)?.[0] ?? '').not.toContain('Keep this message')
    expect(t.lines(chatId)).toContainEqual({ text: 'Keep this message', from: [0], by: 'user' })
  })

  it('a pin follows its message when an earlier one is deleted, and goes with its own', async () => {
    const t = await start()
    const chatId = t.space()
    t.send(chatId, 'first').end('one')
    t.send(chatId, 'second').end('two')
    const second = t.entryOf(chatId, 'user.message', 'second')
    await t.pinMessage(chatId, second)
    expect(t.lines(chatId)[0]!.from).toEqual([2])
    t.handle({ type: 'chat.deleteMessage', chatId, entry: t.entryOf(chatId, 'user.message', 'first') } as never)
    await until(() => t.lines(chatId)[0]?.from[0] !== 2)
    expect(t.lines(chatId)).toEqual([{ text: 'second', from: [1], by: 'user' }])
  })
})

describe('the size cap', () => {
  it('shortens the oldest pinned messages, then points to them, to fit a session', () => {
    const user = (n: number) => ({ text: `${n} ${'m'.repeat(490)}`, from: [n], by: 'user' as const })
    const rule = { text: 'Always run the tests', from: [1] }
    const lines = [user(0), rule, ...Array.from({ length: 20 }, (_, i) => user(i + 2))]
    const fitted = fitPinned(lines, 6_000)
    expect(pinnedText(fitted).length).toBeLessThanOrEqual(6_000)
    expect(fitted[1]).toEqual(rule)
    expect(fitted[0]!.text.length).toBeLessThanOrEqual(SHORT_PIN_CHARS)
    expect(fitted.at(-1)).toEqual(lines.at(-1))
    const tiny = fitPinned(lines, 1_500)
    expect(tiny[0]!.text).toMatch(/zoom/)
    expect(tiny.every((line, i) => line.from[0] === lines[i]!.from[0])).toBe(true)
  })
})

describe('moving in the lists from before Pinned', () => {
  // Storage as the host gives it, in memory.
  const memoryStorage = (files: Record<string, string>) => ({
    read: (name: string) => files[name],
    write: (name: string, text: string) => void (files[name] = text),
    append: (name: string, text: string) => void (files[name] = (files[name] ?? '') + text),
    remove: (name: string) => void delete files[name],
    list: () => Object.keys(files),
  })

  it("moves Learned's lines and state and the Pins extension's pins in, losing none", () => {
    const files: Record<string, string> = {
      'learned.md': '- Always run the tests (from 3)\n- Never merge (from 9)\n',
      'learned.json': JSON.stringify({ cursor: 12, dismissed: ['Use tabs'], on: true }),
      'pins.json': JSON.stringify({ pins: [{ entry: 4, pinnedAt: '2026-11-30T10:00:00.000Z' }, { entry: 40, pinnedAt: '2026-12-01T10:00:00.000Z' }, { entry: 99, pinnedAt: 'x' }] }),
    }
    const storage = memoryStorage(files)
    const log: Record<number, { id: number; text: string }> = { 4: { id: 2, text: 'Deploys go\nthrough CI' }, 40: { id: 11, text: 'The key is in 1Password' } }
    const moved = migratePinned(storage as never, (entry) => {
      const m = log[entry]
      return m && messagePin(m.text, m.id)
    })
    expect(moved).toBe(true)
    expect(parsePinned(files[PINNED_FILE])).toEqual([
      { text: 'Deploys go through CI', from: [2], by: 'user' },
      { text: 'Always run the tests', from: [3] },
      { text: 'Never merge', from: [9] },
      { text: 'The key is in 1Password', from: [11], by: 'user' },
    ])
    expect(JSON.parse(files[PINNED_STATE_FILE]!)).toEqual({ cursor: 12, dismissed: ['Use tabs'], on: true })
    expect(Object.keys(files).sort()).toEqual([PINNED_FILE, PINNED_STATE_FILE].sort())
    // Run again, nothing moves and nothing doubles.
    expect(migratePinned(storage as never, () => undefined)).toBe(false)
    expect(parsePinned(files[PINNED_FILE])).toHaveLength(4)
  })

  it('a chat from before Pinned keeps its lines and pins after an update', async () => {
    const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-pinned-')))
    cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
    const before = await start({ garage })
    const chatId = before.space()
    before.send(chatId, 'Ship on Fridays only').end('ok')
    const entry = before.entryOf(chatId, 'user.message', 'Ship on Fridays only')
    await before.close(true)
    // As Kothar left them before Pinned: Learned's files and Pins' file, and no pinned.md.
    rmSync(join(before.dir(chatId), PINNED_FILE), { force: true })
    writeFileSync(join(before.dir(chatId), 'learned.md'), '- Always stack PRs (from 0)\n')
    writeFileSync(join(before.dir(chatId), 'pins.json'), JSON.stringify({ pins: [{ entry, pinnedAt: '2026-12-01T00:00:00.000Z' }] }))
    const after = await start({ garage })
    const instructions = after.send(chatId, 'next').options.instructions
    expect(instructions).toContain('- Ship on Fridays only (you pinned 0)')
    expect(instructions).toContain('- Always stack PRs (from 0)')
    expect(existsSync(join(after.dir(chatId), 'learned.md'))).toBe(false)
    expect(existsSync(join(after.dir(chatId), 'pins.json'))).toBe(false)
    expect(after.marked(chatId)).toEqual([])
  })
})

describe('remapUserPins', () => {
  it('moves pins after a deletion to their new ids and drops pins of deleted messages', () => {
    const lines = [
      { text: 'a', from: [0], by: 'user' as const },
      { text: 'rule', from: [1] },
      { text: 'c', from: [2], by: 'user' as const },
      { text: 'd', from: [3], by: 'user' as const },
    ]
    // Messages were at entries 1, 2, 5, 7; entry 2 (message 1) and 5 (message 2) were deleted.
    expect(remapUserPins(lines, [1, 7], [2, 5])).toEqual([
      { text: 'a', from: [0], by: 'user' },
      { text: 'rule', from: [1] },
      { text: 'd', from: [1], by: 'user' },
    ])
  })
})

describe('the Pinned section (Context) and Learned (Memory tab)', () => {
  it('shows only the messages the user pinned in Pinned, by number, each with Unpin', async () => {
    const t = await start()
    const chatId = t.space()
    t.writePinned(chatId, '- Ship it today (you pinned 3)\n- Always stack PRs (from 1)\n- Use tabs (from 2)\n- The box is 10.0.0.7 (you pinned 5)\n')
    const { title, children, badges } = await t.view(chatId)
    expect(title).toBe('Pinned')
    expect(children.map((c) => c.type)).toEqual(['list'])
    const items = children[0]!.items!
    expect(items.map((i) => i.label)).toEqual(['#3', '#5'])
    expect(items.map((i) => i.hint)).toEqual(['Ship it today', 'The box is 10.0.0.7'])
    expect(items.map((i) => i.button?.label)).toEqual(['Unpin', 'Unpin'])
    expect(items.every((i) => /^≈\d+$/.test(i.detail ?? ''))).toBe(true)
    // The header: how many, and what they add to every message.
    expect(badges!.map((b) => b.text)).toEqual(["2", expect.stringMatching(/^≈\d+$/)])
    // Unpin from its row: the line goes, and the agent's stay.
    await t.panelAction(chatId, { name: 'pinned-unpin', value: 3 })
    expect(t.lines(chatId).map((l) => l.text)).toEqual(['Ship it today', 'Always stack PRs', 'Use tabs'])
    // An agent's line isn't unpinned this way.
    await t.panelAction(chatId, { name: 'pinned-unpin', value: 1 })
    expect(t.lines(chatId)).toHaveLength(3)
  })

  it('shows what the agent noted in Learned, as text, with its ≈tokens', async () => {
    const t = await start()
    const chatId = t.space()
    t.writePinned(chatId, '- Ship it today (you pinned 3)\n- Always stack PRs (from 1)\n- Use tabs (from 2)\n')
    const { title, children, badges } = await t.view(chatId, 'learned')
    expect(title).toBe('Learned')
    expect(children.map((c) => c.type)).toEqual(['list'])
    expect(children[0]!.items!.map((i) => i.label)).toEqual(['Always stack PRs', 'Use tabs'])
    // Its ≈tokens and the message it came from, on one line under it.
    expect(children[0]!.items!.map((i) => i.detail)).toEqual(['≈7 · #1', '≈5 · #2'])
    expect(children[0]!.items!.every((i) => !i.button)).toBe(true)
    expect(badges!.map((b) => b.text)).toEqual(["2", expect.stringMatching(/^≈\d+$/)])
  })

  it('says so when either is empty, and Off on both while Pinned is off', async () => {
    const t = await start()
    const chatId = t.space()
    expect((await t.view(chatId)).children.map((c) => c.text)).toEqual([expect.stringMatching(/^Nothing pinned/)])
    expect((await t.view(chatId, 'learned')).children.map((c) => c.text)).toEqual([expect.stringMatching(/^Nothing learned yet/)])
    await t.panelAction(chatId, { name: 'pinned-switch', value: false })
    expect((await t.view(chatId)).badges!.map((b) => b.text)).toEqual(['Off'])
    expect((await t.view(chatId, 'learned')).badges!.map((b) => b.text)).toEqual(['Off'])
  })

  it('opens a picked Learned item’s Forget, Edit and Move to… right under it, and picks no message', async () => {
    const t = await start()
    const chatId = t.space()
    t.writePinned(chatId, '- Ship it today (you pinned 3)\n- Always stack PRs (from 1)\n- Use tabs (from 2)\n')
    await t.panelAction(chatId, { name: 'pinned-pick', value: 1 }, 'memory')
    const picked = await t.view(chatId, 'learned')
    expect(picked.children.map((c) => c.type)).toEqual(['list', 'row', 'list'])
    expect(picked.children[0]!.items!.map((i) => i.label)).toEqual(['Always stack PRs'])
    // Its message opens from here, by its number.
    expect(picked.children[1]!.children!.map((c) => c.label)).toEqual(['Forget', 'Edit', 'Move to…', '#1'])
    const menu = picked.children[1]!.children![2] as unknown as { items: { label: string }[] }
    expect(menu.items.map((i) => i.label)).toEqual(['Move to About you', 'Move to this space'])
    expect(picked.children[2]!.items!.map((i) => i.label)).toEqual(['Use tabs'])
    // A message isn't picked: its number opens it, and Forget there would do nothing.
    await t.panelAction(chatId, { name: 'pinned-pick', value: 0 }, 'memory')
    expect((await t.view(chatId, 'learned')).children.map((c) => c.type)).toEqual(['list'])
    await t.panelAction(chatId, { name: 'pinned-delete' }, 'memory')
    expect(t.lines(chatId)).toHaveLength(3)
  })

  it('Forget in the Memory tab removes a Learned item, and Pinned is left as it was', async () => {
    const t = await start()
    const chatId = t.space()
    t.writePinned(chatId, '- Ship it today (you pinned 3)\n- Always stack PRs (from 1)\n- Use tabs (from 2)\n')
    await t.panelAction(chatId, { name: 'pinned-pick', value: 2 }, 'memory')
    await t.panelAction(chatId, { name: 'pinned-delete' }, 'memory')
    expect(t.lines(chatId).map((l) => l.text)).toEqual(['Ship it today', 'Always stack PRs'])
  })

  it('Learned is no section of the Context tab: Pinned ends with one Learned row that opens the Memory tab', async () => {
    const t = await start()
    const chatId = t.space()
    expect(t.memory.panels!.filter((p) => p.placement === 'context').map((p) => p.id)).toEqual(['pinned'])
    t.writePinned(chatId, '- Ship it today (you pinned 3)\n- Always stack PRs (from 1)\n- Use tabs (from 2)\n')
    const row = await t.learnedRow(chatId)
    expect(row.label).toBe('Learned →')
    // How many, and what they add: the same count as the Learned section's own header.
    expect(row.detail).toMatch(/^2 · ≈\d+$/)
    expect(row.hint).toBe(LEARNED_ROW_HINT)
    await t.panelAction(chatId, row.action!)
    const shown = t.messages.find((m) => m.type === 'extension.panel.show' && m.chatId === chatId)
    expect(shown).toMatchObject({ extension: 'memory', panel: 'memory', placement: 'tab' })
  })

  it('the Memory tab has In every message (Learned, a Pinned line opening Context) and In the full history', async () => {
    const t = await start()
    const chatId = t.space()
    t.writePinned(chatId, '- Ship it today (you pinned 3)\n- Always stack PRs (from 1)\n- Use tabs (from 2)\n')
    const tab = (await t.drawn(chatId, 'memory')) as unknown as { children: { type: string; text?: string; title?: string; label?: string; items?: { label: string; detail?: string; action?: { name: string } }[] }[] }
    const headings = tab.children.filter((c) => c.type === 'heading').map((c) => c.text)
    expect(headings).toEqual(['In every message', 'In the full history'])
    const every = tab.children.slice(1, tab.children.findIndex((c) => c.type === 'divider'))
    expect(every.map((c) => c.title ?? c.label)).toEqual(['Learned', 'Pinned'])
    const pinned = every[1]!.items![0]!
    expect(pinned.label).toBe('Pinned →')
    expect(pinned.detail).toMatch(/^1 · ≈\d+$/)
    await t.panelAction(chatId, pinned.action!, 'memory')
    const shown = t.messages.find((m) => m.type === 'extension.panel.show' && m.chatId === chatId)
    expect(shown).toMatchObject({ extension: 'memory', panel: 'pinned', placement: 'context' })
  })

  it('the Learned row says None yet with nothing learned, and Off while Pinned is off', async () => {
    const t = await start()
    const chatId = t.space()
    expect((await t.learnedRow(chatId)).detail).toBe('None yet')
    await t.panelAction(chatId, { name: 'pinned-switch', value: false })
    expect((await t.learnedRow(chatId)).detail).toBe('Off')
  })

  it('shows a pinned message by its first line, with … when more follows', () => {
    expect(firstLine('Ship it today')).toBe('Ship it today')
    expect(firstLine('\n  Ship it today  \n\nThen tag v0.5.0\nand post')).toBe('Ship it today …')
    expect(firstLine('')).toBe('')
  })
})

describe('Notice rules (Settings → Memory Tree)', () => {
  const saved = (garage: string) => JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8')) as {
    extensions?: { memory?: Record<string, unknown> }
    extensionVersions?: Record<string, number>
  }
  // A turn, then long enough for the pass to have run if it was going to.
  const turn = async (t: Awaited<ReturnType<typeof start>>, chatId: string, text: string) => {
    t.send(chatId, text).end('ok')
    await new Promise((resolve) => setTimeout(resolve, 150))
  }

  it('starts off on a new install: no model call after a turn', async () => {
    const t = await start({ notice: false, learn: (r) => reply(r, [{ text: 'Always run the tests', from: [0] }]) })
    expect(saved(t.garage).extensionVersions?.memory).toBe(1)
    const chatId = t.space()
    await turn(t, chatId, 'From now on, always run the tests')
    expect(t.learnCalls).toEqual([])
    expect(t.lines(chatId)).toEqual([])
    // The pin tool still works and is still offered.
    expect(t.send(chatId, 'next').options.instructions).toContain('Note to Learned with pin on your own')
  })

  it('an existing install keeps it on, and one that turned it off keeps it off', async () => {
    const before = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-notice-')))
    cleanups.push(() => rmSync(before, { recursive: true, force: true }))
    writeFileSync(join(before, 'settings.json'), JSON.stringify({ engines: {}, extensions: { memory: { mode: 'tree' } } }))
    const t = await start({ notice: false, garage: before, learn: (r) => reply(r, []) })
    expect(saved(before).extensions?.memory).toEqual({ mode: 'tree', learnedNotice: true })
    expect(saved(before).extensionVersions?.memory).toBe(1)
    await turn(t, t.space(), 'Never merge')
    expect(t.learnCalls).toHaveLength(1)

    const noValues = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-notice-')))
    cleanups.push(() => rmSync(noValues, { recursive: true, force: true }))
    writeFileSync(join(noValues, 'settings.json'), JSON.stringify({ engines: {} }))
    await start({ notice: false, garage: noValues })
    expect(saved(noValues).extensions?.memory).toEqual({ learnedNotice: true })

    const off = await start({ notice: false, settings: { learnedNotice: false }, learn: (r) => reply(r, []) })
    expect(saved(off.garage).extensions?.memory).toEqual({ learnedNotice: false })
    await turn(off, off.space(), 'Never merge')
    expect(off.learnCalls).toEqual([])
  })

  it('sends the rule as the user edited it, from the next turn, with the reply format kept', async () => {
    const t = await start({ learn: (r) => reply(r, []) })
    t.handle({ type: 'extension.prompt.set', extensionId: 'memory', promptId: 'learned-notice', text: 'Pin only rules about git.' })
    const chatId = t.space()
    await turn(t, chatId, 'Never force-push')
    await until(() => t.learnCalls.length === 1)
    const system = t.learnCalls[0]!.system!
    expect(system).toContain('Pin only rules about git.')
    expect(system).not.toContain(PIN_RULE)
    expect(system).toContain('Reply with JSON only')
  })

  it('the kinds ticked feed the prompt, and none ticked notices nothing', async () => {
    const t = await start({ learn: (r) => reply(r, []) })
    t.handle({ type: 'extension.setValue', extensionId: 'memory', key: 'noticeFacts', value: false })
    const chatId = t.space()
    await turn(t, chatId, 'Never merge')
    await until(() => t.learnCalls.length === 1)
    expect(t.learnCalls[0]!.system).toContain('Add only these kinds of line: standing rules and preferences')
    expect(t.learnCalls[0]!.system).not.toContain('about the user or the project')

    t.handle({ type: 'extension.setValue', extensionId: 'memory', key: 'noticeRules', value: false })
    t.handle({ type: 'extension.setValue', extensionId: 'memory', key: 'noticeCorrections', value: false })
    await turn(t, chatId, 'Always run the tests')
    expect(t.learnCalls).toHaveLength(1)
  })

  it('builds the default prompt with every kind, and keeps the format when the rule is blank', () => {
    expect(extractInstructions()).toBe(EXTRACT_INSTRUCTIONS)
    expect(EXTRACT_INSTRUCTIONS).not.toContain('Add only these kinds')
    expect(extractInstructions('  ')).toContain(PIN_RULE)
    expect(extractInstructions('Mine', ['noticeCorrections'])).toMatch(/^[\s\S]*Mine\n\nAdd only these kinds of line: corrections[\s\S]*Reply with JSON only/)
  })
})
