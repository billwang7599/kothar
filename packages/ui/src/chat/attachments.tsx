// Files on a message: ones waiting to be sent from the message box, and sent ones. A sent file has Open and Pin; a
// sent picture opens full size on a click, with Add to context on hover.
import { useEffect, useState, type ReactNode } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { Dialog } from 'radix-ui'
import { IMAGE_TYPES, type Attachment, type ClientMessage, type ContextItem } from '@kothar/core/shared'
import { attachmentUrl, windowCoreUrl } from '../connection.ts'
import { ImageLightbox, VIEWER_BOX } from '../chat-image.tsx'
import { Button, Hint, MOTION } from '../controls.tsx'
import { MAX_PREVIEW_BYTES, pinState, previewText, type ChatView } from '../state.ts'
import { formatBytes } from '../format.ts'
import { foldKey, useFold } from './folds.ts'
import { showNearest } from './view-owner.ts'
import { TITLE_TRUNCATE, VIEWER_HEAD, ZOOM_THUMB } from '../shared-classes.ts'

/**
 * A file's box, sent or waiting: 12 at the sides, growing with its two lines rather than held to a fixed height. A
 * sent one adds 8 above and below; one waiting in the message box 4, and at least 48 tall like the pictures beside
 * it. Never narrower than 128, so a long name keeps a readable start, nor wider than 240. Its edge darkens on hover.
 */
export const FILE_CHIP =
  'flex max-w-240 min-w-128 items-center rounded-lg border px-12 transition-[border-color] duration-(--base) ease-(--ease) hover:border-[color-mix(in_srgb,var(--faint)_50%,var(--border))]'
/**
 * A small text button on a file: 20 tall with 6 at the sides, a wash under the pointer and a 98% press (`--fast`), as
 * main buttons press. The ::after stretches the hit area to 28 tall without changing the look.
 */
const FILE_ACTION =
  "relative flex h-20 items-center rounded px-6 text-sm leading-none text-muted transition-[background-color,color,scale] duration-(--fast) ease-(--ease) after:absolute after:inset-x-0 after:-inset-y-4 after:content-[''] enabled:hover:bg-raised enabled:hover:text-text enabled:active:scale-[0.98] enabled:active:bg-hover disabled:text-faint"
/**
 * Shown on hover, keyboard focus, while its preview is open and always on touch screens. Hidden, they still take clicks
 * (DESIGN.md, Revealed on hover): the browser doesn't always have :hover when a click lands, and click-through buttons
 * let that click fall to the chip. They sit above the size line that shares their cell (`relative z-1`, and the size is
 * click-through), so a click there always reaches them, whichever of the two is fading. Keyboard focus only
 * (:focus-visible, not focus-within): a click focuses Open or Pin, and the preview hands focus back to Open on close, so
 * focus-within kept them up after the pointer left (as the sidebar's ⋯ did).
 */
const REVEAL =
  'opacity-0 transition-opacity duration-150 motion-reduce:transition-none group-hover/file:opacity-100 ' +
  'group-has-[:focus-visible]/file:opacity-100 has-data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100'

/**
 * A file waiting in the composer: its contents (base64) for a small one, or for a big one the id of its upload to
 * the core (uploadId), with progress (0 to 1) while it's still streaming. lost: its upload was cut off by a reload and
 * its file can't be found again. file: a small one's contents as they came, to keep through a reload. failed: its upload failed; reason is the core's own words when it refused the file
 * (past the largest attachment), and retry says whether trying again as it is can work.
 */
export type Pending = {
  id: string
  name: string
  mimeType: string
  size: number
  preview?: string
  file?: Blob
  base64?: string
  uploadId?: string
  progress?: number
  lost?: boolean
  failed?: { reason?: string; retry: boolean }
}

export function PaperclipIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
      <path
        d="M13.5 7.5 8 13a3.5 3.5 0 0 1-5-5l6-6a2.3 2.3 0 0 1 3.3 3.3l-6 6a1.2 1.2 0 0 1-1.7-1.7L10 4"
        strokeWidth="1.4"
      />
    </svg>
  )
}

/**
 * A long name cut in the middle, so its end and extension stay in sight: "5f767441-841a…4c1.zip". The start shrinks
 * first; the end (the extension and the 3 characters before it) never does. A name that fits shows whole. A screen
 * reader gets the whole name as one piece of hidden text: it read the two shown halves as two ("notes-0-f ile.txt"),
 * and an aria-label on a span with no role is often ignored.
 */
export function FileName({ name, className = '' }: { name: string; className?: string }) {
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 && name.length - dot <= 8 ? name.length - dot : 0
  const keep = ext + (ext ? 3 : 4)
  if (name.length <= keep + 8) return <span className={`truncate ${className}`}>{name}</span>
  return (
    <span className={`flex min-w-0 whitespace-pre ${className}`}>
      <span className="sr-only">{name}</span>
      <span className="truncate" aria-hidden="true">{name.slice(0, -keep)}</span>
      <span className="shrink-0" aria-hidden="true">{name.slice(-keep)}</span>
    </span>
  )
}

