import { startTransition, useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { BAD_TOKEN_CLOSE_CODE, DEVICE_KEY_HEADER, DEVICE_PROTOCOL, type ClientMessage, type ComposerToggleInfo, type SystemFont } from '@kothar/core/shared'
import { answeredByCard, type Action } from './state.ts'
import { receiveTokenCounts } from './token-counts.ts'
import { receiveDamagedSpaces } from './damaged-spaces-store.ts'
import { receiveUnsaved } from './unsaved-store.ts'
import { isOnline, subscribeOnline } from './online.ts'
import { fresh, outbox, type HeldSend } from './chat/outbox.ts'
import { takeBacks } from './drafts.ts'
import { introNews } from './intro-news.ts'
import { tellUnsent } from './unsent-text.ts'
import { watchCore } from './core-busy.ts'
import { revealEntry } from './smooth.ts'

const DEV_CORE_URL = 'ws://127.0.0.1:4317'
const MIN_RETRY_MS = 500
const MAX_RETRY_MS = 10_000
const TOKEN_KEY = 'kothar.token'
const CORE_KEY = 'kothar.core'

/** What one useCore socket hands its watch: the window's (core-busy.ts) or a phone page's (phone/socket.ts). */
type Watched = {
  socket: () => WebSocket | undefined
  connect: () => void
  stopped: () => boolean
  /** Drops the backoff's wait and starts it again from the shortest. */
  retryNow: () => void
  dispatch: (action: Action) => void
}
type Watch = { opening: (socket: WebSocket) => void; closed: () => void; heard: () => void; stop: () => void }
export type WatchSocket = (watched: Watched) => Watch
/**
 * A phone page's socket handling (phone/socket.ts): its key for the socket and uploads, and the watch that replaces a
 * socket the computer's sleep left dead. phone/start.tsx sets it before the app is drawn; elsewhere it's never set, so
 * the window loads none of it.
 */
export type PhoneSocket = { key: () => string; watch: WatchSocket }
export const phoneSockets: { current?: PhoneSocket } = {}

export function coreUrl(
  env: { DEV: boolean; VITE_KOTHAR_CORE_URL?: string },
  page: { protocol: string; host: string },
  token: string,
  core = '',
) {
  const set = env.VITE_KOTHAR_CORE_URL
  const base = core || set || (env.DEV ? DEV_CORE_URL : `${page.protocol === 'https:' ? 'wss' : 'ws'}://${page.host}`)
  const url = new URL(base)
  // A phone has none: its cookie goes by itself and its key in a header or subprotocol (phone/key.ts), so nothing
  // secret is ever in its URLs.
  if (token) url.searchParams.set('token', token)
  return url.href
}

/** A page of the core behind a socket's address, with its token. path: the file it's asked for. */
export function pageUrl(socketUrl: string, pathname: string, path?: string) {
  const url = new URL(socketUrl)
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:'
  url.pathname = pathname
  if (path !== undefined) url.searchParams.set('path', path)
  return url.href
}

export const attachmentUrl = (socketUrl: string, chatId: string, path: string) =>
  pageUrl(socketUrl, `/chats/${encodeURIComponent(chatId)}/attachments/${encodeURIComponent(path.split('/').at(-1) ?? '')}`)

/** Where files are streamed ahead of their message (core uploads.ts): POST to it, or DELETE with the upload's id. */
export const uploadUrl = (socketUrl: string, id?: string) => pageUrl(socketUrl, id ? `/uploads/${encodeURIComponent(id)}` : '/uploads')

export type FileUpload = { done: Promise<{ id: string; size: number }>; abort: () => void }

/** The core turned a file away and said why (413: past the largest attachment in Settings). */
export class UploadRefused extends Error {}

/**
 * Streams a file to this window's core (POST /uploads), reporting progress (0 to 1). The browser reads the file from
 * disk as it goes, so a big one is never held in memory. abort stops it; done then rejects.
 */
export function uploadFile(file: Blob, onProgress: (fraction: number) => void): FileUpload {
  const request = new XMLHttpRequest()
  const done = new Promise<{ id: string; size: number }>((resolve, reject) => {
    request.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total)
    request.onload = () => {
      if (request.status === 413) {
        let reason: unknown
        try {
          reason = JSON.parse(request.responseText).error
        } catch {}
        return reject(new UploadRefused(typeof reason === 'string' ? reason : 'Too big to attach'))
      }
      if (request.status !== 200) return reject(new Error(`Upload failed (${request.status})`))
      try {
        resolve(JSON.parse(request.responseText))
      } catch (error) {
        reject(error)
      }
    }
    request.onerror = () => reject(new Error('Upload failed'))
    request.onabort = () => reject(new Error('Upload stopped'))
  })
  request.open('POST', uploadUrl(windowCoreUrl()))
  request.setRequestHeader('content-type', 'application/octet-stream')
  const key = phoneKey()
  if (key) request.setRequestHeader(DEVICE_KEY_HEADER, key)
  request.send(file)
  return { done, abort: () => request.abort() }
}

