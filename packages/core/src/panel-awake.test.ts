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
const withSettingsView = (extension: Extension): Extension => ({
  ...extension,
  settingsView: { render: () => ({ type: 'text', text: 'Using 2 MB' }) },
})
const behind = (extension: Extension) =>
  inProcessExtension(
    extension,
    { id: extension.id, name: extension.name, version: '1.0.0', author: 'Someone', description: '', api: 1, uses: ['panels', 'settings'] },
    { allows: (use) => use === 'panels' || use === 'settings', storageDir: '/garage/extensions/x' },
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

  it('holds an extension while a window shows its settings view, in each place on its own', () => {
    const proxy = behind(real())
    const holds = openPanelHolds({ extensionWithId: (id) => (id === 'pages' ? proxy : undefined) })
    const kept = () => connectionOf(proxy)!.keptAwake
    const one = {}
    const two = {}
    holds.settingsShown(one, 'pages', 'settings')
    expect(kept()).toBe(true)
    // The Marketplace, open over the same window's Settings, holds it too; closing it leaves the page's hold.
    holds.settingsShown(one, 'pages', 'market')
    holds.settingsClosed(one, 'pages', 'market')
    expect(kept()).toBe(true)
    holds.settingsClosed(one, 'pages', 'settings')
    expect(kept()).toBe(false)
    // A settings view isn't any chat's: removing chats leaves it; the window going lets go of it.
    holds.settingsShown(two, 'pages', 'settings')
    holds.chatGone('a')
    holds.chatGone('')
    expect(kept()).toBe(true)
    holds.windowGone(two)
    expect(kept()).toBe(false)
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

  it('holds a panel shown in two places of one window until both close: a dock also listed as a sidebar tab', async () => {
    const proxy = behind(real())
    const connection = connectionOf(proxy)!
    const t = await start(proxy)
    // The dock shows it (hidden behind the right sidebar, still open), and the sidebar shows it as its tab too.
    await t.handle({ type: 'extension.panel.get', ...t.panel('list'), place: 'dock' })
    await t.handle({ type: 'extension.panel.get', ...t.panel('list'), place: 'right' })
    // Choosing another sidebar tab closes the tab's copy; the dock's is still open.
    await t.handle({ type: 'extension.panel.close', ...t.panel('list'), place: 'right' })
    expect(connection.keptAwake).toBe(true)
    // Moved to the left sidebar, in either order (the new place's get before or after the old place's close).
    await t.handle({ type: 'extension.panel.get', ...t.panel('list'), place: 'left' })
    await t.handle({ type: 'extension.panel.close', ...t.panel('list'), place: 'dock' })
    expect(connection.keptAwake).toBe(true)
    await t.handle({ type: 'extension.panel.close', ...t.panel('list'), place: 'left' })
    expect(connection.keptAwake).toBe(false)
    // Two panels of one extension: closing one leaves the other's hold.
    await t.handle({ type: 'extension.panel.get', ...t.panel('list'), place: 'right' })
    await t.handle({ type: 'extension.panel.get', ...t.panel('pop'), place: 'popup' })
    await t.handle({ type: 'extension.panel.close', ...t.panel('pop'), place: 'popup' })
    expect(connection.keptAwake).toBe(true)
    // A reload or a reconnect: the old socket goes, the new one asks again, and holds it on its own.
    t.core.windowClosed(t.window1)
    expect(connection.keptAwake).toBe(false)
    await t.handle({ type: 'extension.panel.get', ...t.panel('list'), place: 'right' }, t.window2)
    expect(connection.keptAwake).toBe(true)
    // A window from before places (no place) still gets and closes as one.
    await t.handle({ type: 'extension.panel.get', ...t.panel('pop') }, t.window2)
    await t.handle({ type: 'extension.panel.close', ...t.panel('list'), place: 'right' }, t.window2)
    expect(connection.keptAwake).toBe(true)
    await t.handle({ type: 'extension.panel.close', ...t.panel('pop') }, t.window2)
    expect(connection.keptAwake).toBe(false)
  })

  it('draws a panel on host.refresh only while a window shows it', async () => {
    let drawn = 0
    let seen: ExtensionHost | undefined
    const counting: Extension = {
      ...real(),
      panels: [
        {
          id: 'list',
          title: 'List',
          placement: 'tab',
          render: (_chat, { host: given }) => {
            drawn++
            seen = given
            return { type: 'text', text: 'Pages' }
          },
        },
      ],
    }
    const t = await start(counting)
    const chatId = t.panel('list').chatId
    await t.handle({ type: 'extension.panel.get', ...t.panel('list'), place: 'right' })
    await settle()
    expect(drawn).toBe(1)
    seen!.refresh(chatId)
    await settle()
    expect(drawn).toBe(2)
    // Closed: a refresh draws nothing, since nobody would see it.
    await t.handle({ type: 'extension.panel.close', ...t.panel('list'), place: 'right' })
    seen!.refresh(chatId)
    await settle()
    expect(drawn).toBe(2)
    // Open in two windows: one closing leaves it drawn for the other; that window going stops it.
    await t.handle({ type: 'extension.panel.get', ...t.panel('list'), place: 'right' }, t.window1)
    await t.handle({ type: 'extension.panel.get', ...t.panel('list'), place: 'right' }, t.window2)
    await t.handle({ type: 'extension.panel.close', ...t.panel('list'), place: 'right' }, t.window1)
    await settle()
    const before = drawn
    seen!.refresh(chatId)
    await settle()
    expect(drawn).toBe(before + 1)
    t.core.windowClosed(t.window2)
    seen!.refresh(chatId)
    await settle()
    expect(drawn).toBe(before + 1)
  })

  it('holds nothing for a panel that failed to open', async () => {
    const proxy = behind(real())
    const t = await start(proxy)
    expect(() => t.handle({ type: 'extension.panel.get', ...t.panel('missing') })).toThrow('has no panel')
    expect(connectionOf(proxy)!.keptAwake).toBe(false)
  })

  it('keeps it awake while a window shows its Settings page, until the page closes or the window goes', async () => {
    const proxy = behind(withSettingsView(real()))
    const connection = connectionOf(proxy)!
    const t = await start(proxy)
    const view = { extensionId: 'pages' }
    await t.handle({ type: 'extension.settingsView.get', ...view })
    await settle()
    // Drawing the view started it; the open page keeps it from idling.
    expect(connection.state).toBe('running')
    expect(connection.keptAwake).toBe(true)
    expect(connection.idling).toBe(false)
    await t.handle({ type: 'extension.settingsView.close', ...view })
    expect(connection.keptAwake).toBe(false)
    expect(connection.idling).toBe(true)
    // The page in one window and a Marketplace tab in another: closing the page leaves the other window's hold.
    await t.handle({ type: 'extension.settingsView.get', ...view }, t.window1)
    await t.handle({ type: 'extension.settingsView.get', ...view, place: 'market' }, t.window2)
    await t.handle({ type: 'extension.settingsView.close', ...view }, t.window1)
    expect(connection.keptAwake).toBe(true)
    // A close for the wrong place changes nothing; the window dropping lets go.
    await t.handle({ type: 'extension.settingsView.close', ...view }, t.window2)
    expect(connection.keptAwake).toBe(true)
    t.core.windowClosed(t.window2)
    expect(connection.keptAwake).toBe(false)
    expect(connection.idling).toBe(true)
  })

  it('holds nothing for the settings view of an extension that isn’t there', async () => {
    const proxy = behind(withSettingsView(real()))
    const t = await start(proxy)
    expect(() => t.handle({ type: 'extension.settingsView.get', extensionId: 'nope' })).toThrow()
    expect(connectionOf(proxy)!.keptAwake).toBe(false)
  })

  it('with the setting off, a settings view’s close is accepted and changes nothing', async () => {
    const t = await start(withSettingsView(real()))
    await t.handle({ type: 'extension.settingsView.get', extensionId: 'pages' })
    await t.handle({ type: 'extension.settingsView.close', extensionId: 'pages' })
    await t.handle({ type: 'extension.settingsView.close', extensionId: 'pages', place: 'market' })
    t.core.windowClosed(t.window1)
    expect(t.messages.filter((m) => m.type === 'error')).toEqual([])
  })

  it('with the setting off, a close is accepted and changes nothing', async () => {
    const t = await start(real())
    await t.handle({ type: 'extension.panel.get', ...t.panel('list') })
    await t.handle({ type: 'extension.panel.close', ...t.panel('list') })
    t.core.windowClosed(t.window1)
    expect(t.messages.filter((m) => m.type === 'error')).toEqual([])
  })
})
