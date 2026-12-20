// An open panel keeps its extension awake (step 5 of docs/plans/out-of-process-extensions.md): while any window shows
// one of an extension's panels, its 60 s idle stop doesn't run; once none does (closed, another chat or tab, or the
// window gone without a word), the idle time starts again. Fake engine, in-memory runner, fake timers where time
// matters; no real process (extension-process.test.ts covers those).
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChatDetail, Extension, ExtensionHost } from '@kothar/extension-api'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import { connectionOf, EXTENSION_IDLE_MS, inProcessExtension } from './extension-rpc.ts'
import { openPanelHolds } from './panel-holds.ts'
import type { ClientMessage, CoreMessage } from './shared.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const real = (id = 'pages'): Extension => ({
  id,
  name: 'Pages',
  description: '',
  enabledByDefault: true,
  panels: [
    { id: 'list', title: 'List', placement: 'tab', render: () => ({ type: 'text', text: 'Pages' }) },
    { id: 'pop', title: 'Pop', placement: 'popup', render: () => ({ type: 'text', text: 'Popped' }) },
  ],
})
const behind = (extension: Extension) =>
  inProcessExtension(
    extension,
    { id: extension.id, name: extension.name, version: '1.0.0', author: 'Someone', description: '', api: 1, uses: ['panels'] },
    { allows: (use) => use === 'panels', storageDir: '/garage/extensions/x' },
  )
const host = { error: () => {}, refresh: () => {} } as unknown as ExtensionHost
const chat = { id: 'a', name: 'A', status: 'idle' } as unknown as ChatDetail
const settle = async () => {
  for (let i = 0; i < 50; i++) await Promise.resolve()
}

describe('the idle stop', () => {
  it('waits while a panel is shown, and starts its full idle time again when none is', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const proxy = behind(real())
    const connection = connectionOf(proxy)!
    // The window asks for the panel's view: that starts it, and it's shown.
    connection.keepAwake(true)
    await proxy.panels![0]!.render(chat, { values: {}, host })
    expect(connection.state).toBe('running')
    expect(connection.idling).toBe(false)
    await vi.advanceTimersByTimeAsync(10 * EXTENSION_IDLE_MS)
    expect(connection.state).toBe('running')
    // Closed: a whole idle time from now, not from the last call.
    connection.keepAwake(false)
    expect(connection.idling).toBe(true)
    await vi.advanceTimersByTimeAsync(EXTENSION_IDLE_MS - 1)
    expect(connection.state).toBe('running')
    await vi.advanceTimersByTimeAsync(1)
    await settle()
    expect(connection.state).toBe('stopped')
  })

  it('is put off again when a panel opens while it idles, and showing a panel starts nothing by itself', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const proxy = behind(real())
    const connection = connectionOf(proxy)!
    connection.keepAwake(true)
    expect(connection.state).toBe('stopped')
    connection.keepAwake(false)
    await proxy.panels![0]!.render(chat, { values: {}, host })
    await vi.advanceTimersByTimeAsync(EXTENSION_IDLE_MS / 2)
    connection.keepAwake(true)
    expect(connection.idling).toBe(false)
    await vi.advanceTimersByTimeAsync(EXTENSION_IDLE_MS)
    expect(connection.state).toBe('running')
  })
})

