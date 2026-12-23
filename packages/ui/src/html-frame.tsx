import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button, Hint } from './controls.tsx'
import { useAppearance } from './themes.tsx'
import { FRAME_ADDONS } from './frame/addons.ts'
import { FRAME_ERROR_KEY } from './frame/report.ts'
import { followLook, pageTokens, postTokens, tokensStyle } from './page-style.ts'
/**
 * An extension's HTML, such as an artifact an agent made, drawn so its scripts can run but reach nothing of Kothar's.
 *
 * - sandbox="allow-scripts" without allow-same-origin: the page gets an opaque origin of its own, so Kothar's window,
 *   localStorage, sessionStorage, cookies and the core's token (window.kothar in the desktop app, sessionStorage in a
 *   browser tab) are out of reach, and the core's WebSocket refuses it
 *   (it checks Origin). No allow-popups, allow-forms, allow-top-navigation or allow-modals either.
 * - A Content-Security-Policy written into the page ahead of everything in it, so it applies before the page's own
 *   first tag: nothing loads from the network and nothing connects (fetch, XHR, WebSocket, EventSource, beacons). A
 *   policy can only be tightened by later ones, so nothing the page writes loosens it. The frame's csp attribute asks
 *   the browser for the same policy where it supports that (Chromium, so the desktop app).
 * - srcdoc, not a URL: the HTML never passes through the core's server, so nothing is served from Kothar's origin.
 * - The page can't leave itself: a guard script stops its links (an http(s) one is shown under the frame for the user to
 *   open), the desktop app refuses any other navigation of the frame, and in a browser tab a frame that loads a second
 *   time gets its page back (that request has gone out by then; CSP has no rule for navigation).
 */
const BASE_POLICY = [
  "default-src 'none'",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "object-src 'none'",
  "manifest-src 'none'",
]

// Libraries Kothar serves itself, offline, that a page may load (frame-libraries.ts): each is one exact URL.
export const FRAME_LIBRARIES = ['react', 'mermaid', 'tailwind'] as const
export type FrameLibrary = (typeof FRAME_LIBRARIES)[number]

const libraryUrl = (name: string) => new URL(`/frame/${name}.js`, location.origin).href
// The page kit (frame/kit.ts): Kothar's fonts, base styles and ready-made pieces, which every themed page loads first.
const KIT = 'kothar'
// React's add-ons, allowed with React, since its runtime loads them when a component imports one.
const addonUrls = (libraries: readonly FrameLibrary[]) => (libraries.includes('react') ? Object.values(FRAME_ADDONS).map(libraryUrl) : [])
const librariesOf = (names: readonly string[] = []) => FRAME_LIBRARIES.filter((name) => names.includes(name))

/**
 * The frame's policy: inline only, or (web) loads from https: too, still with nothing that connects. libraries: the
 * exact URLs of those Kothar serves are allowed as scripts too, and no other path of Kothar's. kit: a themed page's
 * kit is allowed the same way, by its one exact URL; its fonts are data: URLs, which font-src already allows.
 */
export function frameCsp(web = false, libraries: readonly FrameLibrary[] = [], kit = false) {
  const from = web ? ' https:' : ''
  const own = [...(kit ? [libraryUrl(KIT)] : []), ...librariesOf(libraries).map(libraryUrl), ...addonUrls(librariesOf(libraries))]
    .map((url) => ` ${url}`)
    .join('')
  return [
    ...BASE_POLICY,
    `script-src 'unsafe-inline'${own}${from}`,
    `style-src 'unsafe-inline'${from}`,
    `img-src data: blob:${from}`,
    `font-src data:${from}`,
    `media-src data: blob:${from}`,
  ].join('; ')
}

// An origin an MCP App may declare: https: (or wss: to connect), a *. subdomain wildcard allowed, or a local http one.
const APP_ORIGIN = /^(?:https:\/\/(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d{1,5})?|http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?)$/i
const APP_SOCKET = /^wss:\/\/(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d{1,5})?$/i

