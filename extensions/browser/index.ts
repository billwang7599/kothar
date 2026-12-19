import { join } from 'node:path'
import { readFileSync, rmSync } from 'node:fs'
import type { ChatDetail, Extension, ExtensionHost, ExtensionSetting, ExtensionTool, ExtensionView } from '@kothar/extension-api'
import { chromeExtensionDir, EXTENSION_DIR, notConnected, writeChromeExtension, type Relay, type RelayOptions, type RelayTab, startRelay } from './relay.ts'
import { createBrowserTools } from './tools.ts'

// Part of Kothar, off until the user turns it on and connects their Chrome once (Settings → Browser);
// from then on it works in every space. Agents browse in the user's own Chrome, through the Kothar Chrome extension
// (relay.ts): every space's tabs are in one blue "Kothar" tab group in the window the user last used, each tab its
// space's, opened in the background, and each chat a tab of its own there. Agents drive their tabs with Kothar's own browser tools (tools.ts), over CDP through the relay.
// When a page needs the user (a sign-in, CAPTCHA, payment), ask_user_in_browser brings the chat's tab to the front in
// their Chrome; they do it there, with their own logins, and click Done in the chat. Kothar runs no browser of its own.

export const HAND_OFF_TOOL = 'ask_user_in_browser'

// The version of the Chrome extension this Kothar ships (its manifest's). Chrome runs an unpacked extension's files as
// they were when it last loaded them, so a connected copy that says another version (or none: before 1.2) is older.
export const SHIPPED_VERSION: string = JSON.parse(readFileSync(join(EXTENSION_DIR, 'manifest.json'), 'utf8')).version
export const SHOW_TOOL = 'show_browser'

// One of this extension's prompts as the user left it in Settings (host.prompt), else its default, as with a host
// that has no prompts (a test's).
const promptOf = (host: { prompt?: (id: string) => string } | undefined, id: string, fallback: string) =>
  typeof host?.prompt === 'function' ? host.prompt(id) : fallback

export const BROWSER_INSTRUCTIONS =
  'Browser (the browser_* tools): open a page with browser_open and read it from the snapshot it returns; act on it ' +
  'with browser_act and browser_type by the refs in the snapshot (e12), and each returns only what changed. A long ' +
  'page comes in parts: call browser_snapshot with the cursor it gives, or browser_find to find text on it. Take a ' +
  'screenshot only when how it looks matters. browser_console and browser_network show the page\'s console and ' +
  "requests. browser_cdp sends a DevTools command to your tab for what the other tools can't do. You get a tab of your " +
  "own; other chats in this space have theirs, so leave tabs browser_tabs marks as another chat's alone. Close the " +
  'tabs you opened when you are done with them. Your tabs stay open between messages. When a page needs the user (a ' +
  `sign-in, CAPTCHA, 2FA, payment, or anything you shouldn't do for them), call ${HAND_OFF_TOOL}: they do it ` +
  'themselves in their own Chrome. Never ask them for passwords or codes, in the chat or anywhere else. To show them ' +
  `something on a page, call ${SHOW_TOOL}.`

export const YOUR_CHROME_INSTRUCTIONS =
  "The browser is the user's own Chrome: your tabs are in its blue Kothar tab group there, with the user's " +
  "logins, and you can't see or touch their other tabs. If a site wants a sign-in, the user signs in there themselves " +
  `through ${HAND_OFF_TOOL}, and you carry on signed in.`

export const HAND_OFF_DESCRIPTION =
  "Brings your tab to the front in the user's own Chrome, for what only they can or should do: sign in, solve a " +
  'CAPTCHA, enter a 2FA code, pay, confirm. They do it there, with their own logins, and this call waits until they ' +
  'click Done (or send you a message). Never ask for passwords or codes yourself. Then this returns the open tabs; ' +
  'take a browser_snapshot before acting again, as the page may have changed. If another chat in this space is ' +
  'waiting on the user, this waits its turn.'

export const SHOW_DESCRIPTION =
  "Brings your tab to the front in the user's own Chrome so they can look at something: a page, a result, a problem " +
  'you want them to see. This call waits until they click Done (or send you a message), then returns the open tabs. ' +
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
]

// What Kothar's own profile mode kept in the extension's folder: a profile per space for each browser it ran on, and
// copies of the user's profiles before that. Logins and cookies, so they go when the extension starts.
export const OLD_PROFILE_FOLDERS = ['chrome-profiles', 'edge-profiles', 'brave-profiles', 'arc-profiles', 'chromium-profiles', 'profiles', 'mirrors']

