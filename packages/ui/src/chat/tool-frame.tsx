import { useCallback, useEffect, useRef, useState } from 'react'
import type { ClientMessage, ToolFramePage, ToolFrameRef } from '@kothar/core/shared'
import { Button, ErrorText } from '../controls.tsx'
import { appCsp, frameLinkOf, LinkRequest, sandboxedDocument, SendRequest } from '../html-frame.tsx'
import { useAppearance } from '../themes.tsx'
import { askToolFrame, loadToolFrame } from './tool-frame-requests.ts'
import { mediaMatches } from '../reduced-motion.ts'

// The MCP Apps protocol version Kothar speaks (SEP-1865), and how tall a page may grow under its row.
const MCP_APPS_VERSION = '2026-01-26'
const FRAME_MAX_HEIGHT = 600
const FRAME_MIN_HEIGHT = 48
const FIRST_HEIGHT = 160

/** Pages whose heights are kept, the longest unseen dropped first. */
const KEPT_HEIGHTS = 1000
/** How long a page drawn again may say it's shorter than it was before that's believed: most start empty, then fill. */
export const FILL_MS = 1000
/**
 * How tall each page last was, by chat and frame, so a chat opened again keeps its room while it loads. Starting over at
 * FIRST_HEIGHT made the chat shorter than its rows' kept heights, and it stopped short of its newest message, as it did
 * for a picture (chat-image.tsx, sizes).
 */
const heights = new Map<string, number>()
function keepHeight(key: string, height: number) {
  heights.delete(key)
  heights.set(key, height)
  if (heights.size > KEPT_HEIGHTS) heights.delete(heights.keys().next().value!)
}

type Rpc = { jsonrpc: '2.0'; id?: string | number; method?: string; params?: Record<string, unknown> }
type Asked = { text: string; allow: () => void; deny: () => void }

const isRpc = (data: unknown): data is Rpc => !!data && typeof data === 'object' && (data as Rpc).jsonrpc === '2.0'
const MESSAGE_CHARS = 2000

// Kothar's theme as the spec's standard variables, read off the window so a page can match it.
function styleVariables() {
  const css = getComputedStyle(document.documentElement)
  const value = (name: string) => css.getPropertyValue(name).trim() || undefined
  return {
    '--color-background-primary': value('--panel'),
    '--color-background-secondary': value('--raised'),
    '--color-text-primary': value('--text'),
    '--color-text-secondary': value('--muted'),
    '--color-text-tertiary': value('--faint'),
    '--color-border-primary': value('--border'),
    '--color-text-info': value('--accent'),
    '--color-text-danger': value('--red'),
    '--color-text-success': value('--green'),
    '--color-text-warning': value('--amber'),
    '--font-sans': value('--sans'),
    '--font-mono': value('--mono'),
  }
}

/** The text a page's ui/message carries, or undefined if it has none. */
export function messageTextOf(params: Record<string, unknown> | undefined): string | undefined {
  const content = params?.content
  const blocks = Array.isArray(content) ? content : [content]
  const text = blocks
    .flatMap((block) => (block && typeof block === 'object' && (block as { type?: unknown }).type === 'text' ? [String((block as { text?: unknown }).text ?? '')] : []))
    .join('\n')
    .trim()
  return text ? text.slice(0, MESSAGE_CHARS) : undefined
}

/** How a message from a page reads in the chat: who sent it, then its text. */
export const fromPage = (label: string, text: string) => `From ${label} (MCP app):\n\n${text}`

type Props = {
  chatId: string
  frame: ToolFrameRef
  send: (message: ClientMessage) => void
  connected: boolean
  // The chat's turn is running, so a message from the page steers into it as the composer's Enter does.
  running: boolean
}

/**
 * An extension's page under a tool call's row, such as an MCP App: the page runs sandboxed (html-frame.tsx) with the
 * policy its server declared, and talks to Kothar only by the MCP Apps protocol over postMessage. Its tool calls go
 * to the extension, which may ask the user first; its links and messages wait for the user's click.
 */
