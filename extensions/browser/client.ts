// Kothar's own connection to a browser over the Chrome DevTools Protocol, for the browser tools (tools.ts): one
// WebSocket to the browser target, calls and events, and the browser's tabs as sessions. It drives the user's Chrome
// through the Kothar extension (relay.cdpUrl, which answers /json/version as a browser's DevTools endpoint does and
// speaks enough of the protocol for this), and works on any Chrome's own endpoint too (the tests and the browser bench
// use one). So it only uses what the relay has: Target.setAutoAttach to learn the tabs (no Target.getTargets or
// attachToTarget), Target.createTarget and closeTarget, and calls on a tab's session. It never brings a tab or Chrome
// forward (no activateTarget): agents work in the background, and only the user's own ask shows a tab (index.ts).

export type TargetInfo = { targetId: string; type: string; url: string; title: string; [key: string]: unknown }
type Listener = (params: any, sessionId: string | undefined) => void

export type ClientOptions = {
  // How long the connection may take, and each call.
  connectMs?: number
  callMs?: number
  // The WebSocket to connect with: the platform's by default. Connecting straight to the user's Chrome (direct.ts)
  // uses ws's, which sends no Origin header: Chrome refuses a DevTools connection from an Origin it wasn't told of.
  socket?: new (url: string) => WebSocket
}

// How long the first ask for the browser's address may take, and the one more ask after it when it got no answer.
export const SOCKET_URL_MS = 5000
export const SOCKET_URL_RETRY_MS = 10_000

// The browser's WebSocket address, from the DevTools endpoint's /json/version. A browser too busy to answer in timeoutMs
// (a loaded machine) is asked once more, for up to retryMs; an answer that's wrong isn't.
export async function socketUrl(endpoint: string, timeoutMs = SOCKET_URL_MS, retryMs = SOCKET_URL_RETRY_MS): Promise<string> {
  let response: Response
  try {
    response = await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(timeoutMs) })
  } catch (error) {
    if (retryMs <= 0) throw error
    response = await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(retryMs) })
  }
  if (!response.ok) throw new Error((await response.text().catch(() => '')) || `The browser answered ${response.status}`)
  const { webSocketDebuggerUrl } = (await response.json()) as { webSocketDebuggerUrl?: string }
  if (!webSocketDebuggerUrl) throw new Error('The browser gave no DevTools address')
  return webSocketDebuggerUrl
}

// A CDP error the browser answered with, kept apart from transport failures so tools can pass it on as it is.
export class CdpError extends Error {
  readonly method: string
  readonly code?: number
  constructor(method: string, message: string, code?: number) {
    super(message)
    this.method = method
    if (code !== undefined) this.code = code
  }
}

// A call's result passed on as the browser sent it, as JSON text, never parsed: what the relays (direct.ts, relay.ts)
// hand a space's client unchanged. A heavy page's tree is 12-15 MB of it, and parsing it only to write it out again
// for the client (which parses it itself) cost a relay ~120 ms and ~85 MB of short-lived memory a read.
export class RawResult {
  readonly json: string
  constructor(json: string) {
    this.json = json
  }
}

// The result's JSON text in a reply to call id, cut straight out of the message when it's laid out as Chrome and the
// Kothar extension write one: {"id":N,"result":…} with nothing after, or with ,"sessionId":"…" (the call's session)
// last; or as the relays do (replyText), with the session before the result. Undefined for anything else (an error,
// another layout), which is then parsed as usual.
export function resultText(data: string, id: number, sessionId?: string): string | undefined {
  const relayed = sessionId === undefined ? undefined : `{"id":${id},"sessionId":${JSON.stringify(sessionId)},"result":`
  if (relayed && data.startsWith(`${relayed}{`) && data.endsWith('}}')) return data.slice(relayed.length, -1)
  const head = `{"id":${id},"result":`
  if (!data.startsWith(head)) return undefined
  // An object's result ends with }, so a message without the session ends }} and never looks like one with it.
  const tail = sessionId !== undefined && data.endsWith(`,"sessionId":${JSON.stringify(sessionId)}}`) ? `,"sessionId":${JSON.stringify(sessionId)}}`.length : 1
  if (!data.endsWith('}') || data.length < head.length + tail + 2) return undefined
  const text = data.slice(head.length, data.length - tail)
  return text.startsWith('{') && text.endsWith('}') ? text : undefined
}

