// Keeps an agent's tab out of the user's way: nothing it does may bring Chrome forward, open a window or a prompt on
// the user's screen, or wait on an answer from someone who isn't there. Everything here is set on the agent's own tab
// (its DevTools session), never browser-wide: the browser is the user's own Chrome, so a browser-wide grant or
// download folder would change their own tabs too.
//
// - Focus emulation: the page acts as if it had focus (focus events, document.hasFocus(), clipboard writes), with
//   nothing coming forward.
// - The native file chooser never opens (browser_act upload fills a file field without it).
// - A script at the start of each document (QUIET_SCRIPT) answers what would otherwise show a prompt: notifications,
//   location, camera, microphone and clipboard reads are turned down at once; a page never asks "Leave site?" (the
//   agent is told when it would have); a sized window.open (a sign-in popup) opens as a tab, not a window; and a file the page itself makes or links for download comes to Kothar instead
//   of Chrome's download bubble.
// - Downloads a navigation sets off (a link to a file, Content-Disposition: attachment, a PDF the tab opens) are taken
//   off the response (Fetch, Document responses only) and saved in the space's downloads folder, when the setting
//   allows.
// - A local page loads only the local files it may (local-files.ts): any other is stopped as the page asks for it.
//
// What happened is told to the agent with the result of the tool call that set it off (notes).
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import type { CdpClient } from './client.ts'
import { pathIn } from './local-files.ts'

// The setting: downloads saved to the space's folder (on) or turned down (off). Prompts are never shown either way.
export const AUTO_SETTING = 'autoPermissions'
// The binding the page's script reports through. Chrome keeps a binding only on the page it was added to (unless the
// tab's whole Runtime domain is on, which would stream its console too), so Kothar adds it again on each new page and
// the script holds its messages until it's there.
export const BINDING = '__kotharQuiet'
// The most a page-made file may be (it's read in the page and sent in parts).
export const PAGE_FILE_MAX = 100 * 1024 * 1024
const CHUNK = 512 * 1024
// How long a download may take before the tool call that set it off stops waiting for it (it carries on).
export const DOWNLOAD_WAIT_MS = 15_000

