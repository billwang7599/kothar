// Learned: rules the model keeps for itself. Fixtures and a scripted summary model only; no real model is called.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { until as waitUntil } from '@kothar/core/test-wait'
import { startCore } from '@kothar/core/main'
import type { Adapter, CompleteOptions, CoreMessage, EngineEvent, SessionOptions } from '@kothar/core/shared'
import { sandboxingMachine } from '@kothar/core/test-machine'
import { createMemoryExtension } from './index.ts'
import { LEARNED_ABOUT } from './learned-panel.ts'
import { cleanTopic, dedupe, findLine, LEARNED_FILE, LEARNED_SOFT_CHARS, LEARNED_STATE_FILE, matchTopic, normalized, parseLines, saidIn } from './learned.ts'
import { migrateLearned, migrateSpaceInstructions, SPACE_INSTRUCTIONS_KEPT } from './learned-migrate.ts'
import {
  extractInstructions,
  MERGE_GLOBAL_INSTRUCTIONS,
  MERGE_INSTRUCTIONS,
  SORT_INSTRUCTIONS,
  TIDY_INSTRUCTIONS,
  LEARN_DESCRIPTION,
  LEARNED_RULE,
  LEARN_INSTRUCTIONS,
} from './learned-prompts.ts'
import { TIDY_BACKUP_FILE, TIDY_FILE } from './learned-tidy.ts'

const SUMMARY_MODEL = 'claude-haiku-5-5'
const SECRET = 'sk-SECRET-123456'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const until = (check: () => boolean, timeoutMs = 5000) => waitUntil(check, { timeoutMs })

// What the scripted model gets for Learned: the extractor's prompt (<messages>) or the fold's (<list>).
type Script = (request: CompleteOptions) => string | Promise<string>

