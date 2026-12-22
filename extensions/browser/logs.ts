// What a tab's page said in its console and the requests it made, for browser_console and browser_network. Nothing is
// kept for a tab until an agent first asks for one of them on it: then its console starts (Chrome hands over what the
// page logged before, as DevTools does when it opens late) and its requests are recorded from then on, after the ones
// the page's own timing list (performance.getEntriesByType) already knows. Kept in Kothar's memory only, the last
// LOG_MAX of each, and only while the tab's document lives, as DevTools' own panels do: a new page starts them over.
// Plain data in and text out, so it's tested without a browser.
import { shortUrl } from './snapshot.ts'

// The most entries kept of each, per tab.
export const LOG_MAX = 200
// The longest one console message or URL shown in a list, in characters.
const TEXT_CHARS = 500
const URL_CHARS = 200

export type Level = 'error' | 'warning' | 'info' | 'log' | 'debug'
export type ConsoleEntry = { level: Level; text: string; source?: string }

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

// The most of one console message, a data: URL or a request's sent body kept, in characters: far past what's ever
// shown (TEXT_CHARS after newlines fold, 2,000 of a URL or body in full), so what's shown is the same, but a page that
// logs a 5 MB string, or loads images from data: URLs, doesn't keep 200 of them. Copied out, so the cut never holds on
// to the whole string (a slice can).
const KEPT_CHARS = 20_000
const kept = (text: string, max = KEPT_CHARS) => (text.length > max ? Buffer.from(text.slice(0, max)).toString() : text)

// A console argument as DevTools shows it in one line: strings bare, objects by their preview.
type RemoteObject = {
  type?: string
  subtype?: string
  value?: unknown
  unserializableValue?: string
  description?: string
  preview?: { subtype?: string; overflow?: boolean; properties?: { name: string; value?: string; type?: string }[] }
}
function argText(arg: RemoteObject): string {
  if (arg.type === 'string') return String(arg.value ?? '')
  if (arg.unserializableValue !== undefined) return arg.unserializableValue
  if (arg.type === 'undefined') return 'undefined'
  if (arg.type === 'object' && arg.subtype === 'null') return 'null'
  if (arg.type === 'object' && arg.subtype !== 'error' && arg.preview?.properties) {
    const array = arg.preview.subtype === 'array'
    const items = arg.preview.properties.map((p) => {
      const value = p.type === 'string' ? JSON.stringify(p.value ?? '') : (p.value ?? '')
      return array ? value : `${p.name}: ${value}`
    })
    const more = arg.preview.overflow ? ', …' : ''
    return array ? `[${items.join(', ')}${more}]` : `{${items.join(', ')}${more}}`
  }
  if ('value' in arg && arg.value !== undefined) return typeof arg.value === 'object' ? JSON.stringify(arg.value) : String(arg.value)
  return arg.description ?? arg.type ?? ''
}

type CallFrame = { url?: string; lineNumber?: number }
const sourceOf = (url: string | undefined, line: number | undefined, base: string) =>
  url ? `${shortUrl(url, base)}${line !== undefined && line >= 0 ? `:${line + 1}` : ''}` : undefined

const API_LEVELS: Record<string, Level> = { error: 'error', assert: 'error', warning: 'warning', info: 'info', debug: 'debug' }
const LOG_LEVELS: Record<string, Level> = { error: 'error', warning: 'warning', info: 'info', verbose: 'debug' }
const RANK: Record<Level, number> = { error: 3, warning: 2, info: 1, log: 1, debug: 0 }

export class ConsoleLog {
  readonly entries: ConsoleEntry[] = []

  private add(entry: ConsoleEntry) {
    entry.text = kept(entry.text)
    this.entries.push(entry)
    if (this.entries.length > LOG_MAX) this.entries.shift()
  }

  clear() {
    this.entries.length = 0
  }

  // Runtime.consoleAPICalled: console.log and the rest. console.clear() clears it, as in DevTools.
  api(params: { type?: string; args?: RemoteObject[]; stackTrace?: { callFrames?: CallFrame[] } }, base: string) {
    if (params.type === 'clear') return this.clear()
    const frame = params.stackTrace?.callFrames?.[0]
    const source = sourceOf(frame?.url, frame?.lineNumber, base)
    this.add({ level: API_LEVELS[params.type ?? ''] ?? 'log', text: (params.args ?? []).map(argText).join(' '), ...(source && { source }) })
  }

  // Runtime.exceptionThrown: an uncaught error or rejected promise.
  exception(params: { exceptionDetails?: { text?: string; url?: string; lineNumber?: number; exception?: RemoteObject } }, base: string) {
    const details = params.exceptionDetails ?? {}
    const thrown = details.exception?.description ?? (details.exception ? argText(details.exception) : '')
    // The description is the error with its stack; its first line says what it was.
    const first = thrown.split('\n')[0] ?? ''
    const text = details.text && first && !first.startsWith(details.text) ? `${details.text} ${first}` : first || details.text || 'Uncaught error'
    const source = sourceOf(details.url, details.lineNumber, base)
    this.add({ level: 'error', text, ...(source && { source }) })
  }