// Runs in the page before its own scripts (and once on the document already there).
export const QUIET_SCRIPT = `(() => {
  if (window.__kotharQuietOn) {
    if (typeof window.__kotharQuietOn === 'function') window.__kotharQuietOn(true)
    return
  }
  // Whether Kothar is attached. While it isn't (let-go.ts), what there is to tell waits for it, and a download is left
  // to Chrome, as nobody would take it.
  let here = true
  Object.defineProperty(window, '__kotharQuietOn', { value: (on) => { here = on; tries = 0; flush() } })
  const waiting = []
  let tries = 0
  const flush = () => {
    if (!here) return
    const binding = window.${BINDING}
    if (typeof binding !== 'function') {
      if (waiting.length && tries++ < 100) setTimeout(flush, 50)
      return
    }
    while (waiting.length) { try { binding(waiting.shift()) } catch {} }
  }
  const send = (message) => { if (here || waiting.length < 50) waiting.push(JSON.stringify(message)); flush() }
  const define = (target, name, value) => { try { Object.defineProperty(target, name, { value, configurable: true, writable: true }) } catch {} }
  const refused = (kind) => { send({ t: 'denied', kind }); return new DOMException('Permission denied', 'NotAllowedError') }
  // Nobody is at this tab to answer "Leave site?": the first listener of all, so the page's own never run on the real
  // event. They're kept and run on a stand-in instead (what they save on the way out is still saved), and if one asked
  // to stay, the agent is told the page was left anyway.
  const leaving = []
  const listen = window.addEventListener
  let onleave = null
  listen.call(window, 'beforeunload', (event) => {
    event.stopImmediatePropagation()
    let asked = false
    const stand = { type: 'beforeunload', target: window, currentTarget: window, get defaultPrevented() { return asked }, preventDefault() { asked = true }, stopPropagation() {}, stopImmediatePropagation() {}, get returnValue() { return '' }, set returnValue(value) { if (value) asked = true } }
    for (const listener of leaving) { try { typeof listener === 'function' ? listener.call(window, stand) : listener.handleEvent(stand) } catch {} }
    if (typeof onleave === 'function') { try { const said = onleave.call(window, stand); if (said !== undefined && said !== null) asked = true } catch {} }
    if (asked) send({ t: 'left' })
  }, true)
  define(window, 'addEventListener', function (type, listener, options) {
    if (type !== 'beforeunload' || !listener) return listen.call(this ?? window, type, listener, options)
    if (!leaving.includes(listener)) leaving.push(listener)
  })
  const unlisten = window.removeEventListener
  define(window, 'removeEventListener', function (type, listener, options) {
    if (type !== 'beforeunload') return unlisten.call(this ?? window, type, listener, options)
    const at = leaving.indexOf(listener)
    if (at >= 0) leaving.splice(at, 1)
  })
  try { Object.defineProperty(window, 'onbeforeunload', { get: () => onleave, set: (value) => { onleave = typeof value === 'function' ? value : null }, configurable: true }) } catch {}
  if (window.Notification) {
    define(Notification, 'requestPermission', (callback) => { send({ t: 'denied', kind: 'notifications' }); if (typeof callback === 'function') callback('denied'); return Promise.resolve('denied') })
    try { Object.defineProperty(Notification, 'permission', { get: () => 'denied', configurable: true }) } catch {}
  }
  const geo = navigator.geolocation
  if (geo) {
    const no = (fail) => { send({ t: 'denied', kind: 'location' }); if (typeof fail === 'function') setTimeout(() => fail({ code: 1, message: 'User denied Geolocation', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 }), 0) }
    define(geo, 'getCurrentPosition', (_ok, fail) => no(fail))
    define(geo, 'watchPosition', (_ok, fail) => (no(fail), 0))
  }
  if (navigator.mediaDevices) {
    define(navigator.mediaDevices, 'getUserMedia', (wanted) => Promise.reject(refused(wanted && wanted.video ? 'camera' : 'microphone')))
    define(navigator.mediaDevices, 'getDisplayMedia', () => Promise.reject(refused('screen sharing')))
  }
  if (navigator.clipboard) {
    define(navigator.clipboard, 'read', () => Promise.reject(refused('clipboard')))
    define(navigator.clipboard, 'readText', () => Promise.reject(refused('clipboard')))
  }
  if (navigator.permissions && navigator.permissions.query) {
    const query = navigator.permissions.query.bind(navigator.permissions)
    const denied = new Set(['notifications', 'push', 'geolocation', 'camera', 'microphone', 'clipboard-read', 'display-capture'])
    define(navigator.permissions, 'query', (descriptor) => descriptor && denied.has(descriptor.name)
      ? Promise.resolve({ name: descriptor.name, state: 'denied', onchange: null, addEventListener() {}, removeEventListener() {} })
      : query(descriptor))
  }
  if (window.print) define(window, 'print', () => send({ t: 'denied', kind: 'printing' }))
  // A sized window.open (a "Sign in with …" popup) would open a window of its own, which Chrome shows and focuses: it
  // opens as a tab beside this one instead, in the same window. Only noopener and noreferrer are kept (they change what
  // it returns); size, position and popup are dropped. What it returns is the real window, so the popup's opener link
  // works and a sign-in that posts back to this page still completes.
  const open = window.open
  if (typeof open === 'function') {
    define(window, 'open', function (url, target, features) {
      if (features === undefined || features === null || features === '') return open.call(window, ...arguments)
      const kept = String(features).split(/[\\s,]+/).filter((part) => /^(noopener|noreferrer)(=|$)/i.test(part)).join(',')
      return open.call(window, url === undefined ? '' : url, target === undefined ? '_blank' : target, kept)
    })
  }
  // A file for download the page links or makes (<a download>, a blob: or data: address): read here, sent in parts.
  let next = 0
  const take = (a) => {
    const url = a.href
    if (!here || !url || !a.hasAttribute('download')) return false
    const id = 'f' + (++next)
    send({ t: 'file', id, name: a.getAttribute('download') || '', url: url.startsWith('data:') ? 'data:' : url })
    fetch(url).then((response) => response.arrayBuffer()).then((buffer) => {
      const bytes = new Uint8Array(buffer)
      if (bytes.length > ${PAGE_FILE_MAX}) throw new Error('bigger than ${PAGE_FILE_MAX / 1024 / 1024} MB')
      for (let at = 0; at === 0 || at < bytes.length; at += ${CHUNK}) {
        const part = bytes.subarray(at, at + ${CHUNK})
        let text = ''
        for (let i = 0; i < part.length; i += 0x8000) text += String.fromCharCode.apply(null, part.subarray(i, i + 0x8000))
        send({ t: 'part', id, data: btoa(text), last: at + ${CHUNK} >= bytes.length })
        if (!bytes.length) break
      }
    }).catch((error) => send({ t: 'failed', id, error: String((error && error.message) || error) }))
    return true
  }
  document.addEventListener('click', (event) => {
    const a = event.target && event.target.closest && event.target.closest('a[download]')
    if (a && !event.defaultPrevented && take(a)) event.preventDefault()
  }, true)
  // A link made in script and clicked without joining the page.
  const click = HTMLAnchorElement.prototype.click
  define(HTMLAnchorElement.prototype, 'click', function () { if (!this.isConnected && take(this)) return; return click.call(this) })
  const dispatch = EventTarget.prototype.dispatchEvent
  define(HTMLAnchorElement.prototype, 'dispatchEvent', function (event) {
    if (event && event.type === 'click' && !this.isConnected && take(this)) return false
    return dispatch.call(this, event)
  })
})()`

