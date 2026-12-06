// Pictures in a chat's replies: `![caption](path)` shows the file inline when it's in the chat's places (the core
// serves it, GET /chats/<id>/image, and refuses anything else), and a click opens it full size. A picture on the web
// never loads by itself, since loading it tells the site the user read the reply; a click loads it.
import { createContext, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { Dialog } from 'radix-ui'
import type { ClientMessage } from '@kothar/core/shared'
import { windowChatImageUrl } from './connection.ts'
import { Button, Hint, MOTION } from './controls.tsx'
import { useFound } from './file-links.tsx'
import { isMac } from './shortcuts.ts'

/** The chat whose places a reply's pictures come from. Without it (outside a chat), local pictures aren't shown. */
export type ChatImageScope = { chatId: string; send: (m: ClientMessage) => void; connected: boolean }
export const ChatImages = createContext<ChatImageScope | undefined>(undefined)

export type ImageSource = { kind: 'local'; path: string } | { kind: 'web'; url: string } | { kind: 'other' }

/** What an image's src means: a file (absolute, ~/…, file://… or relative to the chat's places), the web, or neither. */
export function imageSource(src: string): ImageSource {
  const trimmed = src.trim()
  if (/^https?:\/\//i.test(trimmed)) return { kind: 'web', url: trimmed }
  if (/^file:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed)
      return url.host ? { kind: 'other' } : { kind: 'local', path: decodeURIComponent(url.pathname) }
    } catch {
      return { kind: 'other' }
    }
  }
  // Any other scheme (data:, javascript:, blob:, mailto:) isn't a file in the chat's places.
  if (!trimmed || /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return { kind: 'other' }
  try {
    return { kind: 'local', path: decodeURIComponent(trimmed) }
  } catch {
    return { kind: 'local', path: trimmed }
  }
}

/** Keeps an image's src as written, so a local path reaches the image component; other URLs go through fallback. */
export const keepImageSrc =
  (fallback: (url: string) => string) =>
  (url: string, key: string): string =>
    key === 'src' ? url : fallback(url)

// Why a picture isn't shown, from the core's answer (server.ts REFUSED_STATUS): outside is any path beyond the chat's
// places, whether or not a file is there; cleaned-up is one in a subagent's copy that's since been removed.
type Failure = 'missing' | 'outside' | 'cleaned-up' | 'too-big' | 'not-image' | 'failed'
const FAILURES: Record<Failure, string> = {
  missing: 'Image not found',
  outside: "Kothar only shows pictures from this space's folders",
  'cleaned-up': "This picture was in a subagent's copy that's been cleaned up",
  'too-big': 'Image too big to show (over 25 MB)',
  'not-image': 'Not an image',
  failed: "Couldn't load image",
}
const STATUSES: Record<number, Failure> = { 403: 'outside', 404: 'missing', 410: 'cleaned-up', 413: 'too-big', 415: 'not-image' }
const failureOf = (status: number): Failure => STATUSES[status] ?? 'failed'
// An <img> error carries no status, so a quick HEAD says why.
const whyFailed = (url: string): Promise<Failure> =>
  fetch(url, { method: 'HEAD', cache: 'no-store' }).then(
    (response) => (response.ok ? 'failed' : failureOf(response.status)),
    () => 'failed' as const,
  )

// Each time the window is shown again (focused, or visible after being hidden), a picture that wasn't there is quietly
// tried again, so one an agent has written since appears without reopening the chat.
let shownAgain = 0
const watchers = new Set<() => void>()
const bump = () => {
  if (document.visibilityState !== 'visible') return
  shownAgain++
  for (const watcher of watchers) watcher()
}
function watchShown(watcher: () => void) {
  if (!watchers.size) {
    window.addEventListener('focus', bump)
    document.addEventListener('visibilitychange', bump)
  }
  watchers.add(watcher)
  return () => {
    watchers.delete(watcher)
    if (watchers.size) return
    window.removeEventListener('focus', bump)
    document.removeEventListener('visibilitychange', bump)
  }
}
const useShownAgain = () => useSyncExternalStore(watchShown, () => shownAgain)
// Only these may come right by themselves; the rest stay as they are until the reply is opened again.
const RETRIED = new Set<Failure>(['missing', 'failed'])

type Failed = { why: Failure; at: number }

/**
 * Why a picture isn't shown, with Show in Finder for one outside the chat's places (only on click). While the reason
 * may pass, a hidden probe tries it again each time the window is shown, and clears the note once it loads.
 */
function FailureNote({ failed, label, path, url, onLoaded, onFailed }: {
  failed: Failed
  label: string
  path: string
  url: string
  onLoaded: () => void
  onFailed: (failed: Failed) => void
}) {
  const scope = useContext(ChatImages)
  const again = useShownAgain()
  const retry = RETRIED.has(failed.why) && again !== failed.at
  return (
    <span className={NOTE} role="note" data-image-failure={failed.why}>
      <span className="min-w-0 wrap-break-word">
        {FAILURES[failed.why]}: {label}
      </span>
      {failed.why === 'outside' && scope && (
        <Button
          size="small"
          className="shrink-0"
          disabled={!scope.connected}
          onClick={() => scope.send({ type: 'image.reveal', chatId: scope.chatId, path })}
        >
          {isMac() ? 'Show in Finder' : 'Show in folder'}
        </Button>
      )}
      {retry && (
        <img
          hidden
          alt=""
          src={`${url}&again=${again}`}
          onLoad={onLoaded}
          onError={() => onFailed({ why: failed.why, at: again })}
        />
      )}
    </span>
  )
}

const NOTE = 'flex max-w-full items-center gap-8 rounded-lg border bg-raised px-10 py-6 text-sm text-muted'
const IMAGE = 'block max-h-480 max-w-full rounded-lg border object-contain'

/** An image in a reply: a file from the chat's places, or a picture on the web behind a click. */
export function MarkdownImage({ src, alt }: { src: string; alt: string }) {
  const source = imageSource(src)
  if (source.kind === 'web') return <WebImage url={source.url} alt={alt} />
  if (source.kind === 'other') return <span className={NOTE}>{alt || 'Image'} (not shown: not a file or web address)</span>
  return <LocalImage path={source.path} alt={alt} />
}

function Figure({ alt, children }: { alt: string; children: ReactNode }) {
  return (
    <span className="my-6 flex max-w-full flex-col items-start gap-4" data-chat-image="">
      {children}
      {alt && <span className="text-sm text-muted">{alt}</span>}
    </span>
  )
}

function LocalImage({ path, alt }: { path: string; alt: string }) {
  const scope = useContext(ChatImages)
  const [failure, setFailure] = useState<Failed>()
  const [loaded, setLoaded] = useState(false)
  const [open, setOpen] = useState(false)
  const again = useShownAgain()
  if (!scope) return <span className={NOTE}>Image: {path}</span>
  const url = windowChatImageUrl(scope.chatId, path)
  if (failure) {
    return (
      <FailureNote
        failed={failure}
        label={path}
        path={path}
        url={url}
        onLoaded={() => {
          setLoaded(false)
          setFailure(undefined)
        }}
        onFailed={setFailure}
      />
    )
  }
  const failed = () => void whyFailed(url).then((why) => setFailure({ why, at: again }))
  return (
    <Figure alt={alt}>
      <button
        type="button"
        className="block max-w-full cursor-zoom-in rounded-lg focus-visible:outline-2"
        aria-label={`Open ${alt || path} full size`}
        onClick={() => setOpen(true)}
      >
        {/* Space kept while it loads, so the reply doesn't jump twice as the picture arrives. */}
        {!loaded && <span className="block h-160 w-240 max-w-full motion-safe:animate-blink rounded-lg border bg-raised" aria-hidden="true" />}
        <img
          src={url}
          alt={alt || path}
          decoding="async"
          className={loaded ? IMAGE : 'hidden'}
          onLoad={() => setLoaded(true)}
          onError={failed}
        />
      </button>
      <ImageLightbox open={open} onOpenChange={setOpen} url={url} title={alt || path} path={path} />
    </Figure>
  )
}

function WebImage({ url, alt }: { url: string; alt: string }) {
  const [shown, setShown] = useState(false)
  const [open, setOpen] = useState(false)
  if (!shown) {
    return (
      <span className={NOTE} data-web-image={url}>
        <Hint text={url} whenCut>
          <span className="min-w-0 truncate">
            {alt ? `${alt}: ` : 'Image: '}
            {url}
          </span>
        </Hint>
        <Button size="small" onClick={() => setShown(true)}>
          Load image
        </Button>
      </span>
    )
  }
  return (
    <Figure alt={alt}>
      <button
        type="button"
        className="block max-w-full cursor-zoom-in rounded-lg focus-visible:outline-2"
        aria-label={`Open ${alt || url} full size`}
        onClick={() => setOpen(true)}
      >
        <img src={url} alt={alt || url} referrerPolicy="no-referrer" className={IMAGE} />
      </button>
      <ImageLightbox open={open} onOpenChange={setOpen} url={url} title={alt || url} />
    </Figure>
  )
}

/** A tool result's pictures as small thumbnails under its row, each opening full size. */
export function ToolImages({ paths }: { paths: string[] }) {
  return (
    <div className="flex flex-wrap gap-6 pl-26" data-tool-images="">
      {paths.map((path) => (
        <ToolThumbnail key={path} path={path} />
      ))}
    </div>
  )
}

function ToolThumbnail({ path }: { path: string }) {
  const scope = useContext(ChatImages)
  const [open, setOpen] = useState(false)
  const [failure, setFailure] = useState<Failed>()
  const again = useShownAgain()
  if (!scope) return null
  const name = path.split('/').at(-1) ?? path
  const url = windowChatImageUrl(scope.chatId, path)
  if (failure) {
    return <FailureNote failed={failure} label={name} path={path} url={url} onLoaded={() => setFailure(undefined)} onFailed={setFailure} />
  }
  return (
    <>
      <button
        type="button"
        className="block cursor-zoom-in rounded-lg focus-visible:outline-2"
        aria-label={`Open ${name} full size`}
        onClick={() => setOpen(true)}
      >
        <img
          src={url}
          alt={name}
          decoding="async"
          className="block h-64 max-w-160 rounded-lg border bg-raised object-cover"
          onError={() => void whyFailed(url).then((why) => setFailure({ why, at: again }))}
        />
      </button>
      <ImageLightbox open={open} onOpenChange={setOpen} url={url} title={name} path={path} />
    </>
  )
}

/**
 * A picture full size over the window. With path (a file in the chat's places), buttons open it or show it in Finder;
 * actions go in the header beside them. Closing it gives focus back to what had it when it opened.
 */
export function ImageLightbox(props: {
  open: boolean
  onOpenChange: (open: boolean) => void
  url: string
  title: string
  path?: string
  actions?: ReactNode
}) {
  const { open, onOpenChange, url, title } = props
  const opener = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (open) opener.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null
  }, [open])
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay forceMount asChild>
              <m.div className="fixed inset-0 bg-backdrop" {...MOTION.fade} />
            </Dialog.Overlay>
            <Dialog.Content
              forceMount
              asChild
              aria-describedby={undefined}
              onCloseAutoFocus={(e) => {
                const back = opener.current
                opener.current = null
                if (!back?.isConnected) return
                e.preventDefault()
                back.focus()
              }}
            >
              <m.div
                className="fixed inset-0 m-auto flex size-fit max-h-[calc(100vh-32px)] max-w-[calc(100vw-32px)] min-w-[min(320px,calc(100vw-32px))] flex-col overflow-hidden rounded-xl border bg-panel shadow-overlay"
                {...MOTION.pop}
              >
                <header className="flex h-40 shrink-0 items-center gap-8 border-b pr-8 pl-12">
                  <Dialog.Title className="min-w-0 flex-1 truncate font-semibold">{title}</Dialog.Title>
                  {props.actions}
                  {props.path && <FileButtons path={props.path} />}
                  <Dialog.Close asChild>
                    <Button variant="ghost" size="icon" aria-label="Close">
                      ×
                    </Button>
                  </Dialog.Close>
                </header>
                <img
                  src={url}
                  alt={title}
                  referrerPolicy="no-referrer"
                  className="mx-auto block max-h-[calc(100vh-74px)] max-w-[calc(100vw-34px)] object-contain"
                />
              </m.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  )
}

// Open with the default app, and Show in Finder, on the path the core found for this chat (as a file link's are).
function FileButtons({ path }: { path: string }) {
  const scope = useContext(ChatImages)
  const found = useFound(scope, path)
  if (!scope || !found) return null
  const { chatId, send, connected } = scope
  return (
    <>
      <Button size="small" disabled={!connected} onClick={() => send({ type: 'file.open', chatId, path: found, in: 'app' })}>
        Open
      </Button>
      <Button size="small" disabled={!connected} onClick={() => send({ type: 'reveal', path: found })}>
        {isMac() ? 'Show in Finder' : 'Show in folder'}
      </Button>
    </>
  )
}