  // Log.entryAdded: what Chrome itself says about the page (a failed load, a blocked request, a deprecation).
  entry(params: { entry?: { level?: string; text?: string; url?: string; lineNumber?: number } }, base: string) {
    const entry = params.entry ?? {}
    const source = sourceOf(entry.url, entry.lineNumber, base)
    this.add({ level: LOG_LEVELS[entry.level ?? ''] ?? 'info', text: entry.text ?? '', ...(source && { source }) })
  }

  /** The entries at least as bad as level ('all' for every one), the last `limit`, as lines. */
  lines(level: 'all' | 'warning' | 'error', limit: number) {
    const min = level === 'error' ? 3 : level === 'warning' ? 2 : -1
    const kept = this.entries.filter((e) => RANK[e.level] >= min)
    const shown = kept.slice(-limit)
    return {
      total: kept.length,
      lines: shown.map((e) => `[${e.level}] ${clip(e.text.replace(/\s*\n\s*/g, ' ⏎ '), TEXT_CHARS)}${e.source ? `  (${e.source})` : ''}`),
    }
  }
}

export type Request = {
  // The short id agents name it by (r3).
  id: string
  // Chrome's id, for its body; none for one from the page's timing list.
  requestId?: string
  loaderId?: string
  method?: string
  url: string
  type: string
  status?: number
  statusText?: string
  mime?: string
  // When it started (Chrome's seconds), and how long it took, in ms.
  start?: number
  ms?: number
  size?: number
  failed?: string
  done: boolean
  postData?: string
  // From the page's own timing list, from before recording began.
  earlier?: true
}

// The page's timing list's initiatorType, as Chrome's request types say it.
const INITIATOR_TYPES: Record<string, string> = {
  navigation: 'Document',
  script: 'Script',
  link: 'Stylesheet',
  css: 'Stylesheet',
  img: 'Image',
  image: 'Image',
  fetch: 'Fetch',
  xmlhttprequest: 'XHR',
  beacon: 'Ping',
  video: 'Media',
  audio: 'Media',
  iframe: 'Document',
}

// Run in the page: what its timing list holds, for the requests from before recording began.
export const EARLIER_REQUESTS = `performance.getEntriesByType('navigation').concat(performance.getEntriesByType('resource')).slice(-${LOG_MAX}).map((e) => ({ url: e.name, type: e.initiatorType, status: e.responseStatus || 0, ms: Math.round(e.duration), size: e.transferSize || 0 }))`

