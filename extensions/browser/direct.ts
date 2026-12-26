// Agents in the user's own Chrome with no Kothar extension: Chrome's own Remote debugging switch (Chrome 144 and
// later), which the user turns on once at chrome://inspect/#remote-debugging. While it's on, Chrome writes the address
// of its DevTools endpoint to a file named DevToolsActivePort in its user data folder, asks the user "Allow?" when a
// client connects, and shows a bar while it's being controlled. Chrome 136 and later ignore --remote-debugging-port on
// the user's own profile, so this switch is the one way in without an extension.
//
// Kothar holds one connection to Chrome (one "Allow?" per Chrome start), and offers each space the same local DevTools
// endpoint the extension's relay does (relay.ts): http://127.0.0.1:<port>/<token>/<space>, whose WebSocket speaks
// enough of the protocol for Kothar's own client (client.ts) and shows a space only its own tabs. Each of those tabs
// opens in a "Kothar" window of its own, behind the user's work, since only an extension can make a tab group and only
// a new background window keeps Chrome from coming forward. A tab is the space's while it stays in a Kothar window (or
// is a pop-up one of its tabs opened); dragged to another window, it's the user's again.
//
// Kothar never connects in the background: only when the user clicks Connect Chrome, or an agent needs the browser.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { spawn } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { createServer, STATUS_CODES, type Server } from 'node:http'
import { connect as tcp } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { WebSocket, WebSocketServer } from 'ws'
import { CdpClient, replyText, type TargetInfo } from './client.ts'
import { requestParts, type RelayTab } from './relay.ts'
import { endpointRefuses } from './safety.ts'
import { readSaved, save as saveFile } from './saved.ts'

// The first Chrome with the Remote debugging switch on chrome://inspect.
export const MIN_CHROME = 144
export const INSPECT_URL = 'chrome://inspect/#remote-debugging'
export const WINDOW_TITLE = 'Kothar'
// How long a connection may wait for the user to click Allow in Chrome.
const ALLOW_MS = 120_000
// While the user is turning the switch on (after Connect Chrome), how often Chrome's folder is looked at. Local only.
const SETUP_POLL_MS = 1000
const CALL_MS = 30_000

// A Chrome on this computer: its name as the user knows it, its app (to open chrome://inspect in), and its folder.
export type ChromeInstall = { name: string; app: string; dir: string }

// Where each Chrome keeps its user data folder, newest channels last: the first one running wins.
export function chromeInstalls(platform = process.platform, home = homedir(), env: NodeJS.ProcessEnv = process.env): ChromeInstall[] {
  if (platform === 'darwin') {
    const base = join(home, 'Library', 'Application Support')
    return [
      { name: 'Chrome', app: 'Google Chrome', dir: join(base, 'Google', 'Chrome') },
      { name: 'Chrome Beta', app: 'Google Chrome Beta', dir: join(base, 'Google', 'Chrome Beta') },
      { name: 'Chrome Dev', app: 'Google Chrome Dev', dir: join(base, 'Google', 'Chrome Dev') },
      { name: 'Chrome Canary', app: 'Google Chrome Canary', dir: join(base, 'Google', 'Chrome Canary') },
      { name: 'Chromium', app: 'Chromium', dir: join(base, 'Chromium') },
    ]
  }
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA ?? join(home, 'AppData', 'Local')
    return [
      { name: 'Chrome', app: 'chrome', dir: join(local, 'Google', 'Chrome', 'User Data') },
      { name: 'Chrome Beta', app: 'chrome', dir: join(local, 'Google', 'Chrome Beta', 'User Data') },
      { name: 'Chrome Dev', app: 'chrome', dir: join(local, 'Google', 'Chrome Dev', 'User Data') },
      { name: 'Chrome Canary', app: 'chrome', dir: join(local, 'Google', 'Chrome SxS', 'User Data') },
      { name: 'Chromium', app: 'chromium', dir: join(local, 'Chromium', 'User Data') },
    ]
  }
  const config = env.XDG_CONFIG_HOME ?? join(home, '.config')
  return [
    { name: 'Chrome', app: 'google-chrome', dir: join(config, 'google-chrome') },
    { name: 'Chrome Beta', app: 'google-chrome-beta', dir: join(config, 'google-chrome-beta') },
    { name: 'Chrome Dev', app: 'google-chrome-unstable', dir: join(config, 'google-chrome-unstable') },
    { name: 'Chromium', app: 'chromium', dir: join(config, 'chromium') },
  ]
}

