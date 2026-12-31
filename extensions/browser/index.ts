import { homedir } from 'node:os'
import { join } from 'node:path'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { ChatDetail, Extension, ExtensionHost, ExtensionSetting, ExtensionTool, ExtensionView } from '@kothar/extension-api'
import { chromeExtensionDir, EXTENSION_DIR, extensionId, launchFailed, type LaunchFailure, notConnected, writeChromeExtension, readRelaySaved, type Relay, type RelayOptions, type RelayTab, startRelay } from './relay.ts'
import { codeGiven, type NativeHost, type NativeHostOptions, registerNativeHost, unregisterNativeHost } from './native.ts'
import { chromeInstalls, type Direct, type DirectOptions, directWhyNot, findChrome, INSPECT_URL, MIN_CHROME, openInChrome, readDirectSaved, startDirect } from './direct.ts'
import { chromeToOpen, type ChromeToOpen, isRunning, launchChrome } from './launch.ts'
import { AUTO_SETTING } from './quiet.ts'
import { readSaved, save } from './saved.ts'
import { createBrowserTools } from './tools.ts'

// Part of Kothar, off until the user turns it on and connects their Chrome once (Settings → Browser);
// from then on it works in every space. Agents browse in the user's own Chrome, one of two ways:
// - Through the Kothar Chrome extension (relay.ts), the main way: set up once, and Chrome never asks again. Every
//   space's tabs are in one blue "Kothar" tab group in the window the user last used, opened in the background. It
//   pairs by itself: Kothar registers a native messaging host with Chrome (native.ts) that hands it the pairing code.
// - Straight to Chrome (direct.ts), the fallback: Chrome's own Remote debugging switch, with no extension, but Chrome
//   asks "Allow?" each time it starts. Each tab opens in a background "Kothar" window of its own.
// Each tab is its space's, and each chat has a tab of its own there. Agents drive their tabs with Kothar's own browser
// tools (tools.ts), over CDP through a local endpoint per space that both ways offer.
// Agents never bring Chrome forward (quiet.ts keeps their tabs from prompting too). When a page needs the user (a
// sign-in, CAPTCHA, payment), ask_user_in_browser puts one notice in Kothar; the tab comes forward only when they click
// Show tab, they do it there, with their own logins, and click Done. Kothar runs no browser of its own.

export const HAND_OFF_TOOL = 'ask_user_in_browser'

// The version of the Chrome extension this Kothar ships (its manifest's). Chrome runs an unpacked extension's files as
// they were when it last loaded them, so a connected copy that says another version (or none: before 1.2) is older.
export const SHIPPED_VERSION: string = JSON.parse(readFileSync(join(EXTENSION_DIR, 'manifest.json'), 'utf8')).version
export const SHOW_TOOL = 'show_browser'

// One of this extension's prompts as the user left it in Settings (host.prompt), else its default, as with a host
// that has no prompts (a test's).
const promptOf = (host: { prompt?: (id: string) => string } | undefined, id: string, fallback: string) =>
  typeof host?.prompt === 'function' ? host.prompt(id) : fallback

// The habits and rules an agent needs before it looks a tool up (Claude Code shows only tools' names until then); how
// each tool works is in its own description.
export const BROWSER_INSTRUCTIONS =
  "Browser (the browser_* tools): check web pages with these, not a browser you start yourself. Open a page with " +
  'browser_open and act on it by the refs in its snapshot. Do several actions in one browser_act call with steps, ' +
  "and wait for what's slow with its wait action rather than taking snapshots until it shows. On a long page, read " +
  'less of it (browser_snapshot) or find text with browser_find; take a screenshot only when how it looks matters. ' +
  "browser_eval and browser_cdp are for what the other tools can't do. " +
  "You get a tab of your own, kept between messages: use it, and newTab only while you still need the page you're on. " +
  "Kothar closes tabs you've left. Leave tabs browser_tabs marks as another chat's alone. " +
  "Downloads go to the space's downloads folder. Sites' asks for " +
  'notifications, location, camera, microphone or the clipboard are turned down, never shown to the user. When a ' +
  'page needs the user (a sign-in, CAPTCHA, 2FA, ' +
  `payment, or anything you shouldn't do for them), call ${HAND_OFF_TOOL}: they do it themselves in their own ` +
  'Chrome, and you carry on signed in. Never ask them for passwords or codes, in the chat or anywhere else. To show ' +
  `them something on a page, call ${SHOW_TOOL}.`

export const YOUR_CHROME_INSTRUCTIONS =
  "The browser is the user's own Chrome, with their logins: your tabs are in Kothar's own window there (or its blue " +
  "Kothar tab group), and you can't see or touch their other tabs."

// All an agent gets while Browser is on but Chrome has never connected: no tools yet, just why, kept to one line.
export const NOT_CONNECTED_NOTE =
  "Browser is on but Chrome isn't connected yet. If a task needs a browser, ask the user to connect Chrome in Settings → Browser."

export const HAND_OFF_DESCRIPTION =
  "Asks the user to take over your tab in their own Chrome, for what only they can or should do: sign in, solve a " +
  'CAPTCHA, enter a 2FA code, pay, confirm. They get one notice and open the tab when they choose, do it there with ' +
  'their own logins, and this call waits until they click Done (or send you a message). Never ask for passwords or ' +
  'codes yourself. Then this returns the open tabs; ' +
  'take a browser_snapshot before acting again, as the page may have changed. If another chat in this space is ' +
  'waiting on the user, this waits its turn.'

export const SHOW_DESCRIPTION =
  "Asks the user to look at your tab in their own Chrome: a page, a result, a problem you want them to see. They get " +
  'one notice and open the tab when they choose. This call waits until they click Done (or send you a message), then ' +
  'returns the open tabs. ' +
  `For something they must do (sign in, pay, confirm), use ${HAND_OFF_TOOL} instead.`

export const BASE_SETTINGS: ExtensionSetting[] = [
  {
    key: 'askEachAction',
    label: 'Ask before each browser action',
    description:
      'Each browser tool call waits for your approval. Off, the agent browses without asking.',
    type: 'boolean',
    default: false,
  },
  {
    // On by default: files land in the space's own folder, never the user's Downloads, and the agent is told where.
    // Nothing here can reach the user's devices or screen: prompts for those are turned down either way (quiet.ts).
    key: AUTO_SETTING,
    label: 'Allow downloads automatically',
    description:
      "Files an agent downloads are saved in the space's downloads folder. Off, downloads are turned down. Either way sites never show you a prompt: notifications, location, camera, microphone and clipboard reads are turned down.",
    type: 'boolean',
    default: true,
  },
]

// What Kothar's own profile mode kept in the extension's folder: a profile per space for each browser it ran on, and
// copies of the user's profiles before that. Logins and cookies, so they go when the extension starts.
export const OLD_PROFILE_FOLDERS = ['chrome-profiles', 'edge-profiles', 'brave-profiles', 'arc-profiles', 'chromium-profiles', 'profiles', 'mirrors']

