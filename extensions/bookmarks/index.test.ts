// Bookmarks: places in a chat to jump back to, never sent to agents. A scripted engine only; no real model is called.
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startCore } from '@kothar/core/main'
import type { Adapter, CoreMessage, EngineEvent, SessionOptions } from '@kothar/core/shared'
import type { Extension } from '@kothar/extension-api'
import { sandboxingMachine } from '@kothar/core/test-machine'
import bookmarks, { BOOKMARKS_SHORTCUT, EMPTY_TEXT, EMPTY_TITLE, LABEL_MAX_CHARS, whenOf } from './index.ts'
import { BOOKMARKS_FILE, LEGACY_PINS_FILE, legacyPinEntries, moveBookmark, orderBookmarks, pinnedIds, PINNED_FILE, readBookmarks, toggleBookmark } from './store.ts'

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

async function start(extensions: Extension[] = [bookmarks]) {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-marks-')))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  const sessions: { options: SessionOptions; end(reply?: string): void }[] = []
  const engine: Adapter = {
    id: 'held',
    kotharMcp: true,
    detect: async () => ({ installed: true, signedIn: true, models: ['large'] }),
    start(_machine, options, emit: (event: EngineEvent) => void) {
      sessions.push({
        options,
        end(reply?: string) {
          if (reply !== undefined) emit({ type: 'text.completed', text: reply })
          emit({ type: 'turn.completed' })
        },
      })
      return { prompt: () => emit({ type: 'turn.started' }), interrupt: () => emit({ type: 'turn.completed', error: 'Interrupted' }), respond() {}, close() {} }
    },
  }
  const env = { KOTHAR_ENGINE: 'held', KOTHAR_GARAGE: garage, KOTHAR_PORT: '0', KOTHAR_WORK: join(garage, 'work') }
  const messages: CoreMessage[] = []
  const kothar = await startCore({ env, adapters: [engine], extensions, machine: sandboxingMachine })
  kothar.core.onMessage((m) => messages.push(m))
  cleanups.push(() => kothar.close(true))
  const handle = (message: Parameters<typeof kothar.core.handle>[0], reply: (m: CoreMessage) => void = () => {}) => kothar.core.handle(message, reply)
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
    return { isError: !!error || result?.isError === true, text: String(error?.message ?? result.content[0].text) }
  }
  const space = (name = 'App') => {
    handle({ type: 'chat.create', name })
    return kothar.core.chats().find((c) => c.name === name)!.id
  }
  const dir = (chatId: string) => join(garage, 'chats', chatId)
  const file = (chatId: string, name: string) => (existsSync(join(dir(chatId), name)) ? readFileSync(join(dir(chatId), name), 'utf8') : undefined)
  const saved = (chatId: string) => JSON.parse(file(chatId, BOOKMARKS_FILE) ?? 'null') as { entry: number; at: string }[] | null
  const log = (chatId: string) =>
    readFileSync(join(dir(chatId), 'log.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { type: string; text?: string })
  const entryOf = (chatId: string, type: string, text: string) => log(chatId).findIndex((e) => e.type === type && e.text === text)
  const toggle = async (chatId: string, entry: number) => {
    handle({ type: 'extension.message.action', chatId, extension: 'bookmarks', action: 'bookmark', entry })
    await tick()
  }
  const action = (chatId: string) => {
    const ui = [...messages].reverse().find((m) => m.type === 'chat.extensions' && (m as { chatId?: string }).chatId === chatId) as
      | { messageActions?: { extension: string; id: string; kinds?: string[]; marked?: number[] }[] }
      | undefined
    return ui?.messageActions?.find((a) => a.extension === 'bookmarks' && a.id === 'bookmark')
  }
  const open = async (chatId: string) => {
    kothar.core.handle({ type: 'context.get', chatId }, (m) => messages.push(m))
    await tick()
  }
  return { ...kothar, garage, messages, sessions, handle, send, tool, space, dir, file, saved, entryOf, toggle, action, open }
}

describe('bookmarking messages', () => {
  it('offers the bookmark on every kind of message, with no switch to turn it off per chat', async () => {
    const t = await start()
    const chatId = t.space()
    t.send(chatId, 'hello').end('hi there')
    await t.open(chatId)
    await until(() => t.action(chatId) !== undefined)
    // Yours, the agent's and a subagent's report alike.
    expect(t.action(chatId)!.kinds).toEqual(['user', 'work', 'talk'])
    expect(bookmarks.messageActions![0]!.shown).toBeUndefined()
    expect(bookmarks.messageActions![0]).toMatchObject({ label: 'Bookmark', activeLabel: 'Remove bookmark', icon: 'bookmark' })
  })

  it('bookmarks a message and a reply, marks them, and a second click takes one away', async () => {
    const t = await start()
    const chatId = t.space()
    t.send(chatId, 'The staging box is at 10.0.0.7').end('Noted, thanks')
    const mine = t.entryOf(chatId, 'user.message', 'The staging box is at 10.0.0.7')
    const reply = t.entryOf(chatId, 'text.completed', 'Noted, thanks')
    await t.toggle(chatId, reply)
    await t.toggle(chatId, mine)
    // In the order they were bookmarked, a new one at the end, by log entry, with when; nothing of the messages' words
    // is copied out.
    expect(t.saved(chatId)!.map((b) => b.entry)).toEqual([reply, mine])
    expect(t.file(chatId, BOOKMARKS_FILE)).not.toContain('staging')
    expect(t.saved(chatId)!.every((b) => !Number.isNaN(Date.parse(b.at)))).toBe(true)
    expect(t.action(chatId)!.marked).toEqual([reply, mine])
    await t.toggle(chatId, mine)
    expect(t.saved(chatId)!.map((b) => b.entry)).toEqual([reply])
    expect(t.action(chatId)!.marked).toEqual([reply])
  })

  it("a deleted message's bookmark goes; the others stay on their messages", async () => {
    const t = await start()
    const chatId = t.space()
    t.send(chatId, 'first').end('one')
    t.send(chatId, 'second').end('two')
    const first = t.entryOf(chatId, 'user.message', 'first')
    const second = t.entryOf(chatId, 'user.message', 'second')
    await t.toggle(chatId, first)
    await t.toggle(chatId, second)
    t.handle({ type: 'chat.deleteMessage', chatId, entry: first } as never)
    await until(() => t.saved(chatId)!.length === 1)
    expect(t.saved(chatId)!.map((b) => b.entry)).toEqual([second])
  })
})

describe('pins become bookmarks', () => {
  it("moves a chat's pinned messages in once, and leaves the old files as they were", async () => {
    const t = await start()
    const chatId = t.space()
    t.send(chatId, 'zero').end('one')
    t.send(chatId, 'two').end('three')
    // Memory ids 0..3 are the four messages; Pinned pinned 1 and 2, and Memory's own "(from N)" line isn't a pin.
    const pinned = '- one (you pinned 1)\n- Always run the tests (from 0)\n- two (you pinned 2)\n- gone (you pinned 40)\n'
    const legacy = JSON.stringify({ pins: [{ entry: t.entryOf(chatId, 'user.message', 'zero'), pinnedAt: 'x' }, { entry: 999 }] })
    writeFileSync(join(t.dir(chatId), PINNED_FILE), pinned)
    writeFileSync(join(t.dir(chatId), LEGACY_PINS_FILE), legacy)
    await t.open(chatId)
    await until(() => t.saved(chatId) !== null)
    expect(t.saved(chatId)!.map((b) => b.entry)).toEqual(
      [t.entryOf(chatId, 'user.message', 'zero'), t.entryOf(chatId, 'text.completed', 'one'), t.entryOf(chatId, 'user.message', 'two')].sort((a, b) => a - b),
    )
    expect(t.file(chatId, PINNED_FILE)).toBe(pinned)
    expect(t.file(chatId, LEGACY_PINS_FILE)).toBe(legacy)
    // Once: taking every bookmark away doesn't bring the pins back.
    for (const { entry } of t.saved(chatId)!) await t.toggle(chatId, entry)
    expect(t.saved(chatId)).toEqual([])
  })

  it('a chat with nothing pinned gets no bookmarks file', async () => {
    const t = await start()
    const chatId = t.space()
    t.send(chatId, 'hello').end('hi')
    await t.open(chatId)
    await until(() => t.action(chatId) !== undefined)
    expect(t.file(chatId, BOOKMARKS_FILE)).toBeUndefined()
  })

  it('reads the old files as Pinned and Pins wrote them', () => {
    expect(pinnedIds('- a (you pinned 3)\n- b (from 4)\n- c (you pinned 7, 8)\nnot a line (you pinned 9)\n')).toEqual([3, 7])
    expect(legacyPinEntries('[{"entry":2},{"entry":-1},{"entry":"x"}]')).toEqual([2])
    expect(legacyPinEntries('{"pins":[{"entry":5}]}')).toEqual([5])
    expect(legacyPinEntries('{broken')).toEqual([])
  })
})

describe('never sent to agents', () => {
  it('adds no instructions, context, tools or MCP servers', () => {
    const { contextInstructions, instructions, tools, mcpServers, panels } = bookmarks as Extension & Record<string, unknown>
    expect({ contextInstructions, instructions, tools, mcpServers }).toEqual({
      contextInstructions: undefined,
      instructions: undefined,
      tools: undefined,
      mcpServers: undefined,
    })
    expect((panels as Extension['panels'])?.some((p) => (p.placement as string) === 'context')).not.toBe(true)
  })

  it('a subagent gets nothing of its lead’s bookmarks or old pins, and no agent has an unpin tool', async () => {
    const t = await start()
    const chatId = t.space()
    t.send(chatId, 'Never merge anything').end('Understood')
    await t.toggle(chatId, t.entryOf(chatId, 'user.message', 'Never merge anything'))
    writeFileSync(join(t.dir(chatId), PINNED_FILE), '- Ship on Fridays only (you pinned 0)\n')
    const lead = t.send(chatId, 'Plan the release')
    expect((await t.tool(lead.options.kotharMcp!.token, 'unpin', { message: '0' })).isError).toBe(true)
    await t.tool(lead.options.kotharMcp!.token, 'spawn_subagent', { task: 'Check the changelog' })
    const worker = t.sessions.at(-1)!
    expect(worker).not.toBe(lead)
    for (const { instructions } of [lead.options, worker.options]) {
      expect(instructions).not.toContain('Ship on Fridays only')
      expect(instructions).not.toMatch(/Pinned in|bookmark/i)
    }
    worker.end('Checked')
  })

  it("a session's instructions are the same with bookmarks as without", async () => {
    const run = async (mark: boolean) => {
      const t = await start()
      const chatId = t.space()
      t.send(chatId, 'Remember the staging box').end('Will do')
      if (mark) {
        await t.toggle(chatId, t.entryOf(chatId, 'user.message', 'Remember the staging box'))
        await t.toggle(chatId, t.entryOf(chatId, 'text.completed', 'Will do'))
        expect(t.saved(chatId)!.length).toBe(2)
      }
      const { instructions } = t.send(chatId, 'next').options
      return instructions.split(t.garage).join('<garage>').split(chatId).join('<chat>')
    }
    const plain = await run(false)
    const marked = await run(true)
    expect(marked).toBe(plain)
    expect(marked.toLowerCase()).not.toContain('bookmark')
  })
})

describe('the bookmarks file', () => {
  it('reads a broken or odd file safely, in its saved order, without repeats', () => {
    const storage = (text?: string) => ({ dir: '', read: () => text, write() {}, append() {}, remove() {}, list: () => [] })
    expect(readBookmarks(storage())).toBeUndefined()
    expect(readBookmarks(storage('{nope'))).toEqual([])
    expect(readBookmarks(storage('{"entry":1}'))).toEqual([])
    expect(readBookmarks(storage('[{"entry":9,"at":"t"},{"entry":2},{"entry":9},{"entry":-3},null]'))).toEqual([
      { entry: 9, at: 't' },
      { entry: 2, at: '' },
    ])
    // A file from before reordering was written in chat order, and reads in it.
    expect(readBookmarks(storage('[{"entry":2,"at":"a"},{"entry":5,"at":"b"},{"entry":9,"at":"c"}]'))!.map((b) => b.entry)).toEqual([2, 5, 9])
    // A new bookmark goes at the end, wherever its message is.
    expect(toggleBookmark([{ entry: 4, at: 'a' }], 1, 'b')).toEqual([
      { entry: 4, at: 'a' },
      { entry: 1, at: 'b' },
    ])
    expect(toggleBookmark([{ entry: 4, at: 'a' }], 4, 'b')).toEqual([])
  })

  it('moves a bookmark up, down and past either end, clamped', () => {
    const list = [2, 5, 9].map((entry) => ({ entry, at: '' }))
    const order = (l: { entry: number }[]) => l.map((b) => b.entry)
    expect(order(moveBookmark(list, 5, 0))).toEqual([5, 2, 9])
    expect(order(moveBookmark(list, 5, 2))).toEqual([2, 9, 5])
    expect(order(moveBookmark(list, 2, -1))).toEqual([2, 5, 9])
    expect(order(moveBookmark(list, 9, 7))).toEqual([2, 5, 9])
    expect(moveBookmark(list, 4, 0)).toBe(list)
  })

  it('takes a whole order from the list, keeping ones it left out and ignoring ones that are gone', () => {
    const list = [2, 5, 9].map((entry) => ({ entry, at: String(entry) }))
    expect(orderBookmarks(list, [9, 2, 5])).toEqual([list[2], list[0], list[1]])
    expect(orderBookmarks(list, [9, 40, 9]).map((b) => b.entry)).toEqual([9, 2, 5])
    expect(orderBookmarks(list, [])).toEqual(list)
  })
})

describe('the list in the right sidebar', () => {
  type Item = { key: string; label: string; detail?: string; oneLine?: boolean; action: { name: string; value: number }; button: { label: string; icon: string; pressed: boolean } }
  const view = async (t: Awaited<ReturnType<typeof start>>, chatId: string) => {
    t.handle({ type: 'extension.panel.get', chatId, extension: 'bookmarks', panel: 'list' } as never)
    await tick()
    const shown = [...t.messages].reverse().find((m) => m.type === 'extension.panel' && m.chatId === chatId && (m as { extension?: string }).extension === 'bookmarks')
    return (shown as unknown as { view: { type: string; title?: string; text?: string; items?: Item[] } }).view
  }
  const act = async (t: Awaited<ReturnType<typeof start>>, chatId: string, action: { name: string; value: number }) => {
    t.handle({ type: 'extension.panel.action', chatId, extension: 'bookmarks', panel: 'list', action } as never)
    await tick()
  }

  it('is a right sidebar tab with the bookmark icon and ⌘⇧B, not a header button', () => {
    expect(bookmarks.panels).toEqual([expect.objectContaining({ id: 'list', title: 'Bookmarks', icon: 'bookmark', placement: 'tab', shortcut: 'Mod+Shift+B' })])
    expect(BOOKMARKS_SHORTCUT).toBe('Mod+Shift+B')
    expect(bookmarks.panels!.some((p) => p.placement === 'header')).toBe(false)
  })

  it('reaches the window as a sidebar tab named Bookmarks, keys and all', async () => {
    const t = await start()
    const chatId = t.space()
    const replies: CoreMessage[] = []
    t.handle({ type: 'context.get', chatId }, (m) => replies.push(m))
    await until(() => replies.some((m) => m.type === 'chat.extensions'))
    const shown = replies.find((m) => m.type === 'chat.extensions') as Extract<CoreMessage, { type: 'chat.extensions' }>
    expect(shown.panels.filter((p) => p.extension === 'bookmarks')).toEqual([
      { extension: 'bookmarks', id: 'list', title: 'Bookmarks', icon: 'bookmark', shortcut: 'Mod+Shift+B' },
    ])
  })

  it('says how to add one while there are none', async () => {
    const t = await start()
    const chatId = t.space()
    expect(await view(t, chatId)).toEqual({ type: 'empty', title: EMPTY_TITLE, text: EMPTY_TEXT })
  })

  it("lists each bookmark in the order bookmarked by its message's first words, who and when, each with a filled bookmark to remove it", async () => {
    const t = await start()
    const chatId = t.space()
    t.send(chatId, '## Release plan\nShip on Friday').end(`Sure. ${'word '.repeat(40)}`)
    const mine = t.entryOf(chatId, 'user.message', '## Release plan\nShip on Friday')
    const reply = t.entryOf(chatId, 'text.completed', `Sure. ${'word '.repeat(40)}`)
    await t.toggle(chatId, mine)
    await t.toggle(chatId, reply)
    const { items } = await view(t, chatId)
    // The user's message says itself; the reply to it, with that question already shown above, says its own words.
    expect(items!.map((i) => i.label)).toEqual(['Release plan Ship on Friday', expect.stringMatching(/^Sure\. word( word)+…$/)])
    expect(items![1]!.label.length).toBeLessThanOrEqual(LABEL_MAX_CHARS)
    expect(items!.every((i) => i.oneLine && /\d/.test(i.detail!))).toBe(true)
    expect(items![0]!.action).toEqual({ name: 'go', value: mine })
    expect(items![0]!.button).toMatchObject({ label: 'Remove bookmark', icon: 'bookmark', pressed: true })

    await act(t, chatId, { name: 'remove', value: mine })
    expect(t.saved(chatId)!.map((b) => b.entry)).toEqual([reply])
    expect((await view(t, chatId)).items!.map((i) => i.key)).toEqual([`e${reply}`])
  })

  it('saves the order the list sends, keeps it after a reload, and puts a new bookmark at the end', async () => {
    const t = await start()
    const chatId = t.space()
    t.send(chatId, 'first').end('one')
    t.send(chatId, 'second').end('two')
    t.send(chatId, 'third').end('three')
    const [a, b, c] = ['first', 'second', 'third'].map((text) => t.entryOf(chatId, 'user.message', text))
    for (const e of [a!, b!]) await t.toggle(chatId, e)
    expect((await view(t, chatId) as { reorder?: string }).reorder).toBe('reorder')
    t.handle({ type: 'extension.panel.action', chatId, extension: 'bookmarks', panel: 'list', action: { name: 'reorder', value: [`e${b}`, `e${a}`, 'e999', 'nope'] } } as never)
    await tick()
    expect(t.saved(chatId)!.map((x) => x.entry)).toEqual([b, a])
    expect((await view(t, chatId)).items!.map((i) => i.key)).toEqual([`e${b}`, `e${a}`])
    await t.toggle(chatId, c!)
    expect((await view(t, chatId)).items!.map((i) => i.key)).toEqual([`e${b}`, `e${a}`, `e${c}`])
  })

  it('a click opens the chat at the message, however far back, for the window to load and flash it', async () => {
    const t = await start()
    const chatId = t.space()
    t.send(chatId, 'the old one').end('ok')
    for (let n = 0; n < 30; n++) t.send(chatId, `later ${n}`).end(`reply ${n}`)
    const old = t.entryOf(chatId, 'user.message', 'the old one')
    await t.toggle(chatId, old)
    await act(t, chatId, { name: 'go', value: old })
    expect(t.messages.filter((m) => m.type === 'extension.chat.open')).toEqual([{ type: 'extension.chat.open', chatId, extension: 'bookmarks', entry: old }])
  })

  it('says when in short', () => {
    const now = new Date('2026-12-04T15:00:00')
    expect(whenOf('2026-12-04T09:05:00', now)).toMatch(/9:05/)
    expect(whenOf('2026-11-02T09:05:00', now)).toMatch(/Nov|11/)
    expect(whenOf('2025-11-02T09:05:00', now)).toMatch(/2025/)
    expect(whenOf('nope', now)).toBe('')
  })
})

describe('naming a bookmark', () => {
  const view = async (t: Awaited<ReturnType<typeof start>>, chatId: string) => {
    t.handle({ type: 'extension.panel.get', chatId, extension: 'bookmarks', panel: 'list' } as never)
    await tick()
    const shown = [...t.messages].reverse().find((m) => m.type === 'extension.panel' && m.chatId === chatId && (m as { extension?: string }).extension === 'bookmarks')
    return (shown as unknown as { view: { rename?: string; items: { key: string; label: string; rename?: { value: string; placeholder?: string } }[] } }).view
  }
  const bookmark = async (t: Awaited<ReturnType<typeof start>>, chatId: string, entry: number) => {
    const replies: CoreMessage[] = []
    t.handle({ type: 'extension.message.action', chatId, extension: 'bookmarks', action: 'bookmark', entry }, (m) => replies.push(m))
    await tick()
    return replies.find((m) => m.type === 'extension.message.naming') as Extract<CoreMessage, { type: 'extension.message.naming' }> | undefined
  }

  it('offers a name field after bookmarking, its placeholder the words the row says, and none after unbookmarking', async () => {
    const t = await start()
    const chatId = t.space()
    t.send(chatId, 'How do I deploy?').end('Run the deploy script.')
    const reply = t.entryOf(chatId, 'text.completed', 'Run the deploy script.')
    const naming = await bookmark(t, chatId, reply)
    expect(naming).toEqual({ type: 'extension.message.naming', chatId, extension: 'bookmarks', action: 'bookmark', entry: reply, label: 'Bookmark name', placeholder: 'How do I deploy?' })
    // Saved before anything is typed: the field never holds the bookmark up.
    expect(t.saved(chatId)!.map((b) => b.entry)).toEqual([reply])
    expect(await bookmark(t, chatId, reply)).toBeUndefined()
  })

  it('saves what is typed, and nothing typed keeps the words it says', async () => {
    const t = await start()
    const chatId = t.space()
    t.send(chatId, 'How do I deploy?').end('Run the deploy script.')
    const reply = t.entryOf(chatId, 'text.completed', 'Run the deploy script.')
    await bookmark(t, chatId, reply)
    t.handle({ type: 'extension.message.name', chatId, extension: 'bookmarks', action: 'bookmark', entry: reply, text: '   ' })
    await tick()
    expect(t.saved(chatId)).toEqual([{ entry: reply, at: expect.any(String) }])
    t.handle({ type: 'extension.message.name', chatId, extension: 'bookmarks', action: 'bookmark', entry: reply, text: ' Deploy steps ' })
    await tick()
    expect(t.saved(chatId)).toEqual([{ entry: reply, at: expect.any(String), label: 'Deploy steps' }])
    const shown = await view(t, chatId)
    expect(shown.rename).toBe('rename')
    expect(shown.items[0]).toMatchObject({ label: 'Deploy steps', rename: { value: 'Deploy steps', placeholder: 'How do I deploy?' } })
  })

  it('renames a row from the list, and clearing the name brings its own words back', async () => {
    const t = await start()
    const chatId = t.space()
    t.send(chatId, 'How do I deploy?').end('Run the deploy script.')
    const reply = t.entryOf(chatId, 'text.completed', 'Run the deploy script.')
    await bookmark(t, chatId, reply)
    const rename = async (text: string) => {
      t.handle({ type: 'extension.panel.action', chatId, extension: 'bookmarks', panel: 'list', action: { name: 'rename', value: { key: `e${reply}`, text } } } as never)
      await tick()
    }
    await rename('Deploy')
    expect((await view(t, chatId)).items[0]!.label).toBe('Deploy')
    await rename('')
    expect((await view(t, chatId)).items[0]).toMatchObject({ label: 'How do I deploy?', rename: { value: '' } })
    expect(t.saved(chatId)![0]).not.toHaveProperty('label')
    // A name for a message that isn't bookmarked is ignored.
    t.handle({ type: 'extension.panel.action', chatId, extension: 'bookmarks', panel: 'list', action: { name: 'rename', value: { key: 'e999', text: 'x' } } } as never)
    await tick()
    expect(t.saved(chatId)!.map((b) => b.entry)).toEqual([reply])
  })
})

