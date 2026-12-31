import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { afterAll, afterEach, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import type { ChatDetail, ExtensionHost, ExtensionTool, ExtensionWait } from '@kothar/extension-api'
import { until as waitUntil } from '@kothar/core/test-wait'
import { createAgent } from './chrome-extension/agent.js'
import browser, {
  type BrowserExtensionOptions,
  BROWSER_INSTRUCTIONS,
  NOT_CONNECTED_NOTE,
  createBrowserExtension,
  HAND_OFF_TOOL,
  OLD_PROFILE_FOLDERS,
  SHIPPED_VERSION,
  SHOW_TOOL,
  YOUR_CHROME_INSTRUCTIONS,
} from './index.ts'
import { chromeExtensionDir, EXTENSION_DIR, extensionId, notConnected } from './relay.ts'
import { fakeChrome, socketWith } from './test-chrome.ts'

const dirs: string[] = []
const tempDir = (prefix: string) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  dirs.push(dir)
  return dir
}
const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})
const until = (check: () => boolean | Promise<boolean>, ms = 3000) => waitUntil(check, { tries: ms / 10, everyMs: 10 })

const ORIGIN = `chrome-extension://${extensionId()}`
const defaults = Object.fromEntries(browser.settings!.map((setting) => [setting.key, setting.default]))
const detail = (id: string, more: Partial<ChatDetail> = {}): ChatDetail =>
  ({ id, name: id, engine: 'fake', status: 'running', archived: false, keepsContext: true, folders: [], files: [], createdAt: '', ...more }) as ChatDetail

// The Browser extension started on a host as the core gives one, its relay on a spare port, and a fake Chrome with the
// Kothar extension in it, not yet paired.
async function started(storage = tempDir('kothar-browser-'), more: BrowserExtensionOptions = {}) {
  const opened: string[] = []
  const revealed: string[] = []
  const { extension, cdpUrl } = createBrowserExtension({ route: 'extension', relay: { port: 0, origin: ORIGIN }, platform: 'darwin', openChrome: (url) => void opened.push(url), ...more })
  const chats: ChatDetail[] = []
  const waits = new Map<string, ExtensionWait>()
  const notified: { chatId?: string; title: string; body?: string }[] = []
  const host = {
    notify: (n: { chatId?: string; title: string; body?: string }) => void notified.push(n),
    chats: () => chats,
    space: (chatId: string) => {
      const chat = chats.find((c) => c.id === chatId)
      const id = chat?.parentId ?? chat?.id
      return id ? { id, name: id === 'sales' ? 'Sales' : id, folders: [], checkouts: [] } : undefined
    },
    wait: (chatId: string, wait: ExtensionWait) => void waits.set(chatId, wait),
    endWait: (chatId: string) => void waits.delete(chatId),
    processesChanged: () => {},
    reveal: async (path: string) => void revealed.push(path),
    storage: { dir: storage },
  } as unknown as ExtensionHost
  const values = { ...defaults }
  await extension.onStart!({ values, host })
  cleanups.push(() => extension.onStop!({ values, host }))
  const fake = fakeChrome()
  const agent = createAgent({ chrome: fake.chrome, WebSocket: socketWith(ORIGIN), setTimer: () => 0 })
  cleanups.push(() => agent.unpair())
  const view = () => JSON.stringify(extension.settingsView!.render({ values, host }))
  const pair = async () => {
    await agent.pair(/KOTHAR:\d+:[\w-]+/.exec(view())![0])
    await until(() => view().includes('"Connected"'))
  }
  const chat = (id: string, more: Partial<ChatDetail> = {}) => {
    const made = detail(id, more)
    chats.push(made)
    return made
  }
  const tool = (name: string) => extension.tools!.find((t) => t.name === name) as ExtensionTool
  const context = { values, host }
  // A tab in the space's group, as the browser tools open one.
  const openTab = async (spaceId: string, url: string) => {
    const version = await (await fetch(`${await cdpUrl(spaceId)}/json/version/`)).json()
    const ws = new WebSocket(version.webSocketDebuggerUrl)
    await new Promise((resolve) => ws.once('open', resolve))
    const made = new Promise<any>((resolve) => ws.once('message', (d) => resolve(JSON.parse(String(d)))))
    ws.send(JSON.stringify({ id: 1, method: 'Target.createTarget', params: { url } }))
    const { result } = await made
    ws.close()
    return result.targetId as string
  }
  // The page's button with this action, pressed.
  const press = (name: string) => extension.settingsView!.onAction!({ name }, context)
  return { extension, cdpUrl, host, values, context, waits, notified, fake, agent, view, pair, chat, tool, openTab, storage, opened, revealed, press }
}

