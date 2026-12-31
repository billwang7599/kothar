// Agents in the user's own Chrome, through the Kothar Chrome extension (chrome-extension/). One local server, on
// 127.0.0.1 only, with two kinds of connection:
//
// - The extension's, at ws://127.0.0.1:<port>/extension?token=<token>. The token is the one in the pairing code the
//   user pasted into the extension (Settings → Browser shows it), and the Origin must be the extension's
//   own chrome-extension:// address, so no web page can connect even if it learned the code. One at a time: a newer
//   one replaces the old.
// - Kothar's own CDP client's (client.ts), one per space, at the endpoint in cdp-endpoint.ts. Its WebSocket speaks
//   enough of a browser's DevTools protocol to drive the space's tabs: its tabs in the one Kothar tab group, each
//   driven with chrome.debugger in the extension. Calls that would read, change or end the user's own browser (every
//   cookie, closing it, new profiles) are refused (safety.ts).
//
// The model follows Playwright's extension relay (playwright-core's cdpRelay and browserModel), with the one tab group
// (each tab a space's) and pairing of Kothar's own.
import { randomBytes, createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { type Client, createCdpEndpoint, type OtherConnection, same } from './cdp-endpoint.ts'
import { RawResult, resultText } from './client.ts'
import { readSaved, save as saveFile } from './saved.ts'
import { UNSEEN } from './tab-tidy.ts'

// The Kothar Chrome extension as it ships with Kothar.
export const EXTENSION_DIR = fileURLToPath(new URL('./chrome-extension', import.meta.url))

// The folder Chrome loads it from (Load unpacked), in Browser's own folder (host.storage.dir): the same place the
// Browser wrote it when it was a Marketplace extension, so a Chrome that loaded it from there keeps it, and it lives
// through app updates.
export const chromeExtensionDir = (storageDir: string) => join(storageDir, 'chrome-extension')

/** Writes this release's Chrome extension into dir, leaving files that already match alone, and returns dir. */
export function writeChromeExtension(dir: string, from = EXTENSION_DIR): string {
  mkdirSync(dir, { recursive: true })
  for (const name of readdirSync(from)) {
    // Types for the tests, not for Chrome.
    if (name.endsWith('.d.ts')) continue
    const text = readFileSync(join(from, name), 'utf8')
    const file = join(dir, name)
    let now: string | undefined
    try {
      now = readFileSync(file, 'utf8')
    } catch {
      // Not there yet.
    }
    if (now !== text) writeFileSync(file, text)
  }
  return dir
}
// A port of its own, so the pairing code stays the same across Kothar's restarts. Once Chrome has paired on a port,
// Kothar keeps it: if something else holds it at start, Kothar tries it again every few seconds (PORT_RETRY_MS) rather
// than moving, since the paired extension only knows that one. Before any pairing, another is picked if it's taken.
export const DEFAULT_PORT = 41751
const PORT_RETRY_MS = 3000
const CALL_MS = 15_000

// The extension's id comes from the key in its manifest, so it's the same wherever it's loaded unpacked from.
export function extensionId(manifest = readFileSync(`${EXTENSION_DIR}/manifest.json`, 'utf8')): string {
  const { key } = JSON.parse(manifest) as { key: string }
  const hex = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32)
  return [...hex].map((h) => String.fromCharCode(97 + parseInt(h, 16))).join('')
}