const sizeText = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} kB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`

export class NetworkLog {
  private next = 1
  readonly requests: Request[] = []
  // The newest request with each of Chrome's ids (a redirect keeps its id), and each by its short id.
  private readonly byRequest = new Map<string, Request>()
  private readonly byId = new Map<string, Request>()

  private add(fields: Omit<Request, 'id' | 'done'> & { done?: boolean }) {
    const request: Request = { id: `r${this.next++}`, done: false, ...fields }
    // A URL's filter only ever looks this far into a data: URL; a body, as far as it's shown (2,000) and one more.
    if (request.url.startsWith('data:')) request.url = kept(request.url)
    if (request.postData !== undefined) request.postData = kept(request.postData, 2001)
    this.requests.push(request)
    this.byId.set(request.id, request)
    if (request.requestId) this.byRequest.set(request.requestId, request)
    if (this.requests.length > LOG_MAX) {
      const gone = this.requests.shift()!
      this.byId.delete(gone.id)
      if (gone.requestId && this.byRequest.get(gone.requestId) === gone) this.byRequest.delete(gone.requestId)
    }
    return request
  }

  get(id: string) {
    return this.byId.get(id.trim())
  }

  // The page's timing list, from before recording began.
  earlier(rows: unknown) {
    if (!Array.isArray(rows)) return
    for (const row of rows) {
      if (!row || typeof row.url !== 'string') continue
      this.add({
        url: row.url,
        type: INITIATOR_TYPES[String(row.type)] ?? (String(row.type || 'Other').replace(/^./, (c) => c.toUpperCase())),
        ...(row.status > 0 && { status: Number(row.status) }),
        ...(typeof row.ms === 'number' && { ms: row.ms }),
        ...(row.size > 0 && { size: Number(row.size) }),
        done: true,
        earlier: true,
      })
    }
  }

  // Network.requestWillBeSent. A redirect comes as a new request with the same id: the old one ends with its status.
  sent(params: {
    requestId: string
    loaderId?: string
    type?: string
    timestamp?: number
    request?: { url?: string; method?: string; postData?: string }
    redirectResponse?: { status?: number; statusText?: string; mimeType?: string }
  }) {
    const before = this.byRequest.get(params.requestId)
    if (before && params.redirectResponse) {
      Object.assign(before, { status: params.redirectResponse.status, statusText: params.redirectResponse.statusText, done: true })
      if (before.start !== undefined && params.timestamp !== undefined) before.ms = Math.round((params.timestamp - before.start) * 1000)
    }
    this.add({
      requestId: params.requestId,
      ...(params.loaderId && { loaderId: params.loaderId }),
      method: params.request?.method ?? 'GET',
      url: params.request?.url ?? '',
      type: params.type ?? 'Other',
      ...(params.timestamp !== undefined && { start: params.timestamp }),
      ...(params.request?.postData && { postData: params.request.postData }),
    })
  }

  // Network.responseReceived: its status and kind (its body comes later).
  response(params: { requestId: string; type?: string; response?: { status?: number; statusText?: string; mimeType?: string } }) {
    const request = this.byRequest.get(params.requestId)
    if (!request) return
    Object.assign(request, {
      ...(params.response?.status !== undefined && { status: params.response.status }),
      ...(params.response?.statusText && { statusText: params.response.statusText }),
      ...(params.response?.mimeType && { mime: params.response.mimeType }),
      ...(params.type && { type: params.type }),
    })
  }

  finished(params: { requestId: string; timestamp?: number; encodedDataLength?: number }) {
    const request = this.byRequest.get(params.requestId)
    if (!request) return
    request.done = true
    if (request.start !== undefined && params.timestamp !== undefined) request.ms = Math.round((params.timestamp - request.start) * 1000)
    if (params.encodedDataLength !== undefined) request.size = params.encodedDataLength
  }

  failed(params: { requestId: string; timestamp?: number; errorText?: string; canceled?: boolean; blockedReason?: string }) {
    const request = this.byRequest.get(params.requestId)
    if (!request) return
    request.done = true
    request.failed = params.canceled ? 'canceled' : params.blockedReason ? `blocked (${params.blockedReason})` : (params.errorText ?? 'failed')
    if (request.start !== undefined && params.timestamp !== undefined) request.ms = Math.round((params.timestamp - request.start) * 1000)
  }

  // A WebSocket: open until it closes.
  socketOpened(params: { requestId: string; url?: string }) {
    this.add({ requestId: params.requestId, method: 'GET', url: params.url ?? '', type: 'WebSocket' })
  }
  socketClosed(params: { requestId: string }) {
    const request = this.byRequest.get(params.requestId)
    if (request) request.done = true
  }

  // A new document in the tab: its requests stay (its own document request among them), the old page's go.
  newDocument(loaderId: string | undefined) {
    const kept = this.requests.filter((r) => loaderId !== undefined && r.loaderId === loaderId)
    this.requests.length = 0
    this.byRequest.clear()
    this.byId.clear()
    for (const request of kept) {
      this.requests.push(request)
      this.byId.set(request.id, request)
      if (request.requestId) this.byRequest.set(request.requestId, request)
    }
  }

  private line(r: Request, base: string) {
    const status = r.failed ? `failed: ${r.failed}` : r.status !== undefined ? String(r.status) : r.done ? '—' : 'pending'
    const facts = [r.ms !== undefined && r.done ? `${r.ms.toLocaleString()} ms` : '', r.size ? sizeText(r.size) : ''].filter(Boolean)
    return `${r.id} ${r.method ? `${r.method} ` : ''}${status} ${r.type} ${clip(shortUrl(r.url, base), URL_CHARS)}${facts.length ? ` · ${facts.join(' · ')}` : ''}`
  }

  /** The requests whose URL holds filter (failed: only failures and 4xx/5xx), the last `limit`, as lines. */
  lines(base: string, { filter, failed, limit }: { filter?: string; failed?: boolean; limit: number }) {
    const wanted = filter?.trim().toLowerCase()
    const kept = this.requests.filter(
      (r) => (!wanted || r.url.toLowerCase().includes(wanted)) && (!failed || r.failed !== undefined || (r.status ?? 0) >= 400),
    )
    const shown = kept.slice(-limit)
    const earlier = shown.filter((r) => r.earlier).map((r) => this.line(r, base))
    const since = shown.filter((r) => !r.earlier).map((r) => this.line(r, base))
    return { total: kept.length, earlier, since }
  }

  /** One request in full, without its body. */
  details(r: Request) {
    const status = r.failed ? `failed: ${r.failed}` : r.status !== undefined ? `${r.status}${r.statusText ? ` ${r.statusText}` : ''}` : r.done ? '—' : 'pending'
    const facts = [status, r.type, r.mime, r.ms !== undefined && r.done ? `${r.ms.toLocaleString()} ms` : '', r.size ? sizeText(r.size) : ''].filter(Boolean)
    return [`${r.id} ${r.method ?? ''} ${clip(r.url, 2000)}`.replace(/  +/, ' '), facts.join(' · '), ...(r.postData ? [`Sent: ${clip(r.postData, 2000)}`] : [])].join('\n')
  }
}