it("opens a local page without asking from any of the space's own folders: its work folder, folders and worktrees", async () => {
  const t = await started()
  t.chat('sales')
  await t.pair()
  const dirs = ['work', 'folder', 'checkout', 'subagent', 'elsewhere'].map((name) => tempDir(`kothar-browser-${name}-`))
  for (const dir of dirs) writeFileSync(join(dir, 'index.html'), 'x')
  const [work, folder, checkout, subagent] = dirs.map((path) => ({ path }))
  t.fake.answers.set('Page.getFrameTree', { frameTree: { frame: { id: 'F' } } })
  t.fake.answers.set('Accessibility.getFullAXTree', { nodes: [] })
  const asked: string[] = []
  Object.assign(t.host, {
    space: () => ({ id: 'sales', name: 'Sales', workDir: work!.path, folders: [folder], checkouts: [checkout], workerCheckouts: [subagent] }),
    requestPermission: async (_chatId: string, { summary }: { summary: string }) => (asked.push(summary), { allow: false, rule: 'You' }),
  })
  const open = (dir: string) => t.tool('browser_open').run({ url: `file://${dir}/index.html` }, { caller: { id: 'sales' }, ...t.context } as never)
  for (const dir of dirs.slice(0, 4)) await open(dir)
  expect(asked).toEqual([])
  await expect(open(dirs[4]!)).rejects.toThrow('said no')
  expect(asked).toEqual([`Browser: open the local file ${dirs[4]}/index.html`])
})

it('runs only in your own Chrome: two settings, and saved profile and idle settings go when it migrates', () => {
  expect(browser.settings!.map((s) => s.key)).toEqual(['askEachAction', 'autoPermissions'])
  // Downloads are allowed by default: they land in the space's own folder, and prompts never show either way.
  expect(browser.settings!.find((s) => s.key === 'autoPermissions')).toMatchObject({ type: 'boolean', default: true, label: 'Allow downloads automatically' })
  expect(browser.settingsVersion).toBe(4)
  // Version 3's Kothar's own profile or your Chrome, and its idle close, go quietly whichever was picked.
  expect(browser.migrateSettings!({ profile: 'kothar', idleMinutes: 5, askEachAction: true }, 3, {})).toEqual({ askEachAction: true })
  expect(browser.migrateSettings!({ profile: 'kothar-extension' }, 3, {})).toEqual({})
  expect(browser.migrateSettings!({ profile: 'chrome:Default', profileFolder: '/x', engine: 'chromium' }, 2, {})).toEqual({})
  const old = { browser: 'chrome', port: 9333, extensionToken: 'x', background: true, askEachAction: true }
  expect(browser.migrateSettings!(old, 0, {})).toEqual({ askEachAction: true })
  expect(browser.migrateSettings!({ askEachAction: false }, 4, {})).toEqual({ askEachAction: false })
})

it('has no browser before it starts', async () => {
  const { extension, cdpUrl } = createBrowserExtension()
  expect(extension.tools!.find((t) => t.name === 'browser_open')!.offered(detail('a'))).toBe(false)
  await expect(cdpUrl('a')).rejects.toThrow(notConnected('off'))
})

it('tells agents to use the tools, close tabs, and hand sign-ins to the user in their own Chrome, never asking for passwords', async () => {
  const chat = detail('a', { status: 'idle' })
  const { extension, pair, context } = await started()
  await pair()
  const text = extension.instructions!({ chat, tools: true }, { ...context, host: {} as never })!
  expect(text).toBe(`${BROWSER_INSTRUCTIONS} ${YOUR_CHROME_INSTRUCTIONS}`)
  for (const word of ['browser_open', 'snapshot', 'screenshot', 'browser_cdp', "closes tabs you've left", HAND_OFF_TOOL, SHOW_TOOL]) {
    expect(text).toContain(word)
  }
  // How a long page comes in parts is browser_snapshot's own description's to say.
  expect(browser.tools!.find((t) => t.name === 'browser_snapshot')!.description).toContain('pass the cursor it gives')
  expect(text).toContain("user's own Chrome")
  expect(text).toContain('Never ask them for passwords')
  expect(text).not.toMatch(/headless|Kothar's own profile|plain window/i)
  expect(browser.instructions!({ chat, tools: false }, { values: defaults, host: {} as never })).toBeUndefined()
  expect(text).toContain("space's downloads folder")
  const handOff = browser.tools!.find((t) => t.name === HAND_OFF_TOOL)!
  expect(handOff.description).toContain('their own Chrome')
  // The user opens the tab when they choose: the tool never says it brings it forward.
  expect(handOff.description).not.toMatch(/to the front/)
  expect(handOff.description).toContain('Never ask for passwords')
  expect(browser.tools!.map((t) => t.name)).toEqual([
    'browser_open', 'browser_snapshot', 'browser_find', 'browser_act', 'browser_type', 'browser_eval', 'browser_tabs', 'browser_screenshot',
    'browser_console', 'browser_network', 'browser_cdp', HAND_OFF_TOOL, SHOW_TOOL,
  ])
  // No MCP server of its own: the tools are Kothar's.
  expect(browser.mcpServers).toBeUndefined()
})

it('offers the browser tools in a space and its subagents only once Chrome has connected, and while not connected they fail at once saying how to fix it', async () => {
  const { extension, chat, tool, context, cdpUrl, pair, agent, view } = await started()
  const space = chat('sales')
  const worker = chat('worker', { parentId: 'sales', worker: true })
  const instructions = () => extension.instructions!({ chat: space, tools: true }, context)
  // On, but Chrome never connected: no tools yet, only one line saying why, so the agent can tell the user.
  for (const t of extension.tools!) expect(t.offered(space)).toBe(false)
  expect(instructions()).toBe(NOT_CONNECTED_NOTE)
  expect(NOT_CONNECTED_NOTE).toContain('Settings → Browser')
  expect(NOT_CONNECTED_NOTE).not.toContain('\n')
  expect(NOT_CONNECTED_NOTE.length).toBeLessThan(160)
  expect(extension.instructions!({ chat: space, tools: false }, context)).toBeUndefined()
  await expect(cdpUrl('sales')).rejects.toThrow(notConnected('unpaired'))
  const began = Date.now()
  await expect(Promise.resolve(tool('browser_open').run({ url: 'https://example.com' }, { caller: space, ...context }))).rejects.toThrow(notConnected('unpaired'))
  await expect(Promise.resolve(tool(HAND_OFF_TOOL).run({ reason: 'Sign in' }, { caller: space, ...context }))).rejects.toThrow(notConnected('unpaired'))
  expect(Date.now() - began).toBeLessThan(1000)
  expect(notConnected('unpaired')).toContain('Settings → Browser')
  // Connected once, they're offered from then on, Chrome open or not.
  await pair()
  await agent.unpair()
  await until(() => !view().includes('"Connected"'))
  for (const t of extension.tools!) {
    expect(t.offered(space)).toBe(true)
    expect(t.offered(worker)).toBe(true)
    expect(t.offered(detail('nowhere'))).toBe(false)
  }
  expect(instructions()).toContain('browser_open')
  expect(instructions()).not.toContain(NOT_CONNECTED_NOTE)
  // The tool list stays short: about 1,600 tokens (Playwright MCP's: about 5,900).
  const listed = JSON.stringify(extension.tools!.filter((t) => ![HAND_OFF_TOOL, SHOW_TOOL].includes(t.name)).map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })))
  expect(listed.length).toBeLessThan(5_700)
})

