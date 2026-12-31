// Each space's connection to its browser, its tabs as the tools know them, and which tab is each chat's.
import { CdpClient, type Page, Pages } from './client.ts'
import { createLetGo, type LetGo } from './let-go.ts'
import { createLocalFiles, type LocalFiles } from './local-files.ts'
import { ConsoleLog, NetworkLog } from './logs.ts'
import { evaluate } from './page-eval.ts'
import { HELPERS } from './page-scripts.ts'
import { createQuiet, type Quiet } from './quiet.ts'
import { type AXCache, Refs } from './snapshot.ts'
import { createTidy, type TidyOptions } from './tab-tidy.ts'

export type ConnectionOptions = {
  // The space's DevTools endpoint on the relay, for a call from this chat. Throws, saying why, when the extension isn't
  // connected.
  endpointOf: (spaceId: string, chatId: string) => Promise<string>
  // Where the space's downloads go, and whether they're saved now (the setting); none: downloads are turned down.
  downloadsDir?: (spaceId: string) => string | undefined
  allowDownloads?: (spaceId: string) => boolean
  // The space's own folders, whose pages open without asking (local-files.ts).
  foldersOf?: (spaceId: string) => string[]
  // Whether the space's connection passes Fetch's events on, so a navigation's download can be taken off its response
  // (an older Kothar Chrome extension doesn't).
  intercept?: (spaceId: string) => boolean
  // Whether the space's connection can let go of tabs nobody is using (let-go.ts), and after how long (tests: shorter).
  letsGo?: (spaceId: string) => boolean
  letGoMs?: number
  // The space's endpoint if Chrome is connected now, never opening it or waiting: for closing tabs.
  endpointNow?: (spaceId: string) => string | undefined
  // Where whose tab is whose is kept, and whether a chat is still there (tab-tidy.ts).
  tabsFile?: TidyOptions['file']
  chatIs?: TidyOptions['chatIs']
  now?: TidyOptions['now']
  holds?: TidyOptions['holds']
}

// A document's read state: Kothar's world in it, its last tree while TRACK watches it, and whether it's too small to
// keep. The tab is its own document's; docs holds each of its frames' (by session and frame id), so a frame, same-site
// or cross-site, is read again only where it changed, as the tab's own document is.
// undrawn: Chrome isn't drawing the document (QUERY_MS); probe: the query asked last to find out whether it is again.
export type DocState = { world?: Promise<number | undefined>; tree?: AXCache; small?: boolean; undrawn?: boolean; probe?: Promise<unknown> }

// A tab as the tools know it: its refs, its last snapshot's lines (for changes), and the read a cursor pages through
// (paged), kept until the tab goes to a new page or an agent acts on it, so later parts are cut from the same read
// rather than a new one: quick on a long page, and nothing shifts between parts on a page that keeps changing.
// console and network: what browser_console and browser_network show, kept from the first time an agent asks on the tab.
// paged.key: which part of the page it read (a scope, on screen only, controls only), so a cursor goes on with the same.
// world: the execution context of Kothar's isolated world in its document (IDLE and TRACK run there), made once per
// document. tree: its document's last tree, while TRACK watches what changes in it; small: its last whole read was
// too small to keep. reading: the read going on, so the next waits for it (two at once would each take what changed
// from the other). docs: each of its frames' documents' read state.
export type Tab = DocState & {
  refs: Refs
  last?: string[]
  paged?: { lines: string[]; head: string; key: string }
  console?: ConsoleLog
  network?: NetworkLog
  docs?: Map<string, DocState>
  reading?: Promise<unknown>
}
export const docKey = (session: string, frameId: string) => `${session} ${frameId}`

// ids: each tab's short id (t3) by its target id, for browser_tabs. A tab keeps its id while it's open and no id is
// given twice, so another chat opening or closing a tab never makes an agent's id point somewhere else.
// closed: what the tabs Kothar closed showed, by the id they had.
// loose: the tabs (by session) the user said may be used though Kothar doesn't hold their local pages to the folders.
export type Connection = { endpoint: string; client: CdpClient; pages: Pages; tabs: Map<string, Tab>; ids: Map<string, string>; closed: Map<string, string>; nextId: number; quiet: Quiet; files: LocalFiles; loose: Set<string>; letGo?: LetGo }

export const tabOf = (connection: Pick<Connection, 'tabs'>, page: Page) => {
  let tab = connection.tabs.get(page.targetId)
  if (!tab) connection.tabs.set(page.targetId, (tab = { refs: new Refs() }))
  return tab
}

// A tab's short id, given the first time it's needed.
export const idOf = (connection: Connection, targetId: string) => {
  let id = connection.ids.get(targetId)
  if (!id) connection.ids.set(targetId, (id = `t${connection.nextId++}`))
  return id
}

