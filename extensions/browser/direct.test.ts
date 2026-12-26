import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, expect, it } from 'vitest'
import type { ExtensionHost } from '@kothar/extension-api'
import { until as waitUntil } from '@kothar/core/test-wait'
import { CdpClient, Pages } from './client.ts'
import { chromeInstalls, type ChromeInstall, type Direct, directWhyNot, findChrome, INSPECT_URL, listening, majorVersion, MIN_CHROME, parseActivePort, startDirect } from './direct.ts'
import { createBrowserExtension, NOT_CONNECTED_NOTE } from './index.ts'
import { statusesOf } from './test-bad-requests.ts'
import { fakeDevtools } from './test-devtools.ts'
import { REFUSED_CALLS, REFUSED_ON_TAB } from './test-refused.ts'
import { ENDPOINT_ANSWERS } from './safety.ts'

const dirs: string[] = []
const tempDir = (prefix = 'kothar-direct-') => {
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

async function setup({ version }: { version?: number } = {}) {
  const home = tempDir()
  const chrome = await fakeDevtools(join(home, 'Chrome'), version === undefined ? {} : { version })
  cleanups.push(() => chrome.quit())
  const opened: ChromeInstall[] = []
  const stateFile = join(home, 'kothar', 'chrome-direct.json')
  const start = async () => {
    const direct = await startDirect({ stateFile, installs: [chrome.install], open: (i) => void opened.push(i), pollMs: 10, allowMs: 2000 })
    cleanups.push(() => direct.close())
    return direct
  }
  return { home, chrome, opened, stateFile, start }
}

// Kothar's own client on a space's endpoint, as the browser tools connect.
async function spaceClient(direct: Direct, space: string) {
  const client = await CdpClient.connect(direct.cdpUrl(space))
  cleanups.push(() => client.close())
  const pages = new Pages(client)
  await pages.start()
  return { client, pages }
}

it('reads where Chrome listens from its DevToolsActivePort file, and its version from Last Version', () => {
  expect(parseActivePort('9222\n/devtools/browser/abc-123\n')).toBe('ws://127.0.0.1:9222/devtools/browser/abc-123')
  expect(parseActivePort('')).toBeUndefined()
  expect(parseActivePort('70000\n/devtools/browser/x')).toBeUndefined()
  expect(parseActivePort('9222\n/something/else')).toBeUndefined()
  const dir = tempDir()
  expect(majorVersion(dir)).toBeUndefined()
  writeFileSync(join(dir, 'Last Version'), '144.0.7559.3\n')
  expect(majorVersion(dir)).toBe(144)
})

it("knows each platform's Chrome folders", () => {
  expect(chromeInstalls('darwin', '/Users/a')[0]).toEqual({ name: 'Chrome', app: 'Google Chrome', dir: '/Users/a/Library/Application Support/Google/Chrome' })
  expect(chromeInstalls('linux', '/home/a', {})[0]!.dir).toBe('/home/a/.config/google-chrome')
  expect(chromeInstalls('win32', 'C:\\Users\\a', { LOCALAPPDATA: 'C:\\L' })[0]!.dir).toMatch(/Google[\\/]Chrome[\\/]User Data$/)
})

it('prefers a Chrome whose switch is on, then one running, then one installed', async () => {
  const home = tempDir()
  const installed = { name: 'Chrome', app: 'Google Chrome', dir: join(home, 'a') }
  const beta = { name: 'Chrome Beta', app: 'Google Chrome Beta', dir: join(home, 'b') }
  mkdirSync(installed.dir)
  mkdirSync(beta.dir)
  expect(findChrome([installed, beta])).toBeUndefined()
  writeFileSync(join(installed.dir, 'Local State'), '{}')
  expect(findChrome([installed, beta])).toMatchObject({ kind: 'installed', install: installed })
  writeFileSync(join(beta.dir, 'DevToolsActivePort'), '9222\n/devtools/browser/x\n')
  expect(findChrome([installed, beta])).toMatchObject({ kind: 'listening', install: beta, url: 'ws://127.0.0.1:9222/devtools/browser/x' })
  expect(await listening('ws://127.0.0.1:1/devtools/browser/x')).toBe(false)
})

it('Connect Chrome opens its switch, and connects by itself once the switch is on and the user clicks Allow: no code', async () => {
  const { chrome, opened, start, stateFile } = await setup()
  const direct = await start()
  expect(direct.state).toBe('notSetUp')
  direct.begin()
  expect(opened).toEqual([chrome.install])
  expect(direct.state).toBe('switchOff')
  // The user turns the switch on: Chrome asks them to Allow.
  await chrome.switchOn()
  await until(() => direct.state === 'asking' && chrome.asking === 1)
  chrome.allow()
  // The connect under way, not a poll of the state: it ends once setup is done.
  expect(await direct.connection(3000)).toBe(true)
  expect(direct.state).toBe('connected')
  expect(direct.everConnected).toBe(true)
  expect(JSON.parse(readFileSync(stateFile, 'utf8')).everConnected).toBe(true)
  // Chrome refuses a DevTools client that sends an Origin it wasn't told of: Kothar sends none.
  expect(chrome.origins).toEqual([undefined])
})

it("isn't connected until its tabs and windows are restored and saved", async () => {
  const { chrome, start, stateFile } = await setup()
  chrome.allowEveryone()
  await chrome.switchOn()
  const direct = await start()
  const held = chrome.hold('Target.getTargets')
  const connecting = direct.connection(3000)
  await held.reached
  // Allowed, but still setting up: it says so as it did while asking, never 'connected' yet.
  expect(direct.state).toBe('asking')
  expect(direct.connected).toBe(false)
  expect(direct.everConnected).toBe(false)
  expect(() => readFileSync(stateFile, 'utf8')).toThrow()
  // A space's endpoint isn't there yet either: nothing uses Chrome half set up.
  const early = await fetch(`${direct.cdpUrl('sales')}/json/version`)
  expect(early.status).toBe(503)
  held.release()
  expect(await connecting).toBe(true)
  expect(direct.state).toBe('connected')
  expect(direct.everConnected).toBe(true)
  expect(JSON.parse(readFileSync(stateFile, 'utf8')).everConnected).toBe(true)
})

it('a Chrome that goes while being set up leaves Kothar not connected, not stuck asking', async () => {
  const { chrome, start, stateFile } = await setup()
  chrome.allowEveryone()
  await chrome.switchOn()
  const direct = await start()
  const held = chrome.hold('Target.getTargets')
  const connecting = direct.connection(3000)
  await held.reached
  await chrome.quit()
  held.release()
  expect(await connecting).toBe(false)
  expect(direct.connected).toBe(false)
  expect(direct.state).toBe('notSetUp')
  expect(direct.everConnected).toBe(false)
  expect(() => readFileSync(stateFile, 'utf8')).toThrow()
})

it('stops at a No and asks again only when the user tries again', async () => {
  const { chrome, start } = await setup()
  await chrome.switchOn()
  const direct = await start()
  direct.begin()
  await until(() => chrome.asking === 1)
  chrome.deny()
  await until(() => direct.state === 'refused')
  expect(directWhyNot('refused')).toContain('Allow')
  expect(chrome.asking).toBe(0)
  direct.begin()
  await until(() => chrome.asking === 1)
  chrome.allow()
  await until(() => direct.state === 'connected')
})

it("a file left by a Chrome that crashed isn't a refusal", async () => {
  const { chrome, start } = await setup()
  writeFileSync(join(chrome.install.dir, 'DevToolsActivePort'), '1\n/devtools/browser/gone\n')
  const direct = await start()
  expect(await direct.connection(500)).toBe(false)
  expect(direct.state).toBe('notSetUp')
})

it('says a Chrome older than 144 is too old, with the extension as the way', async () => {
  const { start } = await setup({ version: MIN_CHROME - 1 })
  const direct = await start()
  expect(direct.state).toBe('tooOld')
  expect(directWhyNot('tooOld')).toMatch(/update Chrome, or set up the Kothar extension/)
})

it("opens each of a space's tabs in a Kothar window of its own, in the background, and never brings one forward", async () => {
  const { chrome, start } = await setup()
  chrome.allowEveryone()
  await chrome.switchOn()
  const direct = await start()
  expect(await direct.connection(2000)).toBe(true)
  const { pages, client } = await spaceClient(direct, 'sales')
  const first = await pages.create('about:blank')
  const made = chrome.calls.find((c) => c.method === 'Target.createTarget')!
  expect(made.params).toMatchObject({ newWindow: true, background: true, focus: false })
  const kotharWindow = chrome.targets.get(first.targetId)!.windowId
  expect(kotharWindow).not.toBe(1)
  // The second gets a background window of its own too: adding a tab from the first one's page (window.open) brings
  // Chrome to the front on macOS.
  const second = await pages.create('about:blank')
  const secondWindow = chrome.targets.get(second.targetId)!.windowId
  expect(secondWindow).not.toBe(1)
  expect(secondWindow).not.toBe(kotharWindow)
  const creates = chrome.calls.filter((c) => c.method === 'Target.createTarget')
  expect(creates).toHaveLength(2)
  for (const create of creates) expect(create.params).toMatchObject({ newWindow: true, background: true, focus: false })
  expect(chrome.calls.some((c) => c.method === 'Runtime.evaluate' && String(c.params.expression).includes('window.open'))).toBe(false)
  // An agent can't bring its tab forward; only the user's own ask does (focus).
  await expect(client.send('Target.activateTarget', { targetId: second.targetId })).rejects.toThrow('show_browser')
  expect(chrome.calls.some((c) => c.method === 'Target.activateTarget')).toBe(false)
  // Calls on its tabs reach Chrome on their sessions.
  await client.send('Page.enable', {}, second.sessionId)
  expect(chrome.calls.at(-1)).toMatchObject({ method: 'Page.enable', sessionId: second.sessionId })
  expect((await direct.tabs('sales')).map((t) => t.url)).toEqual(['about:blank', 'about:blank'])
})

it("keeps each space to its own tabs: never another space's, nor the user's own", async () => {
  const { chrome, start } = await setup()
  chrome.allowEveryone()
  await chrome.switchOn()
  const direct = await start()
  await direct.connection(2000)
  const sales = await spaceClient(direct, 'sales')
  const tab = await sales.pages.create('about:blank')
  const web = await spaceClient(direct, 'web')
  expect(web.pages.list()).toEqual([])
  await expect(web.client.send('Runtime.evaluate', { expression: '1' }, tab.sessionId)).rejects.toThrow('No tab in this space')
  await expect(web.client.send('Target.closeTarget', { targetId: tab.targetId })).rejects.toThrow('No such tab in this space')
  await expect(web.client.send('Target.attachToTarget', { targetId: 'USER', flatten: true })).rejects.toThrow("isn't allowed")
  await expect(sales.client.send('Network.getAllCookies', {}, tab.sessionId)).rejects.toThrow("isn't allowed")
  await expect(sales.client.send('Browser.close')).rejects.toThrow("isn't allowed")
  expect(sales.pages.list().map((p) => p.targetId)).toEqual([tab.targetId])
})

it("refuses what no agent may send, on a tab or none, before it reaches Chrome", async () => {
  const { chrome, start } = await setup()
  chrome.allowEveryone()
  await chrome.switchOn()
  const direct = await start()
  await direct.connection(2000)
  const { pages, client } = await spaceClient(direct, 'sales')
  const { sessionId } = await pages.create('about:blank')
  const before = chrome.calls.length
  for (const method of REFUSED_ON_TAB) await expect(client.send(method, {}, sessionId), method).rejects.toThrow("isn't allowed")
  for (const method of [...REFUSED_CALLS.filter((m) => !ENDPOINT_ANSWERS.has(m)), 'Runtime.evaluate']) await expect(client.send(method), method).rejects.toThrow("isn't allowed")
  expect(chrome.calls.slice(before)).toEqual([])
})

it("a pop-up one of a space's tabs opens is that space's; a tab dragged to another window is the user's again", async () => {
  const { chrome, start } = await setup()
  chrome.allowEveryone()
  await chrome.switchOn()
  const direct = await start()
  await direct.connection(2000)
  const { pages } = await spaceClient(direct, 'sales')
  const tab = await pages.create('about:blank')
  chrome.addTarget({ windowId: 99, openerId: tab.targetId, url: 'https://accounts.example/' })
  await until(() => pages.list().length === 2)
  expect(await direct.tabs('sales')).toContainEqual({ url: 'https://accounts.example/', title: '', active: false, popup: true })
  // Taken in quietly: nothing brings it (or Chrome) forward, moves or resizes its window.
  expect(chrome.calls.filter((c) => /activateTarget|bringToFront|setWindowBounds|windows\.update/.test(c.method))).toEqual([])
  chrome.move(tab.targetId, 1)
  const left = await direct.tabs('sales')
  expect(left.map((t) => t.url)).toEqual(['https://accounts.example/'])
  await until(() => !pages.get(tab.targetId))
})

it('refuses an address it can’t read, and goes on serving', async () => {
  const { start } = await setup()
  const direct = await start()
  const url = new URL(direct.cdpUrl('sales'))
  for (const path of ['//', '/%']) expect(await statusesOf(Number(url.port), path), path).toEqual([400, 400])
  expect((await fetch(`${url.href}/json/version`)).status).toBe(503)
})

it('Chrome quitting closes every space connection; the next need connects again, and Chrome asks Allow once more', async () => {
  const { chrome, start } = await setup()
  await chrome.switchOn()
  const direct = await start()
  const first = direct.connection(2000)
  await until(() => chrome.asking === 1)
  chrome.allow()
  expect(await first).toBe(true)
  const { client } = await spaceClient(direct, 'sales')
  await chrome.quit()
  await until(() => client.closed && direct.state === 'closed')
  expect(directWhyNot('closed')).toContain('open Chrome')
  await chrome.switchOn()
  const again = direct.connection(2000)
  await until(() => chrome.asking === 1)
  chrome.allow()
  expect(await again).toBe(true)
})

it('remembers whose tabs are whose across a Kothar restart while Chrome stays open', async () => {
  const { chrome, start } = await setup()
  chrome.allowEveryone()
  await chrome.switchOn()
  const before = await start()
  await before.connection(2000)
  const { pages } = await spaceClient(before, 'sales')
  const tab = await pages.create('about:blank')
  await before.close()
  const after = await start()
  expect(after.state).toBe('closed')
  await after.connection(2000)
  const again = await spaceClient(after, 'sales')
  expect(again.pages.list().map((p) => p.targetId)).toEqual([tab.targetId])
})

// The Browser feature on the direct route, as the user sees it in Settings → Browser.
async function browserOn(chromeDir: string, chromeInstall: ChromeInstall, opened: ChromeInstall[], storage = tempDir()) {
  const { extension, cdpUrl } = createBrowserExtension({ route: 'direct', allowMs: 2000, direct: { installs: [chromeInstall], open: (i) => void opened.push(i), pollMs: 10, allowMs: 2000 } })
  const notified: { title: string }[] = []
  const host = { storage: { dir: storage }, refresh: () => {}, notify: (n: { title: string }) => void notified.push(n), space: () => ({ id: 'sales', name: 'Sales' }) } as unknown as ExtensionHost
  const values = {}
  await extension.onStart!({ values, host })
  cleanups.push(() => extension.onStop!({ values, host }))
  const view = () => JSON.stringify(extension.settingsView!.render({ values, host }))
  return { extension, cdpUrl, view, host, values, notified, storage, chromeDir }
}

it('turning Browser on is Connect Chrome: its page asks for the one switch, then says Connected, with the extension folded away', async () => {
  const { chrome, opened } = await setup()
  const { extension, view, values, host } = await browserOn(chrome.install.dir, chrome.install, opened)
  expect(opened).toHaveLength(1)
  expect(view()).toContain('turn on Allow remote debugging')
  expect(view()).toContain(INSPECT_URL)
  expect(extension.needs!({ values, host })).toBe('Connect Chrome to start')
  await chrome.switchOn()
  await until(() => chrome.asking === 1)
  expect(view()).toContain('Click Allow in Chrome')
  chrome.allow()
  await until(() => view().includes('"Connected"'))
  expect(view()).toContain('Kothar window')
  // The extension, which stops Chrome asking at each start, is offered right there.
  expect(view()).toContain('Stop Chrome asking: use the Kothar extension')
  expect(extension.needs!({ values, host })).toBeUndefined()
})

it("Kothar starting with Browser on but Chrome never connected doesn't open Chrome again: Connect Chrome does", async () => {
  const { chrome, opened } = await setup()
  const storage = tempDir()
  const first = await browserOn(chrome.install.dir, chrome.install, opened, storage)
  expect(opened).toHaveLength(1)
  await first.extension.onStop!({ values: first.values, host: first.host })
  const again = await browserOn(chrome.install.dir, chrome.install, opened, storage)
  expect(opened).toHaveLength(1)
  expect(again.view()).toContain('Connect Chrome')
  await again.extension.settingsView!.onAction!({ name: 'connect' }, { values: again.values, host: again.host })
  expect(opened).toHaveLength(2)
  // The user turns Browser off: their next Connect Chrome (which turns it on) opens the switch by itself again.
  const off = { ...again.host, extensionEnabled: () => false } as unknown as ExtensionHost
  await again.extension.onStop!({ values: again.values, host: off })
  await browserOn(chrome.install.dir, chrome.install, opened, storage)
  expect(opened).toHaveLength(3)
})

it('an agent that needs Chrome after it restarted connects again, telling the user to click Allow', async () => {
  const { chrome, opened } = await setup()
  const storage = tempDir()
  writeFileSync(join(storage, 'chrome-direct.json'), JSON.stringify({ everConnected: true }))
  const { cdpUrl, notified, view } = await browserOn(chrome.install.dir, chrome.install, opened, storage)
  expect(opened).toHaveLength(0)
  expect(view()).toContain('Not open')
  await chrome.switchOn()
  const url = cdpUrl('sales')
  await until(() => chrome.asking === 1)
  // One notice, once Chrome has been asking a moment: an Allow at once needs none.
  expect(notified).toEqual([])
  await until(() => notified.length === 1)
  expect(notified).toEqual([{ title: 'Chrome asks to allow Kothar', body: 'Click Allow in Chrome so agents can use it. Chrome asks once each time it starts.' }])
  chrome.allow()
  expect(await url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/.+\/sales$/)
})

it('a Chrome that lets Kothar in at once shows no Allow notice', async () => {
  const { chrome, opened } = await setup()
  const storage = tempDir()
  writeFileSync(join(storage, 'chrome-direct.json'), JSON.stringify({ everConnected: true }))
  const { cdpUrl, notified } = await browserOn(chrome.install.dir, chrome.install, opened, storage)
  chrome.allowEveryone()
  await chrome.switchOn()
  await cdpUrl('sales')
  await new Promise((resolve) => setTimeout(resolve, 1700)) // real-time: the notice would come 1.5 s into an ask
  expect(notified).toEqual([])
})

it('a new install connects through the Kothar extension; one that connected straight before stays straight', async () => {
  const fresh = tempDir()
  const { extension } = createBrowserExtension({ relay: { port: 0 } })
  const host = { storage: { dir: fresh }, refresh: () => {} } as unknown as ExtensionHost
  await extension.onStart!({ values: {}, host })
  cleanups.push(() => extension.onStop!({ values: {}, host }))
  const view = JSON.stringify(extension.settingsView!.render({ values: {}, host }))
  expect(view).toContain('Load unpacked')
  expect(view).toContain('Use Chrome without the extension')
  expect(view).toContain('asks Allow each time it starts')

  const before = tempDir()
  writeFileSync(join(before, 'chrome-direct.json'), JSON.stringify({ everConnected: true }))
  const { chrome, opened } = await setup()
  const straight = createBrowserExtension({ relay: { port: 0 }, direct: { installs: [chrome.install], open: (i) => void opened.push(i) } }).extension
  const host2 = { storage: { dir: before }, refresh: () => {} } as unknown as ExtensionHost
  await straight.onStart!({ values: {}, host: host2 })
  cleanups.push(() => straight.onStop!({ values: {}, host: host2 }))
  expect(JSON.stringify(straight.settingsView!.render({ values: {}, host: host2 }))).toContain('Stop Chrome asking: use the Kothar extension')
})

it('a Chrome that paired the extension before keeps it; the user can move between the two', async () => {
  const storage = tempDir()
  writeFileSync(join(storage, 'chrome-extension.json'), JSON.stringify({ port: 0, token: 'x'.repeat(32), paired: true, everPaired: true }))
  const { extension } = createBrowserExtension({ relay: { port: 0 } })
  const host = { storage: { dir: storage }, refresh: () => {} } as unknown as ExtensionHost
  await extension.onStart!({ values: {}, host })
  cleanups.push(() => extension.onStop!({ values: {}, host }))
  const view = () => JSON.stringify(extension.settingsView!.render({ values: {}, host }))
  expect(view()).toContain('Use Chrome without the extension')
  await extension.settingsView!.onAction!({ name: 'useDirect' }, { values: {}, host })
  expect(JSON.parse(readFileSync(join(storage, 'route.json'), 'utf8'))).toEqual({ route: 'direct' })
  expect(view()).toContain('Stop Chrome asking: use the Kothar extension')
})

it("never connected, the waiting is Settings' own Cancel: no second Cancel in the page, and turning Browser off stops looking at Chrome", async () => {
  const { chrome, opened, home } = await setup()
  const { extension, view, values, host } = await browserOn(chrome.install.dir, chrome.install, opened)
  expect(extension.needs!({ values, host })).toBe('Connect Chrome to start')
  expect(view()).toContain('turn on Allow remote debugging')
  expect(view()).not.toContain('"Cancel"')
  // Cancel turns Browser off: nothing is left waiting for the switch, so turning it on later connects nothing.
  await extension.onStop!({ values, host: { ...host, extensionEnabled: () => false } as unknown as ExtensionHost })
  await chrome.switchOn()
  const other = await startDirect({ stateFile: join(home, 'other.json'), installs: [chrome.install], open: () => {}, pollMs: 10, allowMs: 2000 })
  cleanups.push(() => other.close())
  other.begin()
  await until(() => chrome.asking >= 1)
  chrome.allowEveryone()
  await until(() => other.state === 'connected')
  expect(chrome.asking).toBe(0)
  expect(extension.needs!({ values, host })).toBeUndefined()
  expect(JSON.stringify(extension.settingsView!.render({ values, host }))).not.toContain('Connected')
})

it('setting up again after Chrome connected once keeps Browser on: the wait has its own Cancel and a line of its own', async () => {
  const { chrome, opened } = await setup()
  const { extension, view, values, host } = await browserOn(chrome.install.dir, chrome.install, opened)
  await chrome.switchOn()
  await until(() => chrome.asking === 1)
  chrome.allow()
  await until(() => view().includes('"Connected"'))
  await chrome.quit()
  await until(() => view().includes('Not open'))
  expect(extension.needs!({ values, host })).toBeUndefined()
  await extension.settingsView!.onAction!({ name: 'connect' }, { values, host })
  await until(() => view().includes('turn on Allow remote debugging'))
  expect(extension.needs!({ values, host })).toBe('Turn on Chrome’s switch')
  expect(view()).toContain('"Cancel"')
  await extension.settingsView!.onAction!({ name: 'cancel' }, { values, host })
  await until(() => view().includes('Not open'))
  expect(extension.needs!({ values, host })).toBeUndefined()
})

it('connected through the extension before, switching to Chrome without it keeps Browser on: a line of its own, and the wait has its own Cancel', async () => {
  const storage = tempDir()
  writeFileSync(join(storage, 'chrome-extension.json'), JSON.stringify({ port: 0, token: 'x'.repeat(32), paired: true, everPaired: true }))
  const { chrome, opened } = await setup()
  const { extension } = createBrowserExtension({ relay: { port: 0 }, direct: { installs: [chrome.install], open: (i) => void opened.push(i), pollMs: 10, allowMs: 2000 } })
  const host = { storage: { dir: storage }, refresh: () => {} } as unknown as ExtensionHost
  const values = {}
  await extension.onStart!({ values, host })
  cleanups.push(() => extension.onStop!({ values, host }))
  const view = () => JSON.stringify(extension.settingsView!.render({ values, host }))
  await extension.settingsView!.onAction!({ name: 'useDirect' }, { values, host })
  expect(view()).toContain('"Connect Chrome"')
  expect(extension.needs!({ values, host })).toBe('Click Connect Chrome')
  await extension.settingsView!.onAction!({ name: 'connect' }, { values, host })
  await until(() => view().includes('turn on Allow remote debugging'))
  expect(extension.needs!({ values, host })).toBe('Turn on Chrome’s switch')
  expect(view()).toContain('"Cancel"')
  // Agents still get the browser only once this route has connected.
  expect(extension.instructions!({ tools: true } as never, { values, host } as never)).toBe(NOT_CONNECTED_NOTE)
})

it('connected straight before, switching to the Kothar extension keeps Browser on, with a line of its own', async () => {
  const storage = tempDir()
  writeFileSync(join(storage, 'chrome-direct.json'), JSON.stringify({ everConnected: true }))
  const { chrome, opened } = await setup()
  const { extension } = createBrowserExtension({ relay: { port: 0 }, direct: { installs: [chrome.install], open: (i) => void opened.push(i), pollMs: 10, allowMs: 2000 } })
  const host = { storage: { dir: storage }, refresh: () => {} } as unknown as ExtensionHost
  const values = {}
  await extension.onStart!({ values, host })
  cleanups.push(() => extension.onStop!({ values, host }))
  await extension.settingsView!.onAction!({ name: 'useExtension' }, { values, host })
  await until(() => extension.needs!({ values, host }) !== undefined)
  expect(extension.needs!({ values, host })).toBe('Set up the Kothar extension in Chrome')
})