// Why Chrome isn't there, as agents and the user hear it: each case says what the user does about it.
//  - off: Browser is turned off.
//  - unpaired: Chrome was never connected.
//  - newCode: it was, but the user made a new pairing code since, so the extension in Chrome holds the old one.
//  - closed: it's paired, and Chrome isn't running or has no window, or the extension in it lost its connection. The
//    next browser call opens Chrome (launch.ts); launchFailed says why when that didn't help.
//  - portBusy: another app, or another copy of Kothar, holds the port Chrome connects to.
export type RelayState = 'connected' | 'unpaired' | 'newCode' | 'closed' | 'portBusy'
export function notConnected(state: RelayState | 'off', port = DEFAULT_PORT): string {
  switch (state) {
    case 'off':
      return "Browser is off. Ask the user to turn it on and connect Chrome in Kothar's Settings → Browser."
    case 'unpaired':
      return "Chrome isn't connected to Kothar yet. Ask the user to connect it once in Kothar's Settings → Browser."
    case 'newCode':
      return (
        'Kothar has a new pairing code, so Chrome is disconnected until it gets it. Ask the user to paste the code from ' +
        "Kothar's Settings → Browser into the Kothar extension in Chrome."
      )
    case 'portBusy':
      return (
        `Another app, or another copy of Kothar, is using port ${port}, which Chrome connects to Kothar on. Ask the user ` +
        "to quit it; Chrome then reconnects on its own (Kothar's Settings → Browser says when)."
      )
    default:
      return "Chrome isn't connected to Kothar now. Try again: Kothar opens Chrome by itself when a browser tool needs it."
  }
}
// Why Chrome still isn't there after Kothar opened it for a browser call:
//  - noChrome: none found on this computer.
//  - notStarted: it couldn't be started.
//  - noAnswer: it's open, but the Kothar extension in it didn't connect (turned off, removed or stuck).
export type LaunchFailure = 'noChrome' | 'notStarted' | 'noAnswer'
export function launchFailed(why: LaunchFailure): string {
  switch (why) {
    case 'noChrome':
      return "Kothar couldn't find Chrome on this computer to open it. Ask the user to open the Chrome they connected, or to connect one in Kothar's Settings → Browser."
    case 'notStarted':
      return "Kothar tried to open Chrome, but it didn't start. Ask the user to open it: it then connects on its own."
    case 'noAnswer':
      return (
        "Kothar opened Chrome, but the Kothar extension in it didn't connect. Ask the user to check that it's on at " +
        "chrome://extensions and click its reload button there, or to use Set up again in Kothar's Settings → Browser."
      )
  }
}
// The extension's connection was refused for its token: the user made a new code. Closed with this, not a 401, so the
// extension can tell it from Kothar not running (a WebSocket never sees an HTTP status).
export const WRONG_CODE = 4001
// A call only the relay answers, on a tab's session: { on } turns passing on all its events on or off.
export const ALL_EVENTS = 'Kothar.allEvents'
// Another, on a tab's session: { methods } adds these events to the ones passed on for the tab, for as long as it's
// attached (browser_console and browser_network, once an agent asks for them).
export const WATCH_EVENTS = 'Kothar.watchEvents'
// And two more: the tab is detached from, and attached to again (let-go.ts).
export const LET_GO = 'Kothar.letGo'
export const TAKE_UP = 'Kothar.takeUp'

// popup: a pop-up window's tab (a sign-in), which Chrome keeps outside the tab group.
export type RelayTab = { url: string; title: string; active: boolean; popup?: boolean }

export type Relay = {
  readonly port: number
  readonly connected: boolean
  // The connected Chrome extension's protocol (agent.js PROTOCOL), from its hello; 0 while it hasn't said.
  readonly protocol: number
  // Its manifest version, from its hello (none from a copy older than 1.2), and whether it can reload itself.
  readonly version: string | undefined
  readonly canReload: boolean
  // Asks the connected extension to reload itself, so Chrome loads the files Kothar wrote to its folder.
  reload(): Promise<void>
  // Whether an extension has ever connected with this pairing (kept across restarts): it reconnects on its own.
  readonly paired: boolean
  // Whether Chrome has ever connected, with this code or an older one (kept across restarts).
  readonly everPaired: boolean
  // Why there's no connection, or connected.
  readonly state: RelayState
  // Resolves true once an extension is connected, or false after ms.
  connection(ms: number): Promise<boolean>
  // What the user pastes into the extension: KOTHAR:<port>:<token>.
  readonly code: string
  // A new token: the paired extension is dropped until it's given the new code.
  repair(): void
  // Moves to a free port now, for when the paired one stays busy: Chrome needs the new code.
  movePort(): Promise<void>
  cdpUrl(spaceId: string): string
  // Brings the space's group in front, with this tab (a target id) showing if it's given and still the space's;
  // false when there's no group yet.
  focus(spaceId: string, targetId?: string): Promise<boolean>
  tabs(spaceId: string): Promise<RelayTab[]>
  close(): Promise<void>
}