// What a Chrome's folder says about it now. 'denied': the computer won't let Kothar read it (macOS asks the user to
// allow Kothar to read other apps' data).
export type Found =
  | { kind: 'listening'; install: ChromeInstall; url: string; version?: number }
  | { kind: 'running'; install: ChromeInstall; version?: number }
  | { kind: 'installed'; install: ChromeInstall; version?: number }
  | { kind: 'denied'; install: ChromeInstall }

const denied = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException)?.code
  return code === 'EPERM' || code === 'EACCES'
}

/** The DevTools address in a DevToolsActivePort file: its port on the first line, the browser's path on the second. */
export function parseActivePort(text: string): string | undefined {
  const [rawPort, path] = text.split('\n').map((line) => line.trim()).filter(Boolean)
  const port = Number(rawPort)
  if (!Number.isInteger(port) || port <= 0 || port > 65535 || !path?.startsWith('/devtools/browser/')) return undefined
  return `ws://127.0.0.1:${port}${path}`
}

/** Chrome's major version from its folder's Last Version file, if it says. */
export function majorVersion(dir: string): number | undefined {
  try {
    const major = Number(readFileSync(join(dir, 'Last Version'), 'utf8').trim().split('.')[0])
    return Number.isInteger(major) && major > 0 ? major : undefined
  } catch {
    return undefined
  }
}

// What one Chrome folder says: its switch on (an address to connect to), running, installed, or nothing.
export function look(install: ChromeInstall): Found | undefined {
  const version = majorVersion(install.dir)
  const v = version === undefined ? {} : { version }
  try {
    const url = parseActivePort(readFileSync(join(install.dir, 'DevToolsActivePort'), 'utf8'))
    if (url) return { kind: 'listening', install, url, ...v }
  } catch (error) {
    if (denied(error)) return { kind: 'denied', install }
  }
  // Chrome holds this link while it runs (macOS and Linux).
  try {
    lstatSync(join(install.dir, 'SingletonLock'))
    return { kind: 'running', install, ...v }
  } catch (error) {
    if (denied(error)) return { kind: 'denied', install }
  }
  try {
    lstatSync(join(install.dir, 'Local State'))
    return { kind: 'installed', install, ...v }
  } catch {
    return undefined
  }
}

// The Chrome to use: one whose switch is on first, then one running, then one installed.
export function findChrome(installs: ChromeInstall[]): Found | undefined {
  const found = installs.map(look).filter((f): f is Found => !!f)
  const rank = { listening: 0, denied: 1, running: 2, installed: 3 }
  return found.sort((a, b) => rank[a.kind] - rank[b.kind])[0]
}