function FileLabel({ name, size, actions }: { name: string; size: number; actions?: ReactNode }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-4 leading-[1.35]">
      {/* On the name alone: around the whole chip it showed beside Pin's own tooltip. */}
      <Hint text={name} whenCut>
        <span className="flex min-w-0">
          <FileName name={name} className="text-ui" />
        </span>
      </Hint>
      <span className="grid items-center text-sm text-faint *:col-start-1 *:row-start-1">
        {/* Click-through and below the buttons that share its cell (see REVEAL); on touch screens it gives way to them. */}
        <span className="pointer-events-none transition-opacity duration-150 group-hover/file:opacity-0 group-has-[:focus-visible]/file:opacity-0 group-has-data-[state=open]/file:opacity-0 motion-reduce:transition-none [@media(hover:none)]:opacity-0">
          {formatBytes(size)}
        </span>
        {actions}
      </span>
    </span>
  )
}

function PinIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
      <path d="M5 1.5h6M6.5 1.5v4.5L3.5 9.5h9L9.5 6V1.5M8 9.5v5" strokeWidth="1.8" strokeLinejoin="round" />
    </svg>
  )
}

/** Pictures whose boxes are kept, the longest unseen dropped first. */
const KEPT_BOXES = 1000
/**
 * How big each sent picture was drawn, by URL, so a chat opened again keeps its room when the browser has to fetch it
 * again. Drawn at its least height until it was back, it made the chat shorter than its rows' kept heights, and the chat
 * stopped short of its newest message, as it did for a reply's picture (chat-image.tsx, sizes).
 */
const boxes = new Map<string, { width: string; height: string }>()
function keepBox(url: string, img: HTMLImageElement) {
  const { width, height } = getComputedStyle(img)
  // Not drawn just now, so it has no size to keep.
  if (!width.endsWith('px') || !height.endsWith('px')) return
  boxes.delete(url)
  boxes.set(url, { width, height })
  if (boxes.size > KEPT_BOXES) boxes.delete(boxes.keys().next().value!)
}

type SentAttachmentProps = {
  chat: ChatView
  attachment: Attachment
  contextItems?: ContextItem[]
  connected: boolean
  send: (m: ClientMessage) => void
}

/** A message with more files than this folds, to its first FILES_SHOWN: the button never stands in for just one or two. */
export const FILES_UNFOLDED = 8
export const FILES_SHOWN = 6

/** A sent message's files, folded past a few, with Show all N files after them. */
export function SentAttachments({ attachments, ...rest }: Omit<SentAttachmentProps, 'attachment'> & { attachments: Attachment[] }) {
  const [chosen, setOpen] = useFold(foldKey(rest.chat.id, 'files', attachments[0]?.path))
  const folds = attachments.length > FILES_UNFOLDED
  const open = !folds || !!chosen
  return (
    <>
      {(open ? attachments : attachments.slice(0, FILES_SHOWN)).map((a) => (
        <SentAttachment key={a.path} attachment={a} {...rest} />
      ))}
      {folds && (
        // On a line of its own, so opening moves none of the files before it.
        <div className="flex w-full justify-end">
          <Button
            size="small"
            variant="ghost"
            aria-expanded={open}
            onClick={(e) => {
              // The view stays on a file that stays: opening at the chat's end would follow the new end past them all,
              // and folding from below them would leave the reader far past the message.
              const line = e.currentTarget.parentElement!
              showNearest((open ? line.parentElement!.firstElementChild : line.previousElementSibling) as HTMLElement)
              setOpen(!open)
            }}
          >
            {open ? 'Show less' : `Show all ${attachments.length} files`}
          </Button>
        </div>
      )}
    </>
  )
}