export function ToolFrameView({ chatId, frame, send, connected, running }: Props) {
  const [loaded, setLoaded] = useState<{ id: string; page?: ToolFramePage; error?: string }>()
  const page = loaded?.id === frame.id ? loaded.page : undefined
  const failed = loaded?.id === frame.id ? loaded.error : undefined
  const [hidden, setHidden] = useState(false)
  const [large, setLarge] = useState(false)
  const heightKey = `${chatId}/${frame.id}`
  const [kept] = useState(() => heights.get(heightKey))
  const [height, setHeight] = useState(kept ?? FIRST_HEIGHT)
  const [asked, setAsked] = useState<Asked>()
  const [message, setMessage] = useState<{ text: string; answer: (sent: boolean) => void }>()
  const [link, setLink] = useState<string>()
  const iframe = useRef<HTMLIFrameElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const closeLarge = useRef<HTMLButtonElement>(null)
  const ready = useRef(false)
  const dark = useAppearance().dark
  const live = useRef({ running, connected, large, dark })
  // oxlint-disable-next-line react/refs -- the latest value, for callbacks after this render
  live.current = { running, connected, large, dark }

  useEffect(() => {
    let gone = false
    loadToolFrame(send, chatId, frame.id).then(
      (page) => !gone && setLoaded({ id: frame.id, page }),
      (error: Error) => !gone && setLoaded({ id: frame.id, error: error.message }),
    )
    return () => {
      gone = true
    }
  }, [send, chatId, frame.id])

  const post = useCallback((message: Rpc) => iframe.current?.contentWindow?.postMessage(message, '*'), [])
  const dimensions = useCallback(() => {
    const width = box.current?.clientWidth ?? 0
    return live.current.large ? { width, height: box.current?.clientHeight ?? 0 } : { width, maxHeight: FRAME_MAX_HEIGHT }
  }, [])
  const context = useCallback(
    () => ({
      theme: live.current.dark ? 'dark' : 'light',
      styles: { variables: styleVariables() },
      displayMode: live.current.large ? 'fullscreen' : 'inline',
      availableDisplayModes: ['inline', 'fullscreen'],
      containerDimensions: dimensions(),
      locale: navigator.language,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      userAgent: 'kothar',
      platform: 'desktop',
      deviceCapabilities: { hover: mediaMatches('(hover: hover)'), touch: mediaMatches('(pointer: coarse)') },
    }),
    [dimensions],
  )

  useEffect(() => {
    if (ready.current) post({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: context() })
  }, [dark, large, post, context])

  useEffect(() => {
    if (!page) return
    ready.current = false
    // Until the page is as tall as it was, or FILL_MS after it first says it's shorter, it keeps the room it had.
    let filling = kept !== undefined
    let shorter = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const resize = (to: number) => {
      if (filling && to < kept!) {
        shorter = to
        timer ??= setTimeout(() => {
          filling = false
          resize(shorter)
        }, FILL_MS)
        return
      }
      clearTimeout(timer)
      filling = false
      keepHeight(heightKey, to)
      setHeight(to)
    }
    const answer = (id: Rpc['id'], result: unknown) => post({ jsonrpc: '2.0', id, result } as Rpc)
    const fail = (id: Rpc['id'], code: number, text: string) => post({ jsonrpc: '2.0', id, error: { code, message: text } } as Rpc)
    const forward = (id: Rpc['id'], method: string, params: unknown, approved = false) =>
      void askToolFrame(send, chatId, frame.id, method, params, approved).then((reply) => {
        if (reply.ask !== undefined) {
          const done = () => setAsked(undefined)
          return setAsked({
            text: reply.ask,
            allow: () => (done(), forward(id, method, params, true)),
            deny: () => (done(), fail(id, -32000, 'The user didn’t allow it')),
          })
        }
        if (reply.error !== undefined) return fail(id, -32000, reply.error)
        answer(id, reply.result)
      })
    const onMessage = (e: MessageEvent) => {
      if (!iframe.current || e.source !== iframe.current.contentWindow) return
      const url = frameLinkOf(e.data)
      if (url !== undefined) return setLink(url)
      if (!isRpc(e.data) || typeof e.data.method !== 'string') return
      const { id, method, params } = e.data
      if (id === undefined) {
        if (method === 'ui/notifications/initialized') {
          ready.current = true
          post({ jsonrpc: '2.0', method: 'ui/notifications/tool-input', params: { arguments: page.input } })
          post({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: page.result as Record<string, unknown> })
        }
        if (method === 'ui/notifications/size-changed' && typeof params?.height === 'number') {
          resize(Math.min(FRAME_MAX_HEIGHT, Math.max(FRAME_MIN_HEIGHT, Math.ceil(params.height))))
        }
        return
      }
      switch (method) {
        case 'ui/initialize':
        case 'initialize':
          return answer(id, {
            protocolVersion: MCP_APPS_VERSION,
            hostInfo: { name: 'kothar', version: '1' },
            hostCapabilities: { openLinks: {}, serverTools: {}, serverResources: {}, logging: {}, sandbox: { csp: page.csp ?? {} } },
            hostContext: { ...context(), toolInfo: { tool: page.tool } },
          })
        case 'ping':
          return answer(id, {})
        case 'tools/call':
        case 'resources/read':
          return forward(id, method, params ?? {})
        case 'ui/open-link': {
          const asUrl = frameLinkOf({ kotharLink: String(params?.url ?? '') })
          if (!asUrl) return fail(id, -32602, 'Invalid URL')
          setLink(asUrl)
          return answer(id, {})
        }
        case 'ui/message': {
          const text = messageTextOf(params)
          if (!text) return fail(id, -32602, 'Invalid message format')
          return setMessage({ text, answer: (sent) => (sent ? answer(id, {}) : fail(id, -32000, 'Message sending denied')) })
        }
        case 'ui/request-display-mode': {
          const mode = params?.mode === 'fullscreen' ? 'fullscreen' : 'inline'
          setLarge(mode === 'fullscreen')
          return answer(id, { mode })
        }
        default:
          return fail(id, -32601, `Kothar doesn't support ${method}`)
      }
    }
    addEventListener('message', onMessage)
    return () => {
      clearTimeout(timer)
      removeEventListener('message', onMessage)
    }
  }, [page, send, chatId, frame.id, post, context, kept, heightKey])

  useEffect(() => {
    if (!large) return
    closeLarge.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setLarge(false)
    }
    addEventListener('keydown', onKey, true)
    return () => removeEventListener('keydown', onKey, true)
  }, [large])

  const sendMessage = (text: string) => {
    const { running, connected } = live.current
    if (!connected) return message?.answer(false)
    send({ type: 'chat.send', chatId, text: fromPage(frame.label, text), ...(running && { steer: true }) })
    message?.answer(true)
  }

  const doc = page && sandboxedDocument(page.html, { policy: appCsp(page.csp), theme: true })
  const bordered = page?.border !== false
  return (
    <div className="flex min-w-0 flex-col gap-4" data-tool-frame={frame.id}>
      {large && <div className="fixed inset-0 z-40 bg-backdrop" aria-hidden onClick={() => setLarge(false)} />}
      <div
        role={large ? 'dialog' : 'group'}
        aria-label={frame.label}
        {...(large && { 'aria-modal': true })}
        className={large ? 'fixed inset-16 z-50 flex flex-col gap-6 rounded border bg-elevated p-10 shadow-overlay' : 'flex min-w-0 flex-col gap-4'}
      >
        <div className="flex min-h-24 min-w-0 items-center gap-8">
          <span className="min-w-0 flex-1 truncate text-xs text-muted" data-tool-frame-label>
            {frame.label}
          </span>
          {!large && (
            <Button size="small" variant="ghost" aria-expanded={!hidden} onClick={() => setHidden((h) => !h)}>
              {hidden ? 'Show app' : 'Hide app'}
            </Button>
          )}
          {!hidden && page && (
            <Button ref={large ? closeLarge : undefined} size="small" variant="ghost" onClick={() => setLarge((l) => !l)}>
              {large ? 'Close' : 'Open larger'}
            </Button>
          )}
        </div>
        {failed !== undefined && (
          <ErrorText>
            Couldn’t show {frame.label}: {failed}. The call’s text is in the row above.
          </ErrorText>
        )}
        <div ref={box} className={`${hidden ? 'hidden' : 'flex'} min-w-0 ${large ? 'min-h-0 flex-1' : ''}`}>
          {!page && failed === undefined && kept !== undefined && <div style={{ height: kept }} data-tool-frame-space="" />}
          {doc && (
            <iframe
              ref={iframe}
              key={doc.length}
              title={frame.label}
              sandbox="allow-scripts"
              srcDoc={doc}
              referrerPolicy="no-referrer"
              allow=""
              {...{ csp: appCsp(page.csp) }}
              className={`w-full ${bordered ? 'rounded border' : ''}`}
              style={{ height: large ? '100%' : height, colorScheme: dark ? 'dark' : 'light', backgroundColor: 'transparent' }}
            />
          )}
        </div>
      </div>
      <div aria-live="polite" className="contents">
        {asked && (
          <div role="group" aria-label={`${frame.label} asks to run a tool`} className="flex min-w-0 flex-wrap items-center gap-x-8 gap-y-6 rounded border border-permission-border bg-permission-bg px-10 py-8 text-sm" data-tool-frame-ask>
            <span className="min-w-0 flex-1">
              {frame.label} wants to: <span className="font-semibold">{asked.text}</span>
            </span>
            <div className="flex gap-8">
              <Button size="small" variant="primary" onClick={asked.allow}>
                Allow
              </Button>
              <Button size="small" variant="ghost" onClick={asked.deny}>
                Deny
              </Button>
            </div>
          </div>
        )}
        {link !== undefined && (
          <LinkRequest
            label={frame.label}
            url={link}
            open={() => {
              setLink(undefined)
              window.open(link, '_blank', 'noopener,noreferrer')
            }}
            dismiss={() => setLink(undefined)}
          />
        )}
        {message && (
          <SendRequest
            label={frame.label}
            text={message.text}
            send={() => {
              setMessage(undefined)
              sendMessage(message.text)
            }}
            dismiss={() => {
              setMessage(undefined)
              message.answer(false)
            }}
          />
        )}
      </div>
    </div>
  )
}