// A reply to a space's client, as the relays write it: the result as given, a RawResult's text unparsed.
export function replyText(id: number, sessionId: string | undefined, result: unknown): string {
  if (!(result instanceof RawResult)) return JSON.stringify({ id, ...(sessionId !== undefined && { sessionId }), result: result ?? {} })
  return `{"id":${JSON.stringify(id)},${sessionId !== undefined ? `"sessionId":${JSON.stringify(sessionId)},` : ''}"result":${result.json}}`
}

type Call = { resolve: (value: any) => void; reject: (error: Error) => void; method: string; raw?: { sessionId?: string } }

export class CdpClient {
  private next = 0
  private readonly calls = new Map<number, Call>()
  private readonly listeners = new Map<string, Set<Listener>>()
  private readonly closers = new Set<(why: string) => void>()
  private gone?: string
  private readonly socket: WebSocket
  private readonly callMs: number

  private constructor(socket: WebSocket, callMs: number) {
    this.socket = socket
    this.callMs = callMs
    socket.addEventListener('message', (event) => this.received(String(event.data)))
    socket.addEventListener('close', () => this.ended('The browser closed the DevTools connection'))
    // A WebSocket that fails closes too, and close says it the same way either way.
    socket.addEventListener('error', () => {})
  }

  // Connects to a DevTools endpoint (http://…) or straight to a browser's WebSocket (ws://…).
  static async connect(endpoint: string, options: ClientOptions = {}): Promise<CdpClient> {
    const connectMs = options.connectMs ?? 10_000
    // The address: asked once more if the browser was too busy to answer (about 15 s in all), unless a time was given.
    const url = endpoint.startsWith('ws') ? endpoint : options.connectMs !== undefined ? await socketUrl(endpoint, connectMs, 0) : await socketUrl(endpoint)
    const socket = new (options.socket ?? WebSocket)(url)
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => (socket.close(), reject(new Error('The browser did not accept a DevTools connection'))), connectMs)
      socket.addEventListener('open', () => (clearTimeout(timer), resolve()), { once: true })
      socket.addEventListener('error', () => (clearTimeout(timer), reject(new Error('DevTools connection failed'))), { once: true })
    })
    return new CdpClient(socket, options.callMs ?? 30_000)
  }

  get closed() {
    return this.gone !== undefined
  }

  private received(data: string) {
    // A reply to sendRaw: its result cut out as text, unparsed.
    if (data.startsWith('{"id":')) {
      const id = Number(data.slice(6, data.indexOf(',', 6)))
      const call = this.calls.get(id)
      const text = call?.raw ? resultText(data, id, call.raw.sessionId) : undefined
      if (text !== undefined && call) {
        this.calls.delete(id)
        call.resolve(new RawResult(text))
        return
      }
    }
    let message: { id?: number; result?: unknown; error?: { message?: string; code?: number }; method?: string; params?: unknown; sessionId?: string }
    try {
      message = JSON.parse(data)
    } catch {
      return
    }
    // Reading null's fields would throw with nobody to catch it, and end the core.
    if (typeof message !== 'object' || message === null) return
    if (message.id !== undefined) {
      const call = this.calls.get(message.id)
      if (!call) return
      this.calls.delete(message.id)
      if (message.error) call.reject(new CdpError(call.method, message.error.message ?? 'DevTools call failed', message.error.code))
      else call.resolve(call.raw ? new RawResult(JSON.stringify(message.result ?? {})) : (message.result ?? {}))
      return
    }
    if (!message.method) return
    const call = (listeners: Set<Listener> | undefined, params: unknown) => {
      for (const listener of [...(listeners ?? [])]) {
        try {
          listener(params, message.sessionId)
        } catch {
          // A listener's failure is its own.
        }
      }
    }
    call(this.listeners.get(message.method), message.params ?? {})
    call(this.listeners.get('*'), { method: message.method, params: message.params ?? {} })
  }

  private ended(why: string) {
    if (this.gone) return
    this.gone = why
    for (const call of this.calls.values()) call.reject(new Error(why))
    this.calls.clear()
    for (const closer of this.closers) closer(why)
  }

  send<T = Record<string, any>>(method: string, params: object = {}, sessionId?: string, timeoutMs = this.callMs): Promise<T> {
    return this.call<T>(method, params, sessionId, timeoutMs)
  }

  // As send, but the result as the browser sent it, unparsed (RawResult): for a relay that only passes it on, and
  // for a page's tree, which is parsed a slice at a time (big-page.ts).
  sendRaw(method: string, params: object = {}, sessionId?: string, timeoutMs = this.callMs): Promise<RawResult> {
    return this.call<RawResult>(method, params, sessionId, timeoutMs, { ...(sessionId !== undefined && { sessionId }) })
  }

  private call<T>(method: string, params: object, sessionId: string | undefined, timeoutMs: number, raw?: Call['raw']): Promise<T> {
    if (this.gone) return Promise.reject(new Error(this.gone))
    const id = ++this.next
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.calls.delete(id)
        reject(new Error(`${method} timed out after ${Math.round(timeoutMs / 1000)}s`))
      }, timeoutMs)
      this.calls.set(id, {
        method,
        ...(raw && { raw }),
        resolve: (value) => (clearTimeout(timer), resolve(value)),
        reject: (error) => (clearTimeout(timer), reject(error)),
      })
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }))
    })
  }

  // Calls listener on each event of this method ('*': every event, as { method, params }). Returns how to stop.
  on(method: string, listener: Listener): () => void {
    let set = this.listeners.get(method)
    if (!set) this.listeners.set(method, (set = new Set()))
    set.add(listener)
    return () => void set.delete(listener)
  }

  onClose(listener: (why: string) => void): () => void {
    if (this.gone) listener(this.gone)
    this.closers.add(listener)
    return () => void this.closers.delete(listener)
  }

  // The next event of this method (on this session, if given) that passes the test, or undefined after timeoutMs.
  waitFor<T = any>(method: string, test: (params: T, sessionId?: string) => boolean = () => true, timeoutMs = this.callMs, sessionId?: string): Promise<T | undefined> {
    return new Promise((resolve) => {
      let offClose = () => {}
      const done = (value: T | undefined) => {
        clearTimeout(timer)
        off()
        offClose()
        resolve(value)
      }
      const timer = setTimeout(() => done(undefined), timeoutMs)
      const off = this.on(method, (params, from) => {
        if (sessionId !== undefined && from !== sessionId) return
        if (test(params, from)) done(params)
      })
      // Told at once when it has closed already.
      offClose = this.onClose(() => done(undefined))
    })
  }

  close() {
    this.ended('Closed')
    try {
      this.socket.close()
    } catch {}
  }
}