type AppCsp = { connectDomains?: string[]; resourceDomains?: string[]; frameDomains?: string[]; baseUriDomains?: string[] }

/** The origins of a list an MCP App declared that Kothar lets through; anything else (paths, *, other schemes) is dropped. */
export function appOrigins(list: string[] | undefined, sockets = false) {
  return [...new Set((list ?? []).map((item) => item.trim().replace(/\/+$/, '')).filter((item) => APP_ORIGIN.test(item) || (sockets && APP_SOCKET.test(item))))]
}

/**
 * An MCP App's policy: inline scripts and styles, data: and blob: media, plus exactly the origins it declared (spec
 * 2026-01-26, "Host Behavior"); with none, nothing loads or connects. Never looser than that.
 */
export function appCsp(csp: AppCsp = {}) {
  const resources = appOrigins(csp.resourceDomains)
  const from = resources.map((origin) => ` ${origin}`).join('')
  const connect = appOrigins(csp.connectDomains, true)
  const frames = appOrigins(csp.frameDomains)
  const bases = appOrigins(csp.baseUriDomains)
  return [
    "default-src 'none'",
    `connect-src ${connect.join(' ') || "'none'"}`,
    `frame-src ${frames.join(' ') || "'none'"}`,
    `base-uri ${bases.join(' ') || "'none'"}`,
    "form-action 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "manifest-src 'none'",
    `script-src 'unsafe-inline'${from}`,
    `style-src 'unsafe-inline'${from}`,
    `img-src data: blob:${from}`,
    `font-src data:${from}`,
    `media-src data: blob:${from}`,
  ].join('; ')
}

const escapeAttribute = (text: string) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

// A doctype must stay first, or the page drops into quirks mode; comments may come before it.
const LEAD = /^﻿?\s*(?:<!--[\s\S]*?-->\s*)*<!doctype[^>]*>/i

// A frame's runtime error, as the frame's reporter sends it to Kothar's window: at most this long, at most this many per
// page load (a page that throws on every frame of an animation stops there).
export const FRAME_ERROR_CHARS = 2000
export const FRAME_ERRORS_PER_LOAD = 20
const ERROR_KEY = FRAME_ERROR_KEY

// Runs first in the page, before its own scripts: tells the window about uncaught errors and unhandled rejections.
// postMessage is the one way out of the sandbox, and it carries only a string the window cuts to size.
const ERROR_REPORTER = `<script>(()=>{const send=(text)=>{try{parent.postMessage({${ERROR_KEY}:String(text)},'*')}catch(e){}};addEventListener('error',(e)=>send((e.error&&e.error.stack)||(e.message+(e.lineno?' (line '+e.lineno+')':''))));addEventListener('unhandledrejection',(e)=>{const r=e.reason;send('Unhandled promise rejection: '+((r&&(r.stack||r.message))||r))})})()</script>`

// A page's request to send a message to the chat: at most this long. The window only ever shows it; the user's Send
// passes it on.
export const FRAME_SEND_CHARS = 2000
const SEND_KEY = 'kotharSend'

// Gives the page kothar.send(text), its one way to ask for a message in the chat. postMessage carries only the string.
const SEND_BRIDGE = `<script>window.kothar=Object.freeze({send:(text)=>{try{parent.postMessage({${SEND_KEY}:String(text)},'*')}catch(e){}}})</script>`

// A link the page's user clicked, at most this long. The window shows it; only the user's Open passes it to a browser.
export const FRAME_LINK_CHARS = 2000
const LINK_KEY = 'kotharLink'

