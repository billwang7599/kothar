// An extension's live card in the transcript (ExtensionNoteView), such as a research run's progress: drawn by the
// extension as a panel is, asked for when it shows, and asked again whenever the chat's extensions draw, so it updates
// live. Its buttons go back to the extension. While the extension can't draw it (off, or left out of the chat), the
// note's text shows instead.
//
// A click answers at once (INTERACTIONS.md [27]): the card stops taking clicks until the extension's answer, its next
// draw, arrives (the core sends it straight back), so a double click sends once; when that answer changes the card's
// size, as Approve folding a plan, the height springs to the new one and the new content fades in. A failure comes
// back in that same draw, under the button, and the card is as it was.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useReducedMotionConfig } from 'motion/react'
import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'
import type { ClientMessage, NoteViewInfo } from '@kothar/core/shared'
import { ExtensionViewer } from '../extension-viewer.tsx'
import { SPRING, springCss } from '../motion-tokens.ts'
import { PanelIcon, useExtensionIcon } from '../panel-icons.tsx'
import { WAITING_LOOK } from '../shared-classes.ts'
import { noteViewKey, type PanelView } from '../state.ts'
import { watchCardInView } from './cards-in-view.ts'

type Props = {
  chatId: string
  extension: string
  view: { id: string; key: string }
  text: string
  // The note views the chat can draw now; a new list each time the chat's extensions draw.
  offered?: readonly NoteViewInfo[]
  views?: Record<string, PanelView>
  connected: boolean
  send: (m: ClientMessage) => void
  // Drawn bare, with no box or icon, inside something else's row (a rule on the changes line).
  bare?: boolean
}

// The column's full width and left edge, like the tool rows above it (DESIGN.md, Surfaces).
const BOX = 'relative w-full min-w-0 rounded-lg py-10 pr-12 text-left shadow-raised'
const PLAIN = `${BOX} border bg-elevated pl-12`
// While it waits for the user (ExtensionNoteView.waiting) it looks as an approval does. Its edge is 2 px wider, which
// its padding gives back, so nothing in it moves when it's answered.
const ASKING = `${BOX} ${WAITING_LOOK} pl-10`
// The room the corner icon needs beside the card's words. A stack that opens with a line of its own (a status row, a
// title) keeps it on that line only, and everything under it runs to the card's edge; any other view keeps it all down.
const LINES: ExtensionView['type'][] = ['row', 'text', 'heading', 'markdown', 'badge']
const iconRoom = (view?: ExtensionView) =>
  view?.type === 'stack' && !view.maxHeight && !view.group && view.children[0] && LINES.includes(view.children[0].type) ? '[&>*>:first-child]:pr-28' : 'pr-28'
// How long a click waits for its answer before the card takes clicks again anyway (the core never answered).
export const PENDING_MS = 8000
// A size change this soon after a click is that click's answer, and folds; later ones (a step ticked) don't.
const SETTLE_MS = 4000
const CONTENT_FADE_MS = 120
// The layout spring's CSS curve, worked out the first time a card resizes.
let layoutCurve: ReturnType<typeof springCss> | undefined