// A tab and what Kothar knows of it. children: the sessions of its cross-site iframes (each its own target), by the
// frame's id, which is the target's.
export type Page = {
  targetId: string
  sessionId: string
  url: string
  title: string
  children: Map<string, string>
  // Requests the page has going that its content waits on (WAITED_TYPES), by when each started, for waiting until the
  // network is quiet; and when one last started or ended.
  inflight: Map<string, number>
  activeAt: number
  // How many such requests it has started, to tell whether one started while the page was checked for idle.
  started?: number
  // Whether its document's load event has fired: everything it loads at the start (pictures too) has come, so a
  // shorter quiet will do (settle's loadedQuietMs) before the page itself is asked whether it's done (settle's idle).
  loaded?: boolean
  // Whether it shows a local page, or came from one (isLocal).
  local?: boolean
  prepared?: Promise<void>
  // Kothar let go of it (let-go.ts): nothing is attached, so it can't be asked anything until it's taken up again.
  away?: boolean
  // The request for the tab's next document, until it's there: a slow page, or a download not known for one yet.
  arriving?: string
  // A JavaScript dialog (alert, confirm, prompt, or "leave this page?") open on the tab. While one is, the page runs
  // nothing: every call that needs it waits until the dialog closes, so the tools say so instead of calling.
  dialog?: Dialog
}

export type Dialog = { type: string; message: string; defaultPrompt?: string }