/** A phone's key (phone/socket.ts), or '' anywhere else. */
const phoneKey = () => phoneSockets.current?.key() ?? ''

/** Tells the core a streamed file won't be sent after all, so it's deleted now rather than swept a day later. */
export function dropUpload(id: string) {
  const url = uploadUrl(windowCoreUrl(), id)
  const key = phoneKey()
  void fetch(url, { method: 'DELETE', headers: key ? { [DEVICE_KEY_HEADER]: key } : {} }).catch(() => {})
}

/** Where a picture a chat's reply shows is served (core.chatImage); the core finds the path in the chat's places. */
export const windowChatImageUrl = (chatId: string, path: string) => pageUrl(windowCoreUrl(), `/chats/${encodeURIComponent(chatId)}/image`, path)

// Read once: each `import.meta.env` is built into the code as its own copy of the whole object.
const ENV = import.meta.env
// The desktop app's shell hands its window the token (packages/desktop/src/core-token.ts), asked once per page.
let shellToken: string | undefined
const fromShell = typeof window !== 'undefined' && window.kothar?.coreToken ? () => (shellToken ??= window.kothar?.coreToken?.() ?? '') : undefined
/** This window's core address, with its token. */
// The shell's token is this Mac's core's; a window showing a server (?computer=, computers.ts) takes the broker's from its
// link instead, and this Mac's window takes no core address, so one left from a server shown before is dropped.
const shellHere = () => (onServer() ? undefined : fromShell)
const coreHere = (hash: string) => (onServer() || !fromShell ? readCore(hash, sessionStorage) : '')
export const windowCoreUrl = () => coreUrl(ENV, location, readToken('', sessionStorage, shellHere()), coreHere(''))

type TokenStorage = { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem?(key: string): void }

/**
 * The window's token. In the desktop app, from its shell, and never stored: Chromium writes sessionStorage to disk,
 * where another program could read it. In a plain browser tab (npm run dev, a server), from the link, kept in
 * sessionStorage so a reload still finds it.
 */
export function readToken(hash: string, storage: TokenStorage, shell?: () => string) {
  if (shell) {
    // An older build kept it there.
    storage.removeItem?.(TOKEN_KEY)
    return shell()
  }
  const fromLink = new URLSearchParams(hash.slice(1)).get('token')
  if (fromLink) storage.setItem(TOKEN_KEY, fromLink)
  return fromLink ?? storage.getItem(TOKEN_KEY) ?? ''
}

/**
 * The core this window talks to when it shows a server (the desktop's broker, ws://127.0.0.1:<port>: Computers), from
 * the link's `core` beside its token. A link with a token and no core is This Mac. Only a loopback socket is taken.
 */
export function readCore(hash: string, storage: TokenStorage) {
  const link = new URLSearchParams(hash.slice(1))
  if (link.has('token')) storage.setItem(CORE_KEY, /^ws:\/\/127\.0\.0\.1:\d+$/.test(link.get('core')!) ? link.get('core')! : '')
  return storage.getItem(CORE_KEY) ?? ''
}

/** Whether the window shows a server rather than this computer (the desktop opens it with ?computer=<id>). */
export const onServer = () => location.search.includes('computer=')
/** The desktop's own pickers, which give this Mac's paths: none while the window shows a server (paths are typed). */
export const macPickers = () => (onServer() ? undefined : window.kothar)

/**
 * Frames only a server sends (computers/*): its hello, kept for the Computers section to read, and access.* replies.
 * The reducer never sees them. A hello this app can't speak to ends the socket before the snapshot.
 */
export const serverFrames: {
  hello?: { app: string; protocol: number; min: number }
  on?: (message: { type: string }) => void
  // Answers false when there's no open socket to send it on.
  send?: (message: { type: string; [key: string]: unknown }) => unknown
  // Others that read access.* replies too (Settings → Paired devices), each until it unsubscribes.
  listeners: Set<(message: { type: string }) => void>
} = { listeners: new Set() }
const speaks = (h: { protocol: number; min: number }) => h.min <= 1 && h.protocol >= 1

