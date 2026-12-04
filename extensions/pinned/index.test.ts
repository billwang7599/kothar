// Pinned: messages the user pins. A fake engine only; no real model is called.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startCore } from '@kothar/core/main'
import type { Adapter, CoreMessage, EngineEvent, SessionOptions } from '@kothar/core/shared'
import { sandboxingMachine } from '@kothar/core/test-machine'
import { createMemoryExtension } from '../memory/index.ts'
import pinned, { firstLine, HOW_TO_PIN, LIST_HEIGHT, NOTHING_PINNED, PINNED_ABOUT } from './index.ts'
import { fitPins, linesText, MESSAGE_PIN_MAX_CHARS, messagePin, migratePins, parseLines, PINNED_FILE, PINNED_STATE_FILE, remapPins, SHORT_PIN_CHARS, writePins } from './store.ts'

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
const tick = () => new Promise((resolve) => setTimeout(resolve, 20))

async function start(options: { garage?: string } = {}) {
  const garage = options.garage ?? realpathSync(mkdtempSync(join(tmpdir(), 'kothar-pins-')))
  if (!options.garage) cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  const memory = createMemoryExtension({ debounceMs: 0, learnedDebounceMs: 0, learnedRetryBaseMs: 5 })
  const sessions: { options: SessionOptions; end(reply?: string): void }[] = []
  const engine: Adapter = {
    id: 'held',
    kotharMcp: true,
    detect: async () => ({ installed: true, signedIn: true, models: ['large', 'claude-haiku-5-5'] }),
    async complete(_machine, request) {
      if (request.prompt.includes('<messages>') || request.prompt.includes('<list>')) return JSON.stringify({ lines: [] })
      const keys = [...request.prompt.matchAll(/<item key="([^"]+)"/g)].map(([, key]) => key)
      return keys.length ? JSON.stringify({ summaries: keys.map((key) => ({ key, text: `summary of ${key}` })) }) : 'rolled'
    },
    start(_machine, sessionOptions, emit: (event: EngineEvent) => void) {
      const session = {
        options: sessionOptions,
        end(reply?: string) {
          if (reply !== undefined) emit({ type: 'text.completed', text: reply })
          emit({ type: 'turn.completed' })
        },
      }
      sessions.push(session)
      return { prompt: () => emit({ type: 'turn.started' }), interrupt: () => emit({ type: 'turn.completed', error: 'Interrupted' }), respond() {}, close() {} }
    },
  }
  const env = { KOTHAR_ENGINE: 'held', KOTHAR_GARAGE: garage, KOTHAR_PORT: '0', KOTHAR_WORK: join(garage, 'work') }
  const messages: CoreMessage[] = []
  const kothar = await startCore({ env, adapters: [engine], extensions: [memory, pinned], machine: sandboxingMachine })
  kothar.core.onMessage((m) => messages.push(m))
  cleanups.push(() => kothar.close(true))
  const handle = (message: Parameters<typeof kothar.core.handle>[0]) => kothar.core.handle(message, () => {})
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
  const file = (chatId: string, name: string) => (existsSync(join(dir(chatId), name)) ? readFileSync(join(dir(chatId), name), 'utf8') : undefined)
  const lines = (chatId: string) => parseLines(file(chatId, PINNED_FILE))
  const entryOf = (chatId: string, type: string, text: string) =>
    readFileSync(join(dir(chatId), 'log.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .findIndex((line) => {
        const entry = JSON.parse(line) as { type?: string; text?: string }
        return entry.type === type && entry.text === text
      })
  const pinMessage = async (chatId: string, entry: number) => {
    handle({ type: 'extension.message.action', chatId, extension: 'pinned', action: 'pin', entry })
    await tick()
  }
  const marked = (chatId: string) => {
    const ui = [...messages].reverse().find((m) => m.type === 'chat.extensions' && (m as { chatId?: string }).chatId === chatId) as
      | { messageActions?: { extension: string; id: string; marked?: number[] }[] }
      | undefined
    return ui?.messageActions?.find((a) => a.extension === 'pinned' && a.id === 'pin')?.marked ?? []
  }
  type List = { type: string; text?: string; maxHeight?: number; items?: { label: string; detail?: string; hint?: string; button?: { label: string } }[]; children?: List[] }
  type Section = {
    type: string
    title?: string
    open?: boolean
    badges?: { text: string }[]
    buttons?: { type: string; label: string; switch?: boolean; pressed?: boolean; action: { name: string; value?: unknown } }[]
    children: List[]
  }
  const view = async (chatId: string) => {
    handle({ type: 'extension.panel.get', chatId, extension: 'pinned', panel: 'pinned' } as never)
    await tick()
    const shown = [...messages].reverse().find((m) => m.type === 'extension.panel' && m.chatId === chatId && (m as { extension?: string }).extension === 'pinned')
    return (shown as { view?: Section }).view!
  }
  const panelAction = async (chatId: string, action: { name: string; value?: unknown }) => {
    handle({ type: 'extension.panel.action', chatId, extension: 'pinned', panel: 'pinned', action } as never)
    await tick()
  }
  return { ...kothar, garage, messages, sessions, handle, send, tool, space, dir, file, lines, entryOf, pinMessage, marked, view, panelAction }
}