// How Kothar reaches Chrome: through the Kothar Chrome extension (the main way: it pairs once and Chrome never asks
// again), or straight, through Chrome's Remote debugging switch (the fallback: Chrome asks "Allow?" each time it
// starts). Kept in Browser's folder (ROUTE_FILE); with none saved, one that connected straight before keeps that.
export type Route = 'direct' | 'extension'
const ROUTE_FILE = 'route.json'
const isRoute = (value: unknown): value is Route => value === 'direct' || value === 'extension'
const RELAY_FILE = 'chrome-extension.json'
const DIRECT_FILE = 'chrome-direct.json'
// Whose each of the agents' tabs is (tab-tidy.ts).
const TABS_FILE = 'tabs.json'
// How often a relay that couldn't start (its file can't be read just now) is tried again.
const RELAY_RETRY_MS = 3000
// Kept once turning Browser on has opened Chrome's switch by itself, so it happens on the first turn-on only.
const OPENED_FILE = 'opened-chrome-switch'

export type Launcher = {
  find: () => ChromeToOpen | undefined
  running: (chrome: ChromeToOpen) => boolean
  open: (chrome: ChromeToOpen) => Promise<boolean>
}

export type BrowserExtensionOptions = {
  // Tests start the relay on a spare port, with the fake extension's Origin.
  relay?: Partial<RelayOptions>
  // Tests point the direct route at a fake Chrome folder.
  direct?: Partial<DirectOptions>
  // The route to start on, over what's saved.
  route?: Route
  // How long the browser tools wait for a quiet network after an action.
  settleMs?: number
  // How long after its last use a tab is let go of (LET_GO_MS).
  letGoMs?: number
  // The clock agents' tabs are closed by (tests: a fake one).
  now?: () => number
  // How long a call waits for an extension that connected before to come back (RECONNECT_WAIT_MS).
  reconnectMs?: number
  // Finds and opens the paired Chrome for a call that finds it closed (launch.ts), and how long it has to connect. Tests
  // give a fake one; without it they open nothing, so they never touch the real Chrome.
  launcher?: Launcher
  launchMs?: number
  // How often a relay that couldn't start is tried again (RELAY_RETRY_MS).
  relayRetryMs?: number
  // How long a call waits for the user to Allow Kothar in Chrome (ALLOW_WAIT_MS).
  allowMs?: number
  // Tests point the native messaging host at a fake home. Tests that don't register none, so they never touch the
  // real browsers' folders.
  native?: Pick<NativeHostOptions, 'home' | 'platform'>
  // The computer Chrome is on, for how the setup steps read (tests: another's).
  platform?: NodeJS.Platform
  // Opens a chrome:// page in the user's Chrome (tests: records it).
  openChrome?: (url: string) => void
  // How long a copy asked to reload has to come back (RELOAD_WAIT_MS).
  reloadWaitMs?: number
}

// Chrome's own page of extensions, where the Kothar extension is loaded from its folder.
export const EXTENSIONS_URL = 'chrome://extensions'

// Straight to Chrome, a browser call after Chrome started waits this long for the user to click Allow there, then
// says so and lets the agent get on (the connection keeps waiting for Allow).
const ALLOW_WAIT_MS = 15_000
// Chrome asking "Allow?" for this long is worth one notice: a connection Chrome lets in at once never shows one.
const ALLOW_NOTICE_MS = 1500
// The first Kothar Chrome extension that passes on what quiet.ts needs (Fetch.requestPaused and the rest). An older
// copy would leave a paused download waiting forever, so a tab it drives isn't intercepted until it reloads itself.
export const passesQuietEvents = (version: string | undefined) => isAtLeast(version, [1, 6, 0])
// The first that can let go of a tab and keep it (let-go.ts). An older copy stays attached until it reloads itself.
export const canLetGo = (version: string | undefined) => isAtLeast(version, [1, 6, 5])
function isAtLeast(version: string | undefined, wanted: number[]): boolean {
  const have = (version ?? '0').split('.').map((n) => Number(n) || 0)
  for (const [i, part] of wanted.entries()) if ((have[i] ?? 0) !== part) return (have[i] ?? 0) > part
  return true
}

// A copy asked to reload itself drops its connection and is back within a second or two; one that isn't back by then
// is taken as it is.
const RELOAD_WAIT_MS = 10_000

// The Chrome extension tries again within a second or so of Kothar starting, then every few seconds.
const RECONNECT_WAIT_MS = 6000
// After a wait for Chrome that came to nothing, calls fail at once for this long rather than each waiting again: an
// agent that tries again shouldn't spend the wait on every call while Chrome stays closed.
const FAIL_FAST_MS = 30_000

// A Chrome that wasn't running has this long to start and connect: a second or two, more with a big profile on a busy
// computer.
const LAUNCH_WAIT_MS = 20_000
// After opening Chrome didn't get it connected, it isn't opened again for this long: calls only wait for it to connect.
const NO_RELAUNCH_MS = 5 * 60_000
// A Chrome that's running may only be between tries to connect (Kothar just started): it gets this long before Kothar
// opens it.
const RECONNECT_FIRST_MS = 1000

type HowEnded = 'done' | 'message' | 'stopped'