// Esc pressed in a page that didn't use it (preventDefault) is posted up, so a popup the page is in closes as Esc
// anywhere else in it would: key presses inside a frame never reach Kothar's window. Checked once the page's own
// handlers have all run.
const ESCAPE_KEY = 'kotharEscape'
// Part of the page's guard script (LINK_GUARD), not a script of its own.
const ESCAPE_PASS = `addEventListener('keydown',(e)=>{if(e.key!=='Escape'||!e.isTrusted)return;setTimeout(()=>{if(!e.defaultPrevented)try{parent.postMessage({${ESCAPE_KEY}:1},'*')}catch(x){}})});`

/** Whether a message from a frame is its page passing on an Esc it didn't use. */
const frameEscapeOf = (data: unknown) => (data as Record<string, unknown> | null)?.[ESCAPE_KEY] === 1

// Runs first in every page: a click on a link never navigates the frame. A real click on an http(s) link posts its URL
// up; javascript: and #fragment links are left to the page. It also passes an unused Esc up (ESCAPE_PASS).
const LINK_GUARD = `<script>${ESCAPE_PASS}addEventListener('click',(e)=>{const a=e.target&&e.target.closest&&e.target.closest('a[href]');if(!a)return;const h=(a.getAttribute('href')||'').trim();if(!h||h[0]==='#'||/^javascript:/i.test(h))return;e.preventDefault();if(!e.isTrusted)return;try{const u=new URL(h,document.baseURI);if(u.protocol==='http:'||u.protocol==='https:')parent.postMessage({${LINK_KEY}:u.href},'*')}catch(x){}},true)</script>`

// Tailwind's theme on a themed page: Kothar's tokens as its colours, fonts, sizes, radii and shadows, beside its own
// palette, so bg-panel, text-muted, border-border, rounded-kothar and shadow-raised draw in the app's look.
const TAILWIND_THEME = `<style type="text/tailwindcss">@theme inline {
${['bg', 'panel', 'raised', 'hover', 'border', 'text', 'muted', 'faint', 'accent', 'on-accent', 'green', 'amber', 'red'].map((name) => `--color-${name}: var(--k-${name});`).join(' ')}
--font-sans: var(--k-font); --font-mono: var(--k-mono);
--text-xs: var(--k-text-xs); --text-sm: var(--k-text-sm); --text-ui: var(--k-text-ui); --text-body: var(--k-text-body);
--radius-kothar: var(--k-radius); --radius-kothar-lg: var(--k-radius-lg);
--shadow-sunken: var(--k-shadow-sunken); --shadow-raised: var(--k-shadow-raised); --shadow-floating: var(--k-shadow-floating); --shadow-overlay: var(--k-shadow-overlay);
}</style>`

// policy: a whole policy of the caller's own (appCsp) in place of frameCsp's. tokens: a themed page's tokens
// (pageTokens), the app's current ones by default.
type FrameOptions = {
  web?: boolean
  errors?: boolean
  send?: boolean
  theme?: boolean
  libraries?: readonly FrameLibrary[]
  policy?: string
  tokens?: string
}

/**
 * The page with the policy as its first element: right after any doctype, before its own <html> or <head>. errors: the
 * error reporter runs next, before the page's own scripts. theme: the page draws as part of Kothar: it says it draws
 * in light and dark, so its default colours follow Kothar's, and it gets Kothar's look (page-style.ts): the theme's
 * tokens, then the page kit with its fonts, base styles and pieces, all before the page's own styles, which win. A page
 * with a policy of its own (an MCP App) only follows the scheme: it styles itself as its spec says.
 */