// notice: Notice rules' switch, off for a new install; these tests turn it on unless they say otherwise.
async function start(options: { learn?: Script; settings?: object; garage?: string; notice?: boolean } = {}) {
  const garage = options.garage ?? realpathSync(mkdtempSync(join(tmpdir(), 'kothar-pinned-')))
  if (!options.garage) cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  if (options.settings) writeFileSync(join(garage, 'settings.json'), JSON.stringify({ extensions: { memory: options.settings } }))
  const memory = createMemoryExtension({ debounceMs: 0, learnedDebounceMs: 0, learnedRetryBaseMs: 5, learnedMergeDebounceMs: 0 })
  const sessions: { options: SessionOptions; prompt?: string; end(reply?: string): void }[] = []
  const learnCalls: CompleteOptions[] = []
  const mergeCalls: CompleteOptions[] = []
  const held: Adapter = {
    id: 'held',
    kotharMcp: true,
    detect: async () => ({ installed: true, signedIn: true, models: ['large', SUMMARY_MODEL] }),
    async complete(_machine, request) {
      if (request.prompt.includes('<messages>') || request.prompt.includes('<list>') || request.prompt.includes('<new>')) {
        // The merge check's calls are kept apart, so tests of the background pass count only its own.
        ;(request.prompt.includes('<new>') ? mergeCalls : learnCalls).push(request)
        if (options.learn) return options.learn(request)
        // The merge check, unscripted: no repeats, under the topic it was given (or General).
        if (request.prompt.includes('<new>')) return JSON.stringify({ topic: request.prompt.match(/<suggested topic>(.*?)<\/suggested topic>/)?.[1] ?? 'General', same: [] })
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
  const lines = (chatId: string) => parseLines(existsSync(join(dir(chatId), LEARNED_FILE)) ? readFileSync(join(dir(chatId), LEARNED_FILE), 'utf8') : '')
  const writeLearned = (chatId: string, text: string) => writeFileSync(join(dir(chatId), LEARNED_FILE), text)
  // Learned's actions, from the Memory tab.
  // The core draws a panel again once an action in it is done, and when it's asked for.
  const drawCount = (chatId: string, panel: string) =>
    messages.filter((m) => m.type === 'extension.panel' && m.chatId === chatId && m.panel === panel).length
  const panelAction = async (chatId: string, action: { name: string; value?: unknown }) => {
    const before = drawCount(chatId, 'memory')
    handle({ type: 'extension.panel.action', chatId, extension: 'memory', panel: 'memory', action } as never)
    await until(() => drawCount(chatId, 'memory') > before)
  }
  type Section = { type: string; title?: string; badges?: { text: string; hint?: string }[]; children: { type: string; text?: string; items?: { key?: string; label: string; detail?: string; hint?: string; action?: { name: string }; button?: { label: string } }[]; children?: { type: string; label?: string; text?: string; hint?: string }[] }[] }
  const drawn = async (chatId: string, panel: string) => {
    const before = drawCount(chatId, panel)
    handle({ type: 'extension.panel.get', chatId, extension: 'memory', panel } as never)
    await until(() => drawCount(chatId, panel) > before)
    const shown = [...messages].reverse().find((m) => m.type === 'extension.panel' && m.chatId === chatId && m.panel === panel)
    return (shown as { view?: Section }).view!
  }
  // Every section of a drawn view, in order, however deep its stacks go.
  const sections = (view: Section): Section[] =>
    view.type === 'section' ? [view] : (view.children ?? []).flatMap((child) => sections(child as unknown as Section))
  // The Learned section as the Memory tab draws it.
  const view = async (chatId: string) => sections(await drawn(chatId, 'memory')).find((s) => s.title === 'Learned')!
  return { ...kothar, garage, memory, sessions, learnCalls, mergeCalls, messages, handle, send, tool, space, dir, lines, writeLearned, panelAction, drawn, view }
}

// The extractor's reply: the current lines kept as they are, plus these, minus these numbers.
const reply = (request: CompleteOptions, add: { text: string; from: number[] }[] = [], removed: number[] = []) => {
  const current = request.prompt.match(/<current>\n([\s\S]*?)\n<\/current>/)![1]!
  const kept = [...current.matchAll(/^(\d+)\. (?:\[[^\]]*\] )?(.*?)(?: \(from ([\d, ]+)\))?$/gm)].map(([, , text, from]) => ({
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

  it('says the line back with one full stop, never two', async () => {
    const t = await start()
    const chatId = t.space()
    const token = t.send(chatId, 'rules').options.kotharMcp!.token
    expect((await t.tool(token, 'learn', { text: 'Always lint' })).text).toBe('Learned: Always lint. Learned has 1.')
    expect((await t.tool(token, 'learn', { text: 'Always run the tests first.' })).text).toBe('Learned: Always run the tests first. Learned has 2.')
    expect((await t.tool(token, 'learn', { text: 'Never force-push!' })).text).toBe('Learned: Never force-push! Learned has 3.')
    expect((await t.tool(token, 'learn', { text: 'Ask before merging?' })).text).toBe('Learned: Ask before merging? Learned has 4.')
    expect((await t.tool(token, 'learn', { text: 'Keep replies short…' })).text).toBe('Learned: Keep replies short… Learned has 5.')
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

describe('telling two rules apart', () => {
  it.each([
    ['总是先运行测试', '永远不要合并请求'],
    ['Всегда используй TypeScript', 'Комментарии пиши в TypeScript'],
    ['اكتب بالعربية', 'اكتب بالإنجليزية'],
    // The same letters, told apart by a vowel sign.
    ['कि', 'की'],
    ['Write it in C++', 'Write it in C#'],
    ['Write it in C++', 'Write it in C'],
    ['🚀', '🐢'],
  ])('%s isn’t %s', (one, other) => {
    expect(normalized(one)).not.toBe(normalized(other))
    expect(dedupe([one, other].map((text) => ({ text, from: [] })))).toHaveLength(2)
    expect(findLine([one, other].map((text) => ({ text, from: [] })), other)).toBe(1)
  })

  // Lists and forgotten rules saved before: what counted as the same rule still does.
  it.each([
    ['Always run `npm test`, first!', 'always run NPM test first'],
    ['Don’t merge PRs', "don't merge PRs."],
    ['Node 20+ only', 'node 20 only'],
    ['See issue #12 (a + b)', 'see issue 12: a b'],
    ['Ctrl+K opens search', 'Ctrl + K opens search'],
    ['snake_case', 'snake case'],
    ['✅️ Lint', 'Lint'],
    ['1️⃣ Test', '1 Test'],
    // The same letter typed as one character or as two.
    ['Caf\u00e9', 'cafe\u0301'],
    ['用中文回答。', '用中文回答'],
  ])('%s is %s', (one, other) => {
    expect(normalized(one)).toBe(normalized(other))
  })

  it('topics too, and what the user’s own instructions say', () => {
    const lines = [{ text: 'x', from: [], topic: '设计' }]
    expect(matchTopic(lines, cleanTopic('测试'))).toBe('测试')
    expect(matchTopic(lines, cleanTopic('设计：'))).toBe('设计')
    expect(cleanTopic('общее')).toBe('общее')
    expect(saidIn('Отвечай по-русски. Не сливай ветки.', 'не сливай ветки')).toBe(true)
    expect(saidIn('Отвечай по-русски.', 'не сливай ветки')).toBe(false)
  })

  it('names no line with only a list mark or a source', () => {
    expect(findLine([{ text: 'Use tabs', from: [3] }], '(from 3)')).toBe(-1)
  })

  it('the agent learns two rules in Chinese, and a forgotten one bars no other', async () => {
    const t = await start({ notice: false })
    const chatId = t.space()
    writeFileSync(join(t.dir(chatId), LEARNED_STATE_FILE), JSON.stringify({ dismissed: ['总是先运行测试'] }))
    const { token } = t.send(chatId, 'x').options.kotharMcp!
    expect((await t.tool(token, 'learn', { text: '总是先运行测试' })).text).toContain('forgot this')
    await t.tool(token, 'learn', { text: '用中文回答' })
    await t.tool(token, 'learn', { text: '永远不要合并请求' })
    expect(t.lines(chatId).map((l) => l.text)).toEqual(['用中文回答', '永远不要合并请求'])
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
    await t.handle({ type: 'extension.noteView.action', chatId, extension: 'memory', noteView: 'remembered', key, action: { name, value } } as never)
  }
  const logOf = (t: Awaited<ReturnType<typeof start>>, chatId: string) =>
    readFileSync(join(t.dir(chatId), 'log.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { type: string; text?: string; extension?: string; view?: { id: string; key: string }; items?: ChangeRow[] })
  type ChangeRow = { kind: string; label: string; count?: number; extension?: string; view?: { id: string; key: string } }
  // The turn's rules on its changes line: Memory's one row, drawn by its saved view.
  const rulesOf = (t: Awaited<ReturnType<typeof start>>, chatId: string) =>
    logOf(t, chatId).flatMap((e) => (e.type === 'turn.changes' ? (e.items ?? []).filter((i) => i.kind === 'rule') : []))

  it('lists every save of the turn in one row of the changes line after the reply, and Undo takes each back', async () => {
    const t = await start({ notice: false })
    const chatId = t.space()
    t.writeLearned(chatId, '- Never merge PRs (from 0)\n- Use tabs (from 0)\n')
    const s = t.send(chatId, 'Always lint. You may merge #621. Tabs no longer matter.')
    const token = s.options.kotharMcp!.token
    await t.tool(token, 'learn', { text: 'Always lint' })
    await t.tool(token, 'learn', { text: 'PR #621 may be merged', replaces: 'Never merge PRs' })
    await t.tool(token, 'forget_learned', { line: 'Use tabs' })
    s.end('Noted.')
    await until(() => rulesOf(t, chatId).length > 0)

    const log = logOf(t, chatId)
    // No card of its own any more: the rules are on the turn's changes line, after the reply.
    expect(log.some((e) => e.type === 'extension.note')).toBe(false)
    const lines = log.filter((e) => e.type === 'turn.changes')
    expect(lines).toHaveLength(1)
    expect(log.indexOf(lines[0]!)).toBeGreaterThan(log.findIndex((e) => e.type === 'text.completed'))
    const rules = rulesOf(t, chatId)
    expect(rules).toHaveLength(1)
    const row = rules[0]!
    expect(row).toMatchObject({ kind: 'rule', extension: 'memory', count: 3, view: { id: 'remembered' } })
    expect(row.label).toBe('Remembered: Always lint · Updated memory: PR #621 may be merged · Forgot: Use tabs')
    const key = row.view!.key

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
    await until(() => rulesOf(t, chatId).length > 0)
    const row = rulesOf(t, chatId)[0]!
    // One save: the row stands for one rule.
    expect(row.count).toBeUndefined()
    const key = row.view!.key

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

  it('adds no rule to a turn that saved nothing', async () => {
    const t = await start({ notice: false })
    const chatId = t.space()
    t.send(chatId, 'hello').end('hi')
    await until(() => logOf(t, chatId).some((e) => e.type === 'turn.completed'))
    // real-time: absence check: no note after a turn that learned nothing
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(logOf(t, chatId).some((e) => e.type === 'extension.note' || e.type === 'turn.changes')).toBe(false)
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
    expect(off.options.instructions).not.toContain('Call learn on your own')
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
    expect(LEARNED_RULE).toContain(TEST)
    expect(LEARNED_RULE).toContain('Never merge PRs')
    expect(LEARNED_RULE).toContain('The project is a TypeScript desktop app')
    expect(LEARNED_RULE).toMatch(/not "Started a Spotify\sFamily plan/)
    for (const word of ['events', 'purchases', 'plans', 'dates', 'one-time personal details', 'status', 'secrets']) {
      expect(LEARNED_RULE).toContain(word)
    }
    expect(extractInstructions()).toContain(LEARNED_RULE)
    expect(LEARN_INSTRUCTIONS).toContain(LEARNED_RULE)
    expect(LEARN_DESCRIPTION).toContain("doesn't know it would get something wrong")
    expect(`${extractInstructions()}\n${LEARN_INSTRUCTIONS}\n${LEARN_DESCRIPTION}`).not.toMatch(/lasting facts? about the user/)
  })

  it('stays compact, since the rule goes into every session', () => {
    expect(LEARN_INSTRUCTIONS.length).toBeLessThan(1200)
    expect(LEARN_DESCRIPTION.length).toBeLessThan(450)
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

  it('keeps every rule a chat has in other scripts', async () => {
    const t = await start({ learn: (r) => (r.prompt.includes('<messages>') ? reply(r, [{ text: 'Always lint', from: [0] }]) : JSON.stringify({ topic: 'General', same: [] })) })
    const chatId = t.space()
    t.writeLearned(chatId, '- 总是先运行测试 (from 0)\n- Никогда не сливай ветки (from 0)\n')
    t.send(chatId, 'always lint').end('ok')
    await until(() => t.learnCalls.length > 0)
    await t.memory.whenLearned()
    expect(t.lines(chatId).map((l) => l.text)).toEqual(['总是先运行测试', 'Никогда не сливай ветки', 'Always lint'])
  })

  it('removes the rule it was shown, whatever happened to the list while it read', async () => {
    const gate = Promise.withResolvers<void>()
    const t = await start({
      learn: async (r) => {
        if (!r.prompt.includes('<messages>')) return JSON.stringify({ topic: 'General', same: [] })
        await gate.promise
        // The user revoked rule 2, "Use tabs"; the other three are kept, by the words it was shown.
        const { lines, removed } = JSON.parse(reply(r, [], [2])) as { lines: { text: string }[]; removed: number[] }
        return JSON.stringify({ lines: lines.filter((line) => line.text !== 'Use tabs'), removed })
      },
    })
    const chatId = t.space()
    t.writeLearned(chatId, '- Reply in English (from 0)\n- Use tabs (from 0)\n- Never delete the backups (from 0)\n- Ship on Fridays (from 0)\n')
    t.send(chatId, 'stop using tabs').end('ok')
    await until(() => t.learnCalls.length > 0)
    // Meanwhile the first rule is forgotten and the last one edited.
    t.writeLearned(chatId, '- Use tabs (from 0)\n- Never delete the backups (from 0)\n- Ship on Mondays (from 0)\n')
    gate.resolve()
    await t.memory.whenLearned()
    expect(t.lines(chatId).map((l) => l.text)).toEqual(['Ship on Mondays', 'Never delete the backups'])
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

  it('saves no rule from a message deleted while it reads it, and reads what is left', async () => {
    const gate = Promise.withResolvers<void>()
    const t = await start({
      learn: async (r) => {
        if (!r.prompt.includes('<messages>')) return JSON.stringify({ topic: 'General', same: [] })
        const secret = r.prompt.includes('Zanzibar')
        if (secret) await gate.promise
        return reply(r, [...(secret ? [{ text: 'The client is Zanzibar Bank', from: [0] }] : []), ...(r.prompt.includes('always lint') ? [{ text: 'Always lint', from: [0] }] : [])])
      },
    })
    const chatId = t.space()
    t.send(chatId, 'our client is Zanzibar Bank').end('ok')
    await until(() => t.learnCalls.length > 0)
    t.send(chatId, 'always lint').end('ok')
    t.handle({ type: 'chat.deleteMessage', chatId, entry: 0 })
    await until(() => t.messages.some((m) => m.type === 'chat.log'))
    gate.resolve()
    await t.memory.whenLearned()
    expect(t.lines(chatId).map((l) => l.text)).toEqual(['Always lint'])
    expect(t.learnCalls.at(-1)!.prompt).not.toContain('Zanzibar')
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

  it('never shortens a long list on its own, and shows no popup', async () => {
    const rules = Array.from({ length: 40 }, (_, i) => `- Rule number ${i} says to do thing ${i} the careful way, every single time, and check it twice (from 0)`).join('\n') + '\n'
    const t = await start({ learn: (r) => (r.prompt.includes('<messages>') ? reply(r) : JSON.stringify({ topic: 'General', same: [] })) })
    const chatId = t.space()
    mkdirSync(t.dir(chatId), { recursive: true })
    t.writeLearned(chatId, rules)
    expect(rules.length).toBeGreaterThan(LEARNED_SOFT_CHARS)
    const s = t.send(chatId, 'Also, always lint')
    await t.tool(s.options.kotharMcp!.token, 'learn', { text: 'Always lint' })
    s.end('ok')
    await until(() => t.learnCalls.some((c) => c.prompt.includes('<messages>')))
    await t.memory.whenLearned()
    // Only the background pass and the new rule's check: no call to shorten, and every rule is still there.
    expect(t.learnCalls.every((c) => c.prompt.includes('<messages>'))).toBe(true)
    expect(t.mergeCalls.map((c) => c.system)).toEqual([MERGE_INSTRUCTIONS])
    expect(t.lines(chatId)).toHaveLength(41)
    expect(t.messages.filter((m) => m.type === 'error')).toEqual([])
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
    // Its ≈tokens under it; the message it came from in its tooltip, never as a bare "#2".
    expect(list.children[0]!.items!.map((i) => i.detail)).toEqual(['≈5', '≈7'])
    expect(list.children[0]!.items!.map((i) => i.hint)).toEqual(['From message 2. Edit, forget, or move it', 'From message 1. Edit, forget, or move it'])
    expect(list.children[0]!.items!.every((i) => !i.button)).toBe(true)
    expect(badges!.map((b) => b.text)).toEqual(['2', expect.stringMatching(/^≈\d+$/)])
  })

  it('shows no ≈tokens while Show token counts is off (the default)', async () => {
    const t = await start()
    const chatId = t.space()
    t.writeLearned(chatId, '- Always stack PRs (from 1)\n- Use tabs (from 2)\n')
    const { children, badges } = await t.view(chatId)
    const list = children[2] as unknown as { children: typeof children }
    expect(list.children[0]!.items!.map((i) => i.detail)).toEqual([undefined, undefined])
    expect(JSON.stringify(children)).not.toMatch(/#\d/)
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
    // Its message opens from here; its number is in the tooltip, not the label.
    expect(picked.children[1]!.children!.map((c) => c.label)).toEqual(['Forget', 'Edit', 'Move to About you', 'Go to message'])
    expect(picked.children[1]!.children![3]).toMatchObject({ action: { name: 'learned-go', value: 2 }, hint: 'Message 2, where it came from' })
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

  it('Forget shows "Forgot: … · Undo"; Undo puts the rule back in its place, topic and sources, and off the dismissed list', async () => {
    const t = await start()
    const chatId = t.space()
    t.writeLearned(chatId, '## Git\n- Always stack PRs (from 1)\n- Never force-push (from 3, 4)\n- Use tabs (from 2)\n')
    await t.panelAction(chatId, { name: 'learned-pick', value: 1 })
    await t.panelAction(chatId, { name: 'learned-delete' })
    const state = () => JSON.parse(readFileSync(join(t.dir(chatId), LEARNED_STATE_FILE), 'utf8'))
    expect(state().dismissed).toEqual(['Never force-push'])
    const drawn = JSON.stringify(await t.drawn(chatId, 'memory'))
    expect(drawn).toContain('Forgot: Never force-push')
    expect(drawn).toContain('learned-undo-forget')
    await t.panelAction(chatId, { name: 'learned-undo-forget' })
    expect(t.lines(chatId)).toEqual([
      { text: 'Always stack PRs', from: [1], topic: 'Git' },
      { text: 'Never force-push', from: [3, 4], topic: 'Git' },
      { text: 'Use tabs', from: [2], topic: 'Git' },
    ])
    expect(state().dismissed ?? []).toEqual([])
    expect(JSON.stringify(await t.drawn(chatId, 'memory'))).not.toContain('Forgot:')
  })

  it('Undo keeps what changed since (a new rule, a reorder) and leaves a dismissal this Forget didn’t make', async () => {
    const t = await start()
    const chatId = t.space()
    t.writeLearned(chatId, '- Always stack PRs (from 1)\n- Use tabs (from 2)\n')
    // Dismissed before, by an earlier Forget of the same words.
    writeFileSync(join(t.dir(chatId), LEARNED_STATE_FILE), JSON.stringify({ dismissed: ['Use tabs'] }))
    await t.panelAction(chatId, { name: 'learned-pick', value: 1 })
    await t.panelAction(chatId, { name: 'learned-delete' })
    // The agent learned something meanwhile, ahead of the rest.
    t.writeLearned(chatId, '- Run the tests first (from 5)\n- Always stack PRs (from 1)\n')
    await t.panelAction(chatId, { name: 'learned-undo-forget' })
    expect(t.lines(chatId).map((l) => l.text)).toEqual(['Run the tests first', 'Always stack PRs', 'Use tabs'])
    expect(JSON.parse(readFileSync(join(t.dir(chatId), LEARNED_STATE_FILE), 'utf8')).dismissed).toEqual(['Use tabs'])
  })

  it('the Forgot line goes at the next thing done in Learned, and Undo then does nothing', async () => {
    const t = await start()
    const chatId = t.space()
    t.writeLearned(chatId, '- Always stack PRs (from 1)\n- Use tabs (from 2)\n')
    await t.panelAction(chatId, { name: 'learned-pick', value: 1 })
    await t.panelAction(chatId, { name: 'learned-delete' })
    await t.panelAction(chatId, { name: 'learned-pick', value: 0 })
    expect(JSON.stringify(await t.drawn(chatId, 'memory'))).not.toContain('Forgot:')
    await t.panelAction(chatId, { name: 'learned-undo-forget' })
    expect(t.lines(chatId).map((l) => l.text)).toEqual(['Always stack PRs'])
  })

  it('Memory has no Context section and no message actions: marking a message is Bookmarks’', async () => {
    const t = await start()
    expect((t.memory.panels ?? []).filter((p) => (p.placement as string) === 'context')).toEqual([])
    expect(t.memory.messageActions ?? []).toEqual([])
    expect((t.memory.tools ?? []).map((tool) => tool.name)).toEqual(['learn', 'forget_learned', 'zoom', 'date', 'search'])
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

describe('Notice rules (Settings → Memory)', () => {
  const saved = (garage: string) => JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8')) as {
    extensions?: { memory?: Record<string, unknown> }
    extensionVersions?: Record<string, number>
  }
  // A turn, then long enough for the pass to have run if it was going to.
  const turn = async (t: Awaited<ReturnType<typeof start>>, chatId: string, text: string) => {
    t.send(chatId, text).end('ok')
    // real-time: absence check: a pass that is off makes no call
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
    expect(t.send(chatId, 'next').options.instructions).toContain('Call learn on your own')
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
    expect(system).not.toContain(LEARNED_RULE)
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
    expect(extractInstructions()).not.toContain('Add only these kinds')
    expect(extractInstructions('  ')).toContain(LEARNED_RULE)
    expect(extractInstructions('Mine', ['noticeCorrections'])).toMatch(/^[\s\S]*Mine\n\nAdd only these kinds of line: corrections[\s\S]*Reply with JSON only/)
  })
})

describe('topics', () => {
  type Node = { type: string; text?: string; label?: string; group?: string; title?: string; items?: { label: string; detail?: string }[]; children?: Node[]; action?: { name: string } }
  const all = (node: Node): Node[] => [node, ...(node.children ?? []).flatMap(all)]

  it('a file from before topics reads as General, unchanged, with no model call and no headings', async () => {
    const t = await start({ notice: false })
    const chatId = t.space()
    const before = '- Never merge PRs (from 0)\n- Use tabs (from 1)\n'
    t.writeLearned(chatId, before)
    const view = (await t.view(chatId)) as unknown as Node
    expect(all(view).filter((n) => n.group)).toEqual([])
    expect(t.send(chatId, 'hi').options.instructions).toContain('- Never merge PRs (from 0)\n- Use tabs (from 1)')
    expect(readFileSync(join(t.dir(chatId), LEARNED_FILE), 'utf8')).toBe(before)
    expect([...t.learnCalls, ...t.mergeCalls]).toEqual([])
    expect(parseLines(before).every((l) => l.topic === undefined)).toBe(true)
  })

  it('learn files a rule under the topic it names, as the list spells it, and sessions get the list by topic', async () => {
    const t = await start({ notice: false })
    const chatId = t.space()
    t.writeLearned(chatId, '## Design\n- Calm UI (from 0)\n\n## General\n- Use tabs (from 0)\n')
    const s = t.send(chatId, 'Keep motion smooth')
    await t.tool(s.options.kotharMcp!.token, 'learn', { text: 'Motion is always smooth', topic: 'design' })
    await t.memory.whenLearned()
    expect(t.lines(chatId)).toEqual([
      { text: 'Calm UI', from: [0], topic: 'Design' },
      { text: 'Motion is always smooth', from: [0], topic: 'Design' },
      { text: 'Use tabs', from: [0] },
    ])
    expect(readFileSync(join(t.dir(chatId), LEARNED_FILE), 'utf8')).toBe('## Design\n- Calm UI (from 0)\n- Motion is always smooth (from 0)\n\n## General\n- Use tabs (from 0)\n')
    s.end('ok')
    expect(t.send(chatId, 'next').options.instructions).toContain('## Design\n- Calm UI (from 0)\n- Motion is always smooth (from 0)\n\n## General\n- Use tabs (from 0)')
    // The Memory tab groups them the same way.
    const groups = all((await t.view(chatId)) as unknown as Node).filter((n) => n.group)
    expect(groups.map((g) => g.group)).toEqual(['Design', 'General'])
    expect(all(groups[0]!).flatMap((n) => n.items ?? []).map((i) => i.label)).toEqual(['Motion is always smooth', 'Calm UI'])
  })

  it('a rule learned with no topic gets the one its check picks', async () => {
    const t = await start({ notice: false, learn: () => JSON.stringify({ topic: 'PRs & git', same: [] }) })
    const chatId = t.space()
    const s = t.send(chatId, 'Never merge')
    await t.tool(s.options.kotharMcp!.token, 'learn', { text: 'Never merge PRs' })
    await until(() => t.lines(chatId)[0]?.topic === 'PRs & git')
    expect(t.mergeCalls[0]!.prompt).toContain('<new>Never merge PRs</new>')
  })
})

describe('merging when learning', () => {
  const LIST = '## PRs & git\n- Stack PRs on the open stack (from 0)\n- Never merge PRs (from 0)\n\n## Design\n- Stack cards vertically (from 0)\n'

  it('a rule that repeats or changes one in its topic takes its place, and the card under the reply says so', async () => {
    const t = await start({ notice: false, learn: () => JSON.stringify({ topic: 'PRs & git', same: [1] }) })
    const chatId = t.space()
    t.writeLearned(chatId, LIST)
    const s = t.send(chatId, 'Stack every PR on top of the open stack')
    await t.tool(s.options.kotharMcp!.token, 'learn', { text: 'Every new PR goes on top of the open stack', topic: 'PRs & git' })
    await t.memory.whenLearned()
    // Compared only with its own topic: Design's rule isn't sent.
    expect(t.mergeCalls).toHaveLength(1)
    expect(t.mergeCalls[0]!.prompt).toContain('1. [PRs & git] Stack PRs on the open stack')
    expect(t.mergeCalls[0]!.prompt).not.toContain('Stack cards vertically')
    expect(t.lines(chatId)).toEqual([
      { text: 'Never merge PRs', from: [0], topic: 'PRs & git' },
      { text: 'Every new PR goes on top of the open stack', from: [0], topic: 'PRs & git' },
      { text: 'Stack cards vertically', from: [0], topic: 'Design' },
    ])
    expect(JSON.parse(readFileSync(join(t.dir(chatId), LEARNED_STATE_FILE), 'utf8')).merging).toBeUndefined()
    s.end('ok')
    await until(() => existsSync(join(t.dir(chatId), 'saved-cards.jsonl')))
    const card = JSON.parse(readFileSync(join(t.dir(chatId), 'saved-cards.jsonl'), 'utf8').trim())
    expect(card.saves).toEqual([expect.objectContaining({ kind: 'replace', old: expect.objectContaining({ text: 'Stack PRs on the open stack' }) })])
  })

  it('a rule that says something new is just added', async () => {
    const t = await start({ notice: false, learn: () => JSON.stringify({ topic: 'PRs & git', same: [] }) })
    const chatId = t.space()
    t.writeLearned(chatId, LIST)
    const s = t.send(chatId, 'Squash on merge')
    await t.tool(s.options.kotharMcp!.token, 'learn', { text: 'Squash commits on merge', topic: 'PRs & git' })
    await t.memory.whenLearned()
    expect(t.lines(chatId).map((l) => l.text)).toEqual(['Stack PRs on the open stack', 'Never merge PRs', 'Squash commits on merge', 'Stack cards vertically'])
  })

  it('a reply naming too many rules replaces none', async () => {
    const t = await start({ notice: false, learn: () => JSON.stringify({ topic: 'PRs & git', same: [1, 2, 3, 4] }) })
    const chatId = t.space()
    t.writeLearned(chatId, '## PRs & git\n- A (from 0)\n- B (from 0)\n- C (from 0)\n- D (from 0)\n')
    const s = t.send(chatId, 'E')
    await t.tool(s.options.kotharMcp!.token, 'learn', { text: 'E', topic: 'PRs & git' })
    await t.memory.whenLearned()
    expect(t.lines(chatId).map((l) => l.text)).toEqual(['A', 'B', 'C', 'D', 'E'])
  })

  it('when the check fails, the rule stays as added, with no popup and no retry', async () => {
    const t = await start({
      notice: false,
      learn: () => {
        throw new Error('usage limit reached')
      },
    })
    const chatId = t.space()
    t.writeLearned(chatId, LIST)
    const s = t.send(chatId, 'Never force-push')
    const result = await t.tool(s.options.kotharMcp!.token, 'learn', { text: 'Never force-push', topic: 'PRs & git' })
    expect(result.isError).toBe(false)
    await t.memory.whenLearned()
    expect(t.mergeCalls).toHaveLength(1)
    expect(t.lines(chatId).map((l) => l.text)).toContain('Never force-push')
    expect(t.lines(chatId)).toHaveLength(4)
    expect(t.messages.filter((m) => m.type === 'error')).toEqual([])
    expect(JSON.parse(readFileSync(join(t.dir(chatId), LEARNED_STATE_FILE), 'utf8')).merging).toBeUndefined()
  })

  it('a rule still waiting for its check when Kothar closed is checked after it starts again', async () => {
    const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-merge-')))
    cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
    const first = await start({ garage, notice: false })
    const chatId = first.space()
    first.writeLearned(chatId, '## PRs & git\n- Stack PRs (from 0)\n- Always stack PRs (from 0)\n')
    writeFileSync(join(first.dir(chatId), LEARNED_STATE_FILE), JSON.stringify({ merging: ['Always stack PRs'] }))
    await first.close(true)
    const t = await start({ garage, notice: false, learn: () => JSON.stringify({ topic: 'PRs & git', same: [1] }) })
    await until(() => t.lines(chatId).length === 1)
    expect(t.lines(chatId)).toEqual([{ text: 'Always stack PRs', from: [0], topic: 'PRs & git' }])
  })
})

describe('Tidy', () => {
  type Node = { type: string; text?: string; label?: string; group?: string; title?: string; items?: { label: string; detail?: string }[]; children?: Node[]; action?: { name: string } }
  const all = (node: Node): Node[] => [node, ...(node.children ?? []).flatMap(all)]
  const buttons = (node: Node) => all(node).filter((n) => n.type === 'button').map((n) => n.label)
  // Over the soft limit, with no topics yet: three repeats of one rule among many different ones.
  const LONG = [
    '- Always stack PRs (from 1)',
    '- Stack every PR on the open stack (from 2)',
    '- New PRs go on top of the stack (from 3)',
    ...Array.from({ length: 50 }, (_, i) => `- Design rule ${i}: keep every screen calm and smooth and simple, whatever happens (from ${i + 4})`),
  ].join('\n') + '\n'
  // Sorts each line into a topic by its words, then merges the PR rules into one.
  const tidyModel = (r: CompleteOptions) => {
    const lines = [...r.prompt.matchAll(/^- (.*?) \(from ([\d, ]+)\)$/gm)].map(([, text, from]) => ({ text: text!, from: from!.split(', ').map(Number) }))
    if (r.system === SORT_INSTRUCTIONS) return JSON.stringify({ lines: lines.map((l) => ({ ...l, topic: /PR/.test(l.text) ? 'PRs & git' : 'Design' })) })
    if (r.prompt.includes('<topic>PRs & git</topic>')) return JSON.stringify({ lines: [{ text: 'Every new PR goes on top of the open stack', from: lines.flatMap((l) => l.from) }] })
    return JSON.stringify({ lines })
  }

  it('is offered past the soft limit, and shows its result to keep before anything changes; Keep writes it, after a backup', async () => {
    const t = await start({ notice: false, learn: tidyModel })
    const chatId = t.space()
    t.writeLearned(chatId, LONG)
    expect(buttons((await t.view(chatId)) as unknown as Node)).toContain('Tidy')
    await t.panelAction(chatId, { name: 'learned-tidy' })
    await until(() => existsSync(join(t.dir(chatId), TIDY_FILE)))
    // One call sorts the unsorted lines, then one per topic: never the whole list at once to fit a size.
    expect(t.learnCalls.map((c) => c.system)).toEqual([SORT_INSTRUCTIONS, TIDY_INSTRUCTIONS, TIDY_INSTRUCTIONS])
    // Nothing changed yet.
    expect(readFileSync(join(t.dir(chatId), LEARNED_FILE), 'utf8')).toBe(LONG)
    const preview = (await t.view(chatId)) as unknown as Node
    expect(all(preview).some((n) => n.text?.startsWith('Tidy: 53 rules become 51 in 2 topics.'))).toBe(true)
    expect(all(preview).flatMap((n) => n.items ?? []).find((i) => i.label === 'Every new PR goes on top of the open stack')?.detail).toBe('Merged')
    expect(buttons(preview)).toEqual(expect.arrayContaining(['Keep', 'Discard']))
    expect(buttons(preview)).not.toContain('Tidy')

    await t.panelAction(chatId, { name: 'learned-tidy-keep' })
    expect(readFileSync(join(t.dir(chatId), TIDY_BACKUP_FILE), 'utf8')).toBe(LONG)
    expect(existsSync(join(t.dir(chatId), TIDY_FILE))).toBe(false)
    const after = t.lines(chatId)
    expect(after).toHaveLength(51)
    expect(after.find((l) => l.topic === 'PRs & git')).toEqual({ text: 'Every new PR goes on top of the open stack', from: [1, 2, 3], topic: 'PRs & git' })
    // Every source survives.
    for (let id = 1; id < 54; id++) expect(after.some((l) => l.from.includes(id))).toBe(true)
    // Still long, but just tidied: not offered again until it grows.
    expect(buttons((await t.view(chatId)) as unknown as Node)).not.toContain('Tidy')
  })

  it('Discard leaves the list as it was, and the preview lasts across a restart until then', async () => {
    const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-tidy-')))
    cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
    const first = await start({ garage, notice: false, learn: tidyModel })
    const chatId = first.space()
    first.writeLearned(chatId, LONG)
    await first.panelAction(chatId, { name: 'learned-tidy' })
    await until(() => existsSync(join(first.dir(chatId), TIDY_FILE)))
    await first.close(true)
    const t = await start({ garage, notice: false })
    expect(buttons((await t.view(chatId)) as unknown as Node)).toEqual(expect.arrayContaining(['Keep', 'Discard']))
    await t.panelAction(chatId, { name: 'learned-tidy-discard' })
    expect(readFileSync(join(t.dir(chatId), LEARNED_FILE), 'utf8')).toBe(LONG)
    expect(existsSync(join(t.dir(chatId), TIDY_FILE))).toBe(false)
    expect(buttons((await t.view(chatId)) as unknown as Node)).not.toContain('Keep')
    expect(buttons((await t.view(chatId)) as unknown as Node)).not.toContain('Tidy')
  })

  it('a topic whose call fails stays as it was, and the result says so', async () => {
    const t = await start({
      notice: false,
      learn: (r) => {
        if (r.prompt.includes('<topic>PRs & git</topic>')) throw new Error('usage limit reached')
        return tidyModel(r)
      },
    })
    const chatId = t.space()
    t.writeLearned(chatId, LONG)
    await t.panelAction(chatId, { name: 'learned-tidy' })
    await until(() => existsSync(join(t.dir(chatId), TIDY_FILE)))
    expect(all((await t.view(chatId)) as unknown as Node).some((n) => n.text === '1 topic couldn’t be tidied, so it stays as it is.')).toBe(true)
    await t.panelAction(chatId, { name: 'learned-tidy-keep' })
    expect(t.lines(chatId)).toHaveLength(53)
    expect(t.lines(chatId).filter((l) => l.topic === 'PRs & git').map((l) => l.text)).toEqual(['Always stack PRs', 'Stack every PR on the open stack', 'New PRs go on top of the stack'])
    expect(t.messages.filter((m) => m.type === 'error')).toEqual([])
  })

  // Sorted rules, two in each topic (a topic of one isn't sent): a model that gives them back as they are changes nothing.
  const SORTED = '## Design\n- Keep the UI calm (from 1)\n- Use soft hovers (from 3)\n\n## PRs & git\n- Always stack PRs (from 2)\n- Never force-push (from 4)\n'
  const same = (r: CompleteOptions) => JSON.stringify({ lines: [...r.prompt.matchAll(/^- (.*?) \(from ([\d, ]+)\)$/gm)].map(([, text, from]) => ({ text: text!, from: from!.split(', ').map(Number) })) })

  it('when nothing would change it says Already tidy, with one OK that closes it, and no Keep', async () => {
    const t = await start({ notice: false, learn: same })
    const chatId = t.space()
    t.writeLearned(chatId, SORTED)
    await t.panelAction(chatId, { name: 'learned-tidy' })
    await until(() => existsSync(join(t.dir(chatId), TIDY_FILE)))
    const preview = (await t.view(chatId)) as unknown as Node
    expect(all(preview).some((n) => n.text === 'Already tidy: nothing to merge or sort.')).toBe(true)
    expect(buttons(preview)).toContain('OK')
    expect(buttons(preview)).not.toContain('Keep')
    expect(buttons(preview)).not.toContain('Discard')
    await t.panelAction(chatId, { name: 'learned-tidy-discard' })
    expect(existsSync(join(t.dir(chatId), TIDY_FILE))).toBe(false)
    expect(readFileSync(join(t.dir(chatId), LEARNED_FILE), 'utf8')).toBe(SORTED)
  })

  it('when nothing changed because a topic failed, it says so rather than Already tidy', async () => {
    const t = await start({
      notice: false,
      learn: (r) => {
        if (r.prompt.includes('<topic>PRs & git</topic>')) throw new Error('usage limit reached')
        return same(r)
      },
    })
    const chatId = t.space()
    t.writeLearned(chatId, SORTED)
    await t.panelAction(chatId, { name: 'learned-tidy' })
    await until(() => existsSync(join(t.dir(chatId), TIDY_FILE)))
    const preview = (await t.view(chatId)) as unknown as Node
    expect(all(preview).some((n) => n.text === 'Nothing changed. 1 topic couldn’t be tidied, so it stays as it is.')).toBe(true)
    expect(all(preview).some((n) => n.text?.startsWith('Already tidy'))).toBe(false)
    expect(buttons(preview)).toContain('OK')
    expect(buttons(preview)).not.toContain('Keep')
  })

  it('a reworded rule with none merged reads "4 rules in 2 topics, none merged"', async () => {
    const t = await start({
      notice: false,
      learn: (r) => (r.prompt.includes('<topic>Design</topic>') ? JSON.stringify({ lines: [{ text: 'Keep the interface calm', from: [1] }, { text: 'Use soft hovers', from: [3] }] }) : same(r)),
    })
    const chatId = t.space()
    t.writeLearned(chatId, SORTED)
    await t.panelAction(chatId, { name: 'learned-tidy' })
    await until(() => existsSync(join(t.dir(chatId), TIDY_FILE)))
    const preview = (await t.view(chatId)) as unknown as Node
    expect(all(preview).some((n) => n.text === 'Tidy: 4 rules in 2 topics, none merged. Nothing changes until you keep it.')).toBe(true)
    expect(buttons(preview)).toEqual(expect.arrayContaining(['Keep', 'Discard']))
  })

  it('keeps a rule learned while its preview waited', async () => {
    const t = await start({ notice: false, learn: tidyModel })
    const chatId = t.space()
    t.writeLearned(chatId, LONG)
    await t.panelAction(chatId, { name: 'learned-tidy' })
    await until(() => existsSync(join(t.dir(chatId), TIDY_FILE)))
    const s = t.send(chatId, 'Lint first')
    await t.tool(s.options.kotharMcp!.token, 'learn', { text: 'Always lint first', topic: 'Design' })
    await t.memory.whenLearned()
    await t.panelAction(chatId, { name: 'learned-tidy-keep' })
    expect(t.lines(chatId).map((l) => l.text)).toHaveLength(52)
    expect(t.lines(chatId).some((l) => l.text === 'Always lint first')).toBe(true)
  })
})

describe('your global instructions come first', () => {
  type Node = { type: string; text?: string; label?: string; tone?: string; items?: { label: string; description?: string; badges?: { text: string }[] }[]; children?: Node[] }
  const all = (node: Node): Node[] => [node, ...(node.children ?? []).flatMap(all)]
  const buttons = (node: Node) => all(node).filter((n) => n.type === 'button').map((n) => n.label)
  const GLOBAL = 'start every message with "bill wang".\n\nWhen subagents edit the same files, make stacked PRs.\n'
  const LIST = '## PRs & git\n- Never merge PRs (from 0)\n'
  const writeGlobal = (t: Awaited<ReturnType<typeof start>>, text: string) => writeFileSync(join(t.garage, 'AGENTS.md'), text)
  const savedCards = (t: Awaited<ReturnType<typeof start>>, chatId: string) =>
    readFileSync(join(t.dir(chatId), 'saved-cards.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { saves: { kind: string; line?: { text: string } }[] })

  it('a rule your instructions already say in other words is taken out again, and the card says so', async () => {
    const t = await start({ notice: false, learn: () => JSON.stringify({ topic: 'PRs & git', same: [], covered: true }) })
    writeGlobal(t, GLOBAL)
    const chatId = t.space()
    t.writeLearned(chatId, LIST)
    const s = t.send(chatId, 'stack them')
    await t.tool(s.options.kotharMcp!.token, 'learn', { text: 'Stack PRs when subagents share files', topic: 'PRs & git' })
    await t.memory.whenLearned()
    // One call, the same check as before, with the instructions folded in.
    expect(t.mergeCalls).toHaveLength(1)
    expect(t.mergeCalls[0]!.system).toBe(MERGE_GLOBAL_INSTRUCTIONS)
    expect(t.mergeCalls[0]!.prompt).toContain('<instructions>\nstart every message with "bill wang".')
    expect(t.lines(chatId).map((l) => l.text)).toEqual(['Never merge PRs'])
    s.end('ok')
    await until(() => existsSync(join(t.dir(chatId), 'saved-cards.jsonl')))
    expect(savedCards(t, chatId)[0]!.saves).toEqual([{ kind: 'covered', line: expect.objectContaining({ text: 'Stack PRs when subagents share files' }) }])
  })

  it('a rule your instructions say word for word is never kept, with no model call', async () => {
    const t = await start({ notice: false })
    writeGlobal(t, GLOBAL)
    const chatId = t.space()
    t.writeLearned(chatId, LIST)
    const s = t.send(chatId, 'stack them')
    const result = await t.tool(s.options.kotharMcp!.token, 'learn', { text: 'When subagents edit the same files, make stacked PRs' })
    expect(result).toMatchObject({ isError: false, text: expect.stringMatching(/already say/) })
    await t.memory.whenLearned()
    expect(t.mergeCalls).toHaveLength(0)
    expect(t.lines(chatId).map((l) => l.text)).toEqual(['Never merge PRs'])
    s.end('ok')
    await until(() => existsSync(join(t.dir(chatId), 'saved-cards.jsonl')))
    expect(savedCards(t, chatId)[0]!.saves.map((save) => save.kind)).toEqual(['covered'])
  })

  it('with no global instructions (empty or missing), the check is exactly as before', async () => {
    for (const text of [undefined, '   \n']) {
      const t = await start({ notice: false, learn: () => JSON.stringify({ topic: 'PRs & git', same: [] }) })
      if (text !== undefined) writeGlobal(t, text)
      const chatId = t.space()
      t.writeLearned(chatId, LIST)
      const s = t.send(chatId, 'squash')
      await t.tool(s.options.kotharMcp!.token, 'learn', { text: 'Squash commits on merge', topic: 'PRs & git' })
      await t.memory.whenLearned()
      expect(t.mergeCalls).toHaveLength(1)
      expect(t.mergeCalls[0]!.system).toBe(MERGE_INSTRUCTIONS)
      expect(t.mergeCalls[0]!.prompt).not.toContain('<instructions>')
      expect(t.lines(chatId).map((l) => l.text)).toEqual(['Never merge PRs', 'Squash commits on merge'])
    }
  })

  it('when the check fails, the rule is kept, with no popup', async () => {
    const t = await start({
      notice: false,
      learn: () => {
        throw new Error('usage limit reached')
      },
    })
    writeGlobal(t, GLOBAL)
    const chatId = t.space()
    t.writeLearned(chatId, LIST)
    const s = t.send(chatId, 'stack them')
    await t.tool(s.options.kotharMcp!.token, 'learn', { text: 'Stack PRs when subagents share files', topic: 'PRs & git' })
    await t.memory.whenLearned()
    expect(t.mergeCalls).toHaveLength(1)
    expect(t.lines(chatId).map((l) => l.text)).toContain('Stack PRs when subagents share files')
    expect(t.messages.filter((m) => m.type === 'error')).toEqual([])
  })

  it('Undo on the card keeps the rule in Learned anyway', async () => {
    const t = await start({ notice: false })
    writeGlobal(t, GLOBAL)
    const chatId = t.space()
    const s = t.send(chatId, 'stack them')
    await t.tool(s.options.kotharMcp!.token, 'learn', { text: 'When subagents edit the same files, make stacked PRs' })
    s.end('ok')
    await until(() => existsSync(join(t.dir(chatId), 'saved-cards.jsonl')))
    const key = JSON.parse(readFileSync(join(t.dir(chatId), 'saved-cards.jsonl'), 'utf8').trim()).key as string
    t.handle({ type: 'extension.noteView.action', chatId, extension: 'memory', noteView: 'remembered', key, action: { name: 'undo', value: 0 } } as never)
    await until(() => t.lines(chatId).length === 1)
    expect(t.lines(chatId)[0]!.text).toBe('When subagents edit the same files, make stacked PRs')
  })

  // Names the PR rule as covered, the "no prefix" rule as a conflict, and keeps the rest.
  const coveringModel = (r: CompleteOptions) => {
    const lines = [...r.prompt.matchAll(/^- (.*?) \(from ([\d, ]+)\)$/gm)].map(([, text, from]) => ({ text: text!, from: from!.split(', ').map(Number) }))
    const covered = [
      ...lines.filter((l) => /stacked PRs/.test(l.text)).map((l) => ({ text: l.text, why: 'Your instructions say this', conflict: false })),
      ...lines.filter((l) => /prefix/.test(l.text)).map((l) => ({ text: l.text, why: 'They say to start with "bill wang"', conflict: true })),
    ]
    return JSON.stringify({ lines: lines.filter((l) => !covered.some((c) => c.text === l.text)), covered })
  }
  const TOPICS = '## PRs & git\n- Make stacked PRs when files overlap (from 1)\n- Never merge PRs (from 2)\n\n## Talking to you\n- Never add a prefix to replies (from 3)\n'

  it('Tidy lists rules your instructions cover, and conflicts, with a reason; nothing goes until Keep', async () => {
    const t = await start({ notice: false, learn: coveringModel })
    writeGlobal(t, GLOBAL)
    const chatId = t.space()
    t.writeLearned(chatId, TOPICS)
    await t.panelAction(chatId, { name: 'learned-tidy' })
    await until(() => existsSync(join(t.dir(chatId), TIDY_FILE)))
    // One call per topic, as before; a topic of one rule gets its call too, since it may be in your instructions.
    expect(t.learnCalls).toHaveLength(2)
    expect(t.learnCalls.every((c) => c.prompt.includes('<instructions>') && c.system !== TIDY_INSTRUCTIONS)).toBe(true)
    expect(readFileSync(join(t.dir(chatId), LEARNED_FILE), 'utf8')).toBe(TOPICS)
    const preview = (await t.view(chatId)) as unknown as Node
    const leaving = all(preview).find((n) => n.type === 'list' && n.label === 'Leaving Learned')!
    expect(leaving.items).toEqual([
      expect.objectContaining({ label: 'Make stacked PRs when files overlap', description: 'Your instructions say this' }),
      expect.objectContaining({ label: 'Never add a prefix to replies', badges: [expect.objectContaining({ text: 'Conflicts' })] }),
    ])
    expect(all(preview).find((n) => n.text?.startsWith('Going:'))).toMatchObject({
      text: 'Going: 1 rule your instructions already say, and 1 rule they disagree with (your instructions win).',
      tone: 'warning',
    })
    await t.panelAction(chatId, { name: 'learned-tidy-keep' })
    expect(readFileSync(join(t.dir(chatId), TIDY_BACKUP_FILE), 'utf8')).toBe(TOPICS)
    expect(t.lines(chatId).map((l) => l.text)).toEqual(['Never merge PRs'])
  })

  it('Discard keeps every rule, and with no instructions Tidy works as before', async () => {
    const t = await start({ notice: false, learn: coveringModel })
    writeGlobal(t, GLOBAL)
    const chatId = t.space()
    t.writeLearned(chatId, TOPICS)
    await t.panelAction(chatId, { name: 'learned-tidy' })
    await until(() => existsSync(join(t.dir(chatId), TIDY_FILE)))
    await t.panelAction(chatId, { name: 'learned-tidy-discard' })
    expect(readFileSync(join(t.dir(chatId), LEARNED_FILE), 'utf8')).toBe(TOPICS)

    const bare = await start({ notice: false, learn: coveringModel })
    const other = bare.space()
    bare.writeLearned(other, TOPICS)
    await bare.panelAction(other, { name: 'learned-tidy' })
    await until(() => existsSync(join(bare.dir(other), TIDY_FILE)))
    // Only the topic of two rules gets a call, with the instructions as before.
    expect(bare.learnCalls.map((c) => c.system)).toEqual([TIDY_INSTRUCTIONS])
    expect(bare.learnCalls[0]!.prompt).not.toContain('<instructions>')
  })

  it('a rule your instructions say word for word offers Tidy', async () => {
    const t = await start({ notice: false })
    const chatId = t.space()
    t.writeLearned(chatId, '## PRs & git\n- When subagents edit the same files, make stacked PRs (from 0)\n')
    expect(buttons((await t.view(chatId)) as unknown as Node)).not.toContain('Tidy')
    writeGlobal(t, GLOBAL)
    const view = (await t.view(chatId)) as unknown as Node
    expect(buttons(view)).toContain('Tidy')
    expect(all(view).some((n) => n.text?.startsWith('Some rules are already in your instructions.'))).toBe(true)
  })

  it('the background pass never adds a line your instructions say', async () => {
    const t = await start({ learn: (r) => reply(r, [{ text: 'When subagents edit the same files, make stacked PRs', from: [0] }, { text: 'Use tabs', from: [0] }]) })
    writeGlobal(t, GLOBAL)
    const chatId = t.space()
    t.send(chatId, 'stack PRs, and use tabs').end('ok')
    await until(() => t.lines(chatId).length > 0)
    await t.memory.whenLearned()
    expect(t.learnCalls[0]!.prompt).toContain('<instructions>')
    expect(t.lines(chatId).map((l) => l.text)).toEqual(['Use tabs'])
  })
})