// The requests a page's content waits on: the document, its styles and scripts, and what its scripts fetch. Pictures,
// media, fonts, beacons and streams (EventSource, WebSocket) don't hold up reading or acting on a page.
const WAITED_TYPES = new Set(['Document', 'Stylesheet', 'Script', 'XHR', 'Fetch'])
// A request going longer than this is a long poll or a stream (a chat widget, live updates), not something the page is
// about to show: waiting stops counting it. Half a second: a page holding one open is read about then, not a second on.
export const LONG_REQUEST_MS = 500
// The most a page that has arrived waits to count as ready: a document that streams in and never finishes (so never
// fires DOMContentLoaded) is read this long after it arrived, as it is then, not when the load times out.
export const READY_CAP_MS = 3000
// What nextReady gives when READY_CAP_MS ran out before the page said it was ready.
export const STREAMING = 'streaming'

// The most a new tab held at its start waits for Kothar's set-up before it runs anyway.
export const RESUME_WAIT_MS = 2000

// The browser's tabs, as sessions: auto-attached, so the relay and a plain Chrome endpoint show them the same way.
export class Pages {
  private readonly pages = new Map<string, Page>()
  private readonly offs: (() => void)[] = []
  private started?: Promise<void>

  readonly client: CdpClient
  // More to set up on each tab, once, with the rest (quiet.ts).
  private readonly setUp?: (page: Page) => Promise<unknown>
  constructor(client: CdpClient, setUp?: (page: Page) => Promise<unknown>) {
    this.client = client
    if (setUp) this.setUp = setUp
  }

  start(): Promise<void> {
    return (this.started ??= this.begin())
  }

