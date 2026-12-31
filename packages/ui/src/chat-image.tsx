// Pictures in a chat's replies: `![caption](path)` shows the file inline when it's in the chat's places (the core
// serves it, GET /chats/<id>/image, and refuses anything else), and a click opens it full size. A picture on the web
// never loads by itself, since loading it tells the site the user read the reply; a click loads it.
import { createContext, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { AnimatePresence, m, type HTMLMotionProps } from 'motion/react'
import { Dialog } from 'radix-ui'
import type { ClientMessage } from '@kothar/core/shared'
import { windowChatImageUrl } from './connection.ts'
import { Button, Hint, MOTION } from './controls.tsx'
import { useFound } from './file-links.tsx'
import { onPairedDevice } from './paired-device.ts'
import { isMac } from './shortcuts.ts'
import { subscribeResize } from './layout.ts'
import { TITLE_TRUNCATE, VIEWER_HEAD, ZOOM_FULL, ZOOM_THUMB } from './shared-classes.ts'

/** The chat whose places a reply's pictures come from. Without it (outside a chat), local pictures aren't shown. */
type ChatImageScope = { chatId: string; send: (m: ClientMessage) => void; connected: boolean }
export const ChatImages = createContext<ChatImageScope | undefined>(undefined)

type ImageSource = { kind: 'local'; path: string } | { kind: 'web'; url: string } | { kind: 'other' }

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

// cleaned-up: a picture in a subagent's own copy that's since been removed, which only replies from before pictures were
// kept with the space link (the core's 410).
type Failure = 'missing' | 'cleaned-up' | 'too-big' | 'not-image' | 'failed'
const FAILURES: Record<Failure, string> = {
  missing: 'Image not found',
  'cleaned-up': "This picture was in a subagent's copy that's been cleaned up",
  'too-big': 'Image too big to show (over 25 MB)',
  'not-image': 'Not an image',
  failed: "Couldn't load image",
}
const STATUSES: Record<number, Failure> = { 404: 'missing', 410: 'cleaned-up', 413: 'too-big', 415: 'not-image' }
const failureOf = (status: number): Failure => STATUSES[status] ?? 'failed'

const NOTE = 'flex max-w-full items-center gap-8 rounded-lg border bg-raised px-10 py-6 text-sm text-muted'
const IMAGE = 'block max-h-480 max-w-full rounded-lg border object-contain'

/** Pictures whose sizes are kept, the longest unseen dropped first. */
const KEPT_SIZES = 1000
/**
 * Each picture's own size once it has loaded, by URL, so a chat opened again keeps its pictures' room from its first
 * frame. A space of another size there made the chat shorter than its rows' kept heights (chat/row-heights.ts) until
 * the picture was back: the browser moved the view up to the shorter end, and with the picture in before that was
 * reported it read as the user scrolling up, so the chat stopped short of its newest message.
 */
const sizes = new Map<string, { width: number; height: number }>()
function keepSize(url: string, { naturalWidth: width, naturalHeight: height }: HTMLImageElement) {
  if (!width || !height) return
  sizes.delete(url)
  sizes.set(url, { width, height })
  if (sizes.size > KEPT_SIZES) sizes.delete(sizes.keys().next().value!)
}
/** How wide a reply's picture shows, border included: its own width, or less to fit max-h-480. */
const pictureWidth = ({ width, height }: { width: number; height: number }) => Math.min(width, (478 * width) / height) + 2
/** How wide a thumbnail shows, border included: always 64 px tall (h-64), so a small picture is scaled up. */
const thumbnailWidth = ({ width, height }: { width: number; height: number }) => (62 * width) / height + 2
/** Forgets every picture's size, for tests. */
export const forgetPictureSizes = () => sizes.clear()

/** The space a picture takes while it loads: its own once it has loaded before, so the reply doesn't move. */
function PictureSpace({ url }: { url: string }) {
  const size = sizes.get(url)
  if (!size) return <span className="block h-160 w-240 max-w-full motion-safe:animate-blink rounded-lg border bg-raised" aria-hidden="true" />
  // An <svg>, as the browser fits one to a narrow chat the way it does a picture, keeping its shape.
  return (
    <svg
      viewBox={`0 0 ${size.width} ${size.height}`}
      style={{ width: pictureWidth(size), height: 'auto' }}
      className={`${IMAGE} motion-safe:animate-blink bg-raised`}
      aria-hidden="true"
      data-picture-space=""
    />
  )
}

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

type ZoomableProps = { className: string; name: string; url: string; path?: string; children: ReactNode }

/** A picture that opens full size on a click, out of its own place. */
function Zoomable({ className, name, url, path, children }: ZoomableProps) {
  const [open, setOpen] = useState(false)
  const [from, setFrom] = useState<Opening>()
  return (
    <>
      <button
        type="button"
        className={className}
        aria-label={`Open ${name} full size`}
        onClick={(e) => {
          setFrom(openingOf(e.currentTarget))
          setOpen(true)
        }}
      >
        {children}
      </button>
      <ImageLightbox open={open} onOpenChange={setOpen} url={url} title={name} path={path} from={from} />
    </>
  )
}

/** Why a picture didn't load. An <img> error carries no status, so a quick HEAD says (missing, too big, not a picture). */
const whyFailed = (url: string): Promise<Failure> =>
  fetch(url, { method: 'HEAD' }).then(
    (response) => (response.ok ? 'failed' : failureOf(response.status)),
    () => 'failed',
  )

function LocalImage({ path, alt }: { path: string; alt: string }) {
  const scope = useContext(ChatImages)
  const [failure, setFailure] = useState<Failure>()
  const [loaded, setLoaded] = useState(false)
  if (!scope) return <span className={NOTE}>Image: {path}</span>
  const url = windowChatImageUrl(scope.chatId, path)
  const arrived = (img: HTMLImageElement) => {
    keepSize(url, img)
    setLoaded(true)
  }
  if (failure) {
    return (
      <span className={NOTE} role="note" data-image-failure={failure}>
        <span className="min-w-0 wrap-break-word">
          {FAILURES[failure]}: {path}
        </span>
      </span>
    )
  }
  return (
    <Figure alt={alt}>
      <Zoomable className={ZOOM_FULL} name={alt || path} url={url} path={path}>
        {/* Space kept while it loads, so the reply doesn't jump twice as the picture arrives. */}
        {!loaded && <PictureSpace url={url} />}
        <img
          src={url}
          alt={alt || path}
          decoding="async"
          className={loaded ? IMAGE : 'hidden'}
          // One already in as it's drawn: its load came before React had it on the page, which hears nothing of it then.
          ref={(img) => void (img?.complete && img.naturalWidth && !loaded && arrived(img))}
          onLoad={(e) => arrived(e.currentTarget)}
          onError={() => whyFailed(url).then(setFailure)}
        />
      </Zoomable>
    </Figure>
  )
}

function WebImage({ url, alt }: { url: string; alt: string }) {
  const [shown, setShown] = useState(false)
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
      <Zoomable className={ZOOM_FULL} name={alt || url} url={url}>
        <img src={url} alt={alt || url} referrerPolicy="no-referrer" className={IMAGE} />
      </Zoomable>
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
  const [failure, setFailure] = useState<Failure>()
  if (!scope) return null
  const name = path.split('/').at(-1) ?? path
  const url = windowChatImageUrl(scope.chatId, path)
  const size = sizes.get(url)
  if (failure) {
    return (
      <span className={NOTE} role="note" data-image-failure={failure}>
        {FAILURES[failure]}: {name}
      </span>
    )
  }
  return (
    <Zoomable className={ZOOM_THUMB} name={name} url={url} path={path}>
      <img
        src={url}
        alt={name}
        decoding="async"
        className="block h-64 max-w-160 rounded-lg border bg-raised object-cover"
        // As wide as it was before it's back, so a row of them wraps as it did.
        style={size && { width: thumbnailWidth(size) }}
        onLoad={(e) => keepSize(url, e.currentTarget)}
        onError={() => whyFailed(url).then(setFailure)}
      />
    </Zoomable>
  )
}

/** Where a picture opened from: its thumbnail's place on screen, and the picture's own size once it's loaded. */
export type Opening = { rect: { left: number; top: number; width: number; height: number }; natural?: { width: number; height: number } }

/** The thumbnail's place and its picture's size, read from the button clicked (the <img> inside it). */
function openingOf(button: HTMLElement): Opening {
  const img = button.querySelector('img')
  const box = (img ?? button).getBoundingClientRect()
  const rect = { left: box.left, top: box.top, width: box.width, height: box.height }
  return img?.naturalWidth && img.naturalHeight ? { rect, natural: { width: img.naturalWidth, height: img.naturalHeight } } : { rect }
}

// The lightbox's room: 16 px clear of the window's edges, less its header (40 px and its border).
const EDGE = 16
const HEADER = 41
/** How far a small picture is blown up at most to fill the window, so a tiny icon doesn't turn to mush. */
export const MAX_UPSCALE = 4

/** A picture's size in the lightbox: scaled to fit the window (up as well as down, to MAX_UPSCALE), keeping its shape. */
export function fitSize(natural: { width: number; height: number }, view: { width: number; height: number }) {
  const room = { width: Math.max(1, view.width - 2 * EDGE), height: Math.max(1, view.height - 2 * EDGE - HEADER) }
  const scale = Math.min(room.width / natural.width, room.height / natural.height, MAX_UPSCALE)
  return { width: Math.round(natural.width * scale), height: Math.round(natural.height * scale) }
}

const windowWidth = () => window.innerWidth
const windowHeight = () => window.innerHeight

/** Where the lightbox starts and ends: on the thumbnail (its centre and width), so it zooms out of it and back in. */
function zoomFrom(from: Opening['rect'], size: { width: number; height: number }, view: { width: number; height: number }) {
  return {
    opacity: 0,
    scale: Math.max(0.05, from.width / Math.max(size.width, 320)),
    x: from.left + from.width / 2 - view.width / 2,
    y: from.top + from.height / 2 - view.height / 2,
  }
}

type ViewerProps = {
  open: boolean
  title: string
  /** In its header, before the ×. */
  head?: ReactNode
  /** How the box comes and goes, and what marks it for tests. */
  motion?: HTMLMotionProps<'div'> & { [mark: `data-${string}`]: string }
  onCloseAutoFocus?: (event: Event) => void
  children: ReactNode
}

/** What a picture or a file (chat/attachments.tsx) opens full size in, centred over the window. Goes in a Dialog.Root. */
export function Viewer({ open, title, head, motion = MOTION.pop, onCloseAutoFocus, children }: ViewerProps) {
  return (
    <AnimatePresence>
      {open && (
        <Dialog.Portal forceMount>
          <Dialog.Overlay forceMount asChild>
            <m.div className="fixed inset-0 bg-backdrop" {...MOTION.fade} />
          </Dialog.Overlay>
          <Dialog.Content forceMount asChild aria-describedby={undefined} onCloseAutoFocus={onCloseAutoFocus}>
            <m.div className={VIEWER_BOX} {...motion}>
              <header className={VIEWER_HEAD}>
                <Dialog.Title className={TITLE_TRUNCATE}>{title}</Dialog.Title>
                {head}
                <Dialog.Close asChild>
                  <Button variant="ghost" size="icon" aria-label="Close">
                    ×
                  </Button>
                </Dialog.Close>
              </header>
              {children}
            </m.div>
          </Dialog.Content>
        </Dialog.Portal>
      )}
    </AnimatePresence>
  )
}
const VIEWER_BOX =
  'fixed inset-0 m-auto flex size-fit max-h-[calc(100vh-32px)] max-w-[calc(100vw-32px)] min-w-[min(320px,calc(100vw-32px))] flex-col overflow-hidden rounded-xl border bg-elevated shadow-overlay'

/**
 * A picture over the window, scaled to fit it. Opened from a thumbnail (from), it zooms out of that thumbnail and back
 * into it on close; with reduced motion it only fades (MotionConfig reducedMotion="user" drops the movement). With path
 * (a file in the chat's places), buttons open it or show it in Finder; actions go in the header beside them. Closing it
 * gives focus back to what had it when it opened.
 */
export function ImageLightbox(props: {
  open: boolean
  onOpenChange: (open: boolean) => void
  url: string
  title: string
  path?: string
  actions?: ReactNode
  from?: Opening
}) {
  const { open, onOpenChange, url, title, from } = props
  const opener = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (open) opener.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null
  }, [open])
  // The picture's own size: from the thumbnail when it had loaded, else once the big one loads.
  const [loaded, setLoaded] = useState<{ url: string; width: number; height: number }>()
  const natural = from?.natural ?? (loaded?.url === url ? loaded : undefined)
  const view = { width: useSyncExternalStore(subscribeResize, windowWidth, () => 1024), height: useSyncExternalStore(subscribeResize, windowHeight, () => 768) }
  const size = natural && fitSize(natural, view)
  const zoom = from && size ? zoomFrom(from.rect, size, view) : undefined
  const motion = zoom ? { initial: zoom, animate: { opacity: 1, scale: 1, x: 0, y: 0 }, exit: zoom } : MOTION.pop
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Viewer
        open={open}
        title={title}
        head={
          <>
            {props.actions}
            {props.path && <FileButtons path={props.path} />}
          </>
        }
        motion={{ ...motion, 'data-image-lightbox': '' }}
        onCloseAutoFocus={(e) => {
          const back = opener.current
          opener.current = null
          if (!back?.isConnected) return
          e.preventDefault()
          back.focus()
        }}
      >
        <img
          src={url}
          alt={title}
          referrerPolicy="no-referrer"
          className="mx-auto block max-h-[calc(100vh-74px)] max-w-[calc(100vw-34px)] object-contain"
          style={size}
          onLoad={(e) => {
            const { naturalWidth: width, naturalHeight: height } = e.currentTarget
            if (width && height && !from?.natural) setLoaded({ url, width, height })
          }}
        />
      </Viewer>
    </Dialog.Root>
  )
}

// Open with the default app, and Show in Finder, on the path the core found for this chat (as a file link's are). Both
// happen on the computer's screen, so a paired device has neither.
function FileButtons({ path }: { path: string }) {
  const scope = useContext(ChatImages)
  const found = useFound(scope, path)
  if (!scope || !found || onPairedDevice()) return null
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
