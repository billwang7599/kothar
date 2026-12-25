// A browser call that finds the paired Chrome closed opens it and goes on, on a fake launcher: never a real Chrome.
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import type { ChatDetail, ExtensionHost } from '@kothar/extension-api'
import { until as waitUntil } from '@kothar/core/test-wait'
import { createAgent } from './chrome-extension/agent.js'
import { type BrowserExtensionOptions, createBrowserExtension } from './index.ts'
import { extensionId, notConnected } from './relay.ts'
import { fakeChrome, socketWith } from './test-chrome.ts'

const dirs: string[] = []
const cleanups: (() => unknown)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})
const until = (check: () => boolean | Promise<boolean>, ms = 3000) => waitUntil(check, { tries: ms / 10, everyMs: 10 })

const ORIGIN = `chrome-extension://${extensionId()}`
const TOKEN = 'kept-token-kept-token-kept-token'
const CHROME = { install: { name: 'Chrome', app: 'Google Chrome', dir: '/nowhere' }, profile: 'Default' }
const chat = (id: string) => ({ id, name: id, status: 'running' }) as unknown as ChatDetail

// Browser on, with what an earlier run saved, and a launcher whose Chrome runs the Kothar extension once opened.
async function started({ saved = { paired: true, everPaired: true }, more = {}, found = true, starts = true, connects = true, running = false }: {
  saved?: object
  more?: BrowserExtensionOptions
  found?: boolean
  starts?: boolean
  connects?: boolean
  running?: boolean
} = {}) {
  const storage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-open-chrome-')))
  dirs.push(storage)
  writeFileSync(join(storage, 'chrome-extension.json'), JSON.stringify({ port: 0, token: TOKEN, ...saved }))
  const fake = fakeChrome()
  const agent = createAgent({ chrome: fake.chrome, WebSocket: socketWith(ORIGIN), setTimer: () => 0 })
  const opened: unknown[] = []
  // What Chrome does once opened, for a test that wants to say when.
  const now = { starts, connects }
  let code = ''
  const connect = () => agent.pair(code)
  const { extension, cdpUrl } = createBrowserExtension({
    route: 'extension',
    relay: { port: 0, origin: ORIGIN },
    reconnectMs: 50,
    launchMs: connects ? 5000 : 50,
    launcher: {
      find: () => (found ? CHROME : undefined),
      running: () => running,
      open: async (chrome) => {
        opened.push(chrome)
        if (now.starts && now.connects) void connect()
        return now.starts
      },
    },
    ...more,
  })
  const host = { space: (id: string) => ({ id, name: id }), storage: { dir: storage } } as unknown as ExtensionHost
  const context = { values: {}, host }
  await extension.onStart!(context)
  cleanups.push(() => extension.onStop!(context))
  cleanups.push(() => agent.unpair())
  const view = () => JSON.stringify(extension.settingsView!.render(context))
  code = /KOTHAR:\d+:[\w-]+/.exec(view())?.[0] ?? ''
  const run = (name: string, input: object, id = 'sales') =>
    Promise.resolve(extension.tools!.find((t) => t.name === name)!.run(input as Record<string, unknown>, { caller: chat(id), ...context }))
  return { extension, cdpUrl, context, opened, now, connect, agent, fake, view, run }
}

it('a browser call that finds Chrome closed opens it, waits for it to connect and goes on', async () => {
  const { opened, run, fake } = await started()
  // The way an agent's call comes, and an extension's (host.callTool runs the same tool).
  expect(await run('browser_tabs', { action: 'list' })).toEqual(expect.any(String))
  expect(opened).toEqual([CHROME])
  expect(fake.focused).toEqual([])
})

it('opens a Chrome that runs with no window too, once it had a moment to connect by itself', async () => {
  const { opened, cdpUrl } = await started({ running: true, more: { reconnectMs: 2000 } })
  await cdpUrl('sales')
  expect(opened).toHaveLength(1)
})

it('leaves a running Chrome alone when it connects by itself', async () => {
  const { opened, cdpUrl, connect } = await started({ running: true, more: { reconnectMs: 5000 } })
  const url = cdpUrl('sales')
  await connect()
  expect(await url).toMatch(/^http:/)
  expect(opened).toEqual([])
})

it('calls made at the same time share one opening, and it opens again when Chrome was closed since', async () => {
  const { opened, cdpUrl, agent, view } = await started()
  const urls = await Promise.all(['sales', 'sales', 'hiring', 'home'].map((space) => cdpUrl(space)))
  expect(urls).toHaveLength(4)
  expect(opened).toHaveLength(1)
  await agent.unpair()
  await until(() => !view().includes('"Connected"'))
  await cdpUrl('sales')
  expect(opened).toHaveLength(2)
})