it('is part of Kothar, off until the user turns it on, and its page says to turn it on and connect Chrome', () => {
  const { extension } = createBrowserExtension()
  expect(extension.enabledByDefault).toBe(false)
  expect(extension.alwaysOn).toBeUndefined()
  const view = JSON.stringify(extension.settingsView!.render({ values: defaults, host: {} } as never))
  expect(view).toContain('Click Connect Chrome, then turn on one switch in Chrome and click Allow')
  expect(view).not.toContain('Starting')
})

it('writes the Chrome extension into its own folder for Load unpacked, byte for byte, and puts back a changed file', async () => {
  const { storage, view } = await started()
  const dir = chromeExtensionDir(storage)
  const names = readdirSync(EXTENSION_DIR).filter((name) => !name.endsWith('.d.ts'))
  expect(readdirSync(dir).sort()).toEqual(names.sort())
  for (const name of names) expect(readFileSync(join(dir, name), 'utf8')).toBe(readFileSync(join(EXTENSION_DIR, name), 'utf8'))
  expect(view()).toContain(dir.replaceAll('\\', '\\\\'))
  // The Marketplace's Browser wrote it to the same folder, so a Chrome that loaded it from there keeps it, updated.
  writeFileSync(join(dir, 'popup.js'), 'changed')
  await started(storage)
  expect(readFileSync(join(dir, 'popup.js'), 'utf8')).toBe(readFileSync(join(EXTENSION_DIR, 'popup.js'), 'utf8'))
})

it('Settings walks through installing and pairing the extension, and pairing turns it Connected', async () => {
  const { view, pair, extension } = await started()
  // No setup step: it said Ready while nothing was connected, and "Installs software" though nothing is installed.
  expect(extension.setup).toBeUndefined()
  expect(view()).toContain('Waiting for Chrome…')
  // Two buttons and a drag: Chrome's extensions page, and the folder to drop on it. Picking it with Load unpacked, and
  // how to paste a path into Chrome's picker (which hides Kothar's folder), is the fallback, folded away.
  expect(view()).toContain('Open extensions page')
  expect(view()).toContain('Drag the Kothar extension folder onto that page')
  expect(view()).toContain('Load unpacked')
  expect(view()).toContain('⌘⇧G')
  // Nobody has a code yet, so there's none to replace.
  expect(view()).not.toContain('New code')
  await pair()
  expect(view()).not.toContain('Load unpacked')
  expect(view()).toContain('"Connected"')
  // The code is only for pairing again, folded away.
  expect(JSON.parse(view()).children.find((c: { type: string }) => c.type === 'section')).toMatchObject({ title: 'Pair again', open: false })
})

it('says Chrome is closed calmly, a new code plainly and a busy port with a way out, never the setup steps up front', async () => {
  const { view, pair, agent, extension, context } = await started()
  const top = () => (JSON.parse(view()).children as { type: string; text?: string; title?: string }[])
  await pair()
  await agent.unpair()
  await until(() => view().includes('Kothar opens it when an agent needs it'))
  // The steps are folded under Set up again, not shown as if it had never been set up, and nothing is amber.
  expect(top().some((c) => c.text?.startsWith('1. In Chrome'))).toBe(false)
  expect(top().find((c) => c.type === 'section')).toMatchObject({ title: 'Set up again', open: false })
  expect(extension.needs!(context)).toBeUndefined()
  // A new code: the user pastes it, said plainly.
  await extension.settingsView!.onAction!({ name: 'repair' }, context)
  await until(() => view().includes('Chrome needs the new pairing code'))
  expect(extension.needs!(context)).toBe('Paste the new code in Chrome')
})