type Frames = {
  hidden: () => boolean
  frame: (run: () => void) => number
  cancelFrame: (handle: number) => void
  timeout: (run: () => void, ms: number) => ReturnType<typeof setTimeout>
  cancelTimeout: (handle: ReturnType<typeof setTimeout>) => void
}

const browserFrames: Frames = {
  hidden: () => document.hidden,
  frame: (run) => requestAnimationFrame(run),
  cancelFrame: (handle) => cancelAnimationFrame(handle),
  timeout: (run, ms) => setTimeout(run, ms),
  cancelTimeout: (handle) => clearTimeout(handle),
}

/** How long after the last streamed words the core counts as quiet, so a page of history may draw as a transition. */
const QUIET_MS = 1000

/** When the core last streamed words, to any chat. */
let streamedAt = -Infinity
/**
 * Whether replies are streaming now (words came within QUIET_MS). A page of older messages then goes in at once, not
 * as a transition that every frame's words would interrupt, and the transcript draws its rows a few a frame instead
 * (chat.tsx, HELD_ROWS); while quiet, the transition draws it between frames.
 */
export const streamingNow = () => performance.now() - streamedAt <= QUIET_MS

/** How long a batch waits at most when no frame comes (a hidden or throttled window). */
export const BATCH_FALLBACK_MS = 50
/**
 * How long streamed words wait for more of them. The open reply types itself out between batches (smooth.ts), up to
 * 0.4 s behind on purpose, so this shows nowhere; but each batch draws the chat again, and once a frame that was most of
 * what a phone's main thread did while a reply streamed, and all it did for replies in chats it wasn't showing.
 */
export const WORDS_MS = 64

/** Words streaming in, which may wait for more; anything else is news. */
const isWords = ({ type }: { type: string }) => type === 'chat.delta' || type === 'chat.thinking'

/**
 * Hands the core's messages on together, once a frame, in the order they came. Streamed words arrive many times a
 * frame (more with subagents working), and each dispatch drew the whole window again; now React draws once a frame, or
 * once in WORDS_MS while only words come (`waits`). The first words after a pause go with the next frame.
 * A hidden window gets no frames, so a timer hands the batch on there, and stands by in case a frame never comes.
 * `flush` hands on whatever waits at once (before the socket's own news, such as closing, so order is kept).
 */
export function frameBatcher<T>(deliver: (messages: T[]) => void, frames: Frames = browserFrames, waits: (message: T) => boolean = () => false) {
  let queued: T[] = []
  let frame: number | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let words: ReturnType<typeof setTimeout> | undefined
  let last = -Infinity
  const flush = () => {
    if (frame !== undefined) frames.cancelFrame(frame)
    if (timer !== undefined) frames.cancelTimeout(timer)
    if (words !== undefined) frames.cancelTimeout(words)
    frame = timer = words = undefined
    if (!queued.length) return
    last = performance.now()
    const batch = queued
    queued = []
    deliver(batch)
  }
  const nextFrame = () => {
    if (timer !== undefined) return
    timer = frames.timeout(flush, frames.hidden() ? 0 : BATCH_FALLBACK_MS)
    if (!frames.hidden()) frame = frames.frame(flush)
  }
  const push = (message: T) => {
    queued.push(message)
    const wait = waits(message) ? last + WORDS_MS - performance.now() : 0
    if (wait <= 0) nextFrame()
    else if (timer === undefined) words ??= frames.timeout(nextFrame, wait)
  }
  return { push, flush }
}

// Whether the window's socket is open, for a view that waits on the core and may not know (extension-view.tsx's Loading).
let linked = false
const linkHeard = new Set<() => void>()
export function setLinked(on: boolean) {
  linked = on
  linkHeard.forEach((heard) => heard())
}
const onLink = (heard: () => void) => {
  linkHeard.add(heard)
  return () => void linkHeard.delete(heard)
}
export const useLinked = () => useSyncExternalStore(onLink, () => linked)

/** picked: the modes the user saw picked as they sent it (Plan first), for a message that may have to go again. */
type Sending = ClientMessage | (HeldSend & { picked?: string[] })