// Kothar's isolated world in the tab's document: its execution context, made once per document.
// With Kothar's helpers in it (IDLE, TRACK); undefined when it can't be made.
// A frame's document too: its frame id, through the session it's reached by.
export const makeWorld = async (client: CdpClient, session: string, frameId: string) => {
  try {
    const { executionContextId } = await client.send<{ executionContextId?: number }>('Page.createIsolatedWorld', { frameId, worldName: 'kothar' }, session)
    if (executionContextId === undefined) return undefined
    await evaluate(client, session, HELPERS(), 5000, executionContextId)
    return executionContextId
  } catch {
    return undefined
  }
}

export const worldOf = (connection: Connection, page: Page) => {
  const tab = tabOf(connection, page)
  tab.world ??= makeWorld(connection.client, page.sessionId, page.targetId)
  return tab.world
}

// A new document in a tab: its elements are all new, so its refs and last snapshot go.
export const newDocument = (client: CdpClient, page: Page, tab: Tab, loaderId?: string) => {
  tab.refs.clear()
  tab.last = undefined
  tab.paged = undefined
  tab.tree = undefined
  tab.small = undefined
  tab.docs = undefined
  // Made now, while the new document loads, so it's there when the page is next asked anything.
  tab.world = makeWorld(client, page.sessionId, page.targetId)
  // As DevTools' panels do: the console starts over, and the requests keep the new document's own.
  tab.console?.newDocument()
  tab.network?.newDocument(loaderId)
}

// What a chat whose tab was closed while it was away hears.
export const closedNote = (address: string, tab = 'your earlier tab') => `Kothar closed ${tab} once you were done with it${address && ` (${address})`}`