export function NoteView({ chatId, extension, view, text, offered, views, connected, send, bare = false }: Props) {
  const icon = useExtensionIcon(extension)
  const drawn = offered?.some((v) => v.extension === extension && v.id === view.id) === true
  const { id, key } = view
  const reduce = useReducedMotionConfig() ?? false
  // The draw the card showed when a button was clicked: until a newer one arrives, it waits for the answer.
  const [pending, setPending] = useState<{ shown: PanelView | undefined } | null>(null)
  const sentFor = useRef<{ shown: PanelView | undefined } | null>(null)
  const clickedAt = useRef(0)
  const lastHeight = useRef(0)
  const reduceNow = useRef(reduce)
  // oxlint-disable-next-line react/refs -- read in the size observer, which runs outside render
  reduceNow.current = reduce
  useEffect(() => {
    if (drawn && connected) send({ type: 'extension.noteView.get', chatId, extension, noteView: id, key })
    // offered is a new list each time the chat's extensions draw (host.refresh), so the card draws again then.
  }, [drawn, connected, chatId, extension, id, key, send, offered])
  // The box and its content: when the content's height changes in answer to a click, the box springs from the old
  // height to the new one (Motion's domAnimation has no layout animations, so it's measured here). The new content is
  // measured as it lands (a MutationObserver, before the browser lays the frame out), so the spring holds the old
  // height from that first layout on. Started from the ResizeObserver instead, it changed the chat's row heights while
  // the browser was still reporting sizes: Safari's "ResizeObserver loop" error on every Approve. The ResizeObserver
  // still catches a change no mutation made (a picture loading in), a frame late as before.
  const watchSize = useCallback((content: HTMLDivElement | null) => {
    if (!content || typeof ResizeObserver === 'undefined') return
    const box = content.parentElement as HTMLElement
    lastHeight.current = content.offsetHeight
    const resized = () => {
      const before = lastHeight.current
      const after = content.offsetHeight
      lastHeight.current = after
      clickedAt.current = 0
      if (reduceNow.current || !box.isConnected) return
      const frame = box.offsetHeight - after
      box.style.overflow = 'hidden'
      // The layout spring as CSS (Web Animations), so Motion's whole animate() stays out of the launch code.
      layoutCurve ??= springCss(SPRING.layout)
      const slide = box.animate?.([{ height: `${before + frame}px` }, { height: `${after + frame}px` }], { duration: layoutCurve.ms, easing: layoutCurve.easing })
      const settle = () => {
        box.style.overflow = ''
      }
      if (slide) void slide.finished.then(settle, settle)
      else settle()
      content.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: CONTENT_FADE_MS, easing: 'ease-out' })
    }
    // Only a click's answer is measured: otherwise neither observer reads a height it doesn't need.
    const answered = () => clickedAt.current !== 0 && performance.now() - clickedAt.current < SETTLE_MS
    const changed = () => Math.abs(content.offsetHeight - lastHeight.current) >= 2
    const mutations = new MutationObserver(() => {
      if (answered() && changed()) resized()
    })
    mutations.observe(content, { childList: true, subtree: true, characterData: true, attributes: true })
    const sizes = new ResizeObserver(() => {
      if (answered() && changed()) resized()
      else lastHeight.current = content.offsetHeight
    })
    sizes.observe(content)
    return () => {
      mutations.disconnect()
      sizes.disconnect()
    }
  }, [])
  // Whether the card is on screen, for what repeats it below the transcript (Plan's bar) to step aside meanwhile.
  const watchInView = useCallback((card: HTMLDivElement | null) => watchCardInView(chatId, extension, id, key)(card), [chatId, extension, id, key])
  const shown = views?.[noteViewKey(chatId, extension, id, key)]
  const asks = drawn && shown?.waiting === true
  const box = bare ? 'min-w-0 flex-1 text-left' : asks ? ASKING : PLAIN
  if (!drawn) {
    return (
      <div ref={watchInView} className={`${box} text-sm text-muted`} data-note-view={`${extension}:${id}`}>
        {text}
      </div>
    )
  }
  // Waiting while no newer draw has come since the click; derived here, so the answer ends it in the same render.
  const waiting = pending !== null && pending.shown === shown
  const act = (action: ExtensionAction) => {
    // The ref too, for a second click that lands before the first one's render.
    if (waiting || sentFor.current?.shown === shown) return
    const click = { shown }
    sentFor.current = click
    setPending(click)
    clickedAt.current = performance.now()
    send({ type: 'extension.noteView.action', chatId, extension, noteView: id, key, action })
    // The answer normally comes in a frame or two; if the core never sends one, the card takes clicks again.
    setTimeout(() => {
      if (sentFor.current !== click) return
      sentFor.current = null
      setPending((now) => (now === click ? null : now))
    }, PENDING_MS)
  }
  return (
    <div
      ref={watchInView}
      className={box}
      data-note-view={`${extension}:${id}`}
      data-asks={asks || undefined}
      {...(waiting && { inert: true, 'aria-busy': true, 'data-pending': '' })}
    >
      {/* The extension's icon sits small in the top right corner, so the body starts at the card's left edge, as the
          tool rows' text does, instead of indented past it. */}
      {icon && !bare && (
        <span aria-hidden="true" className="absolute top-10 right-10 grid size-20 place-items-center text-faint" data-card-icon={icon}>
          <PanelIcon icon={icon} title={extension} />
        </span>
      )}
      <div ref={watchSize} className={`note-view-body flex min-w-0 flex-col ${icon && !bare ? iconRoom(shown?.view) : ''}`}>
        <ExtensionViewer
          view={shown?.view}
          error={shown?.error}
          act={act}
          extension={extension}
          chatCard={!bare}
          retry={() => send({ type: 'extension.noteView.get', chatId, extension, noteView: id, key })}
        />
      </div>
    </div>
  )
}