it('says in the extensions list to connect Chrome, until it connects', async () => {
  const { extension, pair, context } = await started()
  expect(extension.needs!(context)).toBe('Connect Chrome to start')
  await pair()
  expect(extension.needs!(context)).toBeUndefined()
})

it('says nothing it needs before its relay has started', () => {
  const { extension } = createBrowserExtension()
  expect(extension.needs!({ values: {}, host: {} } as never)).toBeUndefined()
})

it("the browser tools get the space's endpoint on the relay, and the tab opens in the user's window in the background", async () => {
  const { pair, chat, tool, context, fake, openTab, cdpUrl } = await started()
  const space = chat('sales')
  const userTab = fake.addTab({ url: 'https://mail.example', active: true })
  await pair()
  expect(await cdpUrl('sales')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[\w-]+\/sales$/)
  expect(await openTab('sales', 'https://example.com')).toMatch(/^T\d+$/)
  const group = [...fake.groups.values()][0]!
  expect(group).toMatchObject({ title: 'Kothar', color: 'blue', windowId: userTab.windowId })
  expect(fake.created).toEqual([])
  expect(fake.focused).toEqual([])
  expect(fake.tabs.get(userTab.id)!.active).toBe(true)
  // The agent's browser_tabs reaches the same tab through the relay.
  expect(String(await tool('browser_tabs').run({ action: 'list' }, { caller: space, ...context }))).toBe('t1: https://example.com')
})

it("show_browser puts one notice in Kothar, brings the tab forward only on Show tab, and waits for Done", async () => {
  const { pair, chat, tool, context, fake, waits, extension, openTab, notified } = await started()
  const space = chat('sales')
  fake.addTab({ url: 'https://mail.example', active: true })
  await pair()
  // No tabs yet: the agent hears to open the page first.
  await expect(Promise.resolve(tool(SHOW_TOOL).run({ reason: 'Look' }, { caller: space, ...context }))).rejects.toThrow(/no tabs/)
  await openTab('sales', 'https://example.com')

  let returned: string | undefined
  void Promise.resolve(tool(SHOW_TOOL).run({ reason: 'The chart is empty' }, { caller: space, ...context })).then((t) => (returned = String(t)))
  await until(() => waits.has('sales'))
  const group = [...fake.groups.values()][0]!
  // Nothing came forward in Chrome by itself: one notice and the waiting card.
  expect(fake.focused).toEqual([])
  expect(notified.filter((n) => n.chatId === 'sales')).toHaveLength(1)
  expect(notified.at(-1)).toMatchObject({ chatId: 'sales', title: 'An agent wants to show you something', body: 'The chart is empty' })
  expect(waits.get('sales')!.buttons.map((b) => b.label)).toEqual(['Show tab', 'Done'])
  expect(waits.get('sales')!.buttons.find((b) => b.id === 'open')).toMatchObject({ primary: true })
  expect(waits.get('sales')!.buttons.find((b) => b.id === 'done')).toMatchObject({ closes: true })
  // The user asks: Show tab brings it forward.
  await extension.onWaitAction!(space, { button: 'open' }, context)
  await until(() => fake.focused.length === 1)
  expect(fake.focused).toEqual([group.windowId])
  await extension.onWaitAction!(space, { button: 'done' }, context)
  await until(() => returned !== undefined)
  expect(returned).toContain('The user is done.')
  expect(returned).toContain("Kothar tab group in the user's Chrome")
  expect(returned).toContain('https://example.com')
  expect(waits.has('sales')).toBe(false)
})

it("ask_user_in_browser shows the asking chat's own tab, and a message or stopping the chat ends it", async () => {
  const { pair, chat, tool, context, fake, waits, extension, openTab } = await started()
  const space = chat('sales')
  fake.addTab({ url: 'https://mail.example', active: true })
  await pair()
  // Two tabs in the group; the chat's own is the second, which it switched to.
  await openTab('sales', 'https://other.example')
  await openTab('sales', 'https://github.com/login')
  expect(String(await tool('browser_tabs').run({ action: 'list' }, { caller: space, ...context }))).toContain('t2: https://github.com/login')
  // The fake Chrome has no page to snapshot, so the switch's snapshot fails; the switch itself has happened.
  await Promise.resolve(tool('browser_tabs').run({ action: 'switch', tab: 't2' }, { caller: space, ...context })).catch(() => {})
  const mine = [...fake.tabs.values()].find((t) => t.url === 'https://github.com/login')!
  for (const t of fake.tabs.values()) if (t.groupId !== -1) t.active = false

  let returned: string | undefined
  // Switching tabs changed only which is the chat's: nothing came forward in Chrome.
  expect(fake.focused).toEqual([])
  void Promise.resolve(tool(HAND_OFF_TOOL).run({ reason: 'Sign in to GitHub' }, { caller: space, ...context })).then((t) => (returned = String(t)))
  await until(() => waits.has('sales'))
  expect(mine!.active).toBe(false)
  expect(fake.focused).toEqual([])
  await extension.onWaitAction!(space, { button: 'open' }, context)
  await until(() => mine!.active)
  expect([...fake.tabs.values()].find((t) => t.url === 'https://other.example')?.active).toBe(false)
  await extension.onWaitAction!(space, { message: 'done, signed in' }, context)
  await until(() => returned !== undefined)
  expect(returned).toContain('sent you a message')

  returned = undefined
  void Promise.resolve(tool(HAND_OFF_TOOL).run({ reason: 'Again' }, { caller: space, ...context })).then((t) => (returned = String(t)))
  await until(() => waits.has('sales'))
  extension.onStatusChanged!(space, 'stopping', context)
  await until(() => returned !== undefined)
  expect(returned).toContain('The hand-off was stopped.')
})