export type RelayOptions = {
  // Where the port and token are kept, so pairing survives restarts.
  stateFile: string
  // The pairing code kept elsewhere (native.ts codeGiven), for when the file can't be used: Chrome still holds that code,
  // so it's as if nothing happened. onLost: the file was damaged and there was none, so there's a new code to pair with.
  otherCopy?: () => string | undefined
  onLost?: () => void
  port?: number
  // The Origin the extension's connection must have; its chrome-extension:// address by default.
  origin?: string
  nameOf?: (spaceId: string) => string | undefined
  onChange?: () => void
  callMs?: number
  // How often a busy paired port is tried again (tests: shorter).
  portRetryMs?: number
}

// away: Kothar let go of the tab (let-go.ts): it's the space's as before, but nothing is attached to it.
type TabState = { tabId: number; sessionId: string; targetInfo: Record<string, unknown>; children: Set<string>; away?: boolean }
type SpaceState = { tabs: Map<number, TabState>; attaching: Map<number, Promise<TabState>> }
type Pending = { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout>; raw?: boolean }

type RelaySaved = { port?: number; token?: string; paired?: boolean; everPaired?: boolean }
const isWhole = ({ port, token }: Record<string, unknown>) => typeof token === 'string' && token !== '' && (port === undefined || typeof port === 'number')
/** The relay's own file, as it's kept. */
export const readRelaySaved = (file: string) => readSaved<RelaySaved>(file, isWhole)

// The pairing to start with. A file that can't be read just now, with no other copy, throws: starting without its token
// would turn the paired Chrome away and make it forget its code.
const startingState = ({ stateFile, otherCopy, onLost }: RelayOptions): RelaySaved => {
  const saved = readRelaySaved(stateFile)
  if (saved.is === 'read') return saved.value
  if (saved.is === 'missing') return {}
  const [, port, token] = /^KOTHAR:(\d+):([\w-]+)$/.exec(otherCopy?.() ?? '') ?? []
  if (token) return { port: Number(port), token, paired: true, everPaired: true }
  if (saved.is === 'unreadable') throw new Error(`Kothar can't read ${stateFile} just now`)
  onLost?.()
  return {}
}