export function sandboxedDocument(html: string, options: boolean | FrameOptions = {}) {
  const { web = false, errors = false, send = false, theme = false, libraries = [], policy, tokens } = typeof options === 'boolean' ? { web: options } : options
  const look = theme && policy === undefined
  const meta = `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(policy ?? frameCsp(web, libraries, look))}">`
  const kit = look ? `<script src="${escapeAttribute(libraryUrl(KIT))}"></script>` : ''
  // After the reporter, so a library that fails to start is reported; before the page, so it can use them.
  const scripts = librariesOf(libraries)
    .map((name) => `<script src="${escapeAttribute(libraryUrl(name))}"></script>`)
    .join('')
  const scheme = theme ? `<meta name="color-scheme" content="light dark">${look ? tokensStyle(tokens ?? pageTokens()) : ''}` : ''
  const tailwind = look && libraries.includes('tailwind') ? TAILWIND_THEME : ''
  const lead = LEAD.exec(html)?.[0] ?? ''
  return `${lead}${meta}${scheme}${errors ? ERROR_REPORTER : ''}${send ? SEND_BRIDGE : ''}${LINK_GUARD}${kit}${tailwind}${scripts}${html.slice(lead.length)}`
}

/** The error a message from a frame carries, cut to size, or undefined if it isn't one from the reporter. */
export function frameErrorOf(data: unknown): string | undefined {
  const text = (data as Record<string, unknown> | null)?.[ERROR_KEY]
  return typeof text === 'string' && text.trim() ? text.trim().slice(0, FRAME_ERROR_CHARS) : undefined
}

/** The text a page asks to send (kothar.send), trimmed and cut to size, or undefined if the message isn't one. */
export function frameSendOf(data: unknown): string | undefined {
  const text = (data as Record<string, unknown> | null)?.[SEND_KEY]
  return typeof text === 'string' && text.trim() ? text.trim().slice(0, FRAME_SEND_CHARS) : undefined
}

/** The http(s) URL a page's link click posted, cut to size, or undefined if the message isn't one. */
export function frameLinkOf(data: unknown): string | undefined {
  const text = (data as Record<string, unknown> | null)?.[LINK_KEY]
  if (typeof text !== 'string' || text.length > FRAME_LINK_CHARS) return undefined
  try {
    const url = new URL(text)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined
  } catch {
    return undefined
  }
}

type HtmlFrameProps = {
  html: string
  label: string
  web?: boolean
  height?: number
  // Called with each runtime error the page reports (an uncaught error or rejection), cut to size.
  onError?: (error: string) => void
  // Called with what the page asked to send (kothar.send), once the user clicks Send under the frame.
  onSend?: (text: string) => void
  // The page draws as part of Kothar: no white sheet behind it, its color-scheme is Kothar's (so light-dark() inside
  // follows Kothar's scheme; prefers-color-scheme in a browser tab's frame is the computer's), and it gets
  // Kothar's look (tokens, fonts, base styles and pieces), kept in step as the user changes theme or font.
  theme?: boolean
  // Libraries Kothar serves itself that the page loads first, such as React.
  libraries?: readonly FrameLibrary[]
}