it('never opens Chrome by itself: not when Browser starts, nor for its Settings page or its instructions', async () => {
  const { opened, extension, context, view } = await started()
  expect(view()).toContain('Kothar opens it when an agent needs it')
  extension.instructions!({ chat: chat('sales'), tools: true }, context)
  extension.needs!(context)
  for (const tool of extension.tools!) tool.offered(chat('sales'))
  for (const command of extension.commands!) command.shown?.(chat('sales'), context)
  expect(opened).toEqual([])
})

it('never opens Chrome while Browser is off, unpaired, waiting for a new code or kept off its port', async () => {
  const off = await started()
  await off.extension.onStop!(off.context)
  await expect(off.cdpUrl('sales')).rejects.toThrow(notConnected('off'))

  const unpaired = await started({ saved: {} })
  await expect(unpaired.cdpUrl('sales')).rejects.toThrow(notConnected('unpaired'))

  const newCode = await started({ saved: { everPaired: true } })
  await expect(newCode.cdpUrl('sales')).rejects.toThrow(notConnected('newCode'))

  const holder = createServer()
  await new Promise<void>((resolve) => holder.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise((resolve) => holder.close(resolve)))
  const { port } = holder.address() as AddressInfo
  const busy = await started({ saved: { port, paired: true, everPaired: true }, more: { relay: { origin: ORIGIN } } })
  await expect(busy.cdpUrl('sales')).rejects.toThrow(notConnected('portBusy', port))

  for (const { opened } of [off, unpaired, newCode, busy]) expect(opened).toEqual([])
})

it("says Chrome opened but its extension didn't connect, doesn't open it again and again, and starts over once it connects", async () => {
  const { opened, cdpUrl, view, connect, agent, now } = await started({ connects: false })
  await expect(cdpUrl('sales')).rejects.toThrow('Kothar opened Chrome, but the Kothar extension in it')
  expect(view()).toContain('Chrome is open, but its Kothar extension didn’t connect')
  // At once, from the last try.
  await expect(cdpUrl('sales')).rejects.toThrow('Kothar opened Chrome, but')
  // Past failing at once, calls wait for Chrome again, but it isn't opened for a while.
  const clock = vi.spyOn(Date, 'now')
  const from = Date.now()
  clock.mockImplementation(() => from + 60_000)
  await expect(cdpUrl('sales')).rejects.toThrow('Kothar opened Chrome, but')
  expect(opened).toHaveLength(1)
  clock.mockImplementation(() => from + 6 * 60_000)
  await expect(cdpUrl('sales')).rejects.toThrow('Kothar opened Chrome, but')
  expect(opened).toHaveLength(2)
  // The user reloaded the extension: what went wrong is forgotten, and a Chrome closed after that is opened at once.
  await connect()
  await until(() => view().includes('"Connected"'))
  await agent.unpair()
  await until(() => !view().includes('"Connected"'))
  now.connects = true
  await cdpUrl('sales')
  expect(opened).toHaveLength(3)
})

it("says when there's no Chrome to open, and when it doesn't start", async () => {
  const none = await started({ found: false })
  await expect(none.cdpUrl('sales')).rejects.toThrow("couldn't find Chrome")
  expect(none.view()).toContain('can’t find Chrome')
  const broken = await started({ starts: false })
  await expect(broken.cdpUrl('sales')).rejects.toThrow("it didn't start")
  expect(broken.view()).toContain('Chrome didn’t start')
})

it("stopping a chat ends its wait at once, while another chat's goes on", async () => {
  const { run, extension, context, opened, connect, now, view } = await started()
  now.connects = false
  const stopped = run('browser_tabs', { action: 'list' }, 'sales').catch((error: Error) => error.message)
  const other = run('browser_tabs', { action: 'list' }, 'hiring')
  await until(() => opened.length === 1)
  expect(view()).toContain('Opening Chrome…')
  extension.onStatusChanged!(chat('sales'), 'stopping', context)
  expect(await stopped).toBe('The chat was stopped while waiting for Chrome')
  await connect()
  expect(await other).toEqual(expect.any(String))
})

it("doesn't open Chrome for a call stopped while it waited for a running one to connect", async () => {
  const { cdpUrl, extension, context, opened, view } = await started({ running: true, more: { reconnectMs: 200 } })
  const stopped = cdpUrl('sales').catch((error: Error) => error.message)
  extension.onStatusChanged!(chat('sales'), 'stopping', context)
  expect(await stopped).toBe('The chat was stopped while waiting for Chrome')
  // A call made after it still opens Chrome, once: the stopped one never did.
  expect(opened).toEqual([])
  await cdpUrl('sales')
  expect(opened).toHaveLength(1)
  expect(view()).toContain('"Connected"')
})

it('turning Browser off ends every wait', async () => {
  const { cdpUrl, extension, context, opened, now } = await started()
  now.connects = false
  const waiting = cdpUrl('sales').catch((error: Error) => error.message)
  await until(() => opened.length === 1)
  await extension.onStop!(context)
  expect(await waiting).toBe(notConnected('off'))
})