  private async begin() {
    const c = this.client
    this.offs.push(
      c.on('Target.attachedToTarget', (params, sessionId) => {
        const info = params.targetInfo as TargetInfo
        if (sessionId === undefined) {
          if (info.type !== 'page') return void this.resume(params)
          const page: Page = {
            targetId: info.targetId,
            sessionId: params.sessionId,
            url: info.url ?? '',
            title: info.title ?? '',
            children: new Map(),
            inflight: new Map(),
            activeAt: Date.now(),
          }
          // Opened by a local page, or by one Kothar doesn't know (gone since): taken as local until it goes to the web.
          const opener = typeof info.openerId === 'string' ? this.pages.get(info.openerId) : undefined
          page.local = typeof info.openerId === 'string' && (!opener || this.isLocal(opener))
          if (info.kotharAway === true) page.away = true
          this.pages.set(info.targetId, page)
          // A new tab held at its start (a popup the page opened, or one Kothar made): set up first, so the quiet
          // script is in before the page's own first script, then let it run.
          if (params.waitingForDebugger) void this.resume(params, this.prepare(page))
          return
        }
        const page = this.bySession(sessionId)
        if (page && info.type === 'iframe') page.children.set(info.targetId, params.sessionId)
        void this.resume(params)
      }),
      c.on('Target.detachedFromTarget', (params, sessionId) => {
        if (sessionId === undefined) {
          for (const [id, page] of this.pages) if (page.sessionId === params.sessionId) this.pages.delete(id)
          return
        }
        const page = this.bySession(sessionId)
        if (page) for (const [id, child] of page.children) if (child === params.sessionId) page.children.delete(id)
      }),
      c.on('Target.targetInfoChanged', (params) => {
        const info = params.targetInfo as TargetInfo
        const page = this.pages.get(info.targetId)
        if (page) Object.assign(page, { url: info.url ?? page.url, title: info.title ?? page.title })
      }),
      c.on('Page.frameNavigated', (params, sessionId) => {
        const page = sessionId && this.bySession(sessionId)
        if (page && !params.frame?.parentId) this.newDocument(page, params.frame?.url)
      }),
      c.on('Page.loadEventFired', (_params, sessionId) => {
        const page = sessionId && this.bySession(sessionId)
        if (page) page.loaded = true
      }),
      c.on('Network.requestWillBeSent', (params, sessionId) => {
        const page = sessionId && this.bySession(sessionId)
        if (!page || (params.type !== undefined && !WAITED_TYPES.has(params.type))) return
        if (params.type === 'Document' && params.frameId === page.targetId) page.arriving = params.requestId
        page.inflight.set(params.requestId, Date.now())
        page.activeAt = Date.now()
        page.started = (page.started ?? 0) + 1
      }),
      c.on('Page.javascriptDialogOpening', (params, sessionId) => {
        const page = sessionId && this.bySession(sessionId)
        if (!page) return
        page.dialog = {
          type: String(params.type ?? 'alert'),
          message: String(params.message ?? ''),
          ...(typeof params.defaultPrompt === 'string' && params.defaultPrompt && { defaultPrompt: params.defaultPrompt }),
        }
      }),
      c.on('Page.javascriptDialogClosed', (_params, sessionId) => {
        const page = sessionId && this.bySession(sessionId)
        if (page) page.dialog = undefined
      }),
      c.on('Network.loadingFinished', (params, sessionId) => this.requestEnded(params.requestId, sessionId)),
      c.on('Network.loadingFailed', (params, sessionId) => this.requestEnded(params.requestId, sessionId)),
    )
    // The browser's own Chrome tells of new tabs with targetInfoChanged only with discovery on; the relay ignores it.
    await c.send('Target.setDiscoverTargets', { discover: true }).catch(() => {})
    // New tabs wait for Kothar at their start (resume). Not waiting looks simpler but isn't: on Chrome's own endpoint a
    // popup the page opens (window.open) that's attached without waiting holds up the page that opened it, so the click
    // that opened it hung 30 s. The relays (relay.ts, direct.ts) answer this themselves and never hold a tab.
    await c.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true })
  }

  // Lets a target held at its start (waitingForDebugger) run, once ready (a tab's set-up, ending either way, within
  // RESUME_WAIT_MS: a page never stays held on Kothar's account). Targets not held are left alone.
  private async resume(params: { sessionId?: string; waitingForDebugger?: boolean }, ready?: Promise<unknown>) {
    if (!params.waitingForDebugger || typeof params.sessionId !== 'string') return
    if (ready) {
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([ready.catch(() => {}), new Promise((resolve) => (timer = setTimeout(resolve, RESUME_WAIT_MS)))])
      clearTimeout(timer)
    }
    await this.client.send('Runtime.runIfWaitingForDebugger', {}, params.sessionId, 5000).catch(() => {})
  }

  private requestEnded(requestId: string, sessionId: string | undefined) {
    const page = sessionId && this.bySession(sessionId)
    if (!page) return
    if (page.arriving === requestId) page.arriving = undefined
    if (page.inflight.delete(requestId)) page.activeAt = Date.now()
  }

  // The tab shows a new document.
  newDocument(page: Page, url = page.url) {
    page.url = url
    if (/^https?:/i.test(url)) page.local = false
    else if (/^file:/i.test(url)) page.local = true
    // The old one's requests (a long poll, say) are gone with it, whether or not Chrome says so.
    page.inflight.clear()
    page.arriving = undefined
    page.activeAt = Date.now()
    page.loaded = false
  }

  bySession(sessionId: string): Page | undefined {
    for (const page of this.pages.values()) if (page.sessionId === sessionId) return page
    return undefined
  }

  list(): Page[] {
    return [...this.pages.values()]
  }

  get(targetId: string): Page | undefined {
    return this.pages.get(targetId)
  }

  // Whether what the tab shows may load files of this computer: a local page, or a blank one that came from a local page
  // (Chrome gives it the same rights), until the tab goes to the web.
  isLocal(page: Page): boolean {
    if (/^https?:/i.test(page.url)) return false
    return /^file:/i.test(page.url) || page.local === true
  }

  // Turns on what the tools need on a tab, once: page and network events, and attaching to its cross-site iframes.
  prepare(page: Page): Promise<void> {
    page.prepared ??= (async () => {
      const s = page.sessionId
      await Promise.all([
        this.client.send('Page.enable', {}, s),
        // Chrome keeps response bodies for Network.getResponseBody; in the user's own Chrome, not without bound.
        this.client.send('Network.enable', { maxTotalBufferSize: 20_000_000, maxResourceBufferSize: 5_000_000 }, s).catch(() => {}),
        this.client.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, s).catch(() => {}),
        this.setUp?.(page),
      ])
    })().catch((error) => {
      page.prepared = undefined
      throw error
    })
    return page.prepared
  }

  // Opens a tab and waits for its session: told before createTarget answers (the relay) or after (Chrome).
  async create(url: string, timeoutMs = 10_000): Promise<Page> {
    await this.start()
    let wanted: string | undefined
    let arrived!: () => void
    const came = new Promise<void>((resolve) => (arrived = resolve))
    const off = this.client.on('Target.attachedToTarget', (params, sessionId) => {
      if (sessionId === undefined && params.targetInfo?.targetId === wanted) arrived()
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const { targetId } = await this.client.send<{ targetId: string }>('Target.createTarget', { url })
      wanted = targetId
      if (!this.pages.has(targetId)) {
        await Promise.race([came, new Promise((resolve) => (timer = setTimeout(resolve, timeoutMs)))])
      }
      const page = this.pages.get(targetId)
      if (!page) throw new Error('The new tab never came up')
      return page
    } finally {
      off()
      clearTimeout(timer)
    }
  }

  async close(targetId: string) {
    await this.client.send('Target.closeTarget', { targetId })
    this.pages.delete(targetId)
  }

  // The tab's address and title as it says now, read from the page itself (the relay doesn't tell of changes).
  async describe(page: Page): Promise<{ url: string; title: string }> {
    // A dialog pauses the page: it would answer only once the dialog closes.
    if (page.dialog) return { url: page.url, title: page.title }
    if (page.away) {
      const { targetInfo } = await this.client.send<{ targetInfo?: Partial<TargetInfo> }>('Target.getTargetInfo', {}, page.sessionId, 5000).catch(() => ({ targetInfo: undefined }))
      return { url: targetInfo?.url ?? page.url, title: targetInfo?.title ?? page.title }
    }
    try {
      const { result } = await this.client.send<{ result: { value?: { url?: unknown; title?: unknown } } }>(
        'Runtime.evaluate',
        { expression: '({ url: location.href, title: document.title })', returnByValue: true },
        page.sessionId,
        5000,
      )
      const { url, title } = result.value ?? {}
      if (typeof url === 'string') page.url = url
      if (typeof title === 'string') page.title = title
    } catch {}
    return { url: page.url, title: page.title }
  }

  stop() {
    for (const off of this.offs.splice(0)) off()
  }
}