export function HtmlFrame({ html, label, web, height, onError, onSend, theme, libraries }: HtmlFrameProps) {
  const csp = frameCsp(web, libraries, theme)
  const frame = useRef<HTMLIFrameElement | null>(null)
  // A themed page's tokens as it's made: read again only for a new page, so a change of theme never reloads one (the
  // page gets the new tokens posted instead, followLook).
  const [made, setMade] = useState(() => ({ html, tokens: theme ? pageTokens() : undefined }))
  if (made.html !== html || !made.tokens !== !theme) setMade({ html, tokens: theme ? pageTokens() : undefined })
  // The frame, kept for its messages; a themed one follows the app's look while it's on screen.
  const frameRef = useCallback(
    (element: HTMLIFrameElement | null) => {
      frame.current = element
      return element && theme ? followLook(element) : undefined
    },
    [theme],
  )
  const dark = useAppearance().dark
  const report = useRef(onError)
  // oxlint-disable-next-line react/refs -- the latest value, for callbacks after this render
  report.current = onError
  const errors = !!onError
  const send = !!onSend
  const [request, setRequest] = useState<{ doc: string; text: string }>()
  const [link, setLink] = useState<{ doc: string; url: string }>()
  // Bumped when the frame loads a second time, so a page that navigated itself away is drawn again.
  const [restored, setRestored] = useState(0)
  const loads = useRef(0)
  const doc = sandboxedDocument(html, { web, errors, send, theme, ...(libraries && { libraries }), ...(made.tokens && { tokens: made.tokens }) })
  const asked = request?.doc === doc ? request.text : undefined
  const linked = link?.doc === doc ? link.url : undefined
  useEffect(() => {
    // Counted per page: a new document (a new version, the same one reloaded) starts again.
    let count = 0
    const onMessage = (e: MessageEvent) => {
      // Only this frame's own page; any other window's message is ignored.
      if (!frame.current || e.source !== frame.current.contentWindow) return
      // In a popup, the page's unused Esc is pressed on the frame, for the popup to close; elsewhere it's dropped.
      if (frameEscapeOf(e.data)) {
        if (frame.current.closest('[role="dialog"]')) frame.current.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        return
      }
      const url = frameLinkOf(e.data)
      if (url !== undefined) return setLink({ doc, url })
      const text = send ? frameSendOf(e.data) : undefined
      if (text !== undefined) return setRequest({ doc, text })
      const error = errors ? frameErrorOf(e.data) : undefined
      if (error === undefined || ++count > FRAME_ERRORS_PER_LOAD) return
      report.current?.(error)
    }
    addEventListener('message', onMessage)
    return () => removeEventListener('message', onMessage)
  }, [errors, send, doc])
  // A new page or a new frame loads once; another load means the page navigated (or reloaded) itself.
  useEffect(() => {
    loads.current = 0
  }, [doc, csp, restored])
  // A frame's csp attribute is read when it's made, so a new policy needs a new frame; restored: a fresh page.
  const frameKey = `${csp}#${restored}`
  // The frame whose page has loaded. Until this one's has, the box says so (Loading…, then Couldn't draw this with
  // Retry), instead of sitting there blank: a page that never loads, such as one whose frame process went away, is
  // otherwise an empty box with nothing to do about it. A new version of the same page keeps showing the old one until
  // it's in, so it needs no notice.
  const [loaded, setLoaded] = useState<string>()
  const onLoad = () => {
    setLoaded(frameKey)
    // The look may have changed since the page was made.
    if (theme && frame.current) postTokens(frame.current)
    if (++loads.current > 1) setRestored((n) => n + 1)
  }
  const iframe = (
    <iframe
      ref={frameRef}
      key={frameKey}
      onLoad={onLoad}
      title={label}
      sandbox="allow-scripts"
      srcDoc={doc}
      referrerPolicy="no-referrer"
      // Camera, microphone, location, clipboard and the like: none.
      allow=""
      // CSP Embedded Enforcement (Chromium); React passes unknown lowercase attributes through.
      {...{ csp }}
      className={`w-full rounded border ${height === undefined ? 'min-h-320 flex-1' : ''}`}
      // A plain page draws on white, as in a browser; a themed one on the panel, in Kothar's scheme.
      style={{
        ...(height !== undefined && { height }),
        ...(theme ? { colorScheme: dark ? 'dark' : 'light', backgroundColor: 'transparent' } : { colorScheme: 'light', backgroundColor: '#fff' }),
      }}
    />
  )
  return (
    <>
      <div className={`relative flex w-full flex-col ${height === undefined ? 'min-h-320 flex-1' : 'shrink-0'}`} data-frame-box>
        {iframe}
        {loaded !== frameKey && (
          <FrameWait
            label={label}
            retry={() => {
              // A fresh frame: a new process for the page, and the load count starts again.
              loads.current = 0
              setRestored((n) => n + 1)
            }}
          />
        )}
      </div>
      <div aria-live="polite" className="contents">
        {linked !== undefined && (
          <LinkRequest
            label={label}
            url={linked}
            open={() => {
              setLink(undefined)
              window.open(linked, '_blank', 'noopener,noreferrer')
            }}
            dismiss={() => setLink(undefined)}
          />
        )}
        {asked !== undefined && (
          <SendRequest
            label={label}
            text={asked}
            send={() => {
              setRequest(undefined)
              onSend?.(asked)
            }}
            dismiss={() => setRequest(undefined)}
          />
        )}
      </div>
    </>
  )
}

