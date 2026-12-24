import { startTransition, useCallback, useEffect, useRef } from 'react'
import { BAD_TOKEN_CLOSE_CODE, DEVICE_KEY_HEADER, DEVICE_PROTOCOL, type ClientMessage, type SystemFont } from '@kothar/core/shared'
import type { Action } from './state.ts'
import { receiveTokenCounts } from './token-counts.ts'
import { receiveDamagedSpaces } from './damaged-spaces.tsx'
import { isOnline, subscribeOnline } from './online.ts'
import { outbox } from './chat/outbox.ts'
import { idleHeld } from './idle-gate.ts'
import { deviceKey, isPhonePage } from './phone/page.ts'

const DEV_CORE_URL = 'ws://127.0.0.1:4317'
const MIN_RETRY_MS = 500
const MAX_RETRY_MS = 10_000
const TOKEN_KEY = 'kothar.token'
const CORE_KEY = 'kothar.core'
// A phone away this long (asleep, in another app) gets a fresh socket when it's back: the old one is likely dead.
const STALE_AFTER_MS = 30_000
// A phone page in front that has heard nothing from the core this long asks (access.ping); no answer within
// PONG_DEADLINE_MS and its socket is taken for dead and replaced. The computer may have slept under an open socket,
// which then reads as open for as long as the phone keeps it. Never while hidden: the phone's battery comes first.
export const QUIET_PING_MS = 20_000
export const PONG_DEADLINE_MS = 8_000
// A phone's socket still connecting after this long (the computer asleep or out of reach: the connection waits on the
// phone's system, which tries again ever more slowly) is given up and tried afresh, so it's quick once the computer is back.
export const CONNECT_DEADLINE_MS = 10_000
// Back in front after less than STALE_AFTER_MS, a socket quiet this long is checked at once.
const CHECK_ON_RETURN_MS = 3_000