// Waits for a tab's page to be ready (load, a promise such as nextReady's), then for its network to be quiet for quietMs
// (none of the requests it waits on going, none started or ended, and none since `since`), all within timeoutMs.
// Requests going longer than LONG_REQUEST_MS don't count. capMs: the most to wait for quiet once ready; a page that
// keeps fetching (analytics, polling) is read as it is then ('busy'). Says how it ended rather than throwing: a page
// that never settles is still worth a look. loadedQuietMs: the quiet that will do once the page's load event has fired:
// by then all it loads at the start has come. idle: once the network is quiet, asks the page itself whether it's done
// (page-scripts.ts IDLE: its main thread free and its DOM still), which is the real signal a quiet timer only guesses at: a
// request it starts meanwhile goes back to waiting on the network. Wakes on the page's network and load events and on a
// timer for the moment the answer can next change, never on a fixed beat.
export async function settle(
  client: CdpClient,
  page: Page,
  {
    load,
    timeoutMs = 15_000,
    quietMs = 200,
    capMs,
    since = 0,
    loadedQuietMs,
    idle,
  }: { load?: Promise<unknown>; timeoutMs?: number; quietMs?: number; capMs?: number; since?: number; loadedQuietMs?: number; idle?: () => Promise<unknown> } = {},
): Promise<'settled' | 'busy' | 'timeout'> {
  const start = Date.now()
  if (load) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const loaded = await Promise.race([load.then((value) => (value === STREAMING ? value : true)), new Promise<false>((r) => (timer = setTimeout(() => r(false), timeoutMs)))])
    clearTimeout(timer)
    if (!loaded) return 'timeout'
    // Still streaming in after READY_CAP_MS: read as it is now, with no more waiting.
    if (loaded === STREAMING) return 'busy'
  }
  const end = Math.min(start + timeoutMs, capMs === undefined ? Infinity : Date.now() + capMs)
  const outOfTime = capMs !== undefined && start + timeoutMs > end ? 'busy' : 'timeout'
  for (;;) {
    const how = await quietNetwork(client, page, end, outOfTime, quietMs, since, loadedQuietMs)
    if (how !== 'settled' || !idle) return how
    const started = page.started ?? 0
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([idle().catch(() => {}), new Promise((resolve) => (timer = setTimeout(resolve, Math.max(0, end - Date.now()))))])
    clearTimeout(timer)
    // Nothing started while the page was asked: it's done.
    if ((page.started ?? 0) === started) return 'settled'
    if (Date.now() >= end || client.closed) return client.closed ? 'timeout' : outOfTime
  }
}