/**
 * Over a frame whose page hasn't loaded: nothing at first (most pages are in within a frame or two), then a quiet
 * Loading… that fades in, then, if the page still isn't in, Couldn't draw this with Retry. The timing is CSS only
 * (styles.css, .frame-loading and .frame-failed), so nothing is scheduled; once the page loads the whole layer goes.
 */
export function FrameWait({ label, retry }: { label: string; retry: () => void }) {
  return (
    // Inside the frame's 1 px border, on the panel's colour, so nothing half-drawn shows through.
    <div className="pointer-events-none absolute inset-px overflow-hidden rounded text-sm text-muted" data-frame-wait>
      <span className="frame-loading absolute inset-0 flex items-center justify-center bg-panel surface-over" aria-hidden="true">
        Loading…
      </span>
      <div
        role="status"
        className="frame-failed pointer-events-auto absolute inset-0 flex flex-wrap items-center justify-center gap-x-8 gap-y-4 bg-panel p-8 surface-over"
        data-frame-failed
      >
        <span>Couldn’t draw this.</span>
        <Button size="small" variant="ghost" aria-label={`Retry ${label}`} onClick={retry}>
          Retry
        </Button>
      </div>
    </div>
  )
}

/** A link clicked in a frame's page, shown under it: the frame never navigates, and only Open takes it to a browser. */
export function LinkRequest({ label, url, open, dismiss }: { label: string; url: string; open: () => void; dismiss: () => void }) {
  return (
    <div role="group" aria-label={`${label} links to another page`} className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-8 gap-y-6 rounded border bg-raised px-10 py-8 text-sm" data-frame-link>
      <span className="text-muted">Link to</span>
      <Hint text={url} whenCut>
        <span className="min-w-0 flex-1 truncate font-mono text-xs">
          {url}
        </span>
      </Hint>
      <div className="flex gap-8">
        <Button size="small" variant="primary" onClick={open}>
          Open in browser
        </Button>
        <Button size="small" variant="ghost" onClick={dismiss}>
          Dismiss
        </Button>
      </div>
    </div>
  )
}

/** What a frame's page asked to send, shown in full under it for the user to send or dismiss: the page can't do either. */
export function SendRequest({ label, text, send, dismiss }: { label: string; text: string; send: () => void; dismiss: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  const [scrolls, setScrolls] = useState(false)
  useLayoutEffect(() => {
    const el = box.current
    if (el) setScrolls(el.scrollHeight > el.clientHeight + 1)
  }, [text])
  const lines = text.split('\n').length
  return (
    <div role="group" aria-label={`${label} wants to send a message`} className="flex min-w-0 shrink-0 flex-col gap-6 rounded border bg-raised px-10 py-8 text-sm" data-frame-send>
      <span className="text-muted">{label} wants to send:</span>
      <div
        ref={box}
        className="max-h-[calc(4lh)] min-w-0 overflow-y-auto break-words whitespace-pre-wrap"
        {...(scrolls && { tabIndex: 0, role: 'region', 'aria-label': 'The whole message' })}
        data-frame-send-text
      >
        {text}
      </div>
      {scrolls && (
        <span className="text-xs text-amber" data-frame-send-more>
          {lines > 4 ? `${lines} lines. ` : ''}Scroll to read it all before you send it.
        </span>
      )}
      <div className="flex flex-wrap gap-8">
        <Button size="small" variant="primary" onClick={send}>
          Send
        </Button>
        <Button size="small" variant="ghost" onClick={dismiss}>
          Dismiss
        </Button>
      </div>
    </div>
  )
}