export async function startRelay(options: RelayOptions): Promise<Relay> {
  const saved = startingState(options)
  let token = saved.token ?? randomBytes(24).toString('base64url')
  const origin = options.origin ?? `chrome-extension://${extensionId()}`
  const callMs = options.callMs ?? CALL_MS
  const spaces = new Map<string, SpaceState>()
  let extension: WebSocket | undefined
  let protocol = 0
  let version: string | undefined
  let canReload = false
  let paired = saved.paired === true
  // Whether Chrome has ever connected (kept across restarts), even with a code since replaced.
  let everPaired = saved.everPaired === true || paired
  // Whether something else holds the port Chrome is paired on, so Kothar isn't listening yet.
  let portBusy = false
  const state = (): RelayState =>
    extension && extension.readyState === WebSocket.OPEN
      ? 'connected'
      : portBusy
        ? 'portBusy'
        : paired
          ? 'closed'
          : everPaired
            ? 'newCode'
            : 'unpaired'
  // Callers waiting for the extension to connect.
  const waiting = new Set<() => void>()
  let nextId = 0
  const pending = new Map<number, Pending>()

  const spaceOf = (id: string) => {
    let space = spaces.get(id)
    if (!space) spaces.set(id, (space = { tabs: new Map(), attaching: new Map() }))
    return space
  }

  // A call to the extension, answered or timed out. raw: its result as the extension sent it, unparsed (RawResult), for
  // a DevTools call only passed on to the space's client.
  const call = <T = any>(method: string, params: Record<string, unknown>, raw = false): Promise<T> => {
    const ws = extension
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error(notConnected(state(), port)))
    const id = ++nextId
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`Chrome didn't answer ${method} in time`))
      }, callMs)
      pending.set(id, { resolve, reject, timer, ...(raw && { raw }) })
      ws.send(JSON.stringify({ id, method, params }))
    })
  }

  const attachedFor = (tab: TabState) => ({
    method: 'Target.attachedToTarget',
    params: { sessionId: tab.sessionId, targetInfo: { ...tab.targetInfo, attached: true, ...(tab.away && { kotharAway: true }) }, waitingForDebugger: false },
  })

  // The space's tab from now on, its clients told. opener: the space's tab that opened it, if one did.
  const add = (spaceId: string, tabId: number, targetInfo: Record<string, unknown>, opener?: number, away = false): TabState => {
    const space = spaceOf(spaceId)
    const kotharOpener = space.tabs.get(opener ?? -1)?.targetInfo.targetId
    const tab: TabState = { tabId, sessionId: `kothar-tab-${tabId}`, targetInfo: { ...targetInfo, ...(kotharOpener !== undefined && { kotharOpener }) }, children: new Set(), away }
    space.tabs.set(tabId, tab)
    endpoint.sendToSpace(spaceId, attachedFor(tab))
    return tab
  }

  const attach = (spaceId: string, tabId: number, opener?: number): Promise<TabState> => {
    const space = spaceOf(spaceId)
    const known = space.tabs.get(tabId)
    if (known) return Promise.resolve(known)
    let attaching = space.attaching.get(tabId)
    if (attaching) return attaching
    attaching = call<{ targetInfo: Record<string, unknown> }>('attach', { space: spaceId, tabId })
      .then(({ targetInfo }) => add(spaceId, tabId, targetInfo, opener))
      .finally(() => space.attaching.delete(tabId))
    space.attaching.set(tabId, attaching)
    return attaching
  }

  const drop = (spaceId: string, tabId: number) => {
    const space = spaces.get(spaceId)
    const tab = space?.tabs.get(tabId)
    if (!space || !tab) return
    space.tabs.delete(tabId)
    endpoint.sendToSpace(spaceId, {
      method: 'Target.detachedFromTarget',
      params: { sessionId: tab.sessionId, targetId: tab.targetInfo.targetId },
    })
  }

  const tabNamed = (space: SpaceState, targetId: unknown) => [...space.tabs.values()].find((t) => t.targetInfo.targetId === targetId)

  const findTab = (tabId: number): [string, TabState] | undefined => {
    for (const [id, space] of spaces) {
      const tab = space.tabs.get(tabId)
      if (tab) return [id, tab]
    }
    return undefined
  }

  const onExtensionMessage = (data: string) => {
    if (data.startsWith('{"id":')) {
      const id = Number(data.slice(6, data.indexOf(',', 6)))
      const call = pending.get(id)
      const text = call?.raw ? resultText(data, id) : undefined
      if (text !== undefined && call) {
        pending.delete(id)
        clearTimeout(call.timer)
        call.resolve(new RawResult(text))
        return
      }
    }
    let message: { id?: number; result?: unknown; error?: { message?: string }; method?: string; params?: any }
    try {
      message = JSON.parse(data)
    } catch {
      return
    }
    // Reading null's fields would throw with nobody to catch it, and end the core.
    if (typeof message !== 'object' || message === null) return
    if (message.id !== undefined) {
      const call = pending.get(message.id)
      if (!call) return
      pending.delete(message.id)
      clearTimeout(call.timer)
      if (message.error) call.reject(new Error(message.error.message ?? 'Chrome refused'))
      else call.resolve(call.raw ? new RawResult(JSON.stringify(message.result ?? {})) : (message.result ?? {}))
      return
    }
    const params = message.params ?? {}
    switch (message.method) {
      case 'hello':
        protocol = typeof params.protocol === 'number' ? params.protocol : 0
        version = typeof params.version === 'string' ? params.version : undefined
        canReload = params.reload === true
        options.onChange?.()
        return
      case 'event': {
        const found = findTab(params.tabId)
        if (!found) return
        const [spaceId, tab] = found
        const child = params.params?.sessionId
        if (params.method === 'Target.attachedToTarget' && child) tab.children.add(child)
        if (params.method === 'Target.detachedFromTarget' && child) tab.children.delete(child)
        endpoint.sendToSpace(spaceId, {
          sessionId: params.sessionId || tab.sessionId,
          method: params.method,
          params: params.params,
        })
        return
      }
      case 'tabAdded': {
        if (!endpoint.isWatched(params.space)) return
        // Opened from a tab that's let go of: known without attaching, until an agent uses it.
        if (params.targetInfo && !spaceOf(params.space).tabs.has(params.tabId)) add(params.space, params.tabId, { ...params.targetInfo, ...(params.was && { kotharWas: params.was }) }, params.opener, true)
        else void attach(params.space, params.tabId, params.opener).catch(() => {})
        return
      }
      case 'tabRemoved':
        return drop(params.space, params.tabId)
      case 'detached': {
        const found = findTab(params.tabId)
        if (found) drop(found[0], params.tabId)
        return
      }
    }
  }

  // The extension went: every agent's connection closes, and their next browser call hears why.
  const extensionGone = (ws: WebSocket) => {
    if (extension !== ws) return
    extension = undefined
    protocol = 0
    version = undefined
    canReload = false
    for (const [id, call] of pending) {
      clearTimeout(call.timer)
      call.reject(new Error(notConnected(state(), port)))
      pending.delete(id)
    }
    for (const space of spaces.values()) space.tabs.clear()
    endpoint.closeClients("Kothar's Chrome extension disconnected")
    options.onChange?.()
  }

  // A DevTools call from Kothar's client: some answered here, the rest sent to the tab its session is.
  const handle = async (client: Client, method: string, params: any, sessionId?: string): Promise<unknown> => {
    const spaceId = client.space
    const space = spaceOf(spaceId)
    if (!sessionId) {
      switch (method) {
        case 'Browser.getVersion':
          return { protocolVersion: '1.3', product: 'Chrome/Kothar-Extension', revision: '', userAgent: '', jsVersion: '' }
        case 'Browser.setDownloadBehavior':
        case 'Target.setDiscoverTargets':
          return {}
        case 'Target.getBrowserContexts':
          return { browserContextIds: [] }
        case 'Target.getTargetInfo':
          return { targetInfo: { targetId: 'kothar-browser', type: 'browser', title: '', url: '', attached: true } }
        case 'Target.setAutoAttach': {
          client.autoAttach = true
          const tabs = await call<{ tabId: number; targetInfo?: Record<string, unknown>; was?: string[] }[]>('tabs', { space: spaceId })
          // Every tab at once, not one attach after another.
          await Promise.all(
            tabs.map(({ tabId, targetInfo, was }) => {
              const known = space.tabs.get(tabId)
              if (known) return void endpoint.send(client, attachedFor(known))
              // One Chrome brought back when it restarted, and the ids Kothar knew it by: not attached until it's used.
              if (targetInfo) return void add(spaceId, tabId, { ...targetInfo, ...(was && { kotharWas: was }) }, undefined, true)
              return attach(spaceId, tabId).catch(() => {})
            }),
          )
          return {}
        }
        case 'Target.createTarget': {
          const name = options.nameOf?.(spaceId) ?? 'space'
          const { tabId } = await call<{ tabId: number }>('create', { space: spaceId, name, url: params?.url })
          const tab = await attach(spaceId, tabId)
          return { targetId: tab.targetInfo.targetId }
        }
        case UNSEEN: {
          const tab = tabNamed(space, params?.targetId)
          const shown = tab && (await call<(RelayTab & { tabId: number; front?: boolean; unloaded?: boolean })[]>('tabs', { space: spaceId })).find((t) => t.tabId === tab.tabId)
          if (!shown) return { gone: true }
          // The one in front in its window, whichever window the user is in: it may be on another screen. A pop-up
          // window has only the one, so it's theirs while they're in it (an older extension doesn't say: it stays).
          return { unseen: shown.popup ? shown.front === false : !shown.active, ...(shown.unloaded && { unloaded: true }) }
        }
        case 'Target.closeTarget': {
          const tab = tabNamed(space, params?.targetId)
          if (!tab) throw new Error('No such tab in this space')
          await call('close', { space: spaceId, tabId: tab.tabId })
          return { success: true }
        }
        case 'Target.activateTarget':
          // Only the user brings a tab forward (show_browser, Show tab): never an agent's call.
          throw new Error("Agents' tabs stay behind the user's work: show_browser shows one when the user asks")
      }
      throw new Error(`${method} needs a tab's session`)
    }
    for (const tab of space.tabs.values()) {
      if (tab.sessionId === sessionId) {
        if (method === 'Target.getTargetInfo') {
          // The page can't be asked while nothing is attached: Chrome says where the tab is.
          const now = tab.away ? (await call<(RelayTab & { tabId: number })[]>('tabs', { space: spaceId })).find((t) => t.tabId === tab.tabId) : undefined
          return { targetInfo: { ...tab.targetInfo, ...(now && { url: now.url, title: now.title }) } }
        }
        if (method === LET_GO) {
          await call('letGo', { space: spaceId, tabId: tab.tabId })
          tab.away = true
          tab.children.clear()
          return {}
        }
        if (method === TAKE_UP) {
          await call('attach', { space: spaceId, tabId: tab.tabId })
          tab.away = false
          return {}
        }
        // Kothar's own: every event of the tab while on, not only those the tools use (agent.js FORWARDED).
        if (method === ALL_EVENTS) return await call('events', { space: spaceId, tabId: tab.tabId, all: params?.on === true })
        if (method === WATCH_EVENTS) {
          const methods = Array.isArray(params?.methods) ? params.methods.filter((m: unknown) => typeof m === 'string') : []
          return await call('watch', { space: spaceId, tabId: tab.tabId, methods })
        }
        return await call('send', { space: spaceId, tabId: tab.tabId, method, params }, true)
      }
      if (tab.children.has(sessionId)) {
        return await call('send', { space: spaceId, tabId: tab.tabId, sessionId, method, params }, true)
      }
    }
    throw new Error(`No tab in this space for session ${sessionId}`)
  }

  // The Chrome extension connecting, in place of any before it.
  const onExtension = ({ url, request, refuse, accept }: OtherConnection) => {
    if (request.headers.origin !== origin) return refuse(403)
    if (!same(url.searchParams.get('token') ?? '', token)) return accept((ws) => ws.close(WRONG_CODE, 'Wrong pairing code'))
    accept((ws) => {
      const old = extension
      if (old) {
        extensionGone(old)
        old.close(1000, 'Replaced by a newer connection')
      }
      extension = ws
      ws.on('message', (data) => onExtensionMessage(String(data)))
      ws.on('close', () => extensionGone(ws))
      if (!paired || !everPaired) {
        paired = everPaired = true
        saveIfItCan()
      }
      for (const wake of [...waiting]) wake()
      options.onChange?.()
    })
  }

  // The port Chrome is told: the paired one even while something else holds it.
  let port = 0
  const endpoint = createCdpEndpoint({
    browser: 'Chrome/Kothar-Extension',
    whyNot: () => (extension ? undefined : notConnected(state(), port)),
    handle,
    others: { extension: onExtension },
  })
  const wanted = options.port ?? saved.port ?? DEFAULT_PORT
  let retry: ReturnType<typeof setTimeout> | undefined
  let closed = false
  // The paired port, tried again until it's free.
  const tryAgain = () => {
    retry = setTimeout(() => {
      if (closed || !portBusy) return
      endpoint.listen(wanted).then(
        (at) => {
          if (closed) return void endpoint.close()
          port = at
          portBusy = false
          options.onChange?.()
        },
        () => tryAgain(),
      )
    }, options.portRetryMs ?? PORT_RETRY_MS)
    retry.unref?.()
  }
  try {
    port = await endpoint.listen(wanted)
  } catch {
    if (everPaired && wanted !== 0) {
      port = wanted
      portBusy = true
      tryAgain()
    } else port = await endpoint.listen(0)
  }
  const save = (as = { port, token, paired }) =>
    saveFile(options.stateFile, { port: as.port, token: as.token, ...(as.paired && { paired: true }), ...(everPaired && { everPaired }) }, isWhole, { flush: true })
  // Where a failed save changes nothing now: this pairing works until Kothar quits, and the file stays as it was.
  const saveIfItCan = () => {
    try {
      save()
    } catch {}
  }
  if (saved.port !== port || saved.token !== token || readRelaySaved(options.stateFile).is !== 'read') saveIfItCan()
  // Listening on a port of Kothar's choosing now, for this pairing.
  const movePort = async () => {
    if (!portBusy) return
    portBusy = false
    clearTimeout(retry)
    try {
      port = await endpoint.listen(0)
    } catch (error) {
      portBusy = true
      tryAgain()
      throw error
    }
    paired = false
    saveIfItCan()
    options.onChange?.()
  }

  return {
    get port() {
      return port
    },
    get connected() {
      return !!extension && extension.readyState === WebSocket.OPEN
    },
    get protocol() {
      return protocol
    },
    get version() {
      return version
    },
    get canReload() {
      return canReload
    },
    async reload() {
      // Any space will do: the command is the extension's own, not a tab's.
      await call('reload', { space: 'kothar' })
    },
    get paired() {
      return paired
    },
    get everPaired() {
      return everPaired
    },
    get state() {
      return state()
    },
    connection: (ms) =>
      new Promise<boolean>((resolve) => {
        if (extension?.readyState === WebSocket.OPEN) return resolve(true)
        const timer = setTimeout(() => finish(false), ms)
        const finish = (connected: boolean) => {
          clearTimeout(timer)
          waiting.delete(wake)
          resolve(connected)
        }
        const wake = () => finish(true)
        waiting.add(wake)
      }),
    get code() {
      return `KOTHAR:${port}:${token}`
    },
    repair() {
      const next = randomBytes(24).toString('base64url')
      // Saved first: a new code that can't be kept would be gone at the next start, with Chrome holding it.
      save({ port, token: next, paired: false })
      token = next
      // The extension needs the new code: it won't come back on its own.
      paired = false
      const old = extension
      if (old) {
        extensionGone(old)
        old.close(WRONG_CODE, 'Paired again')
      }
      options.onChange?.()
    },
    movePort,
    cdpUrl: (spaceId) => endpoint.url(spaceId, port),
    async focus(spaceId, targetId) {
      const tab = targetId === undefined ? undefined : [...(spaces.get(spaceId)?.tabs.values() ?? [])].find((t) => t.targetInfo.targetId === targetId)
      const { focused } = await call<{ focused: boolean }>('focus', { space: spaceId, ...(tab && { tabId: tab.tabId }) })
      return focused
    },
    async tabs(spaceId) {
      const tabs = await call<RelayTab[]>('tabs', { space: spaceId })
      return tabs.map(({ url, title, active, popup }) => ({ url, title, active, ...(popup === true && { popup }) }))
    },
    close() {
      closed = true
      clearTimeout(retry)
      return endpoint.close()
    },
  }
}