// settle's wait for the network: none of the requests the page waits on going and quiet long enough, or out of time.
function quietNetwork(client: CdpClient, page: Page, end: number, outOfTime: 'busy' | 'timeout', quietMs: number, since: number, loadedQuietMs?: number) {
  return new Promise<'settled' | 'busy' | 'timeout'>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const offs: (() => void)[] = []
    const done = (how: 'settled' | 'busy' | 'timeout') => {
      clearTimeout(timer)
      for (const off of offs) off()
      resolve(how)
    }
    const check = () => {
      if (client.closed) return done('timeout')
      const now = Date.now()
      // The moment each request in flight stops counting, and the moment the network has been quiet long enough.
      const going = [...page.inflight.values()].map((at) => at + LONG_REQUEST_MS).filter((until) => until > now)
      const quiet = page.loaded && loadedQuietMs !== undefined ? Math.min(quietMs, loadedQuietMs) : quietMs
      // Quiet a full quietMs after since (for what an action sets off a moment later), and the quiet that will do after
      // the last request (shorter once loaded).
      const quietAt = Math.max(page.activeAt + quiet, since + quietMs)
      if (!going.length && now >= quietAt) return done('settled')
      if (now >= end) return done(outOfTime)
      clearTimeout(timer)
      timer = setTimeout(check, Math.max(1, Math.min(end, going.length ? Math.min(...going) : quietAt) - now))
    }
    const mine = (_params: unknown, sessionId: string | undefined) => {
      if (sessionId === page.sessionId) queueMicrotask(check)
    }
    for (const event of ['Network.requestWillBeSent', 'Network.loadingFinished', 'Network.loadingFailed', 'Page.loadEventFired']) offs.push(client.on(event, mine))
    offs.push(client.onClose(() => done('timeout')))
    check()
  })
}

// The promise of a tab's next document being ready to read: its DOMContentLoaded, its load event, its main frame
// stopping loading, or a navigation within the document (an app changing its address), whichever comes first; or
// STREAMING, once capMs pass after the new document arrived without any of those (it's still streaming in).
export function nextReady(client: CdpClient, page: Page, timeoutMs = 15_000, capMs = READY_CAP_MS): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let off = () => {}
  const streaming = new Promise((resolve) => {
    off = client.on('Page.frameNavigated', (params, sessionId) => {
      if (sessionId !== page.sessionId || params.frame?.parentId) return
      off()
      timer = setTimeout(() => resolve(STREAMING), capMs)
    })
  })
  return Promise.race([
    client.waitFor('Page.domContentEventFired', () => true, timeoutMs, page.sessionId),
    client.waitFor('Page.loadEventFired', () => true, timeoutMs, page.sessionId),
    client.waitFor('Page.frameStoppedLoading', (p) => p.frameId === page.targetId, timeoutMs, page.sessionId),
    client.waitFor('Page.navigatedWithinDocument', (p) => p.frameId === page.targetId, timeoutMs, page.sessionId),
    streaming,
  ]).finally(() => {
    off()
    clearTimeout(timer)
  })
}

// Runs work on a tab unless a JavaScript dialog opens on it first: a call the dialog blocks (the click that opened an
// alert, say) doesn't answer until the dialog closes, so it's left to finish then, its failure ignored. Says 'dialog'
// when one opened (or was already open), else work's result.
export async function unlessDialog<T>(client: CdpClient, page: Page, work: () => Promise<T>): Promise<T | 'dialog'> {
  if (page.dialog) return 'dialog'
  let off = () => {}
  const opened = new Promise<'dialog'>((resolve) => {
    off = client.on('Page.javascriptDialogOpening', (_params, sessionId) => {
      if (sessionId === page.sessionId) resolve('dialog')
    })
  })
  const running = work()
  try {
    return await Promise.race([running, opened])
  } finally {
    off()
    running.catch(() => {})
  }
}

// The promise of a tab's next load: its load event, or its main frame stopping loading, whichever comes first.
export function nextLoad(client: CdpClient, page: Page, timeoutMs = 15_000): Promise<unknown> {
  return Promise.race([
    client.waitFor('Page.loadEventFired', () => true, timeoutMs, page.sessionId),
    client.waitFor('Page.frameStoppedLoading', (p) => p.frameId === page.targetId, timeoutMs, page.sessionId),
  ])
}
