// Learned: rules the model keeps for itself. Fixtures and a scripted summary model only; no real model is called.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startCore } from '@kothar/core/main'
import type { Adapter, CompleteOptions, CoreMessage, EngineEvent, SessionOptions } from '@kothar/core/shared'
import { sandboxingMachine } from '@kothar/core/test-machine'
import { createMemoryExtension } from './index.ts'
import { LEARNED_ABOUT } from './learned-panel.ts'
import bookmarksExtension from '../bookmarks/index.ts'
import {
  EXTRACT_INSTRUCTIONS,
  extractInstructions,
  migrateLearned,
  migrateSpaceInstructions,
  SPACE_INSTRUCTIONS_KEPT,
  LEARNED_FILE,
  LEARNED_MAX_CHARS,
  LEARNED_STATE_FILE,
  LEARNED_TOO_LONG,
  PIN_DESCRIPTION,
  PIN_RULE,
  PIN_TOOL_INSTRUCTIONS,
  parseLines,
} from './learned.ts'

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

// What the scripted model gets for Learned: the extractor's prompt (<messages>) or the fold's (<list>).
type Script = (request: CompleteOptions) => string | Promise<string>

// notice: Notice rules' switch, off for a new install; these tests turn it on unless they say otherwise.
async function start(options: { learn?: Script; settings?: object; garage?: string; notice?: boolean } = {}) {
  const garage = options.garage ?? realpathSync(mkdtempSync(join(tmpdir(), 'kothar-pinned-')))
  if (!options.garage) cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  if (options.settings) writeFileSync(join(garage, 'settings.json'), JSON.stringify({ extensions: { memory: options.settings } }))
  const memory = createMemoryExtension({ debounceMs: 0, learnedDebounceMs: 0, learnedRetryBaseMs: 5 })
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
  const kothar = await startCore({ env, adapters: [held], extensions: [memory, bookmarksExtension], machine: sandboxingMachine })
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
  const lines = (chatId: string) => parseLines(existsSync(join(dir(chatId), LEARNED_FILE)) ? readFileSync(join(dir(chatId), LEARNED_FILE), 'utf8') : '')
  const writeLearned = (chatId: string, text: string) => writeFileSync(join(dir(chatId), LEARNED_FILE), text)
  // Learned's actions, from the Memory tab.
  const panelAction = async (chatId: string, action: { name: string; value?: unknown }) => {
    handle({ type: 'extension.panel.action', chatId, extension: 'memory', panel: 'memory', action } as never)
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
  // The Learned section as the Memory tab draws it.
  const view = async (chatId: string) => sections(await drawn(chatId, 'memory')).find((s) => s.title === 'Learned')!
  return { ...kothar, garage, memory, sessions, learnCalls, messages, handle, send, tool, space, dir, lines, writeLearned, panelAction, drawn, view }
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

describe('learn', () => {
  it('writes a line with the message it came from, and goes into the next session', async () => {
    const t = await start()
    const chatId = t.space()
    const first = t.send(chatId, 'Always stack PRs on the open stack')
    const result = await t.tool(first.options.kotharMcp!.token, 'learn', { text: 'Always stack PRs on the open stack' })
    expect(result.isError).toBe(false)
    expect(readFileSync(join(t.dir(chatId), LEARNED_FILE), 'utf8')).toBe('- Always stack PRs on the open stack (from 0)\n')
    first.end('ok')
    const next = t.send(chatId, 'next')
    expect(next.options.instructions).toContain('- Always stack PRs on the open stack (from 0)')
  })

  it('replaces an earlier line, and forget_learned removes one', async () => {
    const t = await start()
    const chatId = t.space()
    t.writeLearned(chatId, '- Never merge PRs (from 0)\n- Use tabs (from 0)\n')
    const s = t.send(chatId, 'Actually, you may merge #621')
    const token = s.options.kotharMcp!.token
    await t.tool(token, 'learn', { text: 'PR #621 may be merged', replaces: 'Never merge PRs' })
    expect(t.lines(chatId).map((l) => l.text)).toEqual(['Use tabs', 'PR #621 may be merged'])
    await t.tool(token, 'forget_learned', { line: '1' })
    expect(t.lines(chatId).map((l) => l.text)).toEqual(['PR #621 may be merged'])
  })

  it('never notes a secret', async () => {
    const t = await start()
    const chatId = t.space()
    const s = t.send(chatId, `my key is ${SECRET}`)
    const result = await t.tool(s.options.kotharMcp!.token, 'learn', { text: `The API key is ${SECRET}` })
    expect(result).toMatchObject({ isError: true, text: expect.stringMatching(/secret/) })
    expect(existsSync(join(t.dir(chatId), LEARNED_FILE))).toBe(false)
  })
})

describe('the card under a reply that saved to Learned', () => {
  type Item = { label: string; detail?: string; hint?: string; button?: { label: string } }
  const card = async (t: Awaited<ReturnType<typeof start>>, chatId: string, key: string) => {
    const replies: CoreMessage[] = []
    t.core.handle({ type: 'extension.noteView.get', chatId, extension: 'memory', noteView: 'remembered', key } as never, (m) => replies.push(m))
    await until(() => replies.some((m) => m.type === 'extension.noteView'))
    const shown = replies.find((m) => m.type === 'extension.noteView') as { view?: { items: Item[] }; error?: string }
    if (shown.error) throw new Error(shown.error)
    return shown.view?.items ?? []
  }
  const act = async (t: Awaited<ReturnType<typeof start>>, chatId: string, key: string, name: string, value: number) => {
    t.handle({ type: 'extension.noteView.action', chatId, extension: 'memory', noteView: 'remembered', key, action: { name, value } } as never)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  const logOf = (t: Awaited<ReturnType<typeof start>>, chatId: string) =>
    readFileSync(join(t.dir(chatId), 'log.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { type: string; text?: string; extension?: string; view?: { id: string; key: string } })

  it('lists every save of the turn in one card after the reply, and Undo takes each back', async () => {
    const t = await start({ notice: false })
    const chatId = t.space()
    t.writeLearned(chatId, '- Never merge PRs (from 0)\n- Use tabs (from 0)\n')
    const s = t.send(chatId, 'Always lint. You may merge #621. Tabs no longer matter.')
    const token = s.options.kotharMcp!.token
    await t.tool(token, 'learn', { text: 'Always lint' })
    await t.tool(token, 'learn', { text: 'PR #621 may be merged', replaces: 'Never merge PRs' })
    await t.tool(token, 'forget_learned', { line: 'Use tabs' })
    s.end('Noted.')
    await until(() => logOf(t, chatId).some((e) => e.type === 'extension.note'))

    const log = logOf(t, chatId)
    const notes = log.filter((e) => e.type === 'extension.note')
    expect(notes).toHaveLength(1)
    const note = notes[0]!
    expect(log.indexOf(note)).toBeGreaterThan(log.findIndex((e) => e.type === 'text.completed'))
    expect(note).toMatchObject({ extension: 'memory', view: { id: 'remembered' } })
    expect(note.text).toBe('Remembered: Always lint\nUpdated memory: PR #621 may be merged\nForgot: Use tabs')
    const key = note.view!.key

    let items = await card(t, chatId, key)
    expect(items.map((i) => i.label)).toEqual(['Remembered: Always lint', 'Updated memory: PR #621 may be merged', 'Forgot: Use tabs'])
    expect(items.every((i) => i.button?.label === 'Undo')).toBe(true)
    expect(items[1]!.hint).toContain('Before: “Never merge PRs”')

    await act(t, chatId, key, 'undo', 0)
    await act(t, chatId, key, 'undo', 1)
    await act(t, chatId, key, 'undo', 2)
    expect(t.lines(chatId).map((l) => l.text).sort()).toEqual(['Never merge PRs', 'Use tabs'])
    // What was taken back isn't noted again.
    const state = JSON.parse(readFileSync(join(t.dir(chatId), LEARNED_STATE_FILE), 'utf8'))
    expect(state.dismissed).toEqual(expect.arrayContaining(['Always lint', 'PR #621 may be merged']))

    items = await card(t, chatId, key)
    expect(items.map((i) => i.detail)).toEqual(['No longer kept', 'Changed since', 'Kept again'])
    expect(items.some((i) => i.button)).toBe(false)
  })

  it('opens Learned at the item, and draws again after a restart', async () => {
    const t = await start({ notice: false })
    const chatId = t.space()
    t.writeLearned(chatId, '- Use tabs (from 0)\n')
    const s = t.send(chatId, 'Always lint')
    await t.tool(s.options.kotharMcp!.token, 'learn', { text: 'Always lint' })
    s.end('Noted.')
    await until(() => logOf(t, chatId).some((e) => e.type === 'extension.note'))
    const key = logOf(t, chatId).find((e) => e.type === 'extension.note')!.view!.key

    await act(t, chatId, key, 'open', 0)
    expect(t.messages.findLast((m) => m.type === 'extension.panel.show')).toMatchObject({ chatId, extension: 'memory', panel: 'memory' })
    const learned = await t.view(chatId)
    expect((learned as unknown as { open?: boolean }).open).toBe(true)
    type Node = { type: string; items?: { label: string; selected?: boolean }[]; children?: Node[] }
    const items = (node: Node): { label: string; selected?: boolean }[] => [...(node.items ?? []), ...(node.children ?? []).flatMap(items)]
    expect(items(learned as unknown as Node).find((i) => i.selected)?.label).toBe('Always lint')

    await t.close(true)
    const again = await start({ garage: t.garage, notice: false })
    expect((await card(again, chatId, key)).map((i) => i.label)).toEqual(['Remembered: Always lint'])
  })

  it('adds no card to a turn that saved nothing', async () => {
    const t = await start({ notice: false })
    const chatId = t.space()
    t.send(chatId, 'hello').end('hi')
    await until(() => logOf(t, chatId).some((e) => e.type === 'turn.completed'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(logOf(t, chatId).some((e) => e.type === 'extension.note')).toBe(false)
  })
})

describe('injection', () => {
  it('goes right after your global instructions, before the space’s files', async () => {
    const t = await start()
    const chatId = t.space()
    writeFileSync(join(t.garage, 'AGENTS.md'), 'YOUR RULES')
    const file = join(t.garage, 'notes.md')
    writeFileSync(file, 'FILE TEXT')
    t.handle({ type: 'context.add', chatId, section: 'files', path: file })
    t.writeLearned(chatId, '- Always run the tests (from 0)\n')
    const instructions = t.send(chatId, 'hi').options.instructions
    const agents = instructions.indexOf('YOUR RULES')
    const pinned = instructions.indexOf('- Always run the tests')
    expect(agents).toBeGreaterThan(-1)
    expect(pinned).toBeGreaterThan(agents)
    expect(instructions.indexOf('FILE TEXT')).toBeGreaterThan(pinned)
    // Nothing between AGENTS.md and Learned.
    expect(instructions.slice(agents + 'YOUR RULES'.length, pinned).trim()).toMatch(/^Learned in this chat/)
  })

  it('a worker gets its lead’s Learned, then its own', async () => {
    const t = await start()
    const chatId = t.space()
    t.writeLearned(chatId, '- Never merge anything (from 0)\n')
    const lead = t.send(chatId, 'Plan the release')
    await t.tool(lead.options.kotharMcp!.token, 'spawn_subagent', { task: 'Check the changelog' })
    const worker = t.sessions.at(-1)!
    expect(worker.options.instructions).toContain("Learned in your lead's chat")
    expect(worker.options.instructions).toContain('- Never merge anything (from 0)')
    worker.end('Checked')
  })

  it('the off switch leaves it out, and the default in Settings applies', async () => {
    const t = await start()
    const chatId = t.space()
    t.writeLearned(chatId, '- Always run the tests (from 0)\n')
    writeFileSync(join(t.dir(chatId), LEARNED_STATE_FILE), JSON.stringify({ on: false }))
    const off = t.send(chatId, 'hi')
    expect(off.options.instructions).not.toContain('Always run the tests')
    expect(off.options.instructions).not.toContain('Note to Learned with learn on your own')
    off.end('ok')

    const d = await start({ settings: { learned: false } })
    const other = d.space()
    d.writeLearned(other, '- Always run the tests (from 0)\n')
    expect(d.send(other, 'hi').options.instructions).not.toContain('Always run the tests')
  })
})

describe('what gets learned', () => {
  const TEST = "would a session that doesn't know this get something wrong, even though the user never mentions it?"

  it('the background pass and the learn tool share one rule: the test, what to leave in memory, and examples', () => {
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

  it('stays compact, since the rule goes into every session', () => {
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
    t.writeLearned(chatId, '- Never merge PRs (from 0)\n')
    t.send(chatId, 'Use pnpm').end('ok')
    await until(() => t.lines(chatId).length === 2)
    expect(t.lines(chatId).map((l) => l.text)).toEqual(['Never merge PRs', 'Use pnpm'])
  })

  it("doesn't add back a line the user deleted", async () => {
    const t = await start({ learn: (r) => reply(r, [{ text: 'Always use tabs', from: [0] }]) })
    const chatId = t.space()
    t.send(chatId, 'Always use tabs').end('ok')
    await until(() => t.lines(chatId).length === 1)
    await t.panelAction(chatId, { name: 'learned-pick', value: 0 })
    await t.panelAction(chatId, { name: 'learned-delete' })
    expect(t.lines(chatId)).toEqual([])
    expect(JSON.parse(readFileSync(join(t.dir(chatId), LEARNED_STATE_FILE), 'utf8')).dismissed).toEqual(['Always use tabs'])

    t.send(chatId, 'Something else').end('ok')
    await until(() => t.learnCalls.length === 2)
    await t.memory.whenLearned()
    expect(t.learnCalls[1]!.prompt).toContain('<deleted>\n- Always use tabs\n</deleted>')
    expect(t.lines(chatId)).toEqual([])
    // Nor can the agent pin it again.
    const s = t.send(chatId, 'again')
    expect((await t.tool(s.options.kotharMcp!.token, 'learn', { text: 'Always use tabs' })).text).toMatch(/forgot/)
    expect(t.lines(chatId)).toEqual([])
  })

  it('never sends or pins a secret', async () => {
    const t = await start({ learn: (r) => reply(r, [{ text: `Deploy with key ${SECRET}`, from: [0] }, { text: 'Deploy on Fridays', from: [0] }]) })
    const chatId = t.space()
    t.send(chatId, `Deploy with key ${SECRET}, and always deploy on Fridays`).end('ok')
    await until(() => t.lines(chatId).length > 0)
    expect(t.learnCalls[0]!.prompt).not.toContain(SECRET)
    expect(readFileSync(join(t.dir(chatId), LEARNED_FILE), 'utf8')).not.toContain(SECRET)
    expect(t.lines(chatId).map((l) => l.text)).toEqual(['Deploy on Fridays'])
  })

  it('reads each message once', async () => {
    const t = await start({ learn: (r) => reply(r) })
    const chatId = t.space()
    t.send(chatId, 'first message').end('reply one')
    await until(() => t.learnCalls.length === 1)
    await t.memory.whenLearned()
    t.send(chatId, 'second message').end('reply two')
    await until(() => t.learnCalls.length === 2)
    await t.memory.whenLearned()
    expect(t.learnCalls[0]!.prompt).toContain('first message')
    expect(t.learnCalls[1]!.prompt).toContain('second message')
    expect(t.learnCalls[1]!.prompt).not.toContain('first message')
    expect(t.learnCalls[1]!.prompt).not.toContain('reply one')
    expect(JSON.parse(readFileSync(join(t.dir(chatId), LEARNED_STATE_FILE), 'utf8')).cursor).toBe(4)
  })

  it('gives up on a batch after a few failed calls and moves on', async () => {
    const t = await start({ learn: () => 'not json' })
    const chatId = t.space()
    t.send(chatId, 'Always do X').end('ok')
    await until(() => t.learnCalls.length === 3)
    await t.memory.whenLearned()
    expect(t.learnCalls).toHaveLength(3)
    expect(JSON.parse(readFileSync(join(t.dir(chatId), LEARNED_STATE_FILE), 'utf8')).cursor).toBe(2)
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
    await t.memory.whenLearned()
    t.writeLearned(chatId, long.join('\n') + '\n')
    expect(readFileSync(join(t.dir(chatId), LEARNED_FILE), 'utf8').length).toBeGreaterThan(LEARNED_MAX_CHARS)
    const s = t.send(chatId, 'Also, always lint')
    await t.tool(s.options.kotharMcp!.token, 'learn', { text: 'Always lint' })
    await until(() => readFileSync(join(t.dir(chatId), LEARNED_FILE), 'utf8').length <= LEARNED_MAX_CHARS)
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
    t.writeLearned(chatId, rules(30))
    t.send(chatId, 'first message').end('ok')
    await until(() => checks() >= 1)
    await t.memory.whenLearned()
    expect(folds()).toBe(1)
    expect(errors()).toHaveLength(1)
    expect(errors()[0]).toContain(LEARNED_TOO_LONG)
    expect(errors()[0]).not.toContain("couldn't check new messages")
    expect(t.lines(chatId)).toHaveLength(30)

    // A new pin makes it longer: no second try, no second warning, and the new message is still checked.
    const s = t.send(chatId, 'Also, always lint')
    await t.tool(s.options.kotharMcp!.token, 'learn', { text: 'Always lint' })
    s.end('ok')
    await until(() => checks() >= 2)
    await t.memory.whenLearned()
    expect(folds()).toBe(1)
    expect(errors()).toHaveLength(1)
    expect(t.lines(chatId).some((l) => l.text === 'Always lint')).toBe(true)

    // Shortened, though still over the cap: it's tried again.
    t.writeLearned(chatId, rules(25))
    t.send(chatId, 'third message').end('ok')
    await until(() => folds() === 2)
    await t.memory.whenLearned()
    expect(checks()).toBeGreaterThanOrEqual(3)
  })
})

describe('Move to About you', () => {
  it('moves a Learned item into About you, out of Learned', async () => {
    const t = await start()
    const chatId = t.space()
    t.writeLearned(chatId, '- Always stack PRs (from 0)\n- Use tabs (from 0)\n')
    await t.panelAction(chatId, { name: 'learned-pick', value: 1 })
    await t.panelAction(chatId, { name: 'learned-move', value: 'global' })
    expect(readFileSync(join(t.garage, 'AGENTS.md'), 'utf8')).toBe('- Use tabs\n')
    expect(t.lines(chatId)).toEqual([{ text: 'Always stack PRs', from: [0] }])
    // A space keeps no instructions of its own: no file of its own is written.
    expect(existsSync(join(t.dir(chatId), 'AGENTS.md'))).toBe(false)
  })
})

describe("a space's old instructions", () => {
  it('become its Learned at its next message, and the file is kept renamed, not deleted', async () => {
    const t = await start()
    const chatId = t.space()
    mkdirSync(t.dir(chatId), { recursive: true })
    const old = '# Website\n\n- Always run the tests before a commit.\n- Use British spelling.\n<!-- a note to self -->\n'
    writeFileSync(join(t.dir(chatId), 'AGENTS.md'), old)
    const instructions = t.send(chatId, 'hi').options.instructions
    expect(instructions).toContain('- Always run the tests before a commit.')
    expect(instructions).toContain('- Use British spelling.')
    expect(t.lines(chatId)).toEqual([
      { text: 'Always run the tests before a commit.', from: [] },
      { text: 'Use British spelling.', from: [] },
    ])
    expect(existsSync(join(t.dir(chatId), 'AGENTS.md'))).toBe(false)
    expect(readFileSync(join(t.dir(chatId), SPACE_INSTRUCTIONS_KEPT), 'utf8')).toBe(old)
  })
})

describe('moving a space’s AGENTS.md into Learned', () => {
  const memoryStorage = (files: Record<string, string>) => ({
    read: (name: string) => files[name],
    write: (name: string, text: string) => void (files[name] = text),
    append: (name: string, text: string) => void (files[name] = (files[name] ?? '') + text),
    remove: (name: string) => void delete files[name],
    list: () => Object.keys(files),
  })

  it('adds each line after what Learned has, without repeating one, and keeps the file renamed', () => {
    const files: Record<string, string> = {
      [LEARNED_FILE]: '- Reply in English (from 1)\n',
      'AGENTS.md': '## Rules\n\n* Reply in English\n1. Never push to main\n---\n',
    }
    expect(migrateSpaceInstructions(memoryStorage(files) as never)).toBe(true)
    expect(parseLines(files[LEARNED_FILE])).toEqual([
      { text: 'Reply in English', from: [1] },
      { text: 'Never push to main', from: [] },
    ])
    expect(files['AGENTS.md']).toBeUndefined()
    expect(files[SPACE_INSTRUCTIONS_KEPT]).toBe('## Rules\n\n* Reply in English\n1. Never push to main\n---\n')
  })

  it('leaves an empty file alone', () => {
    for (const text of ['', '  \n\n']) {
      const files: Record<string, string> = { 'AGENTS.md': text }
      expect(migrateSpaceInstructions(memoryStorage(files) as never)).toBe(false)
      expect(files).toEqual({ 'AGENTS.md': text })
    }
  })

  it('does nothing when run again', () => {
    const files: Record<string, string> = { 'AGENTS.md': 'Always stack PRs.\n' }
    const storage = memoryStorage(files)
    expect(migrateSpaceInstructions(storage as never)).toBe(true)
    const after = { ...files }
    expect(migrateSpaceInstructions(storage as never)).toBe(false)
    expect(files).toEqual(after)
  })

  it('splits a long paragraph between sentences instead of cutting it short, and drops a secret', () => {
    const sentence = 'This sentence is here to make the paragraph much longer than one Learned line can hold. '
    const files: Record<string, string> = { 'AGENTS.md': `${sentence.repeat(6)}\nThe key is ${SECRET}\n` }
    expect(migrateSpaceInstructions(memoryStorage(files) as never)).toBe(true)
    const lines = parseLines(files[LEARNED_FILE])
    expect(lines.every((l) => l.text.length <= 300 && !l.text.endsWith('…'))).toBe(true)
    // Sentences repeat here, so only the first line of each kind is kept.
    expect(lines.map((l) => l.text).join(' ')).toContain(sentence.trim())
    expect(lines.some((l) => l.text.includes(SECRET))).toBe(false)
    expect(files[SPACE_INSTRUCTIONS_KEPT]).toContain(SECRET)
  })
})

describe('moving Learned out of pinned.md', () => {
  // Storage as the host gives it, in memory.
  const memoryStorage = (files: Record<string, string>) => ({
    read: (name: string) => files[name],
    write: (name: string, text: string) => void (files[name] = text),
    append: (name: string, text: string) => void (files[name] = (files[name] ?? '') + text),
    remove: (name: string) => void delete files[name],
    list: () => Object.keys(files),
  })

  it("moves the agent's lines and state into learned-items, leaving pinned.md the user's pins only, losing none", () => {
    const files: Record<string, string> = {
      'pinned.md': '- Deploys go through CI (you pinned 2)\n- Always run the tests (from 3)\n- Never merge (from 9)\n- The key is in 1Password (you pinned 11)\n',
      'pinned.json': JSON.stringify({ cursor: 12, dismissed: ['Use tabs'], on: false }),
      'learned.md': '- Always run the tests (from 3)\n- Reply in English (from 1)\n',
      'learned.json': JSON.stringify({ cursor: 5, dismissed: ['Use spaces'] }),
    }
    const storage = memoryStorage(files)
    expect(migrateLearned(storage as never)).toBe(true)
    expect(parseLines(files[LEARNED_FILE])).toEqual([
      { text: 'Reply in English', from: [1] },
      { text: 'Always run the tests', from: [3] },
      { text: 'Never merge', from: [9] },
    ])
    expect(JSON.parse(files[LEARNED_STATE_FILE]!)).toEqual({ cursor: 12, dismissed: ['Use spaces', 'Use tabs'], on: false })
    expect(files['pinned.md']).toBe('- Deploys go through CI (you pinned 2)\n- The key is in 1Password (you pinned 11)\n')
    // The old switch stays where it was.
    expect(JSON.parse(files['pinned.json']!)).toEqual({ on: false })
    expect(Object.keys(files).sort()).toEqual([LEARNED_FILE, LEARNED_STATE_FILE, 'pinned.json', 'pinned.md'].sort())
    // Run again, nothing moves and nothing doubles.
    expect(migrateLearned(storage as never)).toBe(false)
    expect(parseLines(files[LEARNED_FILE])).toHaveLength(3)
  })

  it('a chat switched off before any pass ran keeps Learned off', () => {
    const files: Record<string, string> = { 'pinned.json': JSON.stringify({ on: false }) }
    expect(migrateLearned(memoryStorage(files) as never)).toBe(true)
    expect(JSON.parse(files[LEARNED_STATE_FILE]!)).toEqual({ on: false })
    expect(JSON.parse(files['pinned.json']!)).toEqual({ on: false })
    expect(migrateLearned(memoryStorage(files) as never)).toBe(false)
  })

  it('a chat with only pinned messages is left as it was', () => {
    const files: Record<string, string> = { 'pinned.md': '- Ship it (you pinned 4)\n' }
    expect(migrateLearned(memoryStorage(files) as never)).toBe(false)
    expect(files).toEqual({ 'pinned.md': '- Ship it (you pinned 4)\n' })
  })
})

describe('Learned (Memory tab)', () => {
  it('shows what the agent noted in Learned, as text, with its ≈tokens', async () => {
    const t = await start()
    const chatId = t.space()
    t.handle({ type: 'tokens.show', shown: true })
    t.writeLearned(chatId, '- Always stack PRs (from 1)\n- Use tabs (from 2)\n')
    const { title, children, badges } = await t.view(chatId)
    expect(title).toBe('Learned')
    // What it is, Sort by, then the rules, newest first, in a stack that scrolls inside past 240 px.
    expect(children.map((c) => c.type)).toEqual(['text', 'sort', 'stack'])
    expect(children[0]!.text).toBe(LEARNED_ABOUT)
    const list = children[2] as unknown as { maxHeight?: number; children: typeof children }
    expect(list.maxHeight).toBe(240)
    expect(list.children[0]!.items!.map((i) => i.label)).toEqual(['Use tabs', 'Always stack PRs'])
    // Its ≈tokens and the message it came from, on one line under it.
    expect(list.children[0]!.items!.map((i) => i.detail)).toEqual(['≈5 · #2', '≈7 · #1'])
    expect(list.children[0]!.items!.every((i) => !i.button)).toBe(true)
    expect(badges!.map((b) => b.text)).toEqual(['2', expect.stringMatching(/^≈\d+$/)])
  })

  it('shows no ≈tokens while Show token counts is off (the default)', async () => {
    const t = await start()
    const chatId = t.space()
    t.writeLearned(chatId, '- Always stack PRs (from 1)\n- Use tabs (from 2)\n')
    const { children, badges } = await t.view(chatId)
    const list = children[2] as unknown as { children: typeof children }
    expect(list.children[0]!.items!.map((i) => i.detail)).toEqual(['#2', '#1'])
    expect(badges!.map((b) => b.text)).toEqual(['2'])
  })

  it('says so when empty, and Off while its own switch is off, which also leaves it out of sessions', async () => {
    const t = await start()
    const chatId = t.space()
    expect((await t.view(chatId)).children.map((c) => c.text)).toEqual([LEARNED_ABOUT, expect.stringMatching(/^Nothing learned yet/)])
    t.writeLearned(chatId, '- Always stack PRs (from 0)\n')
    // On or off is the header's switch, the only thing that toggles it.
    type Switched = { badges?: { text: string }[]; buttons?: { type: string; switch?: boolean; pressed?: boolean; action?: { name: string; value?: unknown } }[] }
    const header = async () => (await t.view(chatId)) as unknown as Switched
    expect((await header()).buttons).toEqual([expect.objectContaining({ type: 'button', switch: true, pressed: true, action: { name: 'learned-switch', value: false } })])
    await t.panelAction(chatId, { name: 'learned-switch', value: false })
    expect((await header()).buttons![0]).toMatchObject({ switch: true, pressed: false, action: { name: 'learned-switch', value: true } })
    expect((await header()).badges).toEqual([])
    expect(t.send(chatId, 'hi').options.instructions).not.toContain('Always stack PRs')
  })

  it('starts folded, and keeps the user’s fold or unfold for that chat only', async () => {
    const t = await start()
    const [a, b] = [t.space('A'), t.space('B')]
    t.writeLearned(a, '- Always stack PRs (from 1)\n')
    const folded = (await t.view(a)) as unknown as { open?: boolean; fold?: string; key?: string }
    expect(folded).toMatchObject({ open: false, fold: 'learned-fold', key: 'learned' })
    await t.panelAction(a, { name: 'learned-fold', value: { key: 'learned', open: true } })
    expect(((await t.view(a)) as unknown as { open?: boolean }).open).toBe(true)
    expect(((await t.view(b)) as unknown as { open?: boolean }).open).toBe(false)
    // Kept in Learned's saved state, so it outlasts a restart; the rules themselves are untouched.
    expect(JSON.parse(readFileSync(join(t.dir(a), LEARNED_STATE_FILE), 'utf8')).open).toBe(true)
    expect(t.lines(a).map((l) => l.text)).toEqual(['Always stack PRs'])
    await t.panelAction(a, { name: 'learned-fold', value: { key: 'learned', open: false } })
    expect(((await t.view(a)) as unknown as { open?: boolean }).open).toBe(false)
  })

  it('Show Learned open unfolds it where the chat hasn’t folded it itself', async () => {
    const t = await start()
    const [a, b] = [t.space('A'), t.space('B')]
    await t.panelAction(b, { name: 'learned-fold', value: { key: 'learned', open: false } })
    t.handle({ type: 'extension.setValue', extensionId: 'memory', key: 'learnedOpen', value: true })
    expect(((await t.view(a)) as unknown as { open?: boolean }).open).toBe(true)
    expect(((await t.view(b)) as unknown as { open?: boolean }).open).toBe(false)
  })

  it('sorts Newest first by default, and keeps the picked order for every chat', async () => {
    const t = await start()
    const [a, b] = [t.space('A'), t.space('B')]
    t.writeLearned(a, '- Use tabs (from 2)\n- Always stack PRs, one topic each, and never merge them (from 9)\n- Bun (from 5)\n')
    t.writeLearned(b, '- Zed (from 1)\n- Alpha (from 3)\n')
    type Sorted = { children: { type: string; value?: string; direction?: string; action?: string; options?: { value: string }[]; items?: { label: string }[] }[] }
    type Scroll = { children: Sorted['children'] }
    const rulesOf = (view: Sorted) => (view.children.find((c) => c.type === 'stack') as unknown as Scroll).children
    const labels = async (chatId: string) => rulesOf((await t.view(chatId)) as unknown as Sorted).find((c) => c.type === 'list')!.items!.map((i) => i.label)
    const sort = ((await t.view(a)) as unknown as Sorted).children[1]!
    expect(sort).toMatchObject({ type: 'sort', value: 'newest', direction: 'desc', action: 'learned-sort' })
    expect(sort.options!.map((o) => o.value)).toEqual(['newest', 'az', 'tokens'])
    expect(await labels(a)).toEqual(['Always stack PRs, one topic each, and never merge them', 'Bun', 'Use tabs'])
    await t.panelAction(a, { name: 'learned-sort', value: { by: 'newest', direction: 'asc' } })
    expect(await labels(a)).toEqual(['Use tabs', 'Bun', 'Always stack PRs, one topic each, and never merge them'])
    await t.panelAction(a, { name: 'learned-sort', value: { by: 'tokens', direction: 'desc' } })
    expect(await labels(a)).toEqual(['Always stack PRs, one topic each, and never merge them', 'Use tabs', 'Bun'])
    await t.panelAction(a, { name: 'learned-sort', value: { by: 'az', direction: 'asc' } })
    expect(await labels(a)).toEqual(['Always stack PRs, one topic each, and never merge them', 'Bun', 'Use tabs'])
    // One choice for every chat; an unknown order is ignored.
    expect(await labels(b)).toEqual(['Alpha', 'Zed'])
    await t.panelAction(b, { name: 'learned-sort', value: { by: 'size', direction: 'asc' } })
    expect(await labels(b)).toEqual(['Alpha', 'Zed'])
    // A picked rule's Forget, Edit and Move to About you still open right under it, in the sorted list.
    await t.panelAction(a, { name: 'learned-pick', value: 2 })
    const picked = rulesOf((await t.view(a)) as unknown as Sorted)
    expect(picked.map((c) => c.type)).toEqual(['list', 'row', 'list'])
    expect(picked[0]!.items!.map((i) => i.label)).toEqual(['Always stack PRs, one topic each, and never merge them', 'Bun'])
    expect(picked[2]!.items!.map((i) => i.label)).toEqual(['Use tabs'])
  })

  it('calls the token sort Longest while Show token counts is off, and keeps it picked across the flip', async () => {
    const t = await start()
    const chatId = t.space()
    t.writeLearned(chatId, '- Use tabs (from 2)\n- Always stack PRs, one topic each (from 9)\n- Bun (from 5)\n')
    type Option = { value: string; label: string; asc?: string; desc?: string }
    type Sorted = { children: { type: string; value?: string; direction?: string; options?: Option[] }[] }
    const sort = async () => ((await t.view(chatId)) as unknown as Sorted).children.find((c) => c.type === 'sort')!
    const tokenOption = async () => (await sort()).options!.find((o) => o.value === 'tokens')!
    // Off (the default): it sorts by length, so it says so.
    expect(await tokenOption()).toMatchObject({ label: 'Longest', asc: 'Shortest first', desc: 'Longest first' })
    expect((await sort()).options!.map((o) => o.label)).toEqual(['Newest', 'A–Z', 'Longest'])
    await t.panelAction(chatId, { name: 'learned-sort', value: { by: 'tokens', direction: 'desc' } })
    expect(await sort()).toMatchObject({ value: 'tokens', direction: 'desc' })
    // On: the same choice stays picked, under its token name.
    t.handle({ type: 'tokens.show', shown: true })
    expect(await tokenOption()).toMatchObject({ label: 'Most tokens', asc: 'Fewest tokens first', desc: 'Most tokens first' })
    expect(await sort()).toMatchObject({ value: 'tokens', direction: 'desc' })
    // And back off again.
    t.handle({ type: 'tokens.show', shown: false })
    expect((await tokenOption()).label).toBe('Longest')
    expect(await sort()).toMatchObject({ value: 'tokens', direction: 'desc' })
  })

  it('opens a picked Learned item’s Forget, Edit and Move to About you right under it', async () => {
    const t = await start()
    const chatId = t.space()
    t.writeLearned(chatId, '- Use tabs (from 1)\n- Always stack PRs (from 2)\n')
    await t.panelAction(chatId, { name: 'learned-pick', value: 1 })
    const view = await t.view(chatId)
    expect(view.children.map((c) => c.type)).toEqual(['text', 'sort', 'stack'])
    // The controls sit inside the scrolling list, right under the picked rule, so they scroll along with it.
    const picked = view.children[2] as unknown as typeof view
    expect(picked.children.map((c) => c.type)).toEqual(['list', 'row', 'list'])
    expect(picked.children[0]!.items!.map((i) => i.label)).toEqual(['Always stack PRs'])
    // Its message opens from here, by its number.
    expect(picked.children[1]!.children!.map((c) => c.label)).toEqual(['Forget', 'Edit', 'Move to About you', '#2'])
    expect(picked.children[2]!.items!.map((i) => i.label)).toEqual(['Use tabs'])
  })

  it('Forget in the Memory tab removes a Learned item', async () => {
    const t = await start()
    const chatId = t.space()
    t.writeLearned(chatId, '- Always stack PRs (from 1)\n- Use tabs (from 2)\n')
    await t.panelAction(chatId, { name: 'learned-pick', value: 1 })
    await t.panelAction(chatId, { name: 'learned-delete' })
    expect(t.lines(chatId).map((l) => l.text)).toEqual(['Always stack PRs'])
  })

  it('Memory has no Context section and no message actions: marking a message is Bookmarks’', async () => {
    const t = await start()
    expect((t.memory.panels ?? []).filter((p) => (p.placement as string) === 'context')).toEqual([])
    expect(t.memory.messageActions ?? []).toEqual([])
    expect((t.memory.tools ?? []).map((tool) => tool.name)).toEqual(['learn', 'forget_learned', 'zoom', 'date'])
    const chatId = t.space()
    t.writeLearned(chatId, '- Always stack PRs (from 1)\n')
    type Node = { type: string; text?: string; title?: string; label?: string; children?: Node[] }
    const tab = (await t.drawn(chatId, 'memory')) as unknown as Node
    // Two groups, each its heading (over its line) then its rows.
    const groups = tab.children!.filter((c) => c.type === 'stack')
    expect(groups.map((g) => g.children![0]!.children![0]!.text)).toEqual(['In every message', 'In the full history'])
    const every = groups[0]!.children!.slice(1)
    expect(every.map((c) => c.title ?? c.label)).toContain('Learned')
    expect(every.map((c) => c.title ?? c.label)).not.toContain('Pinned')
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
    expect(t.send(chatId, 'next').options.instructions).toContain('Note to Learned with learn on your own')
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