export function coreUrl(
  env: { DEV: boolean; VITE_KOTHAR_CORE_URL?: string },
  page: { protocol: string; host: string },
  token: string,
  core = '',
) {
  const set = env.VITE_KOTHAR_CORE_URL
  const base = core || set || (env.DEV ? DEV_CORE_URL : `${page.protocol === 'https:' ? 'wss' : 'ws'}://${page.host}`)
  const url = new URL(base)
  // A phone has none: its cookie goes by itself and its key in a header or subprotocol (phone/page.ts), so nothing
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

/** A phone's key (phone/page.ts), or '' anywhere else. */
const phoneKey = () => (isPhonePage() ? deviceKey() : '')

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
  send?: (message: { type: string; [key: string]: unknown }) => void
  // Others that read access.* replies too (Settings → Phone access), each until it unsubscribes.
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
 * Hands the core's messages on together, once a frame, in the order they came. Streamed words arrive many times a
 * frame (more with subagents working), and each dispatch drew the whole window again; now React draws once a frame.
 * A hidden window gets no frames, so a timer hands the batch on there, and stands by in case a frame never comes.
 * `flush` hands on whatever waits at once (before the socket's own news, such as closing, so order is kept).
 */
export function frameBatcher<T>(deliver: (messages: T[]) => void, frames: Frames = browserFrames) {
  let queued: T[] = []
  let frame: number | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const flush = () => {
    if (frame !== undefined) frames.cancelFrame(frame)
    if (timer !== undefined) frames.cancelTimeout(timer)
    frame = timer = undefined
    if (!queued.length) return
    const batch = queued
    queued = []
    deliver(batch)
  }
  const push = (message: T) => {
    queued.push(message)
    if (timer !== undefined) return
    timer = frames.timeout(flush, frames.hidden() ? 0 : BATCH_FALLBACK_MS)
    if (!frames.hidden()) frame = frames.frame(flush)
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
    const connect = () => {
      // A phone offers its key as the subprotocol after DEVICE_PROTOCOL; the core names back only DEVICE_PROTOCOL.
      const key = phone ? deviceKey() : ''
      const socket = new WebSocket(coreUrl(ENV, location, token, core), key ? [DEVICE_PROTOCOL, key] : undefined)
      socketRef.current = socket
      if (phone) {
        clearTimeout(openBy)
        openBy = setTimeout(() => socket.readyState === WebSocket.CONNECTING && socket.close(), CONNECT_DEADLINE_MS)
      }
      serverFrames.send = (m) => socket.readyState === WebSocket.OPEN && socket.send(JSON.stringify(m))
      const batch = frameBatcher<Action>((messages) => {
        for (const message of messages) {
          if (message.type === 'chat.delta') streamedAt = performance.now()
          // A page of older messages is a lot to draw at once: as a transition, React draws it between frames, so a
          // scroll isn't held up while it lands. Not while replies stream, though: each frame's words would interrupt
          // it, and the page wouldn't land for seconds.
          if (message.type === 'chat.history' && !streamingNow()) startTransition(() => dispatch(message))
          // The workspace's first draw is a big one, and it lands while the startup intro's dots fly (idle-gate.ts):
          // as a transition, React draws it in slices between their frames instead of holding them up.
          else if (message.type === 'snapshot' && idleHeld()) startTransition(() => dispatch(message))
          else dispatch(message)
        }
      })
      socket.onopen = () => {
        retryMs = MIN_RETRY_MS
        heard()
        dispatch({ type: 'connection', connected: true })
        reportOnline()
      }
      socket.onmessage = (e) => {
        heard()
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
        receiveTokenCounts(message, (m) => socket.readyState === WebSocket.OPEN && socket.send(JSON.stringify(m)))
        receiveDamagedSpaces(message)
        batch.push(message)
      }
      socket.onclose = (e) => {
        clearTimeout(openBy)
        batch.flush()
        const rejected = e.code === BAD_TOKEN_CLOSE_CODE
        // A phone signed out, or phone access turned off: the page starts again, and says which (phone/start.tsx).
        if (rejected && phone) return location.reload()
        dispatch({ type: 'connection', connected: false, rejected })
        if (stopped || rejected) return
        timer = setTimeout(connect, retryMs)
        retryMs = Math.min(retryMs * 2, MAX_RETRY_MS)
      }
    }
    // A phone's socket dies while it sleeps or changes network, and may still read as open for a while after. Back in
    // front, or back online, it doesn't wait out the backoff: a socket that isn't open is tried again at once, and one
    // hidden long enough to have gone stale is replaced.
    const phone = isPhonePage()
    let hiddenAt = 0
    let openBy: ReturnType<typeof setTimeout> | undefined
    // When the core last said anything on this socket (phone pages only), and the timers that check it's still there.
    let heardAt = 0
    let beat: ReturnType<typeof setTimeout> | undefined
    let deadline: ReturnType<typeof setTimeout> | undefined
    // Stops waiting on a socket it can't trust, and starts a new one now. Its close may not come for a long while on a
    // dead network, so the old one is let go without one.
    const replace = () => {
      clearTimeout(timer)
      clearTimeout(beat)
      clearTimeout(deadline)
      beat = undefined
      retryMs = MIN_RETRY_MS
      const socket = socketRef.current
      if (socket && socket.readyState <= WebSocket.OPEN) {
        socket.onopen = socket.onclose = socket.onmessage = null
        socket.close()
        dispatch({ type: 'connection', connected: false, rejected: false })
      }
      connect()
    }
    // Asks the core now; no answer by the deadline and the socket is replaced.
    const probe = () => {
      const socket = socketRef.current
      if (stopped || !phone || document.hidden || socket?.readyState !== WebSocket.OPEN) return
      clearTimeout(beat)
      beat = undefined
      clearTimeout(deadline)
      const askedAt = performance.now()
      socket.send(JSON.stringify({ type: 'access.ping' }))
      deadline = setTimeout(() => {
        if (stopped || document.hidden || socketRef.current !== socket) return
        if (heardAt <= askedAt) replace()
      }, PONG_DEADLINE_MS)
    }
    // Waits for the socket to go quiet, then asks. Streamed words come many times a second, so a message only notes the
    // time; the one timer looks at it when it's due.
    const listen = () => {
      clearTimeout(beat)
      if (stopped || !phone || document.hidden) return
      beat = setTimeout(() => {
        beat = undefined
        if (performance.now() - heardAt < QUIET_PING_MS) return listen()
        probe()
      }, Math.max(0, QUIET_PING_MS - (performance.now() - heardAt)))
    }
    function heard() {
      if (!phone) return
      heardAt = performance.now()
      clearTimeout(deadline)
      if (beat === undefined) listen()
    }
    const wake = () => {
      if (stopped || document.hidden) {
        hiddenAt ||= performance.now()
        return
      }
      const away = hiddenAt ? performance.now() - hiddenAt : 0
      hiddenAt = 0
      const socket = socketRef.current
      if (socket?.readyState === WebSocket.OPEN && away < STALE_AFTER_MS) {
        // It may have died while hidden all the same (the computer slept): one quiet a while is asked at once.
        if (performance.now() - heardAt >= CHECK_ON_RETURN_MS) probe()
        else listen()
        return
      }
      if (socket?.readyState === WebSocket.CONNECTING) return
      replace()
    }
    if (phone) {
      document.addEventListener('visibilitychange', wake)
      window.addEventListener('online', wake)
      window.addEventListener('pageshow', wake)
    }
    connect()
    return () => {
      stopped = true
      if (phone) {
        document.removeEventListener('visibilitychange', wake)
        window.removeEventListener('online', wake)
        window.removeEventListener('pageshow', wake)
      }
      stopOnline()
      clearTimeout(timer)
      clearTimeout(beat)
      clearTimeout(deadline)
      clearTimeout(openBy)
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
