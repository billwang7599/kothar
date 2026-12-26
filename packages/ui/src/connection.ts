import { startTransition, useCallback, useEffect, useRef } from 'react'
import { BAD_TOKEN_CLOSE_CODE, DEVICE_KEY_HEADER, DEVICE_PROTOCOL, type ClientMessage, type SystemFont } from '@kothar/core/shared'
import type { Action } from './state.ts'
import { receiveTokenCounts } from './token-counts.ts'
import { receiveDamagedSpaces } from './damaged-spaces-store.ts'
import { isOnline, subscribeOnline } from './online.ts'
import { outbox } from './chat/outbox.ts'
import { takeBacks } from './drafts.ts'
import { introNews } from './intro-news.ts'
import { watchCore } from './core-busy.ts'

const DEV_CORE_URL = 'ws://127.0.0.1:4317'
const MIN_RETRY_MS = 500
const MAX_RETRY_MS = 10_000
const TOKEN_KEY = 'kothar.token'
const CORE_KEY = 'kothar.core'

/** What one useCore socket hands its watch: the window's (core-busy.ts) or a phone page's (phone/socket.ts). */
type Watched = {
  socket: () => WebSocket | null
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

export function attachmentUrl(socketUrl: string, chatId: string, path: string) {
  const url = new URL(socketUrl)
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:'
  url.pathname = `/chats/${encodeURIComponent(chatId)}/attachments/${encodeURIComponent(path.split('/').at(-1) ?? '')}`
  return url.href
}

/** Where files are streamed ahead of their message (core uploads.ts): POST to it, or DELETE with the upload's id. */
export function uploadUrl(socketUrl: string, id?: string) {
  const url = new URL(socketUrl)
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:'
  url.pathname = id ? `/uploads/${encodeURIComponent(id)}` : '/uploads'
  return url.href
}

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
function chatImageUrl(socketUrl: string, chatId: string, path: string) {
  const url = new URL(socketUrl)
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:'
  url.pathname = `/chats/${encodeURIComponent(chatId)}/image`
  url.searchParams.set('path', path)
  return url.href
}

/** The URL of a picture a chat's reply shows, from this window (its core and token). */
export const windowChatImageUrl = (chatId: string, path: string) =>
  chatImageUrl(windowCoreUrl(), chatId, path)

/** Where a file an extension's file view shows is served (core.chatFile, a PDF); the core finds it in the chat's places. */
function chatFileUrl(socketUrl: string, chatId: string, path: string) {
  const url = new URL(socketUrl)
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:'
  url.pathname = `/chats/${encodeURIComponent(chatId)}/file`
  url.searchParams.set('path', path)
  return url.href
}

/** The URL of a file an extension's file view shows, from this window (its core and token). */
export const windowChatFileUrl = (chatId: string, path: string) =>
  chatFileUrl(windowCoreUrl(), chatId, path)

/** Where a picture in an extension's own folders is served (core.extensionFile); the core checks the path. */
function extensionFileUrl(socketUrl: string, extension: string, path: string) {
  const url = new URL(socketUrl)
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:'
  url.pathname = `/extensions/${encodeURIComponent(extension)}/files`
  url.searchParams.set('path', path)
  return url.href
}

/** The URL of a picture in an extension's own folders, from this window (its core and token). */
export const windowExtensionFileUrl = (extension: string, path: string) =>
  extensionFileUrl(windowCoreUrl(), extension, path)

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

export function useCore(dispatch: (action: Action) => void) {
  const socketRef = useRef<WebSocket | null>(null)
  useEffect(() => {
    let retryMs = MIN_RETRY_MS
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    const token = readToken(location.hash, sessionStorage, shellHere())
    const core = coreHere(location.hash)
    // The computer's online state goes to the core as the socket opens and on each change (core connectivity.ts).
    // Online and open, the messages this window held while offline go too, after the report (chat/outbox.ts).
    const reportOnline = () => {
      const socket = socketRef.current
      if (socket?.readyState !== WebSocket.OPEN) return
      const online = isOnline()
      socket.send(JSON.stringify({ type: 'connectivity.report', online } satisfies ClientMessage))
      if (!online) return
      // After a reload a held picture is read back first, and by then this socket may have closed or the computer gone
      // offline again: false keeps it held.
      outbox.flush((message) => {
        if (socket.readyState !== WebSocket.OPEN || !isOnline()) return false
        socket.send(JSON.stringify(message))
        return true
      })
    }
    const stopOnline = subscribeOnline(reportOnline)
    if (location.hash) history.replaceState(null, '', location.pathname + location.search)
    // A phone page's socket (phone/socket.ts): set before the app was drawn, only there.
    const phone = phoneSockets.current
    let watch: Watch | undefined
    const connect = () => {
      // A phone offers its key as the subprotocol after DEVICE_PROTOCOL; the core names back only DEVICE_PROTOCOL.
      const key = phone ? phone.key() : ''
      const socket = new WebSocket(coreUrl(ENV, location, token, core), key ? [DEVICE_PROTOCOL, key] : undefined)
      socketRef.current = socket
      watch?.opening(socket)
      const say = (serverFrames.send = (m) => socket.readyState === WebSocket.OPEN && socket.send(JSON.stringify(m)))
      // A message the window can't take in is logged, and the rest of its frame still arrives.
      const take = (message: Action) => {
        try {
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
        dispatch({ type: 'connection', connected: true })
        reportOnline()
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
        receiveTokenCounts(message, say)
        receiveDamagedSpaces(message)
        // A message being taken back never keeps the rest of what the core said from the window.
        const hear = () => {
          try {
            takeBacks.on?.(message, say)
          } catch (error) {
            console.error("Kothar: a taken back message couldn't be put back yet", error)
          }
        }
        if (takeBacks.on) hear()
        else if (message.type === 'snapshot') {
          takeBacks.missed = hear
          takeBacks.need?.()
        }
        batch.push(message)
      }
      socket.onclose = (e) => {
        watch?.closed()
        batch.flush()
        news.end()
        const rejected = e.code === BAD_TOKEN_CLOSE_CODE
        // A phone signed out, or phone access turned off: the page starts again, and says which (phone/start.tsx).
        if (rejected && phone) return location.reload()
        dispatch({ type: 'connection', connected: false, rejected })
        if (stopped || rejected) return
        timer = setTimeout(connect, retryMs)
        retryMs = Math.min(retryMs * 2, MAX_RETRY_MS)
      }
    }
    watch = (phone?.watch ?? watchCore)({
      socket: () => socketRef.current,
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
      clearTimeout(timer)
      socketRef.current?.close()
    }
  }, [dispatch])
  return useCallback((message: ClientMessage) => {
    const socket = socketRef.current
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
  }, [])
}

/** Where the core lists the fonts installed on this machine (core system-fonts.ts). */
function fontsUrl(socketUrl: string) {
  const url = new URL(socketUrl)
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:'
  url.pathname = '/fonts'
  return url.href
}

/** The installed fonts, from this window's core: family names and their weights. */
export const fetchInstalledFonts = (): Promise<SystemFont[]> =>
  fetch(fontsUrl(windowCoreUrl())).then((r) => (r.ok ? r.json() : []))