// Run in every document of the tab as Kothar lets go of it; QUIET_SCRIPT, run again, takes it back.
export const AWAY_SCRIPT = `typeof window.__kotharQuietOn === 'function' && window.__kotharQuietOn(false)`

type Header = { name: string; value: string }
const header = (headers: Header[] | undefined, name: string) => headers?.find((h) => h.name.toLowerCase() === name)?.value

// Types Chrome shows in the tab rather than saving.
const SHOWN = /^(text\/|image\/|audio\/|video\/|application\/(xhtml\+xml|xml|json|javascript|pdf|x-javascript|ld\+json|manifest\+json|wasm)|multipart\/x-mixed-replace)|\+xml$|\+json$/i

/** Whether a document response is a download, as Chrome decides: an attachment, or a type it doesn't show. */
export function isDownload(status: number | undefined, headers: Header[] | undefined): boolean {
  if (status === undefined || status < 200 || status >= 300 || status === 204) return false
  if (/^\s*attachment/i.test(header(headers, 'content-disposition') ?? '')) return true
  const type = (header(headers, 'content-type') ?? '').split(';')[0]!.trim()
  return !!type && !SHOWN.test(type)
}

/** Whether a document response is a PDF: Chrome would show it in its viewer, whose text an agent can't read. */
export function isPdf(status: number | undefined, headers: Header[] | undefined): boolean {
  if (status === undefined || status < 200 || status >= 300 || status === 204) return false
  return /^application\/(x-)?pdf$/i.test((header(headers, 'content-type') ?? '').split(';')[0]!.trim())
}

