// The browser tools agents call, as Kothar extension tools on the Kothar MCP server: a few small ones for the usual
// jobs (open a page, read it, find text on it, click, type, tabs, a screenshot, its console and requests) and
// browser_cdp, the raw DevTools protocol on the chat's own tab, for the rest. All of them drive the space's tabs in the
// user's Chrome over Kothar's own CDP client (client.ts), through the Kothar Chrome extension's relay (relay.ts). Here is
// the list of tools and what each takes; what they do is in page-reader.ts and page-actions.ts, on the tabs of
// tab-connections.ts, asking through permission.ts.
import type { ExtensionHost, ExtensionTool, ExtensionValues, McpToolResult } from '@kothar/extension-api'
import { CdpError, nextReady, type Page, READY_CAP_MS, settle, unlessDialog } from './client.ts'
import { ConsoleLog, EARLIER_REQUESTS, LOG_MAX, NetworkLog } from './logs.ts'
import { ACTIONS, afterText, carriedBy, createPageActions, element, idleOf, QUIET_CAP_MS, stepName, target, typeInto } from './page-actions.ts'
import { evaluate, isExpression, onElement } from './page-eval.ts'
import { changesText, dialogText, find, header, snapshotText, type View } from './page-reader.ts'
import { type Asks, createAsks, knownLoose, mayOpen, mayShow, unlessRefused, where } from './permission.ts'
import { ALL_EVENTS, WATCH_EVENTS } from './relay.ts'
import { checkAction, checkAddress, checkCdp, checkSession, checkTaken, type Verdict, type Where } from './safety.ts'
import { CLOSED_NOTE, type Connection, type ConnectionOptions, createTabConnections, idOf, tabOf } from './tab-connections.ts'

// What the tools need from the extension, besides what a space's connection does.
export type ToolsOptions = ConnectionOptions & {
  host: () => ExtensionHost | undefined
  spaceIdOf: (chatId: string) => string | undefined
  // Listed in the chat's Activity.
  activity: (chatId: string, title: string, detail?: string) => void
  // Whether the browser can be offered at all now (the extension started).
  ready: () => boolean
  // How long the network must be quiet before a page is read (tests: shorter).
  settleMs?: number
  // The most a page that arrived waits to count as ready, still streaming in (tests: shorter).
  readyCapMs?: number
}

// The longest a browser_cdp answer or its events may be, in characters.
export const CDP_RESULT_CHARS = 8_000
const EVENTS_MAX = 50
// The tallest whole-page screenshot, in CSS pixels; a longer page is cut there, and the reply says so.
const FULL_PAGE_MAX = 8_000

// The events browser_console and browser_network need passed on, beyond those every tab passes on (agent.js WATCHABLE).
const CONSOLE_EVENTS = ['Runtime.consoleAPICalled', 'Runtime.exceptionThrown', 'Log.entryAdded']
const NETWORK_EVENTS = ['Network.responseReceived', 'Network.webSocketCreated', 'Network.webSocketClosed']
// How many console messages or requests a list shows unless asked for more.
const LIST_DEFAULT = 50
// The longest browser_eval's script may run.
const EVAL_MAX_MS = 30_000