export function createBrowserExtension(options: BrowserExtensionOptions = {}) {
  let host: ExtensionHost | undefined

  // Listed in the chat's Activity (the Inspector); a host without activity (a test's) skips it.
  const activityOf = (chatId: string, title: string, detail?: string) => {
    try {
      if (typeof host?.activity === 'function') host.activity({ kind: 'other', label: 'Browser', chatId, title, ...(detail && { detail }) })
    } catch {
      // The chat is gone: nothing to list it under.
    }
  }

  const spaceIdOf = (chatId: string) => host?.space(chatId)?.id

  // Where the native messaging host is registered: the real home, except in a test that didn't give one.
  const nativeAt = (): Pick<NativeHostOptions, 'home' | 'platform'> | undefined => {
    const home = options.native?.home ?? (process.env.VITEST ? undefined : homedir())
    return home === undefined ? undefined : { home, ...(options.native?.platform && { platform: options.native.platform }) }
  }
  const dropNativeHost = (storageDir: string) => {
    native = undefined
    const at = nativeAt()
    if (at) unregisterNativeHost({ storageDir, ...at })
  }

  // The relay to the Kothar Chrome extension, from start to stop, and the native host that hands it the pairing code.
  let relay: Relay | undefined
  let relayStarting: Promise<Relay | undefined> | undefined
  let relayRetry: ReturnType<typeof setTimeout> | undefined
  let native: NativeHost | undefined
  // Whether the extension pairs by itself (a browser has the host), so the user has no code to paste.
  const pairsItself = () => !!native?.registered
  const startTheRelay = async () => {
    if (!host) return
    const at = nativeAt()
    if (at && !native) native = registerNativeHost({ storageDir: host.storage.dir, extensionId: extensionId(), ...at })
    const { dir } = host.storage
    clearTimeout(relayRetry)
    relayStarting ??= startRelay({
      stateFile: join(dir, RELAY_FILE),
      otherCopy: () => codeGiven(dir),
      onLost: () => {
        try {
          host?.notify?.({ title: 'Connect Chrome to Kothar again', body: 'The file with its pairing code was damaged, so there’s a new code in Settings → Browser.' })
        } catch {}
      },
      nameOf: (spaceId) => host?.space(spaceId)?.name,
      onChange: () => {
        // A new code (New code, another port): the host hands Chrome that one now.
        if (relay) native?.setCode(relay.code)
        if (relay?.connected) {
          launchFailure = undefined
          launchFailedAt = gaveUpAt = -Infinity
        }
        reloadIfOld()
        if (relay?.connected) void browserTools.tidy.sweep()
        host?.refresh?.()
      },
      ...options.relay,
    })
      .then((made) => {
        relay = made
        native?.setCode(made.code)
        host?.refresh?.()
        return made
      })
      .catch(() => {
        // Stopped meanwhile: not started again.
        if (!relayStarting) return undefined
        relayRetry = setTimeout(() => void startTheRelay(), options.relayRetryMs ?? RELAY_RETRY_MS)
        relayRetry.unref?.()
        return (relayStarting = undefined)
      })
    await relayStarting
  }

  // An older copy of the Chrome extension, connected: it's asked to reload itself once per version it says, so Chrome
  // loads the files written to its folder at start. One that can't (before 1.2) is the user's to reload: Settings says
  // how. One that reloaded and came back just as old runs from a folder Kothar doesn't update (Chrome reloads an
  // unpacked extension from where it was loaded): Settings says to add Kothar's folder, which replaces it, the id being
  // the same. Nothing is said while the copy is still reloading.
  const reloadsAsked = new Set<string>()
  // The reload asked for, until the copy comes back (its connection dropped, then it said hello again) or the wait is
  // over.
  let reloading: { dropped: boolean; timer: ReturnType<typeof setTimeout> } | undefined
  const reloaded = () => {
    clearTimeout(reloading?.timer)
    reloading = undefined
  }
  // Connected, and it said hello: only then is its version known (none from a copy older than 1.2).
  const saidHello = () => !!relay?.connected && relay.protocol > 0
  const outOfDate = () => saidHello() && relay!.version !== SHIPPED_VERSION
  const reloadIfOld = () => {
    if (reloading && !relay?.connected) reloading.dropped = true
    else if (reloading?.dropped && saidHello()) reloaded()
    if (!relay || !outOfDate() || !relay.canReload || reloadsAsked.has(relay.version ?? '')) return
    reloadsAsked.add(relay.version ?? '')
    const timer = setTimeout(() => {
      reloaded()
      host?.refresh?.()
    }, options.reloadWaitMs ?? RELOAD_WAIT_MS)
    timer.unref?.()
    reloading = { dropped: false, timer }
    void relay.reload().catch(() => {
      // It couldn't: it's as old as it was, if it's still there.
      if (reloading?.timer !== timer) return
      reloaded()
      host?.refresh?.()
    })
  }
  const userMustReload = () => outOfDate() && !relay!.canReload
  const fromAnotherFolder = () => outOfDate() && relay!.canReload && reloadsAsked.has(relay!.version ?? '') && !reloading

  // The direct route to Chrome (direct.ts), from start to stop, while it's the route.
  let route: Route = 'direct'
  let direct: Direct | undefined
  let directStarting: Promise<Direct | undefined> | undefined
  // Browser calls waiting for Chrome to connect, and whether the user was told to click Allow for this ask.
  let callsWaiting = 0
  let toldToAllow = false
  let allowTimer: ReturnType<typeof setTimeout> | undefined
  const startTheDirect = async () => {
    if (!host) return
    directStarting ??= startDirect({
      stateFile: join(host.storage.dir, DIRECT_FILE),
      nameOf: (spaceId) => host?.space(spaceId)?.name,
      onChange: () => {
        // Chrome is asking "Allow?" for an agent's call: the user may be in Kothar, not looking at Chrome. One calm
        // notice, once per ask, and only if Chrome is still asking a moment later (a quick Allow needs none).
        const asking = direct?.state === 'asking'
        if (asking && callsWaiting > 0 && !toldToAllow && !allowTimer) {
          allowTimer = setTimeout(() => {
            allowTimer = undefined
            if (direct?.state !== 'asking' || toldToAllow) return
            toldToAllow = true
            try {
              host?.notify?.({ title: 'Chrome asks to allow Kothar', body: 'Click Allow in Chrome so agents can use it. Chrome asks once each time it starts.' })
            } catch {}
          }, ALLOW_NOTICE_MS)
          allowTimer.unref?.()
        }
        if (!asking) {
          toldToAllow = false
          clearTimeout(allowTimer)
          allowTimer = undefined
        }
        if (direct?.connected) void browserTools.tidy.sweep()
        host?.refresh?.()
      },
      ...options.direct,
    })
      .then((made) => {
        direct = made
        host?.refresh?.()
        return made
      })
      .catch(() => (directStarting = undefined))
    await directStarting
  }
  const stopTheDirect = async () => {
    const closing = directStarting
    directStarting = undefined
    direct = undefined
    await (await closing)?.close()
  }
  const stopTheRelay = async () => {
    clearTimeout(relayRetry)
    const closing = relayStarting
    relayStarting = undefined
    relay = undefined
    await (await closing)?.close()
  }

  // Whether Chrome has connected through the extension, by its file or, when that's no use, by the code it was given.
  const connectedByExtension = (dir: string) => {
    const saved = readRelaySaved(join(dir, RELAY_FILE))
    if (saved.is === 'read') return saved.value.everPaired === true || saved.value.paired === true
    return saved.is !== 'missing' && codeGiven(dir) !== undefined
  }
  const connectedDirectly = (dir: string) => readDirectSaved(join(dir, DIRECT_FILE)).value.everConnected === true
  // The route saved in Browser's folder, else direct for a Chrome that connected straight before, else the extension.
  const savedRoute = (dir: string): Route => {
    const saved = readSaved<{ route: Route }>(join(dir, ROUTE_FILE), ({ route }) => isRoute(route))
    if (saved.is === 'read') return saved.value.route
    return !connectedByExtension(dir) && connectedDirectly(dir) ? 'direct' : 'extension'
  }
  // Whether Chrome has connected by either route, read from both routes' files on start and on a route change. Only for
  // what the page and its line say: agents get the browser once the current route has connected (everConnected).
  let connectedBefore = false
  const connectedByEitherRoute = (dir: string) => connectedByExtension(dir) || connectedDirectly(dir)
  // Moves to the other route: the old one's connection closes, its tools' connections with it.
  const useRoute = async (next: Route) => {
    if (!host || next === route) return
    connectedBefore = connectedBefore || everConnected() || connectedByEitherRoute(host.storage.dir)
    // Kept first: a switch that can't be would be undone at the next start.
    save(join(host.storage.dir, ROUTE_FILE), { route: next }, ({ route }) => isRoute(route), { flush: true })
    route = next
    stopWaiting("Browser's way to Chrome was changed in Settings: try again")
    await browserTools.stop()
    browserTools.tidy.load()
    if (route === 'direct') {
      await stopTheRelay()
      dropNativeHost(host.storage.dir)
      await startTheDirect()
    } else {
      await stopTheDirect()
      writeChromeExtension(chromeExtensionDir(host.storage.dir))
      await startTheRelay()
    }
    host.refresh?.()
  }

  // Why there's no browser now, for an agent or the user: after Kothar opened Chrome in vain, what went wrong then.
  const whyNot = () => {
    if (route === 'direct') return directWhyNot(direct?.state ?? 'off')
    if (relay?.state === 'closed' && launchFailure) return launchFailed(launchFailure)
    return notConnected(relay?.state ?? 'off', relay?.port)
  }
  const isConnected = () => (route === 'direct' ? !!direct?.connected : !!relay?.connected)
  // Whether Chrome has connected at least once on this route: agents get the browser from then on.
  const everConnected = () => (route === 'direct' ? !!direct?.everConnected : !!relay?.everPaired)
  // Chrome has connected at some time, by either route: then setting up the other one isn't a first start.
  const everConnectedAnyRoute = () => connectedBefore || everConnected()
  let gaveUpAt = -Infinity
  // Chrome being opened (or waited for) for the calls that need it now: one time for all of them. The calls that wait, by
  // how to end each.
  let reaching: { to: Relay; done: Promise<void> } | undefined
  let opening = false
  const callers = new Map<string, Set<(error: Error) => void>>()
  // Why the last opening didn't get Chrome connected, until it connects, and when that was.
  let launchFailure: LaunchFailure | undefined
  let launchFailedAt = -Infinity
  const launcher: Launcher | undefined =
    options.launcher ??
    (process.env.VITEST ? undefined : { find: () => chromeToOpen(extensionId()), running: (chrome) => isRunning(chrome.install.dir), open: (chrome) => launchChrome(chrome) })

  // Waits for the paired Chrome to connect, opening it if it doesn't by itself. Only a browser call comes here, never a
  // timer or a view, and Chrome is opened only in state 'closed': paired with this code, and Kothar listening.
  const reach = async (to: Relay) => {
    const wanted = () => relay === to && to.state === 'closed' && callers.size > 0
    const reconnectMs = options.reconnectMs ?? RECONNECT_WAIT_MS
    const failed = (why: LaunchFailure) => {
      launchFailure = why
      launchFailedAt = gaveUpAt = Date.now()
      host?.refresh?.()
    }
    if (!launcher || to.state !== 'closed' || Date.now() - launchFailedAt < NO_RELAUNCH_MS) {
      if (!(await to.connection(reconnectMs))) gaveUpAt = Date.now()
      return
    }
    const chrome = launcher.find()
    const running = !!chrome && launcher.running(chrome)
    // With no Chrome to open, one elsewhere (another computer's, a browser Kothar doesn't know) may still connect.
    if ((!chrome || running) && (await to.connection(chrome ? Math.min(RECONNECT_FIRST_MS, reconnectMs) : reconnectMs))) return
    // Stopped, turned off or given a new code meanwhile: nothing needs Chrome any more.
    if (!wanted()) return
    if (!chrome) return failed('noChrome')
    opening = true
    launchFailure = undefined
    host?.refresh?.()
    try {
      if (!(await launcher.open(chrome))) return failed('notStarted')
      if (await to.connection(running ? reconnectMs : (options.launchMs ?? LAUNCH_WAIT_MS))) return
      if (relay === to && to.state === 'closed') failed('noAnswer')
      else gaveUpAt = Date.now()
    } finally {
      opening = false
      host?.refresh?.()
    }
  }
  // Ends every wait of a chat that stopped, or all of them, saying why. Chrome goes on opening for the chats still waiting.
  const stopWaiting = (why: string, chatId?: string) => {
    for (const [id, ends] of [...callers]) if (chatId === undefined || id === chatId) for (const end of [...ends]) end(new Error(why))
  }
  const waitForChrome = (to: Relay, chatId: string) =>
    new Promise<void>((resolve, reject) => {
      const ends = callers.get(chatId) ?? new Set()
      callers.set(chatId, ends)
      const leave = () => {
        ends.delete(end)
        if (!ends.size && callers.get(chatId) === ends) callers.delete(chatId)
      }
      const end = (error: Error) => {
        leave()
        reject(error)
      }
      ends.add(end)
      if (reaching?.to !== to) {
        const mine = { to, done: reach(to).finally(() => void (reaching === mine && (reaching = undefined))) }
        reaching = mine
      }
      reaching.done.then(
        () => {
          leave()
          resolve()
        },
        end,
      )
    })

  // The space's DevTools endpoint, for a call from this chat. Straight to Chrome, it connects when needed: Chrome asks
  // the user Allow once per start, and this waits for them. A closed Chrome isn't opened that way: Chrome shows Allow
  // only over a window of its own, which comes to the front. Through the extension it fails at once, saying why, unless
  // it has connected before with this code: then Chrome is opened, quietly, and the call goes on once it connects. After
  // a wait that came to nothing, calls fail at once for a while.
  const cdpUrl = async (spaceId: string, chatId = spaceId) => {
    if (route === 'direct') {
      if (direct && !direct.connected && Date.now() - gaveUpAt > FAIL_FAST_MS) {
        callsWaiting++
        try {
          if (!(await direct.connection(options.allowMs ?? ALLOW_WAIT_MS))) gaveUpAt = Date.now()
        } finally {
          callsWaiting--
        }
      }
      if (!direct?.connected) throw new Error(whyNot())
      return direct.cdpUrl(spaceId)
    }
    if (relay && !relay.connected && relay.paired && Date.now() - gaveUpAt > FAIL_FAST_MS) await waitForChrome(relay, chatId)
    if (!relay?.connected) throw new Error(whyNot())
    return relay.cdpUrl(spaceId)
  }
  const browserTools = createBrowserTools({
    host: () => host,
    spaceIdOf,
    endpointOf: cdpUrl,
    activity: (chatId, title, detail) => activityOf(chatId, title, detail),
    // Agents get the browser once Chrome has connected at least once: before that they'd only pay for tools that fail.
    ready: () => everConnected(),
    // Downloads go to the space's work folder (where its agents read files), else its own folder in Kothar's.
    downloadsDir: (spaceId) => {
      const space = host?.space(spaceId)
      if (space?.workDir) return join(space.workDir, 'downloads')
      try {
        const dir = host?.chatStorage?.(spaceId)?.dir
        return dir ? join(dir, 'downloads') : undefined
      } catch {
        return undefined
      }
    },
    foldersOf: (spaceId) => {
      const space = host?.space(spaceId)
      if (!space) return []
      return [...(space.workDir ? [space.workDir] : []), ...[...space.folders, ...space.checkouts, ...(space.workerCheckouts ?? [])].map(({ path }) => path)]
    },
    allowDownloads: (spaceId) => {
      try {
        return host?.spaceValues?.(spaceId)?.[AUTO_SETTING] !== false
      } catch {
        return true
      }
    },
    endpointNow: (spaceId) => {
      if (!isConnected()) return undefined
      return route === 'direct' ? direct!.cdpUrl(spaceId) : relay!.cdpUrl(spaceId)
    },
    tabsFile: () => (host?.storage?.dir ? join(host.storage.dir, TABS_FILE) : undefined),
    chatIs: (chatId) => {
      if (typeof host?.chat !== 'function') return 'here'
      const chat = host.chat(chatId)
      return !chat ? 'gone' : chat.archived ? 'archived' : 'here'
    },
    // Straight to Chrome every event comes; through the extension, only from the version that passes Fetch's on.
    intercept: () => route === 'direct' || passesQuietEvents(relay?.version),
    // Straight to Chrome, its bar is there for as long as Kothar is connected, whatever it's attached to.
    letsGo: () => route === 'extension' && canLetGo(relay?.version),
    ...(options.letGoMs !== undefined && { letGoMs: options.letGoMs }),
    ...(options.settleMs !== undefined && { settleMs: options.settleMs }),
    ...(options.now && { now: options.now }),
  })

  // Brings the space's tabs to the front in the user's Chrome, with the chat's own tab showing when it has one.
  const focus = (spaceId: string, chatId?: string) => {
    const tab = chatId === undefined ? undefined : browserTools.tabOf(chatId)
    if (route === 'direct') return direct ? direct.focus(spaceId, tab) : Promise.reject(new Error(whyNot()))
    if (!relay) return Promise.reject(new Error(whyNot()))
    return relay.focus(spaceId, tab)
  }
  const spaceTabs = (spaceId: string) => (route === 'direct' ? direct?.tabs(spaceId) : relay?.tabs(spaceId))

  // Chats waiting on the user in their Chrome, and how each ended.
  const chromeWaits = new Map<string, (how: HowEnded) => void>()
  // Each space's line of hand-offs (its last one's end), and the chats waiting in a line, by how to drop each, so the
  // user is asked one thing at a time per space.
  const handOffs = new Map<string, Promise<void>>()
  const queued = new Map<string, Set<() => void>>()
  const dropQueued = (chatId: string) => {
    for (const drop of queued.get(chatId) ?? []) drop()
  }

  const resultText = (how: HowEnded, tabs: RelayTab[]) => {
    const said = {
      done: 'The user is done.',
      message: 'The user sent you a message instead of clicking Done; it follows this result.',
      stopped: 'The hand-off was stopped.',
    }[how]
    const list = tabs.length
      ? tabs.map((t) => `${t.active && !t.popup ? '* ' : '- '}${t.popup ? '(pop-up window) ' : ''}${t.title ? `${t.title} — ` : ''}${t.url}`).join('\n')
      : '(no tabs)'
    const popups = tabs.some((t) => t.popup)
      ? ` A pop-up window (a sign-in, say) opened from your tab is still open outside the ${route === 'direct' ? 'Kothar window' : 'group'}: it's in browser_tabs.`
      : ''
    const where = route === 'direct' ? "Kothar's window" : 'the Kothar tab group'
    return `${said} Your tabs are still in ${where} in the user's Chrome.${popups} Open tabs (* is the one in front):\n${list}`
  }

  // Shows the user the chat's tab in their Chrome and waits for Done.
  const inYourChrome = async (spaceId: string, chatId: string, reason: string, tool: string) => {
    if (!isConnected()) throw new Error(whyNot())
    if (chromeWaits.has(chatId)) throw new Error('This chat is already waiting on the user in Chrome')
    // Asking the user to act in a tab must be in this chat's own: never another chat's, which the space's fallback
    // could pick. show_browser may show the space's tabs.
    if (tool === HAND_OFF_TOOL && browserTools.tabOf(chatId) === undefined) {
      throw new Error('You have no tab of your own yet: open the page with browser_open, or take its tab with browser_tabs switch, then call this again')
    }
    // Nothing comes forward yet: one notice in Kothar, and the tab shows when the user clicks Show tab.
    if (!(await spaceTabs(spaceId))?.length) {
      throw new Error("This space has no tabs in the user's Chrome yet; open the page first, then call this again")
    }
    browserTools.tidy.lend(chatId, spaceId)
    const ended = new Promise<HowEnded>((resolve) =>
      chromeWaits.set(chatId, (how) => {
        browserTools.tidy.giveBack(chatId, how === 'done')
        resolve(how)
      }),
    )
    const title = tool === SHOW_TOOL ? 'An agent wants to show you something' : 'Chrome needs you'
    try {
      host?.notify?.({ chatId, title, body: reason })
    } catch {}
    host?.wait(chatId, {
      text: `Chrome: ${reason}`,
      buttons: [
        { id: 'open', label: 'Show tab', primary: true, hint: 'Brings the tab forward in Chrome' },
        { id: 'done', label: 'Done', closes: true, hint: 'The agent carries on' },
      ],
    })
    activityOf(chatId, tool === SHOW_TOOL ? 'Asked you to look at its tab in Chrome' : 'Asked you to take over in Chrome', `Why: ${reason}`)
    const how = await ended
    chromeWaits.delete(chatId)
    try {
      host?.endWait(chatId)
    } catch {}
    const tabs = await spaceTabs(spaceId)?.catch(() => [])
    const text = resultText(how, tabs ?? [])
    activityOf(chatId, 'Carried on in Chrome', text)
    return text
  }

  const handOffTool = (name: string, description: string, example: string): ExtensionTool => ({
    name,
    description,
    inputSchema: {
      type: 'object',
      properties: {
        reason: { type: 'string', minLength: 1, description: `What the user should do or look at, shown to them, e.g. ${example}` },
      },
      required: ['reason'],
    },
    offered: (caller) => everConnected() && !!spaceIdOf(caller.id),
    async run(input, { caller }) {
      const reason = typeof input.reason === 'string' && input.reason.trim() ? input.reason.trim() : 'Your turn'
      const spaceId = spaceIdOf(caller.id)
      if (!spaceId) throw new Error('This chat has no browser')
      if (!isConnected()) await cdpUrl(spaceId, caller.id)
      // One hand-off at a time per space: a chat that asks while another waits on the user waits its turn. Stopping
      // the chat meanwhile drops it from the line.
      const before = handOffs.get(spaceId) ?? Promise.resolve()
      let release!: () => void
      let drop!: () => void
      const turn = new Promise<void>((resolve) => (release = resolve))
      const line = before.then(() => turn)
      handOffs.set(spaceId, line)
      try {
        const dropped = await Promise.race([
          before.then(() => false),
          new Promise<boolean>((resolve) => {
            drop = () => resolve(true)
            queued.set(caller.id, (queued.get(caller.id) ?? new Set()).add(drop))
          }),
        ])
        if (dropped) return 'The chat was stopped while waiting for its turn with the user; nothing was shown to them.'
        return await inYourChrome(spaceId, caller.id, reason, name)
      } finally {
        queued.get(caller.id)?.delete(drop)
        if (!queued.get(caller.id)?.size) queued.delete(caller.id)
        release()
        if (handOffs.get(spaceId) === line) handOffs.delete(spaceId)
      }
    },
  })

  // Only while Chrome has never connected: Settings → Browser then shows Cancel in place of Connect Chrome, and says
  // nothing more at the top (packages/ui's BROWSER_WAITING is this same text).
  const NEEDS_CHROME = 'Connect Chrome to start'
  // Whether it's on (started), so its page can say what to do while it's off.
  let started = false

  // Loading the Kothar extension in Chrome: Chrome's extensions page, then its folder dropped on it. With Developer
  // mode on, the page takes a dropped folder as Load unpacked does, without a picker. Chrome on a Mac opens a chrome://
  // page it's handed (openInChrome); on Windows and Linux it refuses one from outside, so the address is there to copy.
  // Picking the folder with Load unpacked is folded away: Chrome's picker hides Kothar's folder, so it says how to paste
  // the path there.
  const platform = options.platform ?? process.platform
  const mac = platform === 'darwin'
  const openExtensionsPage = () => {
    if (options.openChrome) return options.openChrome(EXTENSIONS_URL)
    const installs = chromeInstalls(platform)
    const install = findChrome(installs)?.install ?? installs[0]
    if (install) openInChrome(install, EXTENSIONS_URL, platform)
  }
  const pastePath = mac ? 'press ⌘⇧G and paste the path' : platform === 'win32' ? 'paste the path into its address bar' : 'press Ctrl+L and paste the path'
  // then: what follows the two steps (pairing), before the fallback.
  const loadSteps = (then: ExtensionView[] = []): ExtensionView[] => [
    ...(mac
      ? [
          { type: 'text', text: '1. Open Chrome’s extensions page and turn on Developer mode.', small: true } as ExtensionView,
          { type: 'row', children: [button('Open extensions page', 'openExtensions', true)] } as ExtensionView,
        ]
      : [
          { type: 'text', text: '1. In Chrome, open this page and turn on Developer mode:', small: true } as ExtensionView,
          { type: 'text', text: EXTENSIONS_URL, mono: true, small: true, tone: 'muted', copy: true } as ExtensionView,
        ]),
    { type: 'text', text: '2. Drag the Kothar extension folder onto that page.', small: true },
    { type: 'row', children: [button(mac ? 'Show in Finder' : 'Show folder', 'showFolder')] },
    ...then,
    {
      type: 'section',
      title: 'Can’t drag it?',
      open: false,
      children: [
        { type: 'text', text: `Click Load unpacked and pick this folder. Chrome’s picker hides it: ${pastePath}.`, small: true, tone: 'muted' },
        { type: 'text', text: chromeExtensionDir(host!.storage.dir), mono: true, small: true, tone: 'muted', copy: true },
      ],
    },
  ]

  // Connecting Chrome, step by step: loading the extension, then the pairing code. When the extension pairs by itself,
  // there's no step 3: it connects as soon as Chrome loads it, and the code stays folded away under Pair by hand, for a
  // Chrome that doesn't.
  const steps = (code: string): ExtensionView[] =>
    loadSteps(
      pairsItself()
        ? [{ type: 'text', text: 'It pairs with Kothar by itself: there’s no code to paste.', small: true, tone: 'muted' }]
        : [
            { type: 'text', text: '3. Click the Kothar extension’s icon in Chrome and paste this code:', small: true },
            { type: 'text', text: code, mono: true, small: true, tone: 'muted', copy: true },
          ],
    )
  const byHand = (code: string): ExtensionView => ({
    type: 'section',
    title: 'Pair by hand',
    open: false,
    children: [
      { type: 'text', text: 'If Chrome doesn’t connect in a few seconds, click the Kothar extension’s icon there and paste this code:', small: true, tone: 'muted' },
      { type: 'text', text: code, mono: true, small: true, tone: 'muted', copy: true },
    ],
  })
  const newCode = (): ExtensionView => ({
    type: 'row',
    children: [
      {
        type: 'button',
        label: 'New code',
        action: { name: 'repair' },
        confirm: {
          text: 'Make a new pairing code?',
          body: pairsItself() ? 'Chrome reconnects with the new code by itself.' : 'Chrome disconnects until you paste the new code into the Kothar extension.',
          ok: 'New code',
        },
      },
    ],
  })

  const stack = (children: ExtensionView[]): ExtensionView => ({ type: 'stack', gap: 'tight', children })
  const heading: ExtensionView = { type: 'heading', text: 'Your Chrome' }
  const button = (label: string, name: string, primary = false): ExtensionView => ({ type: 'button', label, action: { name }, ...(primary && { primary }) })
  // The other route. Straight to Chrome, the extension is offered open: it's the main way, since Chrome then never asks
  // again. Through the extension, connecting without it is folded away as the fallback.
  const otherRoute = (): ExtensionView =>
    route === 'direct'
      ? {
          type: 'section',
          title: 'Stop Chrome asking: use the Kothar extension',
          open: true,
          children: [
            { type: 'text', text: 'Set it up once and Chrome never asks Allow again, even after it restarts. Agents’ tabs then sit in a Kothar tab group in your window.', small: true, tone: 'muted' },
            { type: 'row', children: [button('Use the extension', 'useExtension', true)] },
          ],
        }
      : {
          type: 'section',
          title: 'Use Chrome without the extension',
          open: false,
          children: [
            { type: 'text', text: `Chrome ${MIN_CHROME} and later can let Kothar in with one switch, but Chrome then asks Allow each time it starts. Agents’ tabs open in Kothar windows.`, small: true, tone: 'muted' },
            { type: 'row', children: [button('Switch', 'useDirect')] },
          ],
        }
  // How to turn on Chrome's switch, for when Kothar couldn't open the page or the user closed it.
  const switchSteps: ExtensionView[] = [
    { type: 'text', text: '1. In Chrome, open this page:', small: true },
    { type: 'text', text: INSPECT_URL, mono: true, small: true, tone: 'muted', copy: true },
    { type: 'text', text: '2. Turn on Allow remote debugging.', small: true },
    { type: 'text', text: '3. Click Allow when Chrome asks.', small: true },
  ]

  // Settings → Browser, straight to Chrome: Connect Chrome opens Chrome's switch, and the page finishes by itself once
  // it's on and the user clicked Allow. Then only how it is now; a Chrome that's merely closed is a calm line.
  const directView = (): ExtensionView => {
    if (!direct) return stack([heading, { type: 'text', text: 'Starting…', small: true, tone: 'muted' }])
    const name = direct.chrome?.install.name ?? 'Chrome'
    switch (direct.state) {
      case 'connected':
        return stack([
          heading,
          { type: 'row', children: [{ type: 'text', text: name }, { type: 'badge', text: 'Connected', tone: 'success' }] },
          { type: 'text', text: 'Agents’ tabs open in a Kothar window. They can’t see or touch your other tabs.', small: true, tone: 'muted' },
          otherRoute(),
        ])
      case 'closed':
        return stack([
          heading,
          { type: 'row', children: [{ type: 'text', text: name }, { type: 'badge', text: 'Not open', tone: 'muted' }] },
          { type: 'text', text: 'Kothar connects when an agent needs Chrome. Chrome asks you to Allow once each time it starts.', small: true, tone: 'muted' },
          { type: 'section', title: 'Set up again', open: false, children: [...switchSteps, { type: 'row', children: [button('Connect Chrome', 'connect')] }] },
          otherRoute(),
        ])
      case 'asking':
        return stack([heading, { type: 'notice', tone: 'info', busy: true, text: `Click Allow in ${name}.` }])
      case 'switchOff':
        return stack([
          heading,
          // Never connected: the page's own Cancel, where Connect Chrome was, turns Browser back off. Setting up again
          // after it connected once, this one stops only the waiting, so Browser stays on.
          { type: 'notice', tone: 'info', busy: true, text: `In ${name}, turn on Allow remote debugging. Kothar connects as soon as it’s on.`, ...(everConnectedAnyRoute() && { buttons: [button('Cancel', 'cancel')] }) },
          { type: 'section', title: 'Page didn’t open?', open: false, children: switchSteps },
          otherRoute(),
        ])
      case 'refused':
        return stack([
          heading,
          { type: 'notice', tone: 'warning', text: `${name} didn’t let Kothar in.`, hint: 'Click Allow when Chrome asks.', buttons: [button('Try again', 'connect', true)] },
          otherRoute(),
        ])
      case 'tooOld':
        return stack([
          heading,
          { type: 'notice', tone: 'warning', text: `This ${name} is too old to connect without an extension. Update it to version ${MIN_CHROME} or later, or use the Kothar extension.`, buttons: [button('Use the extension', 'useExtension', true), button('Check again', 'connect')] },
        ])
      case 'denied':
        return stack([
          heading,
          { type: 'notice', tone: 'warning', text: `Kothar can’t read ${name}’s folder to find it.`, hint: 'Allow it in Mac settings, Files & Folders.', buttons: [button('Try again', 'connect', true)] },
          otherRoute(),
        ])
      case 'noChrome':
        return stack([
          heading,
          { type: 'notice', tone: 'warning', text: 'Kothar can’t find Google Chrome on this computer. Install it, then try again.', buttons: [button('Try again', 'connect', true)] },
          otherRoute(),
        ])
      default:
        return stack([heading, { type: 'row', children: [button('Connect Chrome', 'connect', true)] }, { type: 'text', text: 'Then turn on one switch in Chrome and click Allow.', small: true, tone: 'muted' }, otherRoute()])
    }
  }

  // Settings → Browser: connecting Chrome once, then only how it is now. Each state says what the user does about it.
  const settingsView = (): ExtensionView => {
    if (!started) {
      return stack([
        heading,
        { type: 'text', text: 'Click Connect Chrome, then turn on one switch in Chrome and click Allow. You do it once; after that it works in every space.', small: true, tone: 'muted' },
      ])
    }
    if (route === 'direct') return directView()
    return extensionView()
  }

  // Settings → Browser through the Kothar extension: loading it in Chrome once, pairing, then only how it is now; a
  // Chrome that's merely closed is a calm wait, not the setup steps again.
  const extensionView = (): ExtensionView => {
    if (!relay) return stack([heading, { type: 'text', text: 'Starting…', small: true, tone: 'muted' }])
    switch (relay.state) {
      case 'connected':
        return stack([
          heading,
          { type: 'row', children: [{ type: 'text', text: 'Chrome' }, { type: 'badge', text: 'Connected', tone: 'success' }] },
          { type: 'text', text: 'Agents can’t see or touch your other tabs. Drag a tab out of the Kothar group to take it back.', small: true, tone: 'muted' },
          // An older copy in Chrome than the one Kothar wrote to its folder, that didn't (or couldn't) reload itself.
          ...(userMustReload()
            ? [{ type: 'notice', tone: 'warning', text: 'The Kothar extension in Chrome is an older copy: open chrome://extensions and click Kothar’s reload button.' } as ExtensionView]
            : []),
          // A copy Chrome loaded from another folder: adding Kothar's own replaces it (same id), so no remove step.
          ...(fromAnotherFolder()
            ? [
                { type: 'notice', tone: 'warning', text: 'Chrome runs an old copy of the Kothar extension from another folder. Add this one to replace it.' } as ExtensionView,
                ...loadSteps(),
              ]
            : []),
          {
            type: 'section',
            title: 'Pair again',
            open: false,
            children: [
              {
                type: 'text',
                text: pairsItself()
                  ? 'Only for a Chrome that doesn’t connect by itself, such as on another computer: paste this code into its Kothar extension.'
                  : 'Only for a new Chrome profile or computer: paste this code into its Kothar extension.',
                small: true,
                tone: 'muted',
              },
              { type: 'text', text: relay.code, mono: true, small: true, tone: 'muted', copy: true },
              newCode(),
            ],
          },
          otherRoute(),
        ])
      case 'closed':
        return stack([
          heading,
          opening
            ? { type: 'notice', tone: 'info', busy: true, text: 'Opening Chrome…' }
            : launchFailure === 'noAnswer'
              ? { type: 'notice', tone: 'warning', text: 'Chrome is open, but its Kothar extension didn’t connect.', hint: 'Turn it on or reload it at chrome://extensions.' }
              : launchFailure
                ? { type: 'notice', tone: 'warning', text: launchFailure === 'noChrome' ? 'Kothar can’t find Chrome to open it.' : 'Chrome didn’t start.', hint: 'Open it and it connects on its own.' }
                : { type: 'notice', tone: 'info', text: 'Chrome isn’t connected now. Kothar opens it when an agent needs it.' },
          { type: 'section', title: 'Set up again', open: false, children: [...steps(relay.code), newCode()] },
          otherRoute(),
        ])
      case 'newCode':
        // Pairing by itself, Chrome fetches the new code on its next try: a short wait, the code folded away.
        if (pairsItself()) {
          return stack([
            heading,
            { type: 'notice', tone: 'info', busy: true, text: 'Chrome is picking up the new pairing code…', hint: 'Or Chrome is closed: it connects when you open it.' },
            byHand(relay.code),
          ])
        }
        return stack([
          heading,
          { type: 'notice', tone: 'warning', text: 'Chrome needs the new pairing code: click the Kothar extension’s icon in Chrome and paste it.' },
          { type: 'text', text: relay.code, mono: true, small: true, tone: 'muted', copy: true },
          { type: 'section', title: 'Set up again', open: false, children: [...steps(relay.code), newCode()] },
        ])
      case 'portBusy':
        return stack([
          heading,
          {
            type: 'notice',
            tone: 'warning',
            busy: true,
            text: 'Another app is in Chrome’s way, often a second Kothar. Quit it and Chrome reconnects by itself.',
            hint: `It uses port ${relay.port}, which Chrome connects on.`,
            buttons: [
              {
                type: 'button',
                label: 'Use another port',
                action: { name: 'movePort' },
                confirm: {
                  text: 'Use another port?',
                  body: pairsItself() ? 'Chrome reconnects on the new port by itself.' : 'Chrome then needs the new pairing code, pasted into the Kothar extension.',
                  ok: 'Use another port',
                },
              },
            ],
          },
        ])
      default:
        return stack([
          heading,
          ...steps(relay.code),
          { type: 'notice', tone: 'info', busy: true, text: 'Waiting for Chrome…' },
          ...(pairsItself() ? [byHand(relay.code)] : []),
          otherRoute(),
        ])
    }
  }

  const extension: Extension = {
    id: 'browser',
    name: 'Browser',
    summary: 'Agents use your Chrome, with your logins',
    docs: 'https://kothar.sh/docs/extensions/browser/',
    // One calm line on Settings → Browser; how it works (tabs in the background, the user doing sign-ins) is in its ⓘ
    // tooltip there (BROWSER_MORE in settings/parts.tsx) and on its docs page.
    description: 'Agents browse in your own Chrome, with your logins, in a Kothar window of their own.',
    // Part of Kothar, but it reaches into the user's own Chrome, so it waits for them to turn it on.
    enabledByDefault: false,
    // Its whole folder, from every agent: the pairing code (the relay's chrome-extension.json and the native host's
    // pairing.msg) lets whoever holds it take Chrome's place, see other spaces' browser calls and answer them. Chrome runs
    // the host itself, outside any sandbox, and agents' browser tools go through Kothar, so neither needs to read it.
    keepFromAgents: ['.'],
    prompts: [
      { id: 'browser', label: 'How to use the browser', text: BROWSER_INSTRUCTIONS, where: 'instructions' },
      { id: 'your-chrome', label: 'Your own Chrome', text: YOUR_CHROME_INSTRUCTIONS, where: 'instructions' },
    ],
    settingsVersion: 4,
    // Version 0 had a picker of where the browser ran (your Chrome, a debugging port, the Playwright Extension, a
    // window, a copy of your Chrome's logins). Version 1 had a Browser picker (installed Chrome or a bundled Chromium).
    // Version 2 could run a copy of one of the user's profiles. Version 3 picked Kothar's own profile per space or the
    // user's Chrome, and closed an idle space's browser. The user's Chrome is the only way now, so all of those go.
    migrateSettings(saved, from) {
      if (from >= 4) return saved
      const {
        engine: _engine,
        profileFolder: _folder,
        profile: _profile,
        idleMinutes: _idle,
        browser: _browser,
        port: _port,
        extensionToken: _token,
        background: _background,
        ...kept
      } = saved
      return kept
    },
    settings: BASE_SETTINGS,

    // On, nothing works until the Kothar Chrome extension connects: the page says so (the relay's onChange refreshes
    // it). While the relay is still starting, nothing is known yet.
    // Closed after pairing is a calm wait, not something the user must do now.
    needs: () => {
      if (route === 'direct') {
        const state = direct?.state
        if (state === 'notSetUp' || state === 'switchOff') {
          if (!everConnectedAnyRoute()) return NEEDS_CHROME
          return state === 'notSetUp' ? 'Click Connect Chrome' : 'Turn on Chrome’s switch'
        }
        if (state === 'asking') return 'Click Allow in Chrome'
        if (state === 'refused') return 'Chrome didn’t let Kothar in'
        if (state === 'tooOld') return 'Chrome is too old: update it or use the extension'
        if (state === 'denied') return 'Kothar can’t read Chrome’s folder'
        if (state === 'noChrome') return 'Install Google Chrome'
        return undefined
      }
      const state = relay?.state
      if (state === 'unpaired') return everConnectedAnyRoute() ? 'Set up the Kothar extension in Chrome' : NEEDS_CHROME
      if (state === 'newCode') return pairsItself() ? undefined : 'Paste the new code in Chrome'
      if (state === 'portBusy') return 'Another app is in Chrome’s way'
      return undefined
    },

    settingsView: {
      render: () => settingsView(),
      onAction(action) {
        if (action.name === 'openExtensions') return openExtensionsPage()
        if (action.name === 'showFolder') return host?.reveal(chromeExtensionDir(host.storage.dir))
        if (action.name === 'connect') return direct?.begin()
        if (action.name === 'cancel') return direct?.cancel()
        if (action.name === 'useExtension') return useRoute('extension')
        if (action.name === 'useDirect') return useRoute('direct')
        if (action.name === 'repair') relay?.repair()
        if (action.name === 'movePort') return relay?.movePort()
      },
    },

    // Sessions that take MCP servers get the browser once Chrome has connected, so they get this too. Before that, one
    // line, so the agent can tell the user why it has no browser instead of saying nothing.
    instructions: ({ tools }, { host: h }) => {
      if (!tools) return undefined
      if (!everConnected()) return NOT_CONNECTED_NOTE
      return `${promptOf(h, 'browser', BROWSER_INSTRUCTIONS)} ${promptOf(h, 'your-chrome', YOUR_CHROME_INSTRUCTIONS)}`
    },

    async onStart({ host: given }) {
      host = given
      started = true
      // Kothar's own profiles, logins and all, and copies of the user's profiles, that an older Kothar made.
      for (const folder of OLD_PROFILE_FOLDERS) rmSync(join(host.storage.dir, folder), { recursive: true, force: true })
      route = options.route ?? savedRoute(host.storage.dir)
      connectedBefore = connectedByEitherRoute(host.storage.dir)
      browserTools.tidy.load()
      if (route === 'direct') {
        await startTheDirect()
        // Turning Browser on is Connect Chrome: the first time only, straight on to Chrome's switch. Kothar starting
        // with Browser on but Chrome never connected doesn't open Chrome again: the page's Connect Chrome does.
        const opened = join(host.storage.dir, OPENED_FILE)
        if (direct && !direct.everConnected && !existsSync(opened)) {
          mkdirSync(host.storage.dir, { recursive: true })
          writeFileSync(opened, '')
          direct.begin()
        }
        return
      }
      // The folder Chrome loads the Kothar extension from, up to date with this release.
      writeChromeExtension(chromeExtensionDir(host.storage.dir))
      await startTheRelay()
    },

    async onStop(context) {
      started = false
      // Turned off by the user (not Kothar quitting): their next Connect Chrome opens Chrome's switch again.
      const h = context?.host ?? host
      try {
        if (h && typeof h.extensionEnabled === 'function' && !h.extensionEnabled('browser')) {
          rmSync(join(h.storage.dir, OPENED_FILE), { force: true })
          // Nothing pairs with a Browser that's off: its host leaves Chrome's folders.
          dropNativeHost(h.storage.dir)
        }
      } catch {}
      host?.refresh?.()
      stopWaiting(notConnected('off'))
      await browserTools.stop()
      for (const end of chromeWaits.values()) end('stopped')
      for (const chatId of [...queued.keys()]) dropQueued(chatId)
      await stopTheRelay()
      await stopTheDirect()
    },

    tools: [
      ...browserTools.tools,
      handOffTool(HAND_OFF_TOOL, HAND_OFF_DESCRIPTION, '"Sign in to GitHub"'),
      handOffTool(SHOW_TOOL, SHOW_DESCRIPTION, '"The chart on this page is empty"'),
    ],

    // From the Actions list (⌘P), at any time: the space's tabs in front in Chrome.
    commands: [
      {
        id: 'show-browser',
        label: 'Show browser',
        hint: 'Its tabs, in Chrome',
        shown: (chat) => isConnected() && !!spaceIdOf(chat.id),
        run: (chat) => {
          const spaceId = spaceIdOf(chat.id)
          if (spaceId) return void focus(spaceId, chat.id).catch(() => {})
        },
      },
    ],

    onWaitAction(chat, answer) {
      const waiting = chromeWaits.get(chat.id)
      if (!waiting) return
      if ('message' in answer) return waiting('message')
      if (answer.button === 'open') browserTools.tidy.shown(chat.id)
      if (answer.button === 'open') return void focus(spaceIdOf(chat.id) ?? '', chat.id).catch(() => {})
      if (answer.button === 'done') return waiting('done')
    },

    onStatusChanged(chat: ChatDetail, status) {
      if (status === 'stopping' || status === 'idle') {
        chromeWaits.get(chat.id)?.('stopped')
        dropQueued(chat.id)
        stopWaiting('The chat was stopped while waiting for Chrome', chat.id)
      }
      if (status === 'idle') browserTools.ended(chat.id, 'turn')
      else if (status !== 'stopping') browserTools.working(chat.id)
    },

    onChatArchived(chat, archived) {
      if (archived) {
        browserTools.ended(chat.id, 'gone')
        dropQueued(chat.id)
      }
    },

    onChatRemoved(chat) {
      browserTools.ended(chat.id, 'gone')
      dropQueued(chat.id)
    },
  }

  return { extension, cdpUrl }
}

export default createBrowserExtension().extension