// Whether anything listens at a DevTools address: a DevToolsActivePort file a crashed Chrome left behind points nowhere.
export function listening(url: string, timeoutMs = 2000): Promise<boolean> {
  const { hostname, port } = new URL(url)
  return new Promise((resolve) => {
    const socket = tcp({ host: hostname, port: Number(port) })
    const done = (open: boolean) => {
      socket.destroy()
      resolve(open)
    }
    socket.setTimeout(timeoutMs, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

// Opens a chrome:// page in the user's Chrome; a web page can't link to one. On a Mac, Chrome opens any address it's
// handed (app_controller_mac.mm's openURLs takes chrome:// ones), whether it's running or starts. On Windows and
// Linux, Chrome drops a chrome:// address from its command line (url_util.cc's ValidateLaunchUrlWebUnsafe), so there
// it only brings Chrome up.
export function openInChrome(install: ChromeInstall, url: string, platform = process.platform): void {
  const [command, args] =
    platform === 'darwin'
      ? ['open', ['-a', install.app, url]]
      : platform === 'win32'
        ? ['cmd', ['/c', 'start', '', install.app, url]]
        : [install.app, [url]]
  try {
    const child = spawn(command, args as string[], { detached: true, stdio: 'ignore' })
    child.on('error', () => {})
    child.unref()
  } catch {
    // The page says how to open it by hand.
  }
}

// Opens chrome://inspect at its Remote debugging switch in the user's Chrome.
export const openInspect = (install: ChromeInstall, platform = process.platform) => openInChrome(install, INSPECT_URL, platform)

// Why there's no connection, for agents and the user. Each says what the user does about it.
//  - notSetUp: never connected, and the user hasn't clicked Connect Chrome.
//  - noChrome: no Chrome on this computer.
//  - tooOld: Chrome is older than MIN_CHROME: no switch; the Kothar extension is the way.
//  - denied: the computer won't let Kothar read Chrome's folder.
//  - switchOff: waiting for the user to turn on the switch (after Connect Chrome).
//  - asking: Chrome is asking the user "Allow?".
//  - refused: the user said no to Allow, or closed it.
//  - closed: set up before, and Chrome isn't running with the switch on now.
export type DirectState = 'connected' | 'notSetUp' | 'noChrome' | 'tooOld' | 'denied' | 'switchOff' | 'asking' | 'refused' | 'closed'

export function directWhyNot(state: DirectState | 'off'): string {
  switch (state) {
    case 'off':
      return "Browser is off. Ask the user to turn it on and connect Chrome in Kothar's Settings → Browser."
    case 'notSetUp':
    case 'switchOff':
      return "Chrome isn't connected to Kothar yet. Ask the user to connect it once in Kothar's Settings → Browser."
    case 'noChrome':
      return "There's no Google Chrome on this computer. Ask the user to install it, then connect it in Kothar's Settings → Browser."
    case 'tooOld':
      return `The user's Chrome is older than version ${MIN_CHROME}. Ask them to update Chrome, or set up the Kothar extension in Kothar's Settings → Browser.`
    case 'denied':
      return "Kothar isn't allowed to read Chrome's folder. Ask the user to allow Kothar under Files & Folders in the Mac's Privacy & Security settings, then try again."
    case 'asking':
      return 'Chrome is asking the user to Allow Kothar. Ask them to click Allow in Chrome, then try again.'
    case 'refused':
      return "Chrome wasn't allowed to connect. Ask the user to click Connect Chrome in Kothar's Settings → Browser and click Allow in Chrome."
    case 'connected':
      return 'Chrome is connected.'
    default:
      return "Chrome isn't open, or its Remote debugging switch is off. Ask the user to open Chrome (or turn the switch back on at chrome://inspect/#remote-debugging)."
  }
}

export type Direct = {
  readonly connected: boolean
  readonly state: DirectState
  // Whether Chrome has ever connected this way (kept across restarts): agents get the browser from then on.
  readonly everConnected: boolean
  // The Chrome it found (or connected to), for Settings to name and open.
  readonly chrome: Found | undefined
  // Connect Chrome: opens chrome://inspect for the switch, then connects as soon as it's on.
  begin(): void
  // Stop waiting for the switch (Settings: Cancel).
  cancel(): void
  // Connects if Chrome's switch is on, waiting up to ms for the user to Allow; true once connected.
  connection(ms: number): Promise<boolean>
  cdpUrl(spaceId: string): string
  focus(spaceId: string, targetId?: string): Promise<boolean>
  tabs(spaceId: string): Promise<RelayTab[]>
  close(): Promise<void>
}

export type DirectOptions = {
  // Where Kothar keeps what it knows: whether Chrome ever connected, Kothar's windows and whose each tab is.
  stateFile: string
  installs?: ChromeInstall[]
  nameOf?: (spaceId: string) => string | undefined
  onChange?: () => void
  // Opens chrome://inspect (tests: records it).
  open?: (install: ChromeInstall) => void
  // How often Chrome's folder is looked at while the user turns the switch on (tests: shorter).
  pollMs?: number
  allowMs?: number
  callMs?: number
}

type Saved = { everConnected?: boolean; windows?: number[]; owners?: Record<string, string>; popups?: string[] }
const isWhole = ({ windows, owners, popups }: Record<string, unknown>) =>
  [windows, popups].every((list) => list === undefined || Array.isArray(list)) && (owners === undefined || (typeof owners === 'object' && owners !== null))
/** What's kept of the direct route. It's first written once Chrome connected, so a file that's no use still says that. */
export const readDirectSaved = (file: string): { value: Saved; readable: boolean } => {
  const saved = readSaved<Saved>(file, isWhole)
  if (saved.is === 'read') return { value: saved.value, readable: true }
  return { value: saved.is === 'missing' ? {} : { everConnected: true }, readable: saved.is !== 'unreadable' }
}

const same = (a: string, b: string) => {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

type Tab = { targetId: string; space: string; sessionId?: string; attaching?: Promise<string>; info: TargetInfo; children: Set<string>; popup: boolean }
type Client = { ws: WebSocket; space: string; autoAttach: boolean }

// ws's WebSocket, as client.ts takes one: it sends no Origin, which Chrome requires of a DevTools client it wasn't told of.
// No compression: the connection never leaves the computer, and Chrome deflating a heavy page's 12-15 MB tree cost
// 60-90 ms a read (bench/browser, kothar-ci) to save bytes nobody pays for.
const NoOriginSocket = class extends WebSocket {
  constructor(url: string) {
    super(url, { perMessageDeflate: false })
  }
} as unknown as new (url: string) => globalThis.WebSocket

export async function startDirect(options: DirectOptions): Promise<Direct> {
  const installs = options.installs ?? chromeInstalls()
  let everConnected = false
  // Kothar's windows in Chrome, and whose each tab is (target ids last while Chrome runs).
  const windows = new Set<number>()
  const owners = new Map<string, string>()
  const popups = new Set<string>()
  // Whether the file was read: until it could be, it's tried again as Chrome connects, and never written over.
  let loaded = false
  const load = () => {
    const { value, readable } = readDirectSaved(options.stateFile)
    loaded = readable
    everConnected ||= value.everConnected === true
    for (const id of value.windows ?? []) windows.add(id)
    for (const [target, space] of Object.entries(value.owners ?? {})) owners.set(target, space)
    for (const id of value.popups ?? []) popups.add(id)
  }
  load()
  const cdpToken = randomBytes(18).toString('base64url')
  const callMs = options.callMs ?? CALL_MS

  let chrome: Found | undefined = findChrome(installs)
  // Chrome's connection, set only once setup is done (tabs and windows restored and saved): until then it's
  // `pending`, and Kothar isn't 'connected', so nothing uses it half-set-up.
  let upstream: CdpClient | undefined
  let pending: CdpClient | undefined
  let connecting: Promise<boolean> | undefined
  let asking = false
  let refused = false
  let settingUp = false
  let poll: ReturnType<typeof setTimeout> | undefined
  let closed = false
  // Live tabs Kothar owns, by target id.
  const tabs = new Map<string, Tab>()
  const clients = new Set<Client>()

  const changed = () => options.onChange?.()
  const save = () => {
    if (!loaded) return
    const body: Saved = { ...(everConnected && { everConnected }), windows: [...windows], owners: Object.fromEntries(owners), popups: [...popups] }
    try {
      saveFile(options.stateFile, body, isWhole)
    } catch {
      // The tabs work without it: at worst the next start doesn't know them.
    }
  }

  const state = (): DirectState => {
    if (upstream && !upstream.closed) return 'connected'
    if (asking) return 'asking'
    if (refused) return 'refused'
    if (!chrome) return 'noChrome'
    if (chrome.kind === 'denied') return 'denied'
    if (chrome.version !== undefined && chrome.version < MIN_CHROME) return 'tooOld'
    if (settingUp) return 'switchOff'
    return everConnected ? 'closed' : 'notSetUp'
  }

  const toClient = (client: Client, message: object) => {
    if (client.ws.readyState === WebSocket.OPEN) client.ws.send(JSON.stringify(message))
  }
  const toSpace = (space: string, message: object) => {
    for (const client of clients) if (client.space === space && client.autoAttach) toClient(client, message)
  }
  const attachedFor = (tab: Tab) => ({
    method: 'Target.attachedToTarget',
    params: { sessionId: tab.sessionId, targetInfo: { ...tab.info, attached: true }, waitingForDebugger: false },
  })

  const own = (targetId: string, space: string, info: TargetInfo, popup = false) => {
    owners.set(targetId, space)
    if (popup) popups.add(targetId)
    const tab: Tab = { targetId, space, info, children: new Set(), popup }
    tabs.set(targetId, tab)
    save()
    return tab
  }

  // A tab leaves Kothar's hands: closed, or moved out of Kothar's windows. Its space's clients hear it's gone.
  const disown = (targetId: string, detach = true) => {
    const tab = tabs.get(targetId)
    tabs.delete(targetId)
    const had = owners.delete(targetId)
    popups.delete(targetId)
    if (had) save()
    if (!tab) return
    if (detach && tab.sessionId) void upstream?.send('Target.detachFromTarget', { sessionId: tab.sessionId }).catch(() => {})
    if (tab.sessionId) toSpace(tab.space, { method: 'Target.detachedFromTarget', params: { sessionId: tab.sessionId, targetId } })
  }

  const attach = (tab: Tab): Promise<string> => {
    if (tab.sessionId) return Promise.resolve(tab.sessionId)
    tab.attaching ??= upstream!
      .send<{ sessionId: string }>('Target.attachToTarget', { targetId: tab.targetId, flatten: true }, undefined, callMs)
      .then(({ sessionId }) => {
        tab.sessionId = sessionId
        toSpace(tab.space, attachedFor(tab))
        return sessionId
      })
      .finally(() => (tab.attaching = undefined))
    return tab.attaching
  }

  const windowOf = (targetId: string, c: CdpClient = upstream!) =>
    c.send<{ windowId: number }>('Browser.getWindowForTarget', { targetId }, undefined, 5000).then(
      ({ windowId }) => windowId,
      () => undefined,
    )

  // Drops the space's tabs the user moved out of Kothar's windows: those are theirs again.
  const keepInPlace = async (space: string) => {
    const mine = [...tabs.values()].filter((t) => t.space === space && !t.popup)
    await Promise.all(
      mine.map(async (tab) => {
        const at = await windowOf(tab.targetId)
        if (at !== undefined && !windows.has(at)) disown(tab.targetId)
      }),
    )
  }

  const spaceTabs = (space: string) => [...tabs.values()].filter((t) => t.space === space)

  // A tab for the space, in a Kothar window of its own, opened behind the user's work. CDP can't name the window a new
  // tab opens in (it picks the one the user last used), and every way of adding a tab to Kothar's window from its page
  // (window.open, a command-click) brings Chrome to the front on macOS, measured on Chrome 159: only a new window made
  // in the background stays behind. So each tab gets one; it closes with its tab.
  const createTab = async (space: string, url: string): Promise<Tab> => {
    const c = upstream!
    const { targetId } = await c.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank', newWindow: true, background: true, focus: false }, undefined, callMs)
    const at = await windowOf(targetId)
    if (at !== undefined) windows.add(at)
    const info = (await c.send<{ targetInfo: TargetInfo }>('Target.getTargetInfo', { targetId }).catch(() => undefined))?.targetInfo ?? {
      targetId,
      type: 'page',
      url: 'about:blank',
      title: '',
    }
    const tab = tabs.get(targetId) ?? own(targetId, space, info)
    tab.space = space
    owners.set(targetId, space)
    save()
    const sessionId = await attach(tab)
    if (url && url !== 'about:blank') await c.send('Page.navigate', { url }, sessionId).catch(() => {})
    return tab
  }

  const tabBySession = (sessionId: string) => {
    for (const tab of tabs.values()) if (tab.sessionId === sessionId || tab.children.has(sessionId)) return tab
    return undefined
  }

  // Chrome's events: tabs coming and going, and every event of the tabs Kothar attached to, to their space.
  const wire = (c: CdpClient) => {
    c.on('*', ({ method, params }: { method: string; params: any }, sessionId) => {
      if (sessionId) {
        const tab = tabBySession(sessionId)
        if (!tab) return
        if (method === 'Target.attachedToTarget' && params.sessionId) tab.children.add(params.sessionId)
        if (method === 'Target.detachedFromTarget' && params.sessionId) tab.children.delete(params.sessionId)
        toSpace(tab.space, { sessionId, method, params })
        return
      }
      switch (method) {
        case 'Target.targetCreated': {
          // A tab or pop-up one of Kothar's tabs opened is its space's too, as with the extension's group. It's taken in
          // quietly: attached only, never activated or moved. A sized window.open comes here as a tab in the opener's
          // window, not a window of its own (QUIET_SCRIPT drops its features).
          const info = params.targetInfo as TargetInfo
          const opener = typeof info.openerId === 'string' ? tabs.get(info.openerId) : undefined
          if (!opener || info.type !== 'page' || tabs.has(info.targetId)) return
          const tab = own(info.targetId, opener.space, info, true)
          // While setup runs there's no upstream yet: the tab is attached when its space's client asks.
          if (upstream && [...clients].some((cl) => cl.space === tab.space && cl.autoAttach)) void attach(tab).catch(() => {})
          return
        }
        case 'Target.targetInfoChanged': {
          const info = params.targetInfo as TargetInfo
          const tab = tabs.get(info.targetId)
          if (!tab) return
          tab.info = { ...tab.info, ...info }
          toSpace(tab.space, { method, params })
          return
        }
        case 'Target.targetDestroyed':
          return disown(params.targetId, false)
        case 'Target.detachedFromTarget': {
          for (const tab of tabs.values()) {
            if (tab.sessionId !== params.sessionId) continue
            toSpace(tab.space, { method, params: { sessionId: tab.sessionId, targetId: tab.targetId } })
            tab.sessionId = undefined
          }
        }
      }
    })
    c.onClose(() => {
      if (upstream !== c) return
      upstream = undefined
      tabs.clear()
      // Every space's connection closes; the next browser call connects again (and Chrome asks Allow again).
      for (const client of clients) client.ws.close(1011, 'Chrome disconnected')
      chrome = findChrome(installs)
      changed()
    })
  }

  // Connects to the Chrome whose switch is on: Chrome asks the user Allow, and this waits for them.
  const connectNow = async (): Promise<boolean> => {
    if (!loaded) load()
    chrome = findChrome(installs)
    if (chrome?.kind !== 'listening') return false
    // Left by a Chrome that crashed: as good as off.
    if (!(await listening(chrome.url))) return false
    asking = true
    refused = false
    changed()
    let c: CdpClient
    try {
      c = await CdpClient.connect(chrome.url, { connectMs: options.allowMs ?? ALLOW_MS, callMs, socket: NoOriginSocket })
    } catch {
      asking = false
      // Chrome is there and listening, so it turned the connection down: the user said no, or closed the prompt.
      chrome = findChrome(installs)
      refused = chrome?.kind === 'listening' && (await listening(chrome.url))
      // Asked once: Kothar never asks again by itself, only when the user clicks Try again or an agent needs Chrome.
      if (refused) {
        settingUp = false
        clearTimeout(poll)
      }
      changed()
      return false
    }
    // Allowed: 'asking' lasts until setup is done, so the state never shows 'connected' before then.
    if (closed) {
      asking = false
      c.close()
      return false
    }
    pending = c
    wire(c)
    try {
      await c.send('Target.setDiscoverTargets', { discover: true })
      const { targetInfos } = await c.send<{ targetInfos: TargetInfo[] }>('Target.getTargets')
      const live = new Map(targetInfos.map((t) => [t.targetId, t]))
      // Tabs from before this connection: still Kothar's while they're open (target ids end with Chrome).
      for (const [targetId, space] of [...owners]) {
        const info = live.get(targetId)
        if (info) tabs.set(targetId, { targetId, space, info, children: new Set(), popup: popups.has(targetId) })
        else {
          owners.delete(targetId)
          popups.delete(targetId)
        }
      }
      const open = new Set((await Promise.all([...tabs.keys()].map((t) => windowOf(t, c)))).filter((w): w is number => w !== undefined))
      for (const w of [...windows]) if (!open.has(w)) windows.delete(w)
    } catch {
      // Chrome went as it connected: checked just below.
    }
    pending = undefined
    asking = false
    // Chrome went while it was being set up, or Kothar is closing: not connected, and nothing left half-done.
    if (c.closed || closed) {
      c.close()
      tabs.clear()
      chrome = findChrome(installs)
      changed()
      return false
    }
    upstream = c
    everConnected = true
    refused = false
    settingUp = false
    clearTimeout(poll)
    save()
    changed()
    return true
  }

  const connect = () => {
    if (upstream && !upstream.closed) return Promise.resolve(true)
    connecting ??= connectNow().finally(() => (connecting = undefined))
    return connecting
  }

  // While the user turns the switch on: look at Chrome's folder now and then, and connect once it's on.
  const watch = () => {
    clearTimeout(poll)
    if (!settingUp || closed) return
    poll = setTimeout(async () => {
      const before = state()
      chrome = findChrome(installs)
      if (chrome?.kind === 'listening' && !connecting) await connect()
      else if (state() !== before) changed()
      watch()
    }, options.pollMs ?? SETUP_POLL_MS)
    poll.unref?.()
  }

  // A DevTools call from a space's client.
  const handle = async (client: Client, method: string, params: any, sessionId?: string): Promise<unknown> => {
    if (endpointRefuses(method, !!sessionId)) throw new Error(`${method} isn't allowed in your own Chrome`)
    const c = upstream
    if (!c) throw new Error(directWhyNot(state()))
    const space = client.space
    if (!sessionId) {
      switch (method) {
        case 'Browser.getVersion':
          return await c.send('Browser.getVersion')
        case 'Browser.setDownloadBehavior':
        case 'Target.setDiscoverTargets':
          return {}
        case 'Target.getBrowserContexts':
          return { browserContextIds: [] }
        case 'Target.getTargetInfo':
          return { targetInfo: { targetId: 'kothar-browser', type: 'browser', title: '', url: '', attached: true } }
        case 'Target.setAutoAttach': {
          client.autoAttach = true
          await keepInPlace(space)
          await Promise.all(
            spaceTabs(space).map((tab) => (tab.sessionId ? void toClient(client, attachedFor(tab)) : attach(tab).catch(() => {}))),
          )
          return {}
        }
        case 'Target.createTarget': {
          const tab = await createTab(space, typeof params?.url === 'string' ? params.url : 'about:blank')
          return { targetId: tab.targetId }
        }
        case 'Target.closeTarget': {
          const tab = tabs.get(String(params?.targetId ?? ''))
          if (!tab || tab.space !== space) throw new Error('No such tab in this space')
          await c.send('Target.closeTarget', { targetId: tab.targetId })
          return { success: true }
        }
        case 'Target.activateTarget':
          // Only the user brings a tab forward (show_browser, Show tab): never an agent's call.
          throw new Error("Agents' tabs stay behind the user's work: show_browser shows one when the user asks")
      }
      throw new Error(`${method} needs a tab's session`)
    }
    const tab = tabBySession(sessionId)
    if (!tab || tab.space !== space) throw new Error(`No tab in this space for session ${sessionId}`)
    if (method === 'Target.getTargetInfo' && sessionId === tab.sessionId) return { targetInfo: tab.info }
    // The extension's own calls: Chrome sends every event of an attached tab anyway.
    if (method.startsWith('Kothar.')) return {}
    // Passed on as Chrome sent it, unparsed (RawResult).
    return await c.sendRaw(method, params ?? {}, sessionId)
  }

  const onClient = (ws: WebSocket, space: string) => {
    const client: Client = { ws, space, autoAttach: false }
    clients.add(client)
    ws.on('message', async (data) => {
      let message: { id: number; method: string; params?: unknown; sessionId?: string }
      try {
        message = JSON.parse(String(data))
      } catch {
        return
      }
      try {
        const result = await handle(client, message.method, message.params, message.sessionId)
        if (client.ws.readyState === WebSocket.OPEN) client.ws.send(replyText(message.id, message.sessionId || undefined, result))
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error)
        toClient(client, { id: message.id, ...(message.sessionId && { sessionId: message.sessionId }), error: { code: -32000, message: text } })
      }
    })
    ws.on('close', () => clients.delete(client))
    ws.on('error', () => {})
  }

  let port = 0
  const server: Server = createServer((request, response) => {
    const asked = requestParts(request)
    if (!asked) return void response.writeHead(400).end()
    const [given, spaceId, ...rest] = asked.segments
    const path = rest.join('/')
    if (!given || !same(given, cdpToken) || !spaceId || !/^json(\/(version|list))?$/.test(path)) return void response.writeHead(404).end()
    // A web page could make this request; Kothar's own client sends no Origin.
    if (request.headers.origin) return void response.writeHead(403).end()
    if (!upstream) return void response.writeHead(503, { 'content-type': 'text/plain' }).end(directWhyNot(state()))
    const body =
      path === 'json/version'
        ? { Browser: 'Chrome/Kothar-Direct', 'Protocol-Version': '1.3', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/${encodeURIComponent(given)}/${encodeURIComponent(spaceId)}/cdp` }
        : []
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  })
  const wss = new WebSocketServer({ noServer: true })
  server.on('upgrade', (request, socket, head) => {
    const refuse = (status: number) => {
      socket.write(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\n\r\n`)
      socket.destroy()
    }
    const asked = requestParts(request)
    if (!asked) return refuse(400)
    const [given, spaceId, last, ...rest] = asked.segments
    if (rest.length || last !== 'cdp' || !given || !same(given, cdpToken) || !spaceId) return refuse(404)
    if (request.headers.origin) return refuse(403)
    if (!upstream) return refuse(404)
    wss.handleUpgrade(request, socket, head, (ws) => onClient(ws, spaceId))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      port = (server.address() as { port: number }).port
      resolve()
    })
  })

  return {
    get connected() {
      return !!upstream && !upstream.closed
    },
    get state() {
      return state()
    },
    get everConnected() {
      return everConnected
    },
    get chrome() {
      return chrome
    },
    begin() {
      chrome = findChrome(installs)
      refused = false
      if (upstream && !upstream.closed) return changed()
      settingUp = true
      changed()
      if (chrome?.kind === 'listening') void connect()
      else if (chrome && chrome.kind !== 'denied') (options.open ?? openInspect)(chrome.install)
      watch()
    },
    cancel() {
      settingUp = false
      clearTimeout(poll)
      changed()
    },
    async connection(ms) {
      if (upstream && !upstream.closed) return true
      let timer: ReturnType<typeof setTimeout> | undefined
      const out = new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), ms)))
      try {
        return await Promise.race([connect(), out])
      } finally {
        clearTimeout(timer)
      }
    },
    cdpUrl: (spaceId) => `http://127.0.0.1:${port}/${cdpToken}/${encodeURIComponent(spaceId)}`,
    async focus(spaceId, targetId) {
      const c = upstream
      if (!c) throw new Error(directWhyNot(state()))
      await keepInPlace(spaceId)
      const mine = spaceTabs(spaceId)
      const pick = mine.find((t) => t.targetId === targetId) ?? mine[0]
      if (!pick) return false
      await c.send('Target.activateTarget', { targetId: pick.targetId })
      return true
    },
    async tabs(spaceId) {
      if (!upstream) throw new Error(directWhyNot(state()))
      await keepInPlace(spaceId)
      const { targetInfos } = await upstream.send<{ targetInfos: TargetInfo[] }>('Target.getTargets')
      const live = new Map(targetInfos.map((t) => [t.targetId, t]))
      return spaceTabs(spaceId).map((tab) => {
        const info = live.get(tab.targetId) ?? tab.info
        return { url: info.url ?? '', title: info.title ?? '', active: false, ...(tab.popup && { popup: true }) }
      })
    },
    close: () =>
      new Promise<void>((resolve) => {
        closed = true
        clearTimeout(poll)
        const c = upstream
        upstream = undefined
        c?.close()
        pending?.close()
        for (const client of wss.clients) client.terminate()
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}