// Addresses on this computer or the local network: dev servers, mostly, which speak plain http.
const LOCAL_HOST = /^(localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\]|[\w-]+(?:\.[\w-]+)*\.(?:local|localhost))(:\d+)?(?:[/?#]|$)/i
// Schemes a URL may be given with that have no //: everything else needs it, so localhost:3000 isn't read as one.
const NO_SLASH_SCHEMES = /^(about|data|blob|javascript|mailto|chrome|view-source):/i

/** The address browser_open goes to: as given with a scheme, http:// for a local host, else https://. */
export function addressOf(url: string) {
  if (/^[a-z][\w+.-]*:\/\//i.test(url) || NO_SLASH_SCHEMES.test(url)) return url
  return `${LOCAL_HOST.test(url) ? 'http' : 'https'}://${url}`
}

export function trimmed(text: string, max = CDP_RESULT_CHARS) {
  return text.length > max ? `${text.slice(0, max)}… (${(text.length - max).toLocaleString()} more characters cut)` : text
}

/** A summary's one line, short. */
const clip = (text: string, max = 80) => {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max - 1)}…` : one
}

export function createBrowserTools(options: ToolsOptions) {
  const settleMs = options.settleMs ?? 200
  const readyCapMs = options.readyCapMs ?? READY_CAP_MS
  const { connections, current, connect, pageFor, tidy } = createTabConnections(options)
  const { afterAction, actOnce, runSteps } = createPageActions({ settleMs, readyCapMs })

  // The space's browser and this chat's tab, or why there's none. leaving: the call only sends the tab to another page.
  const open = async (asks: Asks, chatId: string, { create = false, leaving = false } = {}) => {
    const spaceId = options.spaceIdOf(chatId)
    if (!spaceId) throw new Error('This chat has no browser')
    const connection = await connect(spaceId, chatId)
    const page = await pageFor(chatId, spaceId, connection, create)
    if (!leaving) await mayShow(asks, connection, page, readyCapMs)
    return { connection, page, spaceId }
  }

  // The chat's tab as it is now, connecting to nothing and opening nothing; undefined when it has none yet.
  const tabNow = async (chatId: string) => {
    const connection = await connections.get(options.spaceIdOf(chatId) ?? '')?.catch(() => undefined)
    if (!connection || connection.client.closed) return undefined
    return { connection, page: connection.pages.get(current.get(chatId) ?? '') }
  }
  // Where a call would act, for what it asks: the tab's page, or as much as is known before there's one.
  const whereNow = async (chatId: string, at: (connection: Connection, page: Page) => Where = where): Promise<Where> => {
    const now = await tabNow(chatId)
    return now?.page ? at(now.connection, now.page) : { page: "the agent's tab" }
  }

  // Each chat's calls going on, and how a chat ended with some still going: a tab one of them opens after that is closed
  // too, as the call ends.
  const calls = new Map<string, number>()
  const late = new Map<string, 'turn' | 'gone'>()

  type Run = (input: Record<string, any>, call: { caller: { id: string }; asks: Asks }) => Promise<unknown>
  // What a call asks about by itself (safety.ts), or is refused, as far as that's known before it starts; steps: of a
  // batch, how many it has.
  type Carries = (input: Record<string, any>, chatId: string) => Promise<{ verdicts: Verdict[]; steps?: number }>
  // Every tool: offered in a space while the browser can run; each call listed in the Activity, and asked about first
  // when the setting says so, in one card with what the call would ask about by itself.
  const tool = (
    name: string,
    description: string,
    properties: Record<string, object>,
    required: string[],
    summary: (input: Record<string, any>) => string,
    run: Run,
    { reads = false, carries }: { reads?: boolean; carries?: Carries } = {},
  ): ExtensionTool => ({
    name,
    description,
    inputSchema: { type: 'object', properties, ...(required.length && { required }) },
    offered: (caller) => options.ready() && !!options.spaceIdOf(caller.id),
    async run(input, { caller, values, host }: { caller: { id: string }; values: ExtensionValues; host: ExtensionHost }) {
      const said = summary(input)
      options.activity(caller.id, `${name}${said ? `: ${said}` : ''}`)
      const asks = createAsks(host, caller.id)
      if (values.askEachAction) {
        const { verdicts, steps } = (await carries?.(input, caller.id)) ?? { verdicts: [] }
        await asks.begin(checkAction(name, said, input, { askEach: true, reads }), verdicts, steps)
      }
      calls.set(caller.id, (calls.get(caller.id) ?? 0) + 1)
      try {
        const result = await run(input, { caller, asks })
        const opened = !!current.get(caller.id) && tidy.wasClosed(caller.id)
        return withNotes(result, [...(opened ? [`${CLOSED_NOTE}: this is another.`] : []), ...(await notesOf(caller.id))])
      } catch (error) {
        if (error instanceof CdpError) throw new Error(`${error.method}: ${error.message}`)
        throw error
      } finally {
        const left = calls.get(caller.id)! - 1
        if (left) calls.set(caller.id, left)
        else {
          calls.delete(caller.id)
          const how = late.get(caller.id)
          late.delete(caller.id)
          if (how) tidy.ended(caller.id, how)
        }
      }
    },
  })

  // What happened on the chat's tab that the agent should hear (downloads, prompts turned down): told once.
  const notesOf = async (chatId: string): Promise<string[]> => {
    const spaceId = options.spaceIdOf(chatId)
    const connection = spaceId ? await connections.get(spaceId)?.catch(() => undefined) : undefined
    const page = connection?.pages.get(current.get(chatId) ?? '')
    return connection && page ? connection.quiet.notes(page.sessionId) : []
  }
  const withNotes = (result: unknown, notes: string[]): unknown => {
    if (!notes.length) return result
    const text = notes.join('\n')
    if (typeof result === 'string') return `${result}\n${text}`
    const mcp = result as McpToolResult | undefined
    if (mcp && Array.isArray(mcp.content)) return { ...mcp, content: [...mcp.content, { type: 'text' as const, text }] }
    return result
  }

  const REF = { type: 'string', description: 'An element ref from the snapshot, e.g. e12' }
  const STR = { type: 'string' }
  const BOOL = { type: 'boolean' }
  const LIMIT = { type: 'integer', minimum: 1, maximum: LOG_MAX, description: `How many of the newest to show; default ${LIST_DEFAULT}` }
  const limitOf = (input: Record<string, any>) => Math.max(1, Math.min(LOG_MAX, Math.floor(Number(input.limit)) || LIST_DEFAULT))

  // Asks the tab to pass these events on too (the relay; a plain Chrome sends them anyway once their domain is on).
  const watch = (connection: Connection, page: Page, methods: string[]) =>
    connection.client.send(WATCH_EVENTS, { methods }, page.sessionId).catch(() => {})

  // The tab's console, kept from the first ask on: Runtime.enable and Log.enable hand over what the page logged before.
  const consoleOf = async (connection: Connection, page: Page) => {
    const tab = tabOf(connection, page)
    if (tab.console) return tab.console
    if (page.dialog) throw new Error(dialogText(page))
    const log = new ConsoleLog()
    tab.console = log
    try {
      await watch(connection, page, CONSOLE_EVENTS)
      await Promise.all([connection.client.send('Runtime.enable', {}, page.sessionId), connection.client.send('Log.enable', {}, page.sessionId)])
    } catch (error) {
      tab.console = undefined
      throw error
    }
    return log
  }

  // The tab's requests, recorded from the first ask on, after those the page's own timing list already holds.
  const networkOf = async (connection: Connection, page: Page) => {
    const tab = tabOf(connection, page)
    if (tab.network) return tab.network
    if (page.dialog) throw new Error(dialogText(page))
    const log = new NetworkLog()
    await watch(connection, page, NETWORK_EVENTS)
    const { result } = await connection.client
      .send<{ result: { value?: unknown } }>('Runtime.evaluate', { expression: EARLIER_REQUESTS, returnByValue: true }, page.sessionId, 5000)
      .catch(() => ({ result: {} as { value?: unknown } }))
    log.earlier(result.value)
    tab.network = log
    return log
  }

  // The address browser_open goes to, or undefined for a step in the tab's history; and what opening it asks.
  const goingTo = (url: string) => (['reload', 'back', 'forward'].includes(url) ? undefined : addressOf(url))
  const opening = (newTab: unknown) => (connection: Connection, page: Page) => where(connection, page, newTab ? undefined : page.sessionId)

  // A browser_cdp call as it's sent. Page.navigate goes where browser_open would: localhost over http and so on.
  const cdpOf = (input: Record<string, any>) => {
    const method = String(input.method ?? '').trim()
    const params: Record<string, unknown> = input.params && typeof input.params === 'object' ? { ...input.params } : {}
    if (method === 'Page.navigate' && typeof params.url === 'string') params.url = addressOf(params.url.trim())
    return { method, params }
  }
  const refusedCdp = (chatId: string, method: string) => {
    const refused = checkCdp(method)
    if (refused.verdict !== 'refuse') return
    options.activity(chatId, `Refused browser_cdp ${method}`, refused.why)
    throw new Error(`${method} is refused: ${refused.why}`)
  }

  // A tab by its id from the list (t3, or 3 for it), and the other chats using it.
  const tabNamed = (connection: Connection, chatId: string, tab: unknown) => {
    const wanted = `t${String(tab ?? '').trim().replace(/^t/i, '')}`
    const page = connection.pages.list().find((p) => idOf(connection, p.targetId) === wanted && !tidy.closing.has(p.targetId))
    return page && { page, holders: [...current].filter(([chat, id]) => id === page.targetId && chat !== chatId).map(([chat]) => chat) }
  }

  const tools: ExtensionTool[] = [
    tool(
      'browser_open',
      'Opens a URL in your tab (or a new tab), waits for it to load and returns its snapshot. url may also be back, forward or reload.',
      { url: { type: 'string' }, newTab: { type: 'boolean' } },
      ['url'],
      (input) => String(input.url ?? ''),
      async (input, { caller, asks }) => {
        const url = String(input.url ?? '').trim()
        if (!url) throw new Error('Give a URL')
        const { connection, page: mine, spaceId } = await open(asks, caller.id, { create: true, leaving: true })
        if (mine.dialog && !input.newTab) return dialogText(mine)
        const address = goingTo(url)
        const verdict = address === undefined ? undefined : checkAddress(address, opening(input.newTab)(connection, mine))
        if (address !== undefined && verdict) await mayOpen(asks, connection, address, verdict)
        let page = mine
        if (input.newTab) {
          page = await connection.pages.create('about:blank')
          tidy.claim(caller.id, spaceId, page.targetId)
          await connection.pages.prepare(page)
        }
        if (verdict?.verdict === 'ask') knownLoose(connection, page, address!)
        const client = connection.client
        if (page.dialog) return dialogText(page)
        const at = page
        const go = async () => {
          let load: Promise<unknown> | undefined = nextReady(client, at, 30_000, readyCapMs)
          if (url === 'reload') await client.send('Page.reload', {}, at.sessionId)
          else if (address === undefined) {
            const { currentIndex, entries } = await client.send<{ currentIndex: number; entries: { id: number }[] }>('Page.getNavigationHistory', {}, at.sessionId)
            const entry = entries[currentIndex + (url === 'back' ? -1 : 1)]
            if (!entry) throw new Error(`There is no page to go ${url} to`)
            await client.send('Page.navigateToHistoryEntry', { entryId: entry.id }, at.sessionId)
          } else {
            const { errorText: failed, loaderId } = await client.send<{ errorText?: string; loaderId?: string }>('Page.navigate', { url: address }, at.sessionId)
            if (failed) throw new Error(`${address} didn't open: ${failed}`)
            // No new document (only its #hash changed): it's ready now.
            if (!loaderId) load = undefined
          }
          // Read once the document is ready and its network quiet, not when every picture has loaded.
          return settle(client, at, { ...(load && { load }), timeoutMs: 30_000, quietMs: settleMs, capMs: QUIET_CAP_MS, loadedQuietMs: 0, idle: idleOf(connection, at) })
        }
        // Leaving a page can open a "leave this page?" dialog, and the new one an alert: either pauses the page.
        const how = await unlessDialog(client, page, go)
        await connection.quiet.settled(page.sessionId)
        // It may still be where it was (a reload, a page that didn't open).
        await mayShow(asks, connection, page, readyCapMs)
        const text = await snapshotText(connection, page)
        return how === 'timeout' ? `(The page was still loading after 30s.)\n${text}` : text
      },
      {
        carries: async (input, chatId) => {
          const url = String(input.url ?? '').trim()
          const address = url ? goingTo(url) : undefined
          return { verdicts: address === undefined ? [] : [checkAddress(address, await whereNow(chatId, opening(input.newTab)))] }
        },
      },
    ),
    tool(
      'browser_snapshot',
      "Your tab's page as text: one line per thing, with refs (e12) to act on. A long page comes in parts: pass the cursor it gives. Read less with ref or selector (one element), viewport (on screen only) or interactive (controls only). changes: only what changed since your last snapshot.",
      { cursor: { type: 'integer', minimum: 0 }, changes: { type: 'boolean' }, ref: STR, selector: STR, viewport: { type: 'boolean' }, interactive: { type: 'boolean' } },
      [],
      (input) => [input.changes && 'changes', input.ref, input.selector && JSON.stringify(input.selector), input.viewport && 'on screen', input.interactive && 'controls', input.cursor && `from line ${input.cursor}`].filter(Boolean).join(' '),
      async (input, { caller, asks }) => {
        const { connection, page } = await open(asks, caller.id)
        if (input.changes) return changesText(connection, page)
        const at = input.ref || input.selector ? await element(connection, page, input.ref, input.selector) : undefined
        const view: View = { ...(at && { scope: { session: at.session, backendNodeId: at.backendNodeId }, label: at.name }), viewport: input.viewport === true, interactive: input.interactive === true }
        return snapshotText(connection, page, Number(input.cursor) || 0, view)
      },
      { reads: true },
    ),
    tool(
      'browser_find',
      'Finds text on your tab\'s page: the snapshot lines that hold it, with refs (e12) to act on.',
      { text: { type: 'string' } },
      ['text'],
      (input) => JSON.stringify(String(input.text ?? '')),
      async (input, { caller, asks }) => {
        const { connection, page } = await open(asks, caller.id)
        return find(connection, page, String(input.text ?? ''))
      },
      { reads: true },
    ),
    tool(
      'browser_act',
      'Acts on an element by ref (e12) or CSS selector: click, hover, check, uncheck, select (value: option), type (text; append, submit), drag (to: ref or selector), upload (files: absolute paths), press (value: key, e.g. Enter, Control+a), scroll (value: down, up, left, right, top, bottom or px; element: its box, or bring it into view), wait (until text or selector shows; gone: goes; idle: quiet network; timeout ms, 10000). accept/dismiss: answer a dialog. steps: several actions in one call, in order, stopping at a failure. Returns what changed.',
      {
        ref: REF,
        selector: STR,
        action: { type: 'string', enum: ACTIONS },
        value: STR,
        text: STR,
        to: STR,
        files: { type: 'array', items: STR },
        append: BOOL,
        submit: BOOL,
        gone: BOOL,
        idle: BOOL,
        timeout: { type: 'integer' },
        steps: { type: 'array', items: { type: 'object' } },
      },
      [],
      (input) => (Array.isArray(input.steps) ? `${input.steps.length} steps` : stepName(input)),
      async (input, { caller, asks }) => {
        const { connection, page } = await open(asks, caller.id)
        if (Array.isArray(input.steps)) return runSteps(connection, page, input.steps, asks)
        if (!input.action) throw new Error('Give an action, or steps')
        const done = await actOnce(connection, page, input, asks)
        return afterText(connection, page, done.navigated, done.note ? [done.note] : [])
      },
      {
        carries: async (input, chatId) => {
          const batch = Array.isArray(input.steps)
          return { verdicts: carriedBy(batch ? input.steps : [input], await whereNow(chatId)), ...(batch && { steps: input.steps.length }) }
        },
      },
    ),
    tool(
      'browser_type',
      'Types text into a field by its ref, replacing what is in it unless append is true; submit presses Enter after. Returns what changed.',
      { ref: REF, text: { type: 'string' }, submit: { type: 'boolean' }, append: { type: 'boolean' } },
      ['ref', 'text'],
      (input) => `${input.ref}${input.submit ? ' and submit' : ''}`,
      async (input, { caller, asks }) => {
        const { connection, page } = await open(asks, caller.id)
        const at = target(connection, page, input.ref)
        const navigated = await afterAction(connection, page, () => typeInto(connection.client, at, String(input.text ?? ''), input.append === true, input.submit === true))
        return navigated ? snapshotText(connection, page) : changesText(connection, page)
      },
    ),
    tool(
      'browser_eval',
      "Runs JavaScript in your tab's page (an expression, or a body that returns) and gives its result as JSON; awaits promises. With ref or selector, el is that element.",
      { script: STR, ref: REF, selector: STR },
      ['script'],
      (input) => clip(String(input.script ?? '')),
      async (input, { caller, asks }) => {
        const script = String(input.script ?? '').trim()
        if (!script) throw new Error('Give the script to run')
        const { connection, page } = await open(asks, caller.id)
        if (page.dialog) throw new Error(dialogText(page))
        const client = connection.client
        // An expression, unless it only parses as a function body (statements, a return).
        const body = isExpression(script) ? `return (${script}\n)` : script
        const fn = `async function () { const el = this === globalThis ? undefined : this; ${body}\n}`
        tabOf(connection, page).paged = undefined
        const value = await unlessDialog(client, page, async () => {
          if (!input.ref && !input.selector) return evaluate<unknown>(client, page.sessionId, `(${fn}).call(globalThis)`, EVAL_MAX_MS)
          const at = await element(connection, page, input.ref, input.selector)
          return onElement<unknown>(client, at.session, at.backendNodeId, fn)
        })
        if (value === 'dialog' && page.dialog) return dialogText(page)
        await connection.quiet.settled(page.sessionId)
        return value === undefined ? 'undefined' : trimmed(JSON.stringify(value) ?? String(value))
      },
    ),
    tool(
      'browser_tabs',
      "The space's tabs: list them, switch yours to one, or close one (by its id from the list, e.g. t3; ids don't change while a tab is open). Another chat's tab is refused unless force: true, which takes it from that chat.",
      {
        action: { type: 'string', enum: ['list', 'switch', 'close'] },
        tab: { type: 'string', description: 'A tab id from the list, e.g. t3' },
        force: { type: 'boolean', description: "Switch to or close a tab another chat is using; that chat gets another tab" },
      },
      ['action'],
      (input) => `${input.action}${input.tab !== undefined ? ` ${input.tab}` : ''}${input.force ? ' (force)' : ''}`,
      async (input, { caller, asks }) => {
        const spaceId = options.spaceIdOf(caller.id)
        if (!spaceId) throw new Error('This chat has no browser')
        const connection = await connect(spaceId, caller.id)
        const action = String(input.action ?? 'list')
        if (action !== 'list') {
          const named = tabNamed(connection, caller.id, input.tab)
          if (!named) throw new Error(`No tab ${input.tab}: list the tabs for their ids`)
          const { page, holders } = named
          unlessRefused(checkTaken(String(input.tab), holders.length > 0, input.force === true))
          // Taken from the other chat: its next call gets a free tab or a new one, so two chats never drive one tab.
          for (const chat of holders) current.delete(chat)
          if (action === 'switch') {
            // Only which tab is this chat's changes: nothing comes forward in the user's Chrome.
            tidy.claim(caller.id, spaceId, page.targetId)
            await connection.pages.prepare(page)
            await mayShow(asks, connection, page, readyCapMs)
            return snapshotText(connection, page)
          }
          if (action === 'close') {
            await connection.pages.close(page.targetId)
            connection.tabs.delete(page.targetId)
            connection.ids.delete(page.targetId)
            for (const [chat, id] of current) if (id === page.targetId) current.delete(chat)
          }
        }
        const mine = current.get(caller.id)
        const taken = new Set(current.values())
        const shown = connection.pages.list()
        // Tabs closed some other way (by the user, or the page) lose their ids.
        const live = new Set(shown.map((p) => p.targetId))
        for (const targetId of connection.ids.keys()) if (!live.has(targetId)) connection.ids.delete(targetId)
        const rows = await Promise.all(
          shown.map(async (page) => {
            const id = idOf(connection, page.targetId)
            const { url, title } = await connection.pages.describe(page)
            const whose = page.targetId === mine ? '(yours) ' : taken.has(page.targetId) ? "(another chat's) " : ''
            return `${id}: ${whose}${title ? `${title} — ` : ''}${url}`
          }),
        )
        return rows.join('\n') || '(no tabs)'
      },
      {
        reads: true,
        carries: async (input, chatId) => {
          const now = (input.action ?? 'list') === 'list' ? undefined : await tabNow(chatId)
          const named = now && tabNamed(now.connection, chatId, input.tab)
          return { verdicts: named ? [checkTaken(String(input.tab), named.holders.length > 0, input.force === true)] : [] }
        },
      },
    ),
    {
      // A picture, passed to the agent as one.
      result: 'mcp',
      ...tool(
      'browser_screenshot',
      "A picture of your tab's visible page, of one element (ref), or of the whole page (fullPage). Only when how it looks matters: the snapshot is cheaper.",
      { ref: REF, fullPage: { type: 'boolean' } },
      [],
      (input) => (input.ref ? String(input.ref) : input.fullPage ? 'full page' : ''),
      async (input, { caller, asks }) => {
        const { connection, page } = await open(asks, caller.id)
        if (page.dialog) throw new Error(dialogText(page))
        const client = connection.client
        const params: Record<string, unknown> = { format: 'jpeg', quality: 80 }
        // In CSS pixels, not the screen's: a Retina Mac's 2x picture costs about 4x the tokens and shows no more.
        type Metrics = {
          cssVisualViewport: { pageX: number; pageY: number; clientWidth: number; clientHeight: number }
          visualViewport?: { clientWidth: number }
          cssContentSize: { width: number; height: number }
        }
        const metrics = await client.send<Metrics>('Page.getLayoutMetrics', {}, page.sessionId)
        const v = metrics.cssVisualViewport
        const ratio = metrics.visualViewport && v.clientWidth > 0 ? metrics.visualViewport.clientWidth / v.clientWidth : 1
        const scale = ratio > 1.01 ? Math.round((1 / ratio) * 1000) / 1000 : 1
        let cut = ''
        if (input.ref) {
          const at = target(connection, page, input.ref)
          if (at.session !== page.sessionId) throw new Error("That element is in a cross-site frame: take a screenshot of the page instead")
          await client.send('DOM.scrollIntoViewIfNeeded', { backendNodeId: at.backendNodeId }, at.session).catch(() => {})
          const { model } = await client.send<{ model: { border: number[] } }>('DOM.getBoxModel', { backendNodeId: at.backendNodeId }, at.session)
          const xs = model.border.filter((_, i) => i % 2 === 0)
          const ys = model.border.filter((_, i) => i % 2 === 1)
          // Scrolling it into view moved the page: where it is now.
          const { cssVisualViewport: now } = await client.send<Metrics>('Page.getLayoutMetrics', {}, page.sessionId)
          params.clip = { x: Math.min(...xs) + now.pageX, y: Math.min(...ys) + now.pageY, width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys), scale }
        } else if (input.fullPage) {
          const size = metrics.cssContentSize
          const height = Math.min(size.height, FULL_PAGE_MAX)
          if (height < size.height) cut = `Cut at ${FULL_PAGE_MAX.toLocaleString()} px of the page's ${Math.round(size.height).toLocaleString()}: scroll and take another for the rest.`
          params.captureBeyondViewport = true
          params.clip = { x: 0, y: 0, width: size.width, height, scale }
        } else if (scale !== 1) {
          params.clip = { x: v.pageX, y: v.pageY, width: v.clientWidth, height: v.clientHeight, scale }
        }
        const { data } = await client.send<{ data: string }>('Page.captureScreenshot', params, page.sessionId)
        const result: McpToolResult = { content: [{ type: 'image', data, mimeType: 'image/jpeg' }, ...(cut ? [{ type: 'text' as const, text: cut }] : [])] }
        return result
      },
      { reads: true },
      ),
    },
    tool(
      'browser_console',
      "Your tab's console since its page loaded, oldest first: logs, warnings, errors, uncaught exceptions. level: warning (and errors) or error only.",
      { level: { type: 'string', enum: ['all', 'warning', 'error'] }, limit: LIMIT },
      [],
      (input) => (input.level && input.level !== 'all' ? String(input.level) : ''),
      async (input, { caller, asks }) => {
        const { connection, page } = await open(asks, caller.id)
        const log = await consoleOf(connection, page)
        const level = input.level === 'error' || input.level === 'warning' ? input.level : 'all'
        const { total, lines } = log.lines(level, limitOf(input))
        const head = await header(connection, page)
        const what = level === 'all' ? 'messages' : level === 'error' ? 'errors' : 'warnings and errors'
        if (!total) return `${head}\nNo console ${what} since the page loaded.`
        const count = lines.length < total ? `the last ${lines.length} of ${total}` : `${total}`
        return trimmed(`${head}\nConsole ${what} (${count}):\n${lines.join('\n')}`)
      },
      { reads: true },
    ),
    tool(
      'browser_network',
      "Your tab's requests since its page loaded, oldest first: id, method, status, type, URL, time, size. filter: part of the URL; failed: only failures and 4xx/5xx. request (an id, e.g. r3): that one in full, with its response body.",
      { filter: { type: 'string' }, failed: { type: 'boolean' }, request: { type: 'string' }, limit: LIMIT },
      [],
      (input) => (input.request ? String(input.request) : [input.filter, input.failed ? 'failed' : ''].filter(Boolean).join(' ')),
      async (input, { caller, asks }) => {
        const { connection, page } = await open(asks, caller.id)
        const log = await networkOf(connection, page)
        const head = await header(connection, page)
        if (input.request) {
          const request = log.get(String(input.request))
          if (!request) throw new Error(`No request ${input.request} on this page: list them for their ids`)
          let body: string
          if (request.earlier || !request.requestId) body = 'Not kept: it came before recording began. Reload the page to record it.'
          else if (!request.done) body = 'Not yet: still loading.'
          else if (request.failed) body = 'None: it failed.'
          else {
            body = await connection.client
              .send<{ body: string; base64Encoded: boolean }>('Network.getResponseBody', { requestId: request.requestId }, page.sessionId)
              .then(({ body, base64Encoded }) => (base64Encoded ? `Binary, ${Math.floor((body.length * 3) / 4).toLocaleString()} bytes: not shown.` : body || '(empty)'))
              .catch((error) => `Not available: ${error instanceof Error ? error.message : String(error)}`)
          }
          return `${head}\n${log.details(request)}\nBody:\n${trimmed(body)}`
        }
        const { total, earlier, since } = log.lines(page.url, { filter: input.filter ? String(input.filter) : undefined, failed: input.failed === true, limit: limitOf(input) })
        const which = input.failed ? 'failed requests' : 'requests'
        if (!total) return `${head}\nNo ${which}${input.filter ? ` with ${JSON.stringify(String(input.filter))}` : ''} since the page loaded.`
        const count = earlier.length + since.length < total ? `the last ${earlier.length + since.length} of ${total}` : `${total}`
        const parts = [`${head}\nNetwork ${which} (${count}):`]
        if (earlier.length) parts.push(`From the page's timing list, before recording began (no method or body):\n${earlier.join('\n')}`)
        if (earlier.length && since.length) parts.push('Recorded since:')
        if (since.length) parts.push(since.join('\n'))
        parts.push('Details and body: browser_network with request and an id.')
        return trimmed(parts.join('\n'))
      },
      { reads: true },
    ),
    tool(
      'browser_cdp',
      "Sends a Chrome DevTools Protocol command to your tab (or one of its frames' sessions) when the other browser tools can't do it, e.g. Runtime.evaluate or Network.getResponseBody. Returns its result; events: also the events it set off. Browser-wide commands are refused.",
      {
        method: { type: 'string', description: 'Domain.method, e.g. DOM.getDocument' },
        params: { type: 'object' },
        sessionId: { type: 'string', description: "A frame's session from Target.attachedToTarget; default your tab" },
        events: { type: 'boolean' },
      },
      ['method'],
      (input) => String(input.method ?? ''),
      async (input, { caller, asks }) => {
        const { method, params } = cdpOf(input)
        refusedCdp(caller.id, method)
        const { connection, page } = await open(asks, caller.id)
        if (page.dialog && method !== 'Page.handleJavaScriptDialog') throw new Error(dialogText(page))
        const session = input.sessionId ? String(input.sessionId) : page.sessionId
        unlessRefused(checkSession(session, [page.sessionId, ...page.children.values()]))
        const verdict = checkCdp(method, params, where(connection, page, session))
        if (method === 'Page.navigate') {
          await mayOpen(asks, connection, String(params.url ?? ''), verdict)
          if (verdict.verdict === 'ask' && !params.frameId) knownLoose(connection, page, String(params.url))
        } else await asks.permit(verdict)
        // Its own request interception replaces Kothar's on the tab, and its paused requests are its own, once it works.
        const taken = method.startsWith('Fetch.') ? connection.quiet.release(session) : undefined
        const events: { method: string; params: unknown }[] = []
        const off = input.events
          ? connection.client.on('*', (event, from) => {
              if ((from === session || from === page.sessionId) && events.length < EVENTS_MAX) events.push(event)
            })
          : undefined
        // Through the relay, the user's Chrome passes on only the events the tools use until asked for all of them; a
        // plain Chrome doesn't know the call and sends them all anyway.
        const all = (on: boolean) => connection.client.send(ALL_EVENTS, { on }, page.sessionId).catch(() => {})
        try {
          if (off) await all(true)
          const result = await connection.client.send(method, params, session).catch((error) => {
            taken?.(false)
            throw error
          })
          taken?.(true)
          if (off) await new Promise((r) => setTimeout(r, Math.min(settleMs, 500)))
          const text = trimmed(JSON.stringify(result))
          return off ? `${text}\nEvents (${events.length}${events.length === EVENTS_MAX ? ', the first' : ''}):\n${trimmed(events.map((e) => JSON.stringify(e)).join('\n'))}` : text
        } finally {
          off?.()
          if (off) void all(false)
        }
      },
      {
        carries: async (input, chatId) => {
          const { method, params } = cdpOf(input)
          refusedCdp(chatId, method)
          const now = await tabNow(chatId)
          const session = input.sessionId ? String(input.sessionId) : now?.page?.sessionId
          const own = now?.page && session ? checkSession(session, [now.page.sessionId, ...now.page.children.values()]) : undefined
          return { verdicts: [...(own ? [own] : []), checkCdp(method, params, await whereNow(chatId, (connection, page) => where(connection, page, session)))] }
        },
      },
    ),
  ]

  return {
    tools,
    // Whose each tab is, and closing those done with (tab-tidy.ts).
    tidy,
    // The chat's turn ended, or the chat did: the tabs it's done with close.
    ended(chatId: string, how: 'turn' | 'gone') {
      if (calls.has(chatId) && late.get(chatId) !== 'gone') late.set(chatId, how)
      tidy.ended(chatId, how)
    },
    working(chatId: string) {
      if (late.get(chatId) === 'turn') late.delete(chatId)
      tidy.working(chatId)
    },
    // Closes every connection (the extension stopped). Tabs stay as they are.
    // The chat's own tab (its target id), if it has one, so a hand-off shows the user that one.
    tabOf: (chatId: string) => current.get(chatId),
    // How many tabs the space's connection keeps state for (tests).
    keptTabs: async (spaceId: string) => (await connections.get(spaceId)?.catch(() => undefined))?.tabs.size ?? 0,
    async stop() {
      for (const connection of connections.values()) (await connection.catch(() => undefined))?.client.close()
      connections.clear()
      tidy.stop()
    },
  }
}