export function SentAttachment({ chat, attachment, contextItems, connected, send }: SentAttachmentProps) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState<string | null>()
  const [loaded, setLoaded] = useState(false)
  const { name, size, mimeType, path } = attachment
  const url = attachmentUrl(windowCoreUrl(), chat.id, path)
  const kind = IMAGE_TYPES.includes(mimeType) ? 'image' : mimeType === 'application/pdf' ? 'pdf' : 'file'
  const pin = pinState(chat, contextItems, path)

  useEffect(() => {
    if (!open || kind !== 'file') return
    const abort = new AbortController()
    // oxlint-disable-next-line react/set-state-in-effect -- shows loading while a fresh fetch starts
    setText(undefined)
    void (async () => {
      try {
        const response = await fetch(url, { signal: abort.signal })
        if (!response.ok || !response.body) throw new Error(String(response.status))
        const reader = response.body.getReader()
        const chunks: Uint8Array<ArrayBuffer>[] = []
        for (let total = 0; total < MAX_PREVIEW_BYTES; ) {
          const { done, value } = await reader.read()
          if (done) break
          chunks.push(value)
          total += value.length
        }
        void reader.cancel()
        setText(previewText(new Uint8Array(await new Blob(chunks).arrayBuffer())) ?? null)
      } catch {
        if (!abort.signal.aborted) setText(null)
      }
    })()
    return () => abort.abort()
  }, [open, kind, url])

  const toggle = () =>
    send({ type: pin === 'pinned' ? 'context.remove' : 'context.add', chatId: chat.id, section: 'files', path })
  const pinHint = pin === 'pinned' ? "Remove from this chat's context" : "Add to this chat's context, for every message"

  if (kind === 'image') {
    const label = pin === 'pinned' ? 'Remove from context' : 'Add to context'
    return (
      <div className="group/file relative">
        <button
          type="button"
          className={ZOOM_THUMB}
          aria-label={`Open ${name} full size`}
          onClick={() => setOpen(true)}
        >
          <img
            src={url}
            alt={name}
            className="block max-h-160 min-h-32 max-w-240 min-w-80 rounded-lg border object-contain shadow-raised"
            style={loaded ? undefined : boxes.get(url)}
            onLoad={(e) => {
              keepBox(url, e.currentTarget)
              setLoaded(true)
            }}
          />
        </button>
        {pin && (
          <span className={`absolute top-8 right-8 flex rounded border bg-elevated p-2 shadow-floating ${REVEAL}`}>
            <button
              className={FILE_ACTION}
              disabled={!connected}
              aria-label={`${label}: ${name}`}
              onClick={(e) => {
                e.stopPropagation()
                toggle()
              }}
            >
              {label}
            </button>
          </span>
        )}
        {pin === 'pinned' && <PinnedBadge />}
        <ImageLightbox
          open={open}
          onOpenChange={setOpen}
          url={url}
          title={name}
          actions={
            pin && (
              <Button size="small" disabled={!connected} onClick={toggle}>
                {label}
              </Button>
            )
          }
        />
      </div>
    )
  }

  const actions = (
    <>
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Trigger asChild>
          <button className={FILE_ACTION} aria-label={`Open ${name}`}>
            Open
          </button>
        </Dialog.Trigger>
        <AnimatePresence>
          {open && (
            <Dialog.Portal forceMount>
              <Dialog.Overlay forceMount asChild>
                <m.div className="fixed inset-0 bg-backdrop" {...MOTION.fade} />
              </Dialog.Overlay>
              <Dialog.Content forceMount asChild aria-describedby={undefined}>
                <m.div
                  className={VIEWER_BOX}
                  {...MOTION.pop}
                >
                  <header className={VIEWER_HEAD}>
                    <Dialog.Title className={TITLE_TRUNCATE}>{name}</Dialog.Title>
                    <Dialog.Close asChild>
                      <Button variant="ghost" size="icon" aria-label="Close">
                        ×
                      </Button>
                    </Dialog.Close>
                  </header>
                  {kind === 'pdf' && (
                    <iframe src={url} title={name} className="h-[calc(100vh-74px)] w-[min(900px,calc(100vw-34px))]" />
                  )}
                  {kind === 'file' && (
                    <>
                      {typeof text === 'string' ? (
                        <pre className="min-h-0 w-[min(880px,calc(100vw-34px))] flex-1 overflow-auto px-12 py-10 text-sm leading-[1.5] whitespace-pre-wrap [word-break:break-word]">
                          {text}
                        </pre>
                      ) : (
                        <p className="px-12 py-16 text-muted">
                          {text === undefined ? 'Loading…' : 'No preview for this kind of file.'}
                        </p>
                      )}
                      <div className="flex shrink-0 items-center gap-8 border-t py-8 pr-8 pl-12 text-sm text-muted">
                        <span className="min-w-0 flex-1 truncate">
                          {mimeType} · {formatBytes(size)}
                          {typeof text === 'string' &&
                            size > MAX_PREVIEW_BYTES &&
                            ` · showing the first ${formatBytes(MAX_PREVIEW_BYTES)}`}
                        </span>
                        <a
                          href={url}
                          download={name}
                          className="flex h-24 items-center rounded border bg-raised px-8 text-text shadow-raised hover:bg-hover active:shadow-sunken"
                        >
                          Download
                        </a>
                      </div>
                    </>
                  )}
                </m.div>
              </Dialog.Content>
            </Dialog.Portal>
          )}
        </AnimatePresence>
      </Dialog.Root>
      {pin && (
        <Hint text={pinHint}>
          <button
            className={FILE_ACTION}
            disabled={!connected}
            aria-label={pin === 'pinned' ? `Unpin ${name}` : `Pin ${name}`}
            onClick={toggle}
          >
            {pin === 'pinned' ? 'Unpin' : 'Pin'}
          </button>
        </Hint>
      )}
    </>
  )
  return (
    <div className="group/file relative">
      <div className={`${FILE_CHIP} bg-panel py-8 shadow-raised`}>
        <FileLabel name={name} size={size} actions={<span className={`relative z-1 -ml-6 flex gap-4 ${REVEAL}`}>{actions}</span>} />
      </div>
      {pin === 'pinned' && <PinnedBadge />}
    </div>
  )
}

function PinnedBadge() {
  return (
    <Hint text="Pinned to this chat's context">
      <span
        className="absolute -top-6 -left-6 grid size-18 place-items-center rounded-full bg-accent text-on-accent"
        role="img"
        aria-label="Pinned to the context"
      >
        <PinIcon />
      </span>
    </Hint>
  )
}