describe('messages the user pins', () => {
  it('pins and unpins a message, marked, and every session gets it right after AGENTS.md', async () => {
    const t = await start()
    const chatId = t.space()
    writeFileSync(join(t.dir(chatId), 'AGENTS.md'), 'SPACE RULES')
    t.send(chatId, 'The staging box is at 10.0.0.7').end('Noted')
    const entry = t.entryOf(chatId, 'user.message', 'The staging box is at 10.0.0.7')
    await t.pinMessage(chatId, entry)
    expect(t.file(chatId, PINNED_FILE)).toBe('- The staging box is at 10.0.0.7 (you pinned 0)\n')
    expect(t.marked(chatId)).toEqual([entry])
    const instructions = t.send(chatId, 'next').options.instructions
    const agents = instructions.indexOf('SPACE RULES')
    const pin = instructions.indexOf('Pinned in this chat: messages the user pinned.')
    expect(pin).toBeGreaterThan(agents)
    expect(instructions.slice(pin)).toContain('- The staging box is at 10.0.0.7 (you pinned 0)')
    await t.pinMessage(chatId, entry)
    expect(t.lines(chatId)).toEqual([])
  })

  it('the agent unpins one with its own unpin tool, by number or words', async () => {
    const t = await start()
    const chatId = t.space()
    mkdirSync(t.dir(chatId), { recursive: true })
    writeFileSync(join(t.dir(chatId), PINNED_FILE), '- Ship today (you pinned 3)\n- The box is 10.0.0.7 (you pinned 5)\n')
    const token = t.send(chatId, 'unpin those').options.kotharMcp!.token
    expect(await t.tool(token, 'unpin', { message: '#5' })).toEqual({ isError: false, text: 'Unpinned #5: The box is 10.0.0.7' })
    expect(await t.tool(token, 'unpin', { message: 'ship today' })).toEqual({ isError: false, text: 'Unpinned #3: Ship today' })
    expect((await t.tool(token, 'unpin', { message: '9' })).isError).toBe(true)
    expect(t.file(chatId, PINNED_FILE)).toBeUndefined()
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

  it('a pin follows its message when an earlier one is deleted, and goes with its own', async () => {
    const t = await start()
    const chatId = t.space()
    t.send(chatId, 'first').end('one')
    t.send(chatId, 'second').end('two')
    await t.pinMessage(chatId, t.entryOf(chatId, 'user.message', 'second'))
    expect(t.lines(chatId)[0]!.from).toEqual([2])
    t.handle({ type: 'chat.deleteMessage', chatId, entry: t.entryOf(chatId, 'user.message', 'first') } as never)
    await until(() => t.lines(chatId)[0]?.from[0] !== 2)
    expect(t.lines(chatId)).toEqual([{ text: 'second', from: [1], by: 'user' }])
  })

  it('a subagent gets its lead’s pins, then its own', async () => {
    const t = await start()
    const chatId = t.space()
    mkdirSync(t.dir(chatId), { recursive: true })
    writeFileSync(join(t.dir(chatId), PINNED_FILE), '- Never merge anything (you pinned 0)\n')
    const lead = t.send(chatId, 'Plan the release')
    await t.tool(lead.options.kotharMcp!.token, 'spawn_subagent', { task: 'Check the changelog' })
    const worker = t.sessions.at(-1)!
    expect(worker.options.instructions).toContain("Pinned in your lead's chat")
    expect(worker.options.instructions).toContain('- Never merge anything (you pinned 0)')
    worker.end('Checked')
  })
})

describe('the Pinned section (Context tab)', () => {
  it('shows the pinned messages by number, each with Unpin, and its switch leaves them out of sessions', async () => {
    const t = await start()
    const chatId = t.space()
    t.handle({ type: 'tokens.show', shown: true })
    writeFileSync(join(t.dir(chatId), PINNED_FILE), '- Ship it today (you pinned 3)\n- The box is 10.0.0.7 (you pinned 5)\n')
    const { title, children, badges, buttons, open } = await t.view(chatId)
    expect(title).toBe('Pinned')
    // One folded row: how many and what they add, with a real switch; its list scrolls inside past LIST_HEIGHT.
    expect(open).toBe(false)
    expect(buttons).toEqual([expect.objectContaining({ type: 'button', switch: true, pressed: true, action: { name: 'pinned-switch', value: false } })])
    expect(children[1]!.type).toBe('stack')
    expect(children[1]!.maxHeight).toBe(LIST_HEIGHT)
    const items = children[1]!.children![0]!.items!
    expect(items.map((i) => i.label)).toEqual(['#3', '#5'])
    expect(items.map((i) => i.hint)).toEqual(['Ship it today', 'The box is 10.0.0.7'])
    expect(items.map((i) => i.button?.label)).toEqual(['Unpin', 'Unpin'])
    expect(items.every((i) => /^≈\d+$/.test(i.detail ?? ''))).toBe(true)
    expect(badges!.map((b) => b.text)).toEqual(['2 messages', expect.stringMatching(/^≈\d+$/)])
    // What's sent, heading included: more than the two lines alone.
    const lines = '- Ship it today (you pinned 3)\n- The box is 10.0.0.7 (you pinned 5)\n'
    expect(Number(badges![1]!.text.slice(1))).toBeGreaterThan(Math.ceil(lines.length / 4))
    await t.panelAction(chatId, { name: 'pinned-unpin', value: 3 })
    expect(t.lines(chatId).map((l) => l.text)).toEqual(['The box is 10.0.0.7'])
    await t.panelAction(chatId, { name: 'pinned-switch', value: false })
    // Off: the switch says so, and no ≈tokens, as sessions get none; there's no Off badge beside it.
    const off = await t.view(chatId)
    expect(off.badges!.map((b) => b.text)).toEqual(['1 message'])
    expect(off.buttons![0]!.pressed).toBe(false)
    expect(JSON.parse(t.file(chatId, PINNED_STATE_FILE)!)).toEqual({ on: false })
    expect(t.send(chatId, 'hi').options.instructions).not.toContain('The box is 10.0.0.7')
  })

  it('shows no ≈tokens while Show token counts is off, and brings them back when it’s turned on', async () => {
    const t = await start()
    const chatId = t.space()
    writeFileSync(join(t.dir(chatId), PINNED_FILE), '- Ship it today (you pinned 3)\n')
    // Off by default: no ≈ badge on the row and no ≈ beside a message.
    const hidden = await t.view(chatId)
    expect(hidden.badges!.map((b) => b.text)).toEqual(['1 message'])
    expect(hidden.children[1]!.children![0]!.items![0]!.detail).toBeUndefined()
    // On: the panel draws again at once, without being asked.
    t.handle({ type: 'tokens.show', shown: true })
    await tick()
    const redrawn = [...t.messages].reverse().find((m) => m.type === 'extension.panel' && m.chatId === chatId) as { view: { badges: { text: string }[] } }
    expect(redrawn.view.badges.map((b) => b.text)).toEqual(['1 message', expect.stringMatching(/^≈\d+$/)])
    t.handle({ type: 'tokens.show', shown: false })
    expect((await t.view(chatId)).badges!.map((b) => b.text)).toEqual(['1 message'])
  })

  it('says just "Nothing pinned", with no switch, until something is pinned', async () => {
    const t = await start()
    const chatId = t.space()
    t.handle({ type: 'tokens.show', shown: true })
    const empty = await t.view(chatId)
    expect(empty.title).toBe('Pinned')
    expect(empty.badges!.map((b) => b.text)).toEqual([NOTHING_PINNED])
    expect(empty.buttons ?? []).toEqual([])
    expect(empty.open).toBe(false)
    expect(empty.children.map((c) => c.text)).toEqual([PINNED_ABOUT, HOW_TO_PIN])
    // Once one is pinned, the switch is back.
    writeFileSync(join(t.dir(chatId), PINNED_FILE), '- Ship it today (you pinned 3)\n')
    const one = await t.view(chatId)
    expect(one.buttons).toEqual([expect.objectContaining({ switch: true, pressed: true })])
  })

  it('shows a pinned message by its first line, with … when more follows', () => {
    expect(firstLine('Ship it today')).toBe('Ship it today')
    expect(firstLine('\n  Ship it today  \n\nThen tag v0.5.0\nand post')).toBe('Ship it today …')
    expect(firstLine('')).toBe('')
  })
})

describe('the list', () => {
  const memoryStorage = (files: Record<string, string>) => ({
    read: (name: string) => files[name],
    write: (name: string, text: string) => void (files[name] = text),
    append: (name: string, text: string) => void (files[name] = (files[name] ?? '') + text),
    remove: (name: string) => void delete files[name],
    list: () => Object.keys(files),
  })

  it('shortens the oldest pinned messages, then points to them, to fit a session', () => {
    const pin = (n: number) => ({ text: `${n} ${'m'.repeat(490)}`, from: [n], by: 'user' as const })
    const pins = Array.from({ length: 20 }, (_, i) => pin(i))
    const fitted = fitPins(pins, 6_000)
    expect(linesText(fitted).length).toBeLessThanOrEqual(6_000)
    expect(fitted[0]!.text.length).toBeLessThanOrEqual(SHORT_PIN_CHARS)
    expect(fitted.at(-1)).toEqual(pins.at(-1))
    const tiny = fitPins(pins, 1_500)
    expect(tiny[0]!.text).toMatch(/zoom/)
    expect(tiny.every((line, i) => line.from[0] === pins[i]!.from[0])).toBe(true)
  })

  it('moves pins after a deletion to their new ids and drops pins of deleted messages', () => {
    const pins = [
      { text: 'a', from: [0], by: 'user' as const },
      { text: 'c', from: [2], by: 'user' as const },
      { text: 'd', from: [3], by: 'user' as const },
    ]
    // Messages were at entries 1, 2, 5, 7; entry 2 (message 1) and 5 (message 2) were deleted.
    expect(remapPins(pins, [1, 7], [2, 5])).toEqual([
      { text: 'a', from: [0], by: 'user' },
      { text: 'd', from: [1], by: 'user' },
    ])
  })

  it("writing pins leaves any of Memory's lines not yet moved out as they are", () => {
    const files: Record<string, string> = { [PINNED_FILE]: '- Always run the tests (from 1)\n- Ship it (you pinned 4)\n' }
    writePins(memoryStorage(files) as never, [{ text: 'First', from: [0], by: 'user' }])
    expect(files[PINNED_FILE]).toBe('- First (you pinned 0)\n- Always run the tests (from 1)\n')
  })

  it("moves the Pins extension's pins.json in once, losing none", () => {
    const files: Record<string, string> = {
      [PINNED_FILE]: '- Deploys go through CI (you pinned 2)\n',
      'pins.json': JSON.stringify({ pins: [{ entry: 4, pinnedAt: 'x' }, { entry: 40, pinnedAt: 'y' }, { entry: 99, pinnedAt: 'z' }] }),
    }
    const log: Record<number, { id: number; text: string }> = { 4: { id: 2, text: 'Deploys go\nthrough CI' }, 40: { id: 11, text: 'The key is in 1Password' } }
    const storage = memoryStorage(files)
    expect(migratePins(storage as never, (entry) => log[entry] && messagePin(log[entry]!.text, log[entry]!.id))).toBe(true)
    expect(parseLines(files[PINNED_FILE])).toEqual([
      { text: 'Deploys go through CI', from: [2], by: 'user' },
      { text: 'The key is in 1Password', from: [11], by: 'user' },
    ])
    expect(Object.keys(files)).toEqual([PINNED_FILE])
    expect(migratePins(storage as never, () => undefined)).toBe(false)
  })
})

describe('a garage from before Pinned was its own extension', () => {
  it('splits the shared pinned.md: pins stay, Learned moves to learned-items.md, and sessions get both, losing nothing', async () => {
    const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-pins-')))
    cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
    const before = await start({ garage })
    const chatId = before.space()
    before.send(chatId, 'Ship on Fridays only').end('ok')
    before.send(chatId, 'Never merge PRs').end('ok')
    const shipEntry = before.entryOf(chatId, 'user.message', 'Ship on Fridays only')
    await before.close(true)
    // As Kothar 0.4 left a chat: one pinned.md with the user's pins and the agent's lines, the pass's state in
    // pinned.json, and older still, learned.md and the Pins extension's pins.json.
    const dir = before.dir(chatId)
    writeFileSync(join(dir, PINNED_FILE), '- Always stack PRs (from 0)\n- Never merge PRs (you pinned 2)\n- Reply briefly (from 2)\n')
    writeFileSync(join(dir, PINNED_STATE_FILE), JSON.stringify({ cursor: 4, dismissed: ['Use tabs'] }))
    writeFileSync(join(dir, 'learned.md'), '- Use English (from 1)\n')
    writeFileSync(join(dir, 'pins.json'), JSON.stringify({ pins: [{ entry: shipEntry, pinnedAt: '2026-12-01T00:00:00.000Z' }] }))
    const after = await start({ garage })
    const instructions = after.send(chatId, 'next').options.instructions
    for (const line of ['- Ship on Fridays only (you pinned 0)', '- Never merge PRs (you pinned 2)', '- Always stack PRs (from 0)', '- Use English (from 1)', '- Reply briefly (from 2)']) {
      expect(instructions).toContain(line)
    }
    expect(readFileSync(join(dir, PINNED_FILE), 'utf8')).toBe('- Ship on Fridays only (you pinned 0)\n- Never merge PRs (you pinned 2)\n')
    expect(readFileSync(join(dir, 'learned-items.md'), 'utf8')).toBe('- Always stack PRs (from 0)\n- Use English (from 1)\n- Reply briefly (from 2)\n')
    expect(JSON.parse(readFileSync(join(dir, 'learned-items.json'), 'utf8'))).toMatchObject({ cursor: 4, dismissed: ['Use tabs'] })
    for (const gone of [PINNED_STATE_FILE, 'learned.md', 'pins.json']) expect(existsSync(join(dir, gone)), gone).toBe(false)
  })
})