export type BrowserExtensionOptions = {
  // Tests start the relay on a spare port, with the fake extension's Origin.
  relay?: Partial<RelayOptions>
  // How long the browser tools wait for a quiet network after an action.
  settleMs?: number
  // How long a call waits for an extension that connected before to come back (RECONNECT_WAIT_MS).
  reconnectMs?: number
}

// The Chrome extension tries again within a second or so of Kothar starting, then every few seconds.
const RECONNECT_WAIT_MS = 6000
// After a wait for Chrome that came to nothing, calls fail at once for this long rather than each waiting again: an
// agent that tries again shouldn't spend the wait on every call while Chrome stays closed.
const FAIL_FAST_MS = 30_000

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

  // The relay to the Kothar Chrome extension, from start to stop.
  let relay: Relay | undefined
  let relayStarting: Promise<Relay | undefined> | undefined
  const startTheRelay = async () => {
    if (!host) return
    relayStarting ??= startRelay({
      stateFile: join(host.storage.dir, 'chrome-extension.json'),
      nameOf: (spaceId) => host?.space(spaceId)?.name,
      onChange: () => {
        reloadIfOld()
        host?.refresh?.()
      },
      ...options.relay,
    })
      .then((made) => {
        relay = made
        host?.refresh?.()
        return made
      })
      .catch(() => (relayStarting = undefined))
    await relayStarting
  }

  // An older copy of the Chrome extension, connected: it's asked to reload itself once per version it says, so Chrome
  // loads the files written to its folder at start. One that can't (before 1.2), or is still old after, is the user's
  // to reload: Settings says how.
  const reloadsAsked = new Set<string>()
  const outOfDate = () => !!relay?.connected && relay.version !== SHIPPED_VERSION
  const reloadIfOld = () => {
    if (!relay || !outOfDate() || !relay.canReload || reloadsAsked.has(relay.version ?? '')) return
    reloadsAsked.add(relay.version ?? '')
    void relay.reload().catch(() => {})
  }
  const userMustReload = () => outOfDate() && (!relay!.canReload || reloadsAsked.has(relay!.version ?? ''))

  // Why there's no browser now, for an agent or the user.
  const whyNot = () => notConnected(relay?.state ?? 'off', relay?.port)
  // The space's DevTools endpoint on the relay. While the extension isn't connected it fails at once, saying why,
  // unless it has connected before: then it's likely reconnecting (Kothar or Chrome just started), so it waits a
  // few seconds for it first, once: after a wait that came to nothing, calls fail at once for a while.
  let gaveUpAt = -Infinity
  const cdpUrl = async (spaceId: string) => {
    if (relay && !relay.connected && relay.paired && Date.now() - gaveUpAt > FAIL_FAST_MS) {
      if (!(await relay.connection(options.reconnectMs ?? RECONNECT_WAIT_MS))) gaveUpAt = Date.now()
    }
    if (!relay?.connected) throw new Error(whyNot())
    return relay.cdpUrl(spaceId)
  }
  const browserTools = createBrowserTools({
    host: () => host,
    spaceIdOf,
    endpointOf: cdpUrl,
    activity: (chatId, title, detail) => activityOf(chatId, title, detail),
    // Agents get the browser once Chrome has connected at least once: before that they'd only pay for tools that fail.
    ready: () => !!relay?.everPaired,
    ...(options.settleMs !== undefined && { settleMs: options.settleMs }),
  })

  // Brings the space's group to the front in the user's Chrome, with the chat's own tab showing when it has one.
  const focus = (spaceId: string, chatId?: string) => {
    if (!relay) return Promise.reject(new Error(whyNot()))
    return relay.focus(spaceId, chatId === undefined ? undefined : browserTools.tabOf(chatId))
  }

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
      ? " A pop-up window (a sign-in, say) opened from your tab is still open outside the group: it's in browser_tabs."
      : ''
    return `${said} Your tabs are still in the Kothar tab group in the user's Chrome.${popups} Open tabs (* is the one in front):\n${list}`
  }

  // Shows the user the chat's tab in their Chrome and waits for Done.
  const inYourChrome = async (spaceId: string, chatId: string, reason: string, tool: string) => {
    if (!relay?.connected) throw new Error(whyNot())
    if (chromeWaits.has(chatId)) throw new Error('This chat is already waiting on the user in Chrome')
    // Asking the user to act in a tab must be in this chat's own: never another chat's, which the space's fallback
    // could pick. show_browser may show the space's tabs.
    if (tool === HAND_OFF_TOOL && browserTools.tabOf(chatId) === undefined) {
      throw new Error('You have no tab of your own yet: open the page with browser_open, or take its tab with browser_tabs switch, then call this again')
    }
    if (!(await focus(spaceId, chatId))) {
      throw new Error("This space has no tabs in the user's Chrome yet; open the page first, then call this again")
    }
    const ended = new Promise<HowEnded>((resolve) => chromeWaits.set(chatId, resolve))
    const title = tool === SHOW_TOOL ? 'An agent wants to show you something' : 'Chrome needs you'
    try {
      host?.notify?.({ chatId, title, body: reason })
    } catch {}
    host?.wait(chatId, {
      text: `Chrome: ${reason}`,
      buttons: [
        { id: 'open', label: 'Show tab' },
        { id: 'done', label: 'Done', primary: true, closes: true, hint: 'The agent carries on' },
      ],
    })
    activityOf(chatId, tool === SHOW_TOOL ? 'Showed you its tab in Chrome' : 'Asked you to take over in Chrome', `Why: ${reason}`)
    const how = await ended
    chromeWaits.delete(chatId)
    try {
      host?.endWait(chatId)
    } catch {}
    const tabs = await relay?.tabs(spaceId).catch(() => [])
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
    offered: (caller) => !!relay?.everPaired && !!spaceIdOf(caller.id),
    async run(input, { caller }) {
      const reason = typeof input.reason === 'string' && input.reason.trim() ? input.reason.trim() : 'Your turn'
      const spaceId = spaceIdOf(caller.id)
      if (!spaceId) throw new Error('This chat has no browser')
      if (!relay?.connected) throw new Error(whyNot())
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

  const NEEDS_CHROME = 'Connect Chrome to start'
  // Whether it's on (started), so its page can say what to do while it's off.
  let started = false

  // Connecting Chrome, step by step: the folder Chrome loads the Kothar extension from (in Kothar's folder, which
  // Chrome's folder picker hides: ⌘⇧G takes a pasted path, and Show in Finder opens it), and the pairing code.
  const steps = (code: string): ExtensionView[] => [
    { type: 'text', text: '1. In Chrome, open chrome://extensions and turn on Developer mode.', small: true },
    { type: 'text', text: '2. Click Load unpacked and pick this folder. Chrome’s picker hides it: press ⌘⇧G there and paste the path.', small: true },
    { type: 'text', text: chromeExtensionDir(host!.storage.dir), mono: true, small: true, tone: 'muted', copy: true, reveal: true },
    { type: 'text', text: '3. Click the Kothar extension’s icon in Chrome and paste this code:', small: true },
    { type: 'text', text: code, mono: true, small: true, tone: 'muted', copy: true },
  ]
  const newCode: ExtensionView = {
    type: 'row',
    children: [
      {
        type: 'button',
        label: 'New code',
        action: { name: 'repair' },
        confirm: { text: 'Make a new pairing code?', body: 'Chrome disconnects until you paste the new code into the Kothar extension.', ok: 'New code' },
      },
    ],
  }

  // Settings → Browser: connecting the Kothar extension in the user's Chrome once, then only how it is now. Each state
  // says what the user does about it, and a Chrome that's merely closed is a calm wait, not the setup steps again.
  const settingsView = (): ExtensionView => {
    const stack = (children: ExtensionView[]): ExtensionView => ({ type: 'stack', gap: 'tight', children })
    const heading: ExtensionView = { type: 'heading', text: 'Your Chrome' }
    if (!started) {
      return stack([
        heading,
        { type: 'text', text: 'Click Connect Chrome, then three short steps in Chrome. You do it once; after that it works in every space.', small: true, tone: 'muted' },
      ])
    }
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
          { type: 'section', title: 'Pair again', open: false, children: [{ type: 'text', text: 'Only for a new Chrome profile or computer: paste this code into its Kothar extension.', small: true, tone: 'muted' }, { type: 'text', text: relay.code, mono: true, small: true, tone: 'muted', copy: true }, newCode] },
        ])
      case 'closed':
        return stack([
          heading,
          { type: 'notice', tone: 'info', busy: true, text: 'Waiting for Chrome. Open it and it connects on its own.', hint: 'Or its Kothar extension is off.' },
          { type: 'section', title: 'Set up again', open: false, children: [...steps(relay.code), newCode] },
        ])
      case 'newCode':
        return stack([
          heading,
          { type: 'notice', tone: 'warning', text: 'Chrome needs the new pairing code: click the Kothar extension’s icon in Chrome and paste it.' },
          { type: 'text', text: relay.code, mono: true, small: true, tone: 'muted', copy: true },
          { type: 'section', title: 'Set up again', open: false, children: [...steps(relay.code), newCode] },
        ])
      case 'portBusy':
        return stack([
          heading,
          {
            type: 'notice',
            tone: 'warning',
            busy: true,
            text: `Another app is using port ${relay.port}, which Chrome connects on. Quit it and Chrome reconnects on its own.`,
            hint: 'Often a second copy of Kothar.',
            buttons: [
              {
                type: 'button',
                label: 'Use another port',
                action: { name: 'movePort' },
                confirm: { text: 'Use another port?', body: 'Chrome then needs the new pairing code, pasted into the Kothar extension.', ok: 'Use another port' },
              },
            ],
          },
        ])
      default:
        return stack([
          heading,
          ...steps(relay.code),
          { type: 'notice', tone: 'info', busy: true, text: 'Waiting for Chrome…' },
        ])
    }
  }

  const extension: Extension = {
    id: 'browser',
    name: 'Browser',
    summary: 'Agents use your Chrome, with your logins',
    docs: 'https://kothar.sh/docs/extensions/browser/',
    // One calm line on Settings → Browser; how it works (one Kothar tab group, the user doing sign-ins) is in its ⓘ
    // tooltip there (BROWSER_MORE in settings/parts.tsx) and on its docs page.
    description: 'Agents browse in your own Chrome, with your logins, in one Kothar tab group.',
    // Part of Kothar, but it reaches into the user's own Chrome, so it waits for them to turn it on.
    enabledByDefault: false,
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
      const state = relay?.state
      if (state === 'unpaired') return NEEDS_CHROME
      if (state === 'newCode') return 'Paste the new code in Chrome'
      if (state === 'portBusy') return 'Chrome can’t connect: its port is busy'
      return undefined
    },

    settingsView: {
      render: () => settingsView(),
      onAction(action) {
        if (action.name === 'repair') relay?.repair()
        if (action.name === 'movePort') return relay?.movePort()
      },
    },

    // Sessions that take MCP servers get the browser once Chrome has connected, so they get this too.
    instructions: ({ tools }, { host: h }) => {
      if (!tools || !relay?.everPaired) return undefined
      return `${promptOf(h, 'browser', BROWSER_INSTRUCTIONS)} ${promptOf(h, 'your-chrome', YOUR_CHROME_INSTRUCTIONS)}`
    },

    async onStart({ host: given }) {
      host = given
      started = true
      // Kothar's own profiles, logins and all, and copies of the user's profiles, that an older Kothar made.
      for (const folder of OLD_PROFILE_FOLDERS) rmSync(join(host.storage.dir, folder), { recursive: true, force: true })
      // The folder Chrome loads the Kothar extension from, up to date with this release.
      writeChromeExtension(chromeExtensionDir(host.storage.dir))
      await startTheRelay()
    },

    async onStop() {
      started = false
      host?.refresh?.()
      await browserTools.stop()
      for (const end of chromeWaits.values()) end('stopped')
      for (const chatId of [...queued.keys()]) dropQueued(chatId)
      const closing = relayStarting
      relayStarting = undefined
      relay = undefined
      await (await closing)?.close()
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
        hint: 'Its Kothar tab group, in Chrome',
        shown: (chat) => !!relay?.connected && !!spaceIdOf(chat.id),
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
      if (answer.button === 'open') return void focus(spaceIdOf(chat.id) ?? '', chat.id).catch(() => {})
      if (answer.button === 'done') return waiting('done')
    },

    onStatusChanged(chat: ChatDetail, status) {
      if (status === 'stopping' || status === 'idle') {
        chromeWaits.get(chat.id)?.('stopped')
        dropQueued(chat.id)
      }
    },

    onChatArchived(chat, archived) {
      if (archived) {
        browserTools.forget(chat.id)
        dropQueued(chat.id)
      }
    },

    onChatRemoved(chat) {
      browserTools.forget(chat.id)
      dropQueued(chat.id)
    },
  }

  return { extension, cdpUrl }
}

export default createBrowserExtension().extension
