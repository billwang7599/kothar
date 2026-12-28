// Which windows show an extension's panel: it's drawn again on host.refresh only while one does, and a window gone
// without a word lets go of all of its panels. Fake engine.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Extension, ExtensionHost } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import { openPanelHolds } from './panel-holds.ts'
import type { ClientMessage, CoreMessage } from './shared.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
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
  settingsView: { render: () => ({ type: 'text', text: 'Using 2 MB' }) },
})
const settle = async () => {
  for (let i = 0; i < 50; i++) await Promise.resolve()
}

describe('which windows show a panel', () => {
  it('counts it as shown while any window shows it, and lets go when a window goes without a word', () => {
    const holds = openPanelHolds()
    const one = {}
    const two = {}
    holds.shown(one, 'a', 'pages', 'list')
    holds.shown(two, 'a', 'pages', 'list')
    holds.shown(two, 'b', 'other', 'list')
    holds.closed(one, 'a', 'pages', 'list')
    expect(holds.showing('a', 'pages', 'list')).toBe(true)
    expect(holds.showing('b', 'pages', 'list')).toBe(false)
    // Asked for again (a retry, a reconnect): still one, so one close lets it go.
    holds.shown(two, 'a', 'pages', 'list')
    expect(holds.windowGone(two)).toEqual([['a', 'pages', 'list'], ['b', 'other', 'list']])
    expect(holds.showing('a', 'pages', 'list')).toBe(false)
    expect(holds.showing('b', 'other', 'list')).toBe(false)
    expect(holds.windows).toBe(0)
    // A close for something never shown, or from a window that's gone, changes nothing.
    holds.closed(two, 'b', 'pages', 'pop')
    expect(holds.windowGone(two)).toEqual([])
    expect(holds.windows).toBe(0)
  })

  it('lets go of a removed chat’s panels, and only those', () => {
    const holds = openPanelHolds()
    const window = {}
    holds.shown(window, 'a', 'pages', 'list')
    holds.shown(window, 'b', 'pages', 'list')
    holds.chatGone('a')
    expect(holds.showing('a', 'pages', 'list')).toBe(false)
    expect(holds.showing('b', 'pages', 'list')).toBe(true)
    holds.chatGone('b')
    expect(holds.windows).toBe(0)
  })
})

describe('through the core', () => {
  async function start(extension: Extension) {
    const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-panel-holds-')))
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
    return { core, messages, handle, window1, window2, panel, chatId }
  }

  // An extension whose list panel counts its draws, and a way to ask for another.
  const counting = () => {
    const seen = { drawn: 0, host: undefined as ExtensionHost | undefined }
    const extension = real()
    extension.panels![0]!.render = (_chat, { host }) => {
      seen.drawn++
      seen.host = host
      return { type: 'text', text: 'Pages' }
    }
    // Whether a refresh draws it now.
    const draws = async (chatId: string) => {
      const before = seen.drawn
      seen.host!.refresh(chatId)
      await settle()
      return seen.drawn > before
    }
    return { extension, draws }
  }

  it('keeps a panel shown in two places of one window until both close: a dock also listed as a sidebar tab', async () => {
    const { extension, draws } = counting()
    const t = await start(extension)
    // The dock shows it (hidden behind the right sidebar, still open), and the sidebar shows it as its tab too.
    await t.handle({ type: 'extension.panel.get', ...t.panel('list'), place: 'dock' })
    await t.handle({ type: 'extension.panel.get', ...t.panel('list'), place: 'right' })
    await settle()
    // Choosing another sidebar tab closes the tab's copy; the dock's is still open.
    await t.handle({ type: 'extension.panel.close', ...t.panel('list'), place: 'right' })
    expect(await draws(t.chatId)).toBe(true)
    // Moved to the left sidebar, in either order (the new place's get before or after the old place's close).
    await t.handle({ type: 'extension.panel.get', ...t.panel('list'), place: 'left' })
    await t.handle({ type: 'extension.panel.close', ...t.panel('list'), place: 'dock' })
    await settle()
    expect(await draws(t.chatId)).toBe(true)
    await t.handle({ type: 'extension.panel.close', ...t.panel('list'), place: 'left' })
    expect(await draws(t.chatId)).toBe(false)
    // A reload or a reconnect: the old socket goes, the new one asks again, and holds it on its own.
    await t.handle({ type: 'extension.panel.get', ...t.panel('list'), place: 'right' })
    t.core.windowClosed(t.window1)
    expect(await draws(t.chatId)).toBe(false)
    await t.handle({ type: 'extension.panel.get', ...t.panel('list'), place: 'right' }, t.window2)
    await settle()
    expect(await draws(t.chatId)).toBe(true)
    await t.handle({ type: 'extension.panel.close', ...t.panel('list'), place: 'right' }, t.window2)
    // A window from before places (no place) still gets and closes as one.
    await t.handle({ type: 'extension.panel.get', ...t.panel('list') }, t.window2)
    await settle()
    expect(await draws(t.chatId)).toBe(true)
    await t.handle({ type: 'extension.panel.close', ...t.panel('list') }, t.window2)
    expect(await draws(t.chatId)).toBe(false)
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

  it('refuses a panel or a settings view that isn’t there', async () => {
    const t = await start(real())
    expect(() => t.handle({ type: 'extension.panel.get', ...t.panel('missing') })).toThrow('has no panel')
    expect(() => t.handle({ type: 'extension.settingsView.get', extensionId: 'nope' })).toThrow()
  })

  it('takes a panel’s close, and an older window’s for a settings view, with no error', async () => {
    const t = await start(real())
    await t.handle({ type: 'extension.panel.get', ...t.panel('list') })
    await t.handle({ type: 'extension.panel.close', ...t.panel('list') })
    await t.handle({ type: 'extension.settingsView.get', extensionId: 'pages' })
    // As Kothar 0.6.1 and older send it, from the Marketplace too.
    await t.handle({ type: 'extension.settingsView.close', extensionId: 'pages' })
    await t.handle({ type: 'extension.settingsView.close', extensionId: 'pages', place: 'market' } as ClientMessage)
    t.core.windowClosed(t.window1)
    expect(t.messages.filter((m) => m.type === 'error')).toEqual([])
  })
})