/** A safe file name: the response's own, else the address's last part, else "download". */
export function fileNameOf(headers: Header[] | undefined, url: string, given = ''): string {
  const disposition = header(headers, 'content-disposition') ?? ''
  let name = given
  const star = /filename\*\s*=\s*(?:[\w-]+)?'[^']*'([^;]+)/i.exec(disposition)?.[1]
  const plain = /filename\s*=\s*("([^"]*)"|[^;]+)/i.exec(disposition)
  if (!name && star) {
    try {
      name = decodeURIComponent(star.trim())
    } catch {}
  }
  if (!name && plain) name = (plain[2] ?? plain[1] ?? '').trim()
  if (!name && /^https?:/i.test(url)) {
    try {
      name = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '')
    } catch {}
  }
  // No folders, no hidden files, nothing a file system takes badly.
  name = basename(name.replace(/\\/g, '/'))
    // eslint-disable-next-line no-control-regex -- control characters are what's being taken out
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 180)
  return name || 'download'
}

/** The name in dir that's free: name, then "name (1).ext" and so on. */
export function freeName(dir: string, name: string): string {
  const ext = extname(name)
  const stem = ext ? name.slice(0, -ext.length) : name
  for (let n = 0; ; n++) {
    const candidate = n ? `${stem} (${n})${ext}` : name
    if (!existsSync(join(dir, candidate))) return candidate
  }
}