it("ask_user_in_browser needs the chat's own tab, never falling back to another chat's", async () => {
  const { pair, chat, tool, context, openTab, waits } = await started()
  const space = chat('sales')
  await pair()
  // Another chat's tab is in the space, but this chat has none of its own.
  await openTab('sales', 'https://other.example')
  await expect(Promise.resolve(tool(HAND_OFF_TOOL).run({ reason: 'Sign in' }, { caller: space, ...context }))).rejects.toThrow('no tab of your own')
  expect(waits.has('sales')).toBe(false)
})

it("queues two chats' hand-offs in one space, and drops a queued one whose chat stops", async () => {
  const { pair, chat, tool, context, waits, extension, openTab } = await started()
  const space = chat('sales')
  const worker = chat('worker', { parentId: 'sales', worker: true })
  const other = chat('other', { parentId: 'sales', worker: true })
  await pair()
  await openTab('sales', 'https://example.com')
  const answers: Record<string, string> = {}
  const ask = (caller: ChatDetail) =>
    void Promise.resolve(tool(SHOW_TOOL).run({ reason: `For ${caller.id}` }, { caller, ...context })).then((t) => (answers[caller.id] = String(t)))
  ask(space)
  await until(() => waits.has('sales'))
  ask(worker)
  ask(other)
  // real-time: absence check: nothing signals that a wait didn't appear
  await new Promise((r) => setTimeout(r, 50))
  expect(waits.has('worker')).toBe(false)
  // The third stops before its turn: it never shows.
  extension.onStatusChanged!(other, 'idle', context)
  await until(() => answers.other !== undefined)
  expect(answers.other).toContain('nothing was shown')
  await extension.onWaitAction!(space, { button: 'done' }, context)
  await until(() => waits.has('worker'))
  await extension.onWaitAction!(worker, { button: 'done' }, context)
  await until(() => answers.worker !== undefined)
  expect(answers.sales).toContain('The user is done.')
  expect(answers.worker).toContain('The user is done.')
})

it('Show browser in the Actions list is there while connected, and brings the space forward', async () => {
  const { extension, pair, chat, context, agent, view, fake, openTab } = await started()
  const space = chat('sales')
  const command = extension.commands!.find((c) => c.id === 'show-browser')!
  expect(extension.commands!.map((c) => c.id)).toEqual(['show-browser'])
  expect(command.shown!(space, context)).toBe(false)
  await pair()
  expect(command.shown!(space, context)).toBe(true)
  await openTab('sales', 'https://example.com')
  await command.run(chat('worker', { parentId: 'sales', worker: true }), context)
  await until(() => fake.focused.length === 1)
  await agent.unpair()
  await until(() => !view().includes('"Connected"'))
  expect(command.shown!(space, context)).toBe(false)
  // Kothar shows no Processes row: there's no browser of its own to stop.
  expect(extension.processes).toBeUndefined()
})

it("deletes the profiles and copies Kothar's own browser kept, logins and all, when it starts", async () => {
  const storage = tempDir('kothar-browser-')
  for (const folder of OLD_PROFILE_FOLDERS) {
    mkdirSync(join(storage, folder, 'space', 'Default'), { recursive: true })
    writeFileSync(join(storage, folder, 'space', 'Default', 'Cookies'), 'cookies')
  }
  writeFileSync(join(storage, 'chrome-extension.json'), JSON.stringify({ token: 'kept-token-kept-token-kept' }))
  const { view } = await started(storage)
  for (const folder of OLD_PROFILE_FOLDERS) expect(existsSync(join(storage, folder))).toBe(false)
  // The pairing stays.
  expect(view()).toContain('kept-token-kept-token-kept')
})

it("says when the Kothar extension in Chrome is an older copy that can't reload itself, until Chrome loads this release's", async () => {
  const { view, pair } = await started()
  // A Kothar extension from before 1.2, connected with the pairing code: it says no version, and can't reload itself.
  const [, port, token] = /KOTHAR:(\d+):([\w-]+)/.exec(view())!
  const old = new WebSocket(`ws://127.0.0.1:${port}/extension?token=${token}`, { origin: ORIGIN })
  cleanups.push(() => old.close())
  await new Promise((resolve) => old.once('open', resolve))
  old.send(JSON.stringify({ method: 'hello', params: { protocol: 2 } }))
  await until(() => view().includes('older copy'))
  expect(view()).toContain('chrome://extensions and click Kothar’s reload button')
  // This release's extension says its version: nothing to do.
  await pair()
  await until(() => !view().includes('older copy'))
})