export function useCore(dispatch: (action: Action) => void) {
  const sendRef = useRef<(message: Sending) => void>(undefined)
  useEffect(() => {
    let current: WebSocket | undefined
    // Whether the socket's snapshot is in, which nothing the user sends goes ahead of, and whether its core answers a
    // message's id (chat/outbox.ts).
    let ready = false
    let answers = false
    // Modes switched here that the core hasn't said back yet: a message sent right after goes in them too.
    let switched: Extract<ClientMessage, { type: 'extension.toggle' }>[] = []
    // For an older core (chat/outbox.ts): each chat's context.get still to be answered, as only the last answer has
    // everything sent before it; the chat whose answer is coming in (chat.context, then chat.extensions); the chats
    // it has; and the modes of what was sent, as 0.6.0 gives a refused message back without them.
    let asks = new Map<string, number>()
    let answering: string | undefined
    let there = new Set<string>()
    const sentModes = new Map<string, string[]>()
    let retryMs = MIN_RETRY_MS
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    const token = readToken(location.hash, sessionStorage, shellHere())
    const core = coreHere(location.hash)
    // The computer's online state goes to the core as the socket opens and on each change (core connectivity.ts).
    // The messages this window holds go once it's online and the snapshot is in, after the report (chat/outbox.ts).
    const post = (message: ClientMessage) => {
      if (current?.readyState !== WebSocket.OPEN) return false
      current.send(JSON.stringify(message))
      if (message.type === 'context.get') asks.set(message.chatId, (asks.get(message.chatId) ?? 0) + 1)
      if (message.type === 'chat.send' && message.modes && !answers) sentModes.set(`${message.chatId}\n${message.text}`, message.modes)
      return true
    }
    // False keeps a message held: after a reload its picture is read back first, and by then the socket may have closed.
    const deliver = (message: ClientMessage) => ready && isOnline() && post(message)
    const flush = () => outbox.flush((m) => (m.type === 'context.get' && !there.has(m.chatId) ? 'gone' : deliver(m)), answers)
    const reportOnline = () => {
      post({ type: 'connectivity.report', online: isOnline() })
      outbox.look()
      flush()
    }
    const stopOnline = subscribeOnline(reportOnline)
    // The page may be going for good: what's unanswered goes again from the next one.
    window.addEventListener('pagehide', outbox.leave)
    sendRef.current = (sending) => {
      if (sending.type !== 'chat.send') {
        if (sending.type === 'extension.toggle') switched.push(sending)
        post(sending)
        // Picked while an older core is asked: asked again, so the answer has it.
        if (sending.type === 'extension.toggle' && !answers) flush()
        return
      }
      let { picked, ...message } = { picked: undefined, draft: true, id: fresh(), ...sending }
      for (const { chatId, extension, toggle, on } of switched) {
        const mode = `${extension}\n${toggle}`
        if (chatId === message.chatId) picked = on ? [...new Set(picked).add(mode)] : picked?.filter((m) => m !== mode)
      }
      // It takes them with it: they aren't the next message's.
      if (!answeredByCard(message.text, message.attachments?.length)) switched = switched.filter((s) => s.chatId !== message.chatId)
      if (!outbox.waiting() && deliver(message)) return answers && outbox.track(message, picked)
      // Behind the ones that wait, in order.
      void outbox.hold(message, picked)
      flush()
    }
    if (location.hash) history.replaceState(null, '', location.pathname + location.search)
    // A phone page's socket (phone/socket.ts): set before the app was drawn, only there.
    const phone = phoneSockets.current
    let watch: Watch | undefined
    const connect = () => {
      // A phone offers its key as the subprotocol after DEVICE_PROTOCOL; the core names back only DEVICE_PROTOCOL.
      const key = phone ? phone.key() : ''
      const socket = new WebSocket(coreUrl(ENV, location, token, core), key ? [DEVICE_PROTOCOL, key] : undefined)
      current = socket
      ready = false
      switched = []
      asks = new Map()
      // The last one may have been let go of without a close (phone/socket.ts).
      outbox.land()
      watch?.opening(socket)
      const say = (serverFrames.send = (m) => socket.readyState === WebSocket.OPEN && socket.send(JSON.stringify(m)))
      // A message the window can't take in is logged, and the rest of its frame still arrives.
      const take = (message: Action) => {
        try {
          revealEntry(message)
          dispatch(message)
        } catch (error) {
          console.error(`Kothar: the window couldn't take in ${message.type}`, error)
        }
      }
      // While the startup intro plays, what's said after the snapshot waits for it to stand still (intro-news.ts).
      const news = introNews(take)
      const batch = frameBatcher<Action>((messages) => {
        for (const message of messages) {
          if (message.type === 'chat.delta') streamedAt = performance.now()
          // A page of older messages is a lot to draw at once: as a transition, React draws it between frames, so a
          // scroll isn't held up while it lands. Not while replies stream, though: each frame's words would interrupt
          // it, and the page wouldn't land for seconds.
          if (message.type === 'chat.history' && !streamingNow()) startTransition(() => take(message))
          else news.push(message)
        }
      }, browserFrames, isWords)
      socket.onopen = () => {
        retryMs = MIN_RETRY_MS
        watch?.heard()
        setLinked(true)
        dispatch({ type: 'connection', connected: true })
        reportOnline()
        tellUnsent(post)
      }
      socket.onmessage = (e) => {
        watch?.heard()
        const message = JSON.parse(e.data)
        if (message.type === 'access.pong') return
        if (/^(hello|access\.)/.test(message.type)) {
          if (message.type === 'hello' && !speaks((serverFrames.hello = message))) {
            stopped = true
            socket.close()
          }
          serverFrames.listeners.forEach((listener) => listener(message))
          return serverFrames.on?.(message)
        }
        if (stopped) return
        // One answered already isn't heard of twice: it was sent again before its first answer was known.
        if (message.type === 'chat.accepted' && !outbox.drop(message.id)) return
        if (message.type === 'chat.refused' && message.id && !outbox.drop(message.id)) return
        if (message.type === 'chat.added') there.add(message.chat.id)
        if (message.type === 'chat.removed') there.delete(message.chatId)
        if (message.type === 'chat.refused' && !answers) message.modes ??= sentModes.get(`${message.chatId}\n${message.text}`)
        const answered = message.type === 'chat.extensions' && answering === message.chatId
        answering = message.type === 'chat.context' ? message.chatId : undefined
        if (message.type === 'chat.extensions') {
          switched = switched.filter((s) => s.chatId !== message.chatId || message.toggles?.some((t: ComposerToggleInfo) => t.extension === s.extension && t.id === s.toggle && t.on !== s.on))
        }
        receiveTokenCounts(message, say)
        receiveDamagedSpaces(message)
        receiveUnsaved(message)
        // A message being taken back never keeps the rest of what the core said from the window.
        const hear = () => {
          try {
            takeBacks.on?.(message, say)
          } catch (error) {
            console.error("Kothar: a taken back message couldn't be put back yet", error)
          }
        }
        const first = message.type === 'snapshot'
        if (takeBacks.on) hear()
        else if (first) {
          takeBacks.missed = hear
          takeBacks.need?.()
        }
        batch.push(message)
        if (first) {
          ready = true
          answers = message.accepts === true
          there = new Set(message.chats.map((c: { id: string }) => c.id))
          flush()
        }
        if (answered) {
          const left = (asks.get(message.chatId) ?? 1) - 1
          asks.set(message.chatId, left)
          if (!left && !answers) outbox.flush(deliver, false, message)
        }
      }
      socket.onclose = (e) => {
        watch?.closed()
        batch.flush()
        news.end()
        outbox.land()
        const rejected = e.code === BAD_TOKEN_CLOSE_CODE
        // A phone signed out, or phone access turned off: the page starts again, and says which (phone/start.tsx).
        if (rejected && phone) return location.reload()
        setLinked(false)
        dispatch({ type: 'connection', connected: false, rejected })
        if (stopped || rejected) return
        timer = setTimeout(connect, retryMs)
        retryMs = Math.min(retryMs * 2, MAX_RETRY_MS)
      }
    }
    watch = (phone?.watch ?? watchCore)({
      socket: () => current,
      connect,
      stopped: () => stopped,
      retryNow: () => {
        clearTimeout(timer)
        retryMs = MIN_RETRY_MS
      },
      dispatch,
    })
    connect()
    return () => {
      stopped = true
      watch?.stop()
      stopOnline()
      window.removeEventListener('pagehide', outbox.leave)
      clearTimeout(timer)
      current?.close()
    }
  }, [dispatch])
  return useCallback((message: Sending) => void sendRef.current?.(message), [])
}

/** The installed fonts, from this window's core (core system-fonts.ts): family names and their weights. */
export const fetchInstalledFonts = (): Promise<SystemFont[]> =>
  fetch(pageUrl(windowCoreUrl(), '/fonts')).then((r) => (r.ok ? r.json() : []))