export function createTabConnections(options: ConnectionOptions) {
  const connections = new Map<string, Promise<Connection>>()
  // Each chat's tab (its target id), so chats in one space each keep to their own; and whose the others are, to close
  // them once done with.
  // on: the tabs each chat's calls going on are on.
  const on = new Map<string, Set<string>>()
  const tidy = createTidy({
    connected: async (spaceId) => {
      const endpoint = options.endpointNow?.(spaceId)
      return endpoint === undefined ? undefined : join(spaceId, endpoint)
    },
    ...(options.tabsFile && { file: options.tabsFile }),
    ...(options.chatIs && { chatIs: options.chatIs }),
    ...(options.now && { now: options.now }),
    ...(options.holds && { holds: options.holds }),
    inUse: (targetId) => [...on.values()].some((tabs) => tabs.has(targetId)),
  })
  const { current } = tidy

  const connect = async (spaceId: string, chatId: string): Promise<Connection> => join(spaceId, await options.endpointOf(spaceId, chatId))
  const join = async (spaceId: string, endpoint: string): Promise<Connection> => {
    const pending = connections.get(spaceId)
    const known = await pending?.catch(() => undefined)
    if (known && !known.client.closed && known.endpoint === endpoint) return known
    // Another chat started a connection while this one waited: share it, so two chats in a space never connect twice
    // (each with its own tabs and refs).
    if (connections.get(spaceId) !== pending) return join(spaceId, endpoint)
    known?.client.close()
    const made = (async () => {
      const client = await CdpClient.connect(endpoint)
      // Every tab kept out of the user's way: no prompts, pickers or download bubbles; downloads to the space's folder.
      const files = createLocalFiles(() => options.foldersOf?.(spaceId) ?? [])
      const quiet = createQuiet({
        client,
        folder: () => options.downloadsDir?.(spaceId),
        allowDownloads: () => options.allowDownloads?.(spaceId) ?? true,
        intercept: options.intercept?.(spaceId) ?? true,
        mayLoad: files.loads,
      })
      client.onClose(() => quiet.stop())
      const pages = new Pages(client, (page) => quiet.prepare(page.sessionId))
      const tabs = new Map<string, Tab>()
      client.on('Page.frameNavigated', (params, sessionId) => {
        // A frame's new document: what was kept of its old one goes.
        if (sessionId && typeof params.frame?.id === 'string') for (const tab of tabs.values()) tab.docs?.delete(docKey(sessionId, params.frame.id))
        if (params.frame?.parentId || !sessionId) return
        const page = pages.bySession(sessionId)
        const tab = page && tabs.get(page.targetId)
        if (tab) newDocument(client, page!, tab, params.frame?.loaderId)
      })
      // A tab gone some other way than browser_tabs (the user closed it, the page did, Chrome detached it): what was
      // kept for it goes too (its kept tree is 13-16 MB on a heavy page, its refs, logs and last read), once Pages has
      // dropped it.
      client.on('Target.detachedFromTarget', (_params, sessionId) => {
        if (sessionId !== undefined) return
        queueMicrotask(() => {
          for (const targetId of tabs.keys()) if (!pages.get(targetId)) tabs.delete(targetId)
        })
      })
      // A tab one of the space's pages opened. kotharOpener: the relay's, for one Chrome names no opener of (a link's).
      client.on('Target.attachedToTarget', (params, sessionId) => {
        const opener = params.targetInfo?.kotharOpener ?? params.targetInfo?.openerId
        const was = params.targetInfo?.kotharWas
        if (sessionId === undefined && Array.isArray(was)) tidy.renamed(was, params.targetInfo.targetId)
        if (sessionId === undefined && typeof opener === 'string') tidy.adopt(params.targetInfo.targetId, opener)
      })
      // A tab's console and requests, once an agent has asked for them there; only the tab's own page, not its
      // cross-site frames' sessions.
      const recorded = (sessionId: string | undefined) => {
        const page = sessionId ? pages.bySession(sessionId) : undefined
        const tab = page && tabs.get(page.targetId)
        return tab && page ? { tab, url: page.url } : undefined
      }
      const onConsole = (method: string, add: (log: ConsoleLog, params: any, url: string) => void) =>
        client.on(method, (params, sessionId) => {
          const at = recorded(sessionId)
          if (at?.tab.console) add(at.tab.console, params, at.url)
        })
      onConsole('Runtime.consoleAPICalled', (log, params, url) => log.api(params, url))
      onConsole('Runtime.exceptionThrown', (log, params, url) => log.exception(params, url))
      onConsole('Log.entryAdded', (log, params, url) => log.entry(params, url))
      const onNetwork = (method: string, add: (log: NetworkLog, params: any) => void) =>
        client.on(method, (params, sessionId) => {
          const log = recorded(sessionId)?.tab.network
          if (log && typeof params?.requestId === 'string') add(log, params)
        })
      onNetwork('Network.requestWillBeSent', (log, params) => log.sent(params))
      onNetwork('Network.responseReceived', (log, params) => log.response(params))
      onNetwork('Network.loadingFinished', (log, params) => log.finished(params))
      onNetwork('Network.loadingFailed', (log, params) => log.failed(params))
      onNetwork('Network.webSocketCreated', (log, params) => log.socketOpened(params))
      onNetwork('Network.webSocketClosed', (log, params) => log.socketClosed(params))
      await pages.start()
      tidy.keepOnly(spaceId, (targetId) => !!pages.get(targetId))
      const letGo = options.letsGo?.(spaceId) ? createLetGo({ client, pages, quiet, tabs, ...(options.letGoMs !== undefined && { ms: options.letGoMs }) }) : undefined
      return { endpoint, client, pages, tabs, ids: new Map(), closed: new Map(), nextId: 1, quiet, files, loose: new Set<string>(), ...(letGo && { letGo }) }
    })()
    connections.set(spaceId, made)
    made.catch(() => connections.delete(spaceId))
    return made
  }

  // A call of the chat's is on the tab, set up for it: it isn't let go of until release.
  const using = new Map<string, Set<LetGo>>()
  const use = async (chatId: string, { letGo, pages }: Connection, page: Page) => {
    on.set(chatId, (on.get(chatId) ?? new Set()).add(page.targetId))
    if (!letGo) return pages.prepare(page)
    using.set(chatId, (using.get(chatId) ?? new Set()).add(letGo))
    await letGo.use(chatId, page)
  }
  // The chat has no call going any more.
  const release = (chatId: string) => {
    for (const letGo of using.get(chatId) ?? []) letGo.done(chatId)
    using.delete(chatId)
    const tabs = on.get(chatId) ?? []
    on.delete(chatId)
    for (const targetId of tabs) tidy.used(targetId)
  }
  // The chat's turn ended, or the chat did.
  const turnEnded = (chatId: string) => {
    for (const connection of connections.values()) void connection.then(({ letGo }) => letGo?.turnEnded(chatId), () => {})
  }

  // The chat's tab: the one it last used, else a blank one no other chat has or another of its own; with none, a new one.
  // A page nobody is known to have opened may be the user's (a link opened from an agent's tab): it's never taken.
  const pageFor = async (chatId: string, spaceId: string, connection: Connection, create = true): Promise<Page> => {
    const pages = connection.pages
    const at = current.get(chatId) ?? ''
    let page = tidy.closing.has(at) ? undefined : pages.get(at)
    if (!page) {
      const taken = new Set(current.values())
      const free = pages.list().filter((p) => !taken.has(p.targetId) && !tidy.closing.has(p.targetId))
      const mine = free.filter((p) => tidy.ownerOf(p.targetId) === chatId)
      const blank = (p: Page) => p.url === 'about:blank'
      page = mine.find(blank) ?? free.find((p) => blank(p) && !tidy.ownerOf(p.targetId)) ?? mine[0]
    }
    if (!page) {
      if (!create) {
        const closed = tidy.wasClosed(chatId)
        throw new Error(closed === undefined ? 'No tab is open: open a page with browser_open first' : `${closedNote(closed)}: open the page again with browser_open`)
      }
      page = await pages.create('about:blank')
    }
    tidy.claim(chatId, spaceId, page.targetId)
    await use(chatId, connection, page)
    return page
  }

  return { connections, current, connect, pageFor, use, release, turnEnded, tidy }
}