it('asks an older copy that can reload itself to do so, once, and only then asks the user', async () => {
  const s = await started(undefined, { reloadWaitMs: 50 })
  const fake = fakeChrome({ version: '1.2.0-old' })
  const agent = createAgent({ chrome: fake.chrome, WebSocket: socketWith(ORIGIN), setTimer: (run: () => void) => setTimeout(run, 1) })
  cleanups.push(() => agent.unpair())
  await agent.pair(/KOTHAR:\d+:[\w-]+/.exec(s.view())![0])
  await until(() => fake.runtime.reloads === 1)
  // The fake's reload loads nothing new and never drops the connection: once the wait is over, it's still the older
  // copy, so the user is told how.
  await until(() => s.view().includes('another folder'))
  expect(SHIPPED_VERSION).toBe(JSON.parse(readFileSync(join(EXTENSION_DIR, 'manifest.json'), 'utf8')).version)
})

it('opens Chrome at its extensions page and shows the extension folder in Finder, selected, with the path to copy if dragging fails', async () => {
  const { view, press, opened, revealed, storage } = await started()
  const page = JSON.parse(view())
  const buttons = (node: any): any[] => [...(node.type === 'button' ? [node] : []), ...(node.children ?? []).flatMap(buttons), ...(node.buttons ?? []).flatMap(buttons)]
  const open = buttons(page).find((b) => b.action.name === 'openExtensions')
  // The first step's button is the page's one primary action.
  expect(open).toMatchObject({ label: 'Open extensions page', primary: true })
  expect(buttons(page).filter((b) => b.primary)).toHaveLength(1)
  expect(buttons(page).find((b) => b.action.name === 'showFolder')).toMatchObject({ label: 'Show in Finder' })
  expect(view()).toContain('turn on Developer mode')
  await press('openExtensions')
  expect(opened).toEqual(['chrome://extensions'])
  await press('showFolder')
  expect(revealed).toEqual([chromeExtensionDir(storage)])
  // The path shows once, folded under the fallback, with Copy.
  const fallback = page.children.find((c: any) => c.type === 'section' && c.title === 'Can’t drag it?')
  expect(fallback).toMatchObject({ open: false })
  expect(JSON.stringify(fallback)).toContain('"copy":true')
  expect(view().split(chromeExtensionDir(storage).replaceAll('\\', '\\\\')).length - 1).toBe(1)
})

it("on Windows and Linux, where Chrome won't open chrome://extensions from outside, the address is there to copy", async () => {
  for (const [platform, paste] of [['win32', 'address bar'], ['linux', 'Ctrl+L']] as const) {
    const { view, opened } = await started(undefined, { platform })
    expect(view()).not.toContain('openExtensions')
    expect(view()).toContain('"text":"chrome://extensions","mono":true')
    expect(view()).toContain('Show folder')
    expect(view()).not.toContain('Finder')
    expect(view()).not.toContain('⌘')
    expect(view()).toContain(paste)
    expect(opened).toEqual([])
  }
})

it('says a copy that reloaded and came back just as old was loaded from another folder, with the steps to add this one, never while it reloads', async () => {
  const s = await started()
  const fake = fakeChrome({ version: '1.6.0' })
  const agent = createAgent({ chrome: fake.chrome, WebSocket: socketWith(ORIGIN), setTimer: (run: () => void) => setTimeout(run, 1) })
  cleanups.push(() => agent.unpair())
  const code = /KOTHAR:\d+:[\w-]+/.exec(s.view())![0]
  // Chrome reloads it from the folder it was loaded from, which Kothar doesn't update: it comes back as old.
  let reload!: () => void
  const reloaded = new Promise<void>((resolve) => (reload = resolve))
  fake.chrome.runtime.reload = () => {
    fake.runtime.reloads++
    reload()
  }
  await agent.pair(code)
  await until(() => fake.runtime.reloads === 1)
  // Asked, and not back yet: nothing to tell the user.
  await until(() => s.view().includes('"Connected"'))
  expect(s.view()).not.toContain('another folder')
  expect(s.view()).not.toContain('older copy')
  await reloaded
  await agent.unpair()
  await agent.pair(code)
  await until(() => s.view().includes('another folder'))
  // Adding this folder replaces the old copy (same id), so there's nothing to remove first; a reload can't help.
  expect(s.view()).toContain('Open extensions page')
  expect(s.view()).toContain('Drag the Kothar extension folder onto that page')
  expect(s.view()).not.toContain('reload button')
  expect(s.view()).not.toMatch(/[Rr]emove/)
  // It's asked once per version: no second reload.
  expect(fake.runtime.reloads).toBe(1)
})