const size = (bytes: number) =>
  bytes < 1024 ? `${bytes} bytes` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`

// An address as the agent is told it: no query string (signed links carry secrets there).
const shown = (url: string) => {
  try {
    const u = new URL(url)
    return u.protocol === 'blob:' || u.protocol === 'data:' ? 'a file the page made' : `${u.origin}${u.pathname}`
  } catch {
    return url.slice(0, 80)
  }
}

export type QuietOptions = {
  client: CdpClient
  // The space's downloads folder, made when the first file comes.
  folder: () => string | undefined
  // Whether downloads are saved now (the setting).
  allowDownloads: () => boolean
  // Whether navigations' downloads can be taken off the response: the connection passes Fetch's events on.
  intercept: boolean
  // Whether a tab may load this file: address, as a document or as part of a page; without it, none.
  mayLoad?: (url: string, document: boolean) => boolean
}

// What Kothar has Chrome pause: each document's response, and every local file before it's read.
const PATTERNS = [
  { urlPattern: '*', resourceType: 'Document', requestStage: 'Response' },
  { urlPattern: 'file:*', requestStage: 'Request' },
]

// An address without its #part, which a request leaves out.
const bare = (url: string) => url.split('#')[0]!

type Paused = { requestId: string; responseStatusCode?: number; responseHeaders?: Header[]; request: { url: string }; frameId?: string; resourceType?: string }

export type Quiet = {
  // Sets up a tab; failures (an older Chrome) are left: the tab works as before.
  prepare(sessionId: string): Promise<void>
  // Kothar is about to let go of the tab: its pages do without it, until prepare sets the tab up again.
  away(sessionId: string): Promise<void>
  // Waits for the tab's downloads in progress, up to ms.
  settled(sessionId: string, ms?: number): Promise<void>
  // The tab's downloads in progress, however long they take; undefined when there are none.
  saving(sessionId: string): Promise<unknown> | undefined
  // What happened on the tab since last asked, for the agent; cleared.
  notes(sessionId: string): string[]
  // The agent is about to intercept the tab's requests itself (browser_cdp Fetch.*): from then on its paused requests are
  // its own to answer. Call what it returns with whether the command worked: if not, Kothar goes on as before, with
  // whatever was paused meanwhile.
  release(sessionId: string): (worked: boolean) => void
  // Whether Kothar holds the tab's local pages to the files they may load (a new tab, with none given).
  guards(sessionId?: string): boolean
  // Whether it has held the local page the tab shows from the page's own start: not one that was there before Kothar set
  // the tab up (a pop-up), which may show files it loaded meanwhile.
  held(sessionId: string): boolean
  // Tells the agent something with its next result.
  note(sessionId: string, text: string): void
  stop(): void
}

export function createQuiet({ client, folder, allowDownloads, intercept, mayLoad = () => false }: QuietOptions): Quiet {
  const mine = new Set<string>()
  // Tabs whose Fetch events are the agent's own, not Kothar's; while its command is on its way, those paused meanwhile.
  const released = new Map<string, 'agent' | Paused[]>()
  const notes = new Map<string, string[]>()
  const pending = new Map<string, Set<Promise<void>>>()
  // Files the page is sending, by session and id.
  const files = new Map<string, { name: string; url: string; parts: Buffer[]; done: () => void }>()
  // Each tab's main frame (a PDF it opens is saved; one in a frame of the page isn't), from set-up and navigations.
  const mainFrames = new Map<string, string>()
  // The local page each tab's main frame asked for under Kothar's hold, and the tabs that show the one they asked for.
  const asking = new Map<string, string>()
  const held = new Set<string>()
  // Kinds of prompts, and local files, already told about, per tab and document, so the agent hears each once.
  const told = new Map<string, Set<string>>()

  const note = (sessionId: string, text: string) => {
    const list = notes.get(sessionId) ?? []
    list.push(text)
    notes.set(sessionId, list)
  }
  const noteOnce = (sessionId: string, what: string, text: string) => {
    const seen = told.get(sessionId) ?? new Set()
    told.set(sessionId, seen)
    if (seen.has(what)) return
    seen.add(what)
    note(sessionId, text)
  }
  const track = (sessionId: string, work: Promise<void>) => {
    const set = pending.get(sessionId) ?? new Set()
    pending.set(sessionId, set)
    const running = work.catch(() => {}).finally(() => {
      set.delete(running)
      if (!set.size && pending.get(sessionId) === set) pending.delete(sessionId)
    })
    set.add(running)
  }
  const save = (sessionId: string, name: string, url: string, bytes: Buffer) => {
    const dir = folder()
    if (!dir) return note(sessionId, `A download (${name}) was turned down: this chat has no space folder to save it in.`)
    mkdirSync(dir, { recursive: true })
    const file = join(dir, freeName(dir, name))
    writeFileSync(file, bytes)
    note(sessionId, `Downloaded ${basename(file)} from ${shown(url)}: saved to ${file} (${size(bytes.length)}).`)
  }
  const turnedDown = (sessionId: string, name: string) =>
    note(sessionId, `A download (${name}) was turned down: downloads are off in Kothar's Settings → Browser. Ask the user if you need it.`)

  // A request Chrome paused for Kothar: a download is taken off it, a local file the page may not load is stopped, and
  // anything else goes on.
  const answer = (sessionId: string, { requestId, responseStatusCode, responseHeaders, request, frameId, resourceType }: Paused) => {
    // A request that isn't a response yet goes on as it was, but for a local file the page may not load.
    const goOn = () => {
      const method = responseStatusCode === undefined ? 'Fetch.continueRequest' : 'Fetch.continueResponse'
      return client.send(method, { requestId }, sessionId).catch(() => client.send('Fetch.continueRequest', { requestId }, sessionId).catch(() => {}))
    }
    if (responseStatusCode === undefined && /^file:/i.test(request.url) && !mayLoad(request.url, resourceType === 'Document')) {
      noteOnce(sessionId, request.url, `The page tried to load the local file ${pathIn(request.url)}; Kothar stopped it. To open it, use browser_open: the user is asked.`)
      return void client.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' }, sessionId).catch(() => {})
    }
    if (responseStatusCode === undefined && resourceType === 'Document' && frameId && frameId === mainFrames.get(sessionId)) asking.set(sessionId, bare(request.url))
    // A PDF the tab itself opens is saved like a download (Chrome's viewer has no text to read); one in a frame of
    // the page is left to show there.
    // (Chrome answers no Page.getFrameTree while the response waits, so the tab's main frame is known from before.)
    const top = !frameId || !mainFrames.has(sessionId) || mainFrames.get(sessionId) === frameId
    const pdf = top && !isDownload(responseStatusCode, responseHeaders) && isPdf(responseStatusCode, responseHeaders)
    if (!pdf && !isDownload(responseStatusCode, responseHeaders)) return void goOn()
    const given = fileNameOf(responseHeaders, request.url)
    const name = pdf && !/\.pdf$/i.test(given) ? `${given}.pdf` : given
    track(
      sessionId,
      (async () => {
        try {
          if (!allowDownloads()) return turnedDown(sessionId, name)
          const { body, base64Encoded } = await client.send<{ body: string; base64Encoded: boolean }>('Fetch.getResponseBody', { requestId }, sessionId, 120_000)
          save(sessionId, name, request.url, Buffer.from(body, base64Encoded ? 'base64' : 'utf8'))
        } catch (error) {
          note(sessionId, `A download (${name}) failed: ${error instanceof Error ? error.message : String(error)}`)
        } finally {
          // The tab stays on its page: an aborted navigation shows no error page.
          await client.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' }, sessionId).catch(() => {})
        }
      })(),
    )
  }

  const guards = (sessionId?: string) => intercept && (sessionId === undefined || (mine.has(sessionId) && !released.has(sessionId)))

  const offs = [
    client.on('Fetch.requestPaused', (params, sessionId) => {
      if (!sessionId || !mine.has(sessionId)) return
      const taken = released.get(sessionId)
      if (Array.isArray(taken)) taken.push(params as Paused)
      else if (!taken) answer(sessionId, params as Paused)
    }),
    client.on('Runtime.bindingCalled', (params, sessionId) => {
      if (!sessionId || !mine.has(sessionId) || params?.name !== BINDING) return
      let message: { t?: string; id?: string; kind?: string; name?: string; url?: string; data?: string; last?: boolean; error?: string }
      try {
        message = JSON.parse(String(params.payload))
      } catch {
        return
      }
      const key = `${sessionId} ${message.id}`
      if (message.t === 'left') {
        note(sessionId, 'The page asked to confirm leaving (it may have had unsaved changes, such as a filled-in form); Kothar left without asking.')
        return
      }
      if (message.t === 'denied' && message.kind) {
        noteOnce(sessionId, message.kind, `The page asked for ${message.kind}; Kothar turned it down without showing the user a prompt.`)
        return
      }
      if (message.t === 'file' && message.id) {
        const name = fileNameOf(undefined, String(message.url ?? ''), String(message.name ?? ''))
        let done!: () => void
        const finished = new Promise<void>((resolve) => (done = resolve))
        const timer = setTimeout(() => {
          files.delete(key)
          note(sessionId, `A download (${name}) from the page never finished.`)
          done()
        }, DOWNLOAD_WAIT_MS * 4)
        timer.unref?.()
        files.set(key, { name, url: String(message.url ?? ''), parts: [], done: () => (clearTimeout(timer), done()) })
        track(sessionId, finished)
        return
      }
      const file = files.get(key)
      if (!file) return
      if (message.t === 'failed') {
        files.delete(key)
        note(sessionId, `A download (${file.name}) failed in the page: ${message.error ?? 'unknown error'}`)
        return file.done()
      }
      if (message.t === 'part') {
        file.parts.push(Buffer.from(String(message.data ?? ''), 'base64'))
        if (!message.last) return
        files.delete(key)
        try {
          if (allowDownloads()) save(sessionId, file.name, file.url, Buffer.concat(file.parts))
          else turnedDown(sessionId, file.name)
        } catch (error) {
          note(sessionId, `A download (${file.name}) couldn't be saved: ${error instanceof Error ? error.message : String(error)}`)
        }
        file.done()
      }
    }),
    // A new document: its page needs the binding again, and prompts it asks for are told about again.
    client.on('Page.frameNavigated', (params, sessionId) => {
      if (!sessionId || !mine.has(sessionId)) return
      void client.send('Runtime.addBinding', { name: BINDING }, sessionId, 5000).catch(() => {})
      if (params?.frame?.parentId) return
      told.delete(sessionId)
      // Not when Chrome brings a page back as it was (back, forward): it asks for nothing again.
      const url = bare(String(params?.frame?.url ?? ''))
      if (/^file:/i.test(url)) {
        if (asking.get(sessionId) === url && params.type !== 'BackForwardCacheRestore') held.add(sessionId)
        else held.delete(sessionId)
      }
      asking.delete(sessionId)
      if (typeof params?.frame?.id === 'string') mainFrames.set(sessionId, params.frame.id)
    }),
    // A tab gone: what was kept for its session goes with it (a session id is never used again). Not a download
    // still being saved (files, pending), which finishes on its own.
    client.on('Target.detachedFromTarget', (params, sessionId) => {
      const gone = params?.sessionId
      if (sessionId !== undefined || typeof gone !== 'string') return
      mine.delete(gone)
      mainFrames.delete(gone)
      asking.delete(gone)
      held.delete(gone)
      released.delete(gone)
      told.delete(gone)
      notes.delete(gone)
    }),
    client.on('Page.fileChooserOpened', (_params, sessionId) => {
      if (sessionId && mine.has(sessionId)) {
        note(sessionId, "The page opened a file picker; it isn't shown. To pick files, use browser_act with action upload on the file field.")
      }
    }),
  ]

  return {
    async prepare(sessionId) {
      if (mine.has(sessionId)) return
      mine.add(sessionId)
      const quietly = (method: string, params: object = {}) => client.send(method, params, sessionId, 5000).catch(() => {})
      await Promise.all([
        quietly('Emulation.setFocusEmulationEnabled', { enabled: true }),
        quietly('Page.setInterceptFileChooserDialog', { enabled: true, cancel: true }),
        quietly('Runtime.addBinding', { name: BINDING }).then(() =>
          Promise.all([
            quietly('Page.addScriptToEvaluateOnNewDocument', { source: QUIET_SCRIPT, runImmediately: true }),
            // An older Chrome without runImmediately: the document already there gets it too (it runs once either way).
            quietly('Runtime.evaluate', { expression: QUIET_SCRIPT }),
          ]),
        ),
        intercept && quietly('Fetch.enable', { patterns: PATTERNS }),
        intercept &&
          client
            .send<{ frameTree?: { frame?: { id?: unknown } } }>('Page.getFrameTree', {}, sessionId, 5000)
            .then(({ frameTree }) => typeof frameTree?.frame?.id === 'string' && !mainFrames.has(sessionId) && mainFrames.set(sessionId, frameTree.frame.id))
            .catch(() => {}),
      ])
    },
    async away(sessionId) {
      await client.send('Page.addScriptToEvaluateOnNewDocument', { source: AWAY_SCRIPT, runImmediately: true }, sessionId, 5000).catch(() => {})
      mine.delete(sessionId)
      mainFrames.delete(sessionId)
      asking.delete(sessionId)
      held.delete(sessionId)
      released.delete(sessionId)
      told.delete(sessionId)
    },
    async settled(sessionId, ms = DOWNLOAD_WAIT_MS) {
      const set = pending.get(sessionId)
      if (!set?.size) return
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([Promise.all([...set]), new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))])
      clearTimeout(timer)
    },
    saving(sessionId) {
      const set = pending.get(sessionId)
      return set?.size ? Promise.all([...set]) : undefined
    },
    release(sessionId) {
      if (!mine.has(sessionId) || released.has(sessionId)) return () => {}
      const held: Paused[] = []
      released.set(sessionId, held)
      return (worked) => {
        // The tab went meanwhile.
        if (released.get(sessionId) !== held) return
        if (worked) return void released.set(sessionId, 'agent')
        released.delete(sessionId)
        if (intercept) void client.send('Fetch.enable', { patterns: PATTERNS }, sessionId, 5000).catch(() => {})
        for (const paused of held) answer(sessionId, paused)
      }
    },
    guards,
    held: (sessionId) => guards(sessionId) && held.has(sessionId),
    note,
    notes(sessionId) {
      const list = notes.get(sessionId) ?? []
      notes.delete(sessionId)
      return list
    },
    stop() {
      for (const off of offs) off()
    },
  }
}