describe('which windows show a panel', () => {
  it('holds an extension while any window shows any of its panels, and lets go when a window goes without a word', async () => {
    const proxy = behind(real())
    const other = behind(real('other'))
    const holds = openPanelHolds({ extensionWithId: (id) => [proxy, other].find((e) => e.id === id) })
    const kept = () => connectionOf(proxy)!.keptAwake
    const one = {}
    const two = {}
    holds.shown(one, 'a', 'pages', 'list')
    holds.shown(two, 'b', 'pages', 'pop')
    holds.shown(two, 'b', 'other', 'list')
    expect(kept()).toBe(true)
    holds.closed(one, 'a', 'pages', 'list')
    expect(kept()).toBe(true)
    // Asked for again (a retry, a reconnect): still one, so one close lets it go.
    holds.shown(two, 'b', 'pages', 'pop')
    holds.windowGone(two)
    expect(kept()).toBe(false)
    expect(connectionOf(other)!.keptAwake).toBe(false)
    expect(holds.windows).toBe(0)
    // A close for something never shown, or from a window that's gone, changes nothing.
    holds.closed(two, 'b', 'pages', 'pop')
    holds.windowGone(two)
    expect(holds.windows).toBe(0)
  })

  it('lets go of a removed chat’s panels, and tells a swapped-in connection what’s shown', () => {
    let current = behind(real())
    const holds = openPanelHolds({ extensionWithId: (id) => (id === 'pages' ? current : undefined) })
    const window = {}
    holds.shown(window, 'a', 'pages', 'list')
    holds.shown(window, 'b', 'pages', 'list')
    // An update put new code in place: it hears on its redraw.
    current = behind(real())
    expect(connectionOf(current)!.keptAwake).toBe(false)
    holds.sync(current)
    expect(connectionOf(current)!.keptAwake).toBe(true)
    holds.chatGone('a')
    expect(connectionOf(current)!.keptAwake).toBe(true)
    holds.chatGone('b')
    expect(connectionOf(current)!.keptAwake).toBe(false)
    expect(holds.windows).toBe(0)
  })

  it('ignores extensions with no connection (KOTHAR_EXTENSION_RPC off)', () => {
    const holds = openPanelHolds({ extensionWithId: () => real() })
    expect(() => holds.shown({}, 'a', 'pages', 'list')).not.toThrow()
  })
})

describe('through the core', () => {
  async function start(extension: Extension) {
    const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-panel-awake-')))
    cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
    const core = openCore({ garage, adapters: [createFakeAdapter(() => [])], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [extension] })
    cleanups.push(() => core.close(true))
    const messages: CoreMessage[] = []
    core.onMessage((m) => messages.push(m))
    // Two windows: each has its own reply, as each socket does.
    const window1 = (m: CoreMessage) => void messages.push(m)
    const window2 = (m: CoreMessage) => void messages.push(m)
    const handle = (m: ClientMessage, reply = window1) => core.handle(m, reply) as unknown as Promise<void> | undefined
    handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
    await core.refreshEngines()
    handle({ type: 'chat.create', name: 'Site' })
    const chatId = core.chats().findLast((c) => c.name === 'Site')!.id
    const panel = (id: string) => ({ chatId, extension: extension.id, panel: id })
    return { core, messages, handle, window1, window2, panel }
  }

  it('keeps it awake from the window’s get until its close, or until the window goes', async () => {
    const proxy = behind(real())
    const connection = connectionOf(proxy)!
    const t = await start(proxy)
    await t.handle({ type: 'extension.panel.get', ...t.panel('list') })
    expect(connection.state).toBe('running')
    expect(connection.keptAwake).toBe(true)
    expect(connection.idling).toBe(false)
    await t.handle({ type: 'extension.panel.close', ...t.panel('list') })
    expect(connection.keptAwake).toBe(false)
    expect(connection.idling).toBe(true)
    // Shown in two windows: closing one isn't enough.
    await t.handle({ type: 'extension.panel.get', ...t.panel('list') }, t.window1)
    await t.handle({ type: 'extension.panel.get', ...t.panel('pop') }, t.window2)
    await t.handle({ type: 'extension.panel.close', ...t.panel('list') }, t.window1)
    expect(connection.keptAwake).toBe(true)
    // The second window's connection drops without a close.
    t.core.windowClosed(t.window2)
    expect(connection.keptAwake).toBe(false)
    expect(connection.idling).toBe(true)
  })

  it('holds nothing for a panel that failed to open', async () => {
    const proxy = behind(real())
    const t = await start(proxy)
    expect(() => t.handle({ type: 'extension.panel.get', ...t.panel('missing') })).toThrow('has no panel')
    expect(connectionOf(proxy)!.keptAwake).toBe(false)
  })

  it('with the setting off, a close is accepted and changes nothing', async () => {
    const t = await start(real())
    await t.handle({ type: 'extension.panel.get', ...t.panel('list') })
    await t.handle({ type: 'extension.panel.close', ...t.panel('list') })
    t.core.windowClosed(t.window1)
    expect(t.messages.filter((m) => m.type === 'error')).toEqual([])
  })
})