it("a copy that reloads into this release's says nothing", async () => {
  const s = await started()
  const old = fakeChrome({ version: '1.6.0' })
  const agent = createAgent({ chrome: old.chrome, WebSocket: socketWith(ORIGIN), setTimer: (run: () => void) => setTimeout(run, 1) })
  cleanups.push(() => agent.unpair())
  const code = /KOTHAR:\d+:[\w-]+/.exec(s.view())![0]
  await agent.pair(code)
  await until(() => old.runtime.reloads === 1)
  await agent.unpair()
  // Kothar's own folder, reloaded: this release.
  await s.agent.pair(code)
  await until(() => s.view().includes('"Connected"'))
  expect(s.view()).not.toContain('another folder')
  expect(s.view()).not.toContain('older copy')
})

// The Chrome extension's files, as Kothar writes them for Load unpacked, by the manifest version they ship as. Chrome
// keeps running an unpacked extension's old files until it's reloaded, and Kothar tells by the version, so a change to
// the files needs a new version: bump manifest.json's and put the new pair here.
const SHIPPED: Record<string, string> = { '1.3.0': '611c65ea4b1e6953', '1.4.0': '5cdaa0ecbb248c57', '1.5.0': '37f6aa89641e1da7', '1.6.0': '8b600370792773fe', '1.6.1': 'b1e54c4d9d4d972a', '1.6.2': '6b1d428208c1d10d', '1.6.3': 'c937c6b9bdcddf40', '1.6.4': 'f8e9fd096fcc52f9', '1.6.5': '9a0771f001578f4a', '1.6.6': '4135572896ed0c57', '1.6.7': '73a487aa7b9e221b', '1.6.8': '266481fef2f5e40a', '1.6.9': 'a0c09ecb15a15e2f' }
it('the Chrome extension gets a new version whenever its files change, so Chrome is told to load them', () => {
  const names = readdirSync(EXTENSION_DIR).filter((name) => !name.endsWith('.d.ts')).sort()
  const hash = createHash('sha256')
  for (const name of names) {
    const text = readFileSync(join(EXTENSION_DIR, name), 'utf8')
    hash.update(`${name}\n${name === 'manifest.json' ? text.replace(/"version": "[^"]*"/, '') : text}\n`)
  }
  expect({ [SHIPPED_VERSION]: hash.digest('hex').slice(0, 16) }).toEqual({ [SHIPPED_VERSION]: SHIPPED[SHIPPED_VERSION] })
})

it("the Chrome extension's popup wears the app's Default theme, light and dark", () => {
  // The popup can't load the app's styles, so it carries the tokens itself: they must match THEMES.default.
  const themes = readFileSync(join(EXTENSION_DIR, '../../../packages/ui/src/themes.tsx'), 'utf8')
  const block = themes.slice(themes.indexOf('default: {'), themes.indexOf('glass: {'))
  const tokens = (text: string) => Object.fromEntries([...text.matchAll(/'?([a-z-]+)'?: '(#[0-9a-f]{6})'/g)].map((m) => [m[1], m[2]]))
  const app = { dark: tokens(block.slice(block.indexOf('dark: {'), block.indexOf('light: {'))), light: tokens(block.slice(block.indexOf('light: {'))) }
  expect(Object.keys(app.light)).toHaveLength(13)
  const popup = readFileSync(join(EXTENSION_DIR, 'popup.html'), 'utf8')
  const vars = (text: string) => Object.fromEntries([...text.matchAll(/--([a-z-]+): (#[0-9a-f]{6});/g)].map((m) => [m[1], m[2]]))
  const dark = popup.indexOf('prefers-color-scheme: dark')
  expect({ light: vars(popup.slice(0, dark)), dark: vars(popup.slice(dark)) }).toEqual(app)
})

it('says when the paired port is busy, with Use another port as the way out', async () => {
  const storage = tempDir('kothar-browser-')
  const holder = createServer()
  await new Promise<void>((resolve) => holder.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise<void>((resolve) => holder.close(() => resolve())))
  const busy = (holder.address() as AddressInfo).port
  writeFileSync(join(storage, 'chrome-extension.json'), JSON.stringify({ port: busy, token: 'kept-token-kept-token-kept', paired: true }))
  const { extension } = createBrowserExtension({ route: 'extension', relay: { origin: ORIGIN, portRetryMs: 60_000 } })
  const host = { space: () => undefined, storage: { dir: storage } } as unknown as ExtensionHost
  const context = { values: { ...defaults }, host }
  await extension.onStart!(context)
  cleanups.push(() => extension.onStop!(context))
  const view = () => JSON.stringify(extension.settingsView!.render(context))
  expect(view()).toContain(`Another app is using port ${busy}`)
  expect(view()).toContain('Use another port')
  expect(extension.needs!(context)).toBe('Chrome can’t connect: its port is busy')
  await extension.settingsView!.onAction!({ name: 'movePort' }, context)
  expect(view()).toContain('Chrome needs the new pairing code')
  expect(view()).not.toContain(`KOTHAR:${busy}:`)
})

it('waits once for a closed Chrome, then fails at once for a while saying why', async () => {
  const storage = tempDir('kothar-browser-')
  const { extension } = createBrowserExtension({ route: 'extension', relay: { port: 0, origin: ORIGIN }, reconnectMs: 1500 })
  const host = { space: () => ({ id: 'sales', name: 'Sales' }), storage: { dir: storage } } as unknown as ExtensionHost
  const fake = fakeChrome()
  const agent = createAgent({ chrome: fake.chrome, WebSocket: socketWith(ORIGIN), setTimer: () => 0 })
  await extension.onStart!({ values: { ...defaults }, host })
  cleanups.push(() => extension.onStop!({ values: { ...defaults }, host }))
  cleanups.push(() => agent.unpair())
  const view = () => JSON.stringify(extension.settingsView!.render({ values: defaults, host }))
  await agent.pair(/KOTHAR:\d+:[\w-]+/.exec(view())![0])
  await until(() => view().includes('"Connected"'))
  await agent.unpair()
  await until(() => !view().includes('"Connected"'))
  const open = extension.tools!.find((t) => t.name === 'browser_open')!
  const call = () => Promise.resolve(open.run({ url: 'example.com' }, { caller: detail('sales'), values: defaults, host }))
  await expect(call()).rejects.toThrow(notConnected('closed'))
  // The next one doesn't wait again: it can't be shorter than the wait if it did.
  const began = performance.now()
  await expect(call()).rejects.toThrow(notConnected('closed'))
  expect(performance.now() - began).toBeLessThan(1000)
})

it('waits a moment for a Chrome that connected before to come back, rather than failing while it reconnects', async () => {
  const { cdpUrl, pair, agent, view } = await started()
  await pair()
  await agent.unpair()
  await until(() => !view().includes('"Connected"'))
  const endpoint = cdpUrl('sales')
  // Chrome comes back (Kothar or Chrome just restarted): the call goes on.
  await agent.pair(/KOTHAR:\d+:[\w-]+/.exec(view())![0])
  expect(await endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//)
})

it('with the native host in Chrome, setting up the extension has no code to paste, and it pairs by itself', async () => {
  const storage = tempDir('kothar-browser-')
  const home = tempDir('kothar-home-')
  mkdirSync(join(home, 'Library/Application Support/Google/Chrome'), { recursive: true })
  const manifest = join(home, 'Library/Application Support/Google/Chrome/NativeMessagingHosts/sh.kothar.browser.json')
  const { extension } = createBrowserExtension({ route: 'extension', relay: { port: 0, origin: ORIGIN }, native: { home, platform: 'darwin' } })
  const enabled = { on: true }
  const host = { storage: { dir: storage }, space: () => undefined, extensionEnabled: () => enabled.on } as unknown as ExtensionHost
  const values = { ...defaults }
  await extension.onStart!({ values, host })
  cleanups.push(() => extension.onStop!({ values, host }))
  const view = () => JSON.stringify(extension.settingsView!.render({ values, host }))
  await until(() => view().includes('Waiting for Chrome'))
  expect(existsSync(manifest)).toBe(true)
  expect(view()).toContain('pairs with Kothar by itself')
  expect(view()).not.toContain('3. Click the Kothar extension')
  // The code is still there for a Chrome that doesn't, folded away.
  expect(view()).toContain('Pair by hand')
  expect(view()).toMatch(/KOTHAR:\d+:[\w-]+/)
  // The extension in Chrome asks the host, which answers with this code: it connects with nothing pasted.
  const fake = fakeChrome()
  const script = JSON.parse(readFileSync(manifest, 'utf8')).path as string
  ;(fake.chrome.runtime as Record<string, unknown>).sendNativeMessage = async () => {
    const out = readFileSync(join(script, '..', 'pairing.msg'))
    return JSON.parse(out.subarray(4).toString())
  }
  const agent = createAgent({ chrome: fake.chrome, WebSocket: socketWith(ORIGIN), setTimer: (run: () => void) => setTimeout(run, 1) })
  cleanups.push(() => agent.unpair())
  await agent.connect()
  await until(() => view().includes('"Connected"'))
  // Every file holding the code (the relay's state, the host's message) is one agents can't read: with it, an agent
  // could take Chrome's place and answer other spaces' browser calls. Chrome runs the host itself, outside any sandbox.
  const token = /KOTHAR:\d+:([\w-]+)/.exec(view())![1]!
  const holding = readdirSync(storage, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => readFileSync(file, 'utf8').includes(token))
  expect(holding.map((file) => file.slice(storage.length + 1)).sort()).toEqual(['chrome-extension.json', join('native-host', 'pairing.msg')])
  const kept = (extension.keepFromAgents ?? []).map((name) => resolve(storage, name))
  for (const file of holding) expect(kept.some((path) => file === path || file.startsWith(`${path}${sep}`))).toBe(true)
  // New code: Chrome picks it up by itself, so the page needs nothing from the user.
  await extension.settingsView!.onAction!({ name: 'repair' }, { values, host })
  await until(() => view().includes('"Connected"'))
  expect(extension.needs!({ values, host })).toBeUndefined()
  // Turned off by the user, the host leaves Chrome's folder.
  enabled.on = false
  await extension.onStop!({ values, host })
  expect(existsSync(manifest)).toBe(false)
  expect(existsSync(join(storage, 'native-host'))).toBe(false)
})
