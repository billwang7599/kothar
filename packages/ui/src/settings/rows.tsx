// What every Settings page is built from: a row (label left, control right), a titled section, the collapsed More
// part each page keeps its rarely needed settings in, and plain text with its links made clickable.
import { Children, Fragment, isValidElement, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { useReducedMotionConfig } from 'motion/react'
import { InfoIcon } from '../line-icons.tsx'
import { Chevron, EASE_OUT, GROUP, Hint, MOTION, TRANSITION } from '../controls.tsx'

/** Hints stay one short line; anything longer goes under ⓘ (`more`). The guard test holds every page to this. */
export const HINT_MAX = 100

/** The rest of an explanation, on hover or focus of a small ⓘ after the one-line hint. */
export function More({ text, joined }: { text: ReactNode; joined?: boolean }) {
  // The word joiner keeps the ⓘ on the line of the text before it where it can (WithMore's no-wrap span does it for sure,
  // and needs no joiner, `joined`). Its box is one line of the text tall and sits at the line's top, so a row with an ⓘ
  // is exactly as tall as one without.
  return (
    <>
      {!joined && '\u2060'}
      <Hint text={text}>
        <button
          type="button"
          aria-label="More about this"
          className="ml-4 inline-flex h-[1lh] w-16 cursor-help items-center justify-center rounded-full align-top text-faint hover:text-text focus-visible:outline-offset-1"
          data-row-more
        >
          <InfoIcon size={13} strokeWidth={1.75} />
        </button>
      </Hint>
    </>
  )
}

/**
 * Text that ends in an ⓘ: the last word and the ⓘ sit in one no-wrap span, so on a narrow page the ⓘ moves to the
 * next line with that word and never stands on a line of its own (DESIGN.md → Hints). The word joiner in More alone
 * isn't enough: Chrome still breaks before the ⓘ's button. Text that ends in an element of its own (not a string, even
 * inside a fragment) can't be split, so it keeps just the joiner.
 */
export function WithMore({ text, more }: { text: ReactNode; more?: ReactNode }) {
  if (!more) return <>{text}</>
  const joined = joinLast(text, <More text={more} joined />)
  return joined === undefined ? <>{text}<More text={more} /></> : <>{joined}</>
}

// The text with its last word and `tail` in one no-wrap span, looking through arrays and fragments for the last string;
// undefined when the text ends in anything else (an element of its own).
function joinLast(text: ReactNode, tail: ReactNode): ReactNode | undefined {
  if (typeof text === 'string') {
    const trimmed = text.trimEnd()
    const last = Math.max(trimmed.search(/\S+$/), 0)
    return (
      <>
        {trimmed.slice(0, last)}
        <span className="whitespace-nowrap" data-more-join>
          {trimmed.slice(last)}
          {tail}
        </span>
      </>
    )
  }
  if (Array.isArray(text)) {
    const kept = text.filter((child) => child !== null && child !== undefined && child !== false && child !== '')
    if (!kept.length) return undefined
    const end = joinLast(kept[kept.length - 1] as ReactNode, tail)
    return end === undefined ? undefined : <>{Children.toArray(kept.slice(0, -1))}{end}</>
  }
  if (isValidElement<{ children?: ReactNode }>(text) && text.type === Fragment) return joinLast(text.props.children, tail)
  return undefined
}

type RowProps = {
  /** The anchor search and kothar:settings links jump to. */
  id?: string
  name: ReactNode
  /** The explanation: one short muted line under the name (after the description). */
  hint?: ReactNode
  /** The rest of the explanation, behind a small ⓘ after the hint. */
  more?: ReactNode
  /** One muted line under the name: a value or status, not an explanation. */
  description?: ReactNode
  children?: ReactNode
  below?: ReactNode
  /**
   * A control that needs room, such as a slider: on a narrow page (under 600 px, the page body's SETTINGS_BODY container)
   * it takes a line of its own under the name instead of squeezing the name into a narrow column.
   */
  wide?: boolean
}

/** The container Settings' page body is, so a row can lay out by the page's width, not the window's. */
export const SETTINGS_BODY = '@container/settings'

/**
 * A Settings row's padding above and below (DESIGN.md → Whitespace, Settings): 12, the same as a card's sides (GROUP),
 * so a row's text sits as far from its card's edge as from the rows around it. Every row in a Settings card uses it.
 */
export const SETTING_ROW_Y = 'py-12'

// Only a row's switch turns its setting on or off: a click on its name or description does nothing, so reading or
// selecting a row's text never changes it.
export function SettingRow({ id, name, hint, more, description, children, below, wide }: RowProps) {
  return (
    <div id={id} className={`flex scroll-mt-12 flex-wrap items-center gap-x-16 gap-y-6 rounded-sm ${SETTING_ROW_Y} transition-[background-color,box-shadow] not-first:border-t`}>
      <div className="flex min-w-[min(180px,100%)] flex-1 flex-col gap-2 wrap-break-word" data-row-name>
        {name}
        {/* With no hint, the ⓘ ends the description's line instead of sitting alone on a line of its own. */}
        {description && (
          <div className="text-sm text-muted" data-row-description>
            <WithMore text={description} more={hint ? undefined : more} />
          </div>
        )}
        {(hint || (more && !description)) && (
          <div className="text-sm text-muted">
            {hint ? (
              <span data-row-hint>
                <WithMore text={hint} more={more} />
              </span>
            ) : (
              more && <More text={more} />
            )}
          </div>
        )}
      </div>
      {children && (
        <div
          data-row-controls
          className={`flex max-w-full min-w-0 flex-wrap items-center justify-end gap-6 ${wide ? '@max-[600px]/settings:basis-full @max-[600px]/settings:justify-start' : ''}`}
        >
          {children}
        </div>
      )}
      {below && <div className="min-w-0 basis-full">{below}</div>}
    </div>
  )
}

type SectionProps = {
  id?: string
  /** None for a page's first section that would only repeat the page's own title (Engines on Engines). */
  title?: ReactNode
  /** One short line under the title. */
  hint?: ReactNode
  /** The rest of the explanation, behind a small ⓘ after the hint. */
  more?: ReactNode
  /** Controls at the right of the title, such as Reset to defaults. Small ghost buttons are pulled out by their own padding (-mx-8), so their words end at the card's edge. */
  action?: ReactNode
  /** Children drawn as they are, not in a card (lists and editors with their own layout). */
  plain?: boolean
  children: ReactNode
}

/** A titled part of a page; its rows sit in one card. */
export function Section({ id, title, hint, more, action, plain, children }: SectionProps) {
  return (
    <section id={id} aria-label={!plain && typeof title === 'string' ? title : undefined} className="flex scroll-mt-12 flex-col rounded pt-20 transition-colors first:pt-0">
      {/* As tall as a button (h-control), so a heading with an action and one without sit the same height above. */}
      {(title || action) && (
        <div className={`flex min-h-control flex-wrap items-center gap-8 ${hint || more ? 'pb-4' : 'pb-8'}`}>
          {/* A mono kicker, like the website's section labels. */}
          <h3 className="min-w-0 flex-1 label-k text-muted">{title}</h3>
          {action}
        </div>
      )}
      {(hint || more) && (
        <p className="pb-8 text-sm text-muted">
          {hint ? (
            <span data-section-hint>
              <WithMore text={hint} more={more} />
            </span>
          ) : (
            more && <More text={more} />
          )}
        </p>
      )}
      {plain ? children : <div className={GROUP}>{children}</div>}
    </section>
  )
}

/**
 * A fold's heading that spans its card (GROUP), edge to edge: its focus ring runs just inside the card's own edge and
 * takes its corners, instead of a box around the words. On a details with the `group/fold` class.
 */
export const FOLD_FOCUS = 'focus-visible:-outline-offset-2 group-first/fold:rounded-t-lg group-[:last-child:not([open])]/fold:rounded-b-lg'

// Taller than this, a fold opens and shuts at once: that far, a glide is a blur (INTERACTIONS.md [08]).
const GLIDE_MAX_PX = 600
const SHUT = { ...MOTION.collapse.initial, height: '0px' }
const OPEN = { ...SHUT, opacity: 1 }

/**
 * Opens and shuts a box with every fold's glide (MOTION.collapse), for the user's own click only: search, a link and the
 * browser's find open one at once, as they scroll to what's in it right after. At rest the box has its own height, so
 * those keep working. set shows or hides it, drawn by the time it returns. closing: it's on its way shut, still shown.
 */
export function useGlide() {
  const still = useReducedMotionConfig()
  const going = useRef<{ glide: Animation; closing: boolean } | null>(null)
  const [closing, setClosing] = useState(false)
  const toggle = (box: HTMLElement, open: boolean, set: (open: boolean) => void) => {
    const now = going.current
    if (now) {
      now.closing = !now.closing
      setClosing(now.closing)
      now.glide.reverse()
      return
    }
    if (!open) set(true)
    const height = box.offsetHeight
    if (still || !box.animate || height > GLIDE_MAX_PX) {
      if (open) set(false)
      return
    }
    const glide = box.animate([SHUT, { ...OPEN, height: `${height}px` }], {
      duration: TRANSITION.duration! * 1000,
      easing: `cubic-bezier(${EASE_OUT.join(', ')})`,
      direction: open ? 'reverse' : 'normal',
      fill: 'both',
    })
    const run = (going.current = { glide, closing: open })
    setClosing(open)
    glide.onfinish = () => {
      going.current = null
      if (run.closing) set(false)
      glide.cancel()
      setClosing(false)
    }
  }
  return { closing, toggle }
}

/** useGlide for a native details, whose content is its last child, one box. The browser's find still opens it. */
export function useFoldGlide() {
  const { closing, toggle } = useGlide()
  const onClick = (e: MouseEvent<HTMLDetailsElement>) => {
    const details = e.currentTarget
    // Not a click on something in the summary that keeps the fold (a switch), nor on a fold inside this one.
    if (e.defaultPrevented || (e.target as Element).closest('summary')?.parentElement !== details) return
    e.preventDefault()
    toggle(details.lastElementChild as HTMLElement, details.open, (open) => void (details.open = open))
  }
  return { closing, onClick }
}

const advancedKey = (page: string) => `kothar.settings.advanced.${page}`

/**
 * More: the page's rarely needed settings, folded away. Called Advanced until 0.6.3, a name kept in the code, in what it
 * remembers and in the extension API (`advanced: true`). Closed by default; it remembers being opened or closed per page.
 * Search and kothar:settings links open it (revealSetting) without changing what it remembers.
 */
export function Advanced({ page, note, children }: { page: string; note?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(() => localStorage.getItem(advancedKey(page)) === 'true')
  const { closing, onClick } = useFoldGlide()
  return (
    <details
      onClick={onClick}
      className="mt-20 border-t pt-12"
      data-advanced={page}
      open={open}
      onToggle={(e) => {
        const details = e.currentTarget
        if (details.open === open) return
        setOpen(details.open)
        if ('revealed' in details.dataset) delete details.dataset.revealed
        else localStorage.setItem(advancedKey(page), String(details.open))
      }}
    >
      {/* The group is the line, not the fold: its › turns alone, not those of the folds inside. */}
      <summary className="group flex w-fit cursor-pointer list-none items-center gap-6 text-sm text-muted hover:text-text" data-open={(open && !closing) || undefined}>
        <Chevron />
        More
        {note && <span className="text-faint">{note}</span>}
      </summary>
      <div>
        <div className="flex flex-col pt-12">{children}</div>
      </div>
    </details>
  )
}

/** One quiet line (a ›, then summary) that opens what's under it; its › turns alone, not those of folds inside it. */
export function Fold({ summary, className = '', children, ...data }: { summary: ReactNode; className?: string; children: ReactNode; [key: `data-${string}`]: string }) {
  const [open, setOpen] = useState(false)
  const { closing, onClick } = useFoldGlide()
  return (
    <details className={className} open={open} onClick={onClick} onToggle={(e) => setOpen(e.currentTarget.open)} {...data}>
      <summary className="group flex w-fit max-w-full cursor-pointer list-none items-center gap-6 py-2 text-sm text-muted hover:text-text" data-open={(open && !closing) || undefined}>
        <Chevron />
        {summary}
      </summary>
      <div className="flow-root">{children}</div>
    </details>
  )
}

// An extension's text is plain; its web addresses become links.
export const linked = (text: string) =>
  text.split(/(https:\/\/[^\s)]*[^\s).,;:])/).map((part, i) =>
    i % 2 ? (
      <a key={i} className="text-accent underline" href={part} target="_blank" rel="noreferrer">
        {part}
      </a>
    ) : (
      part
    ),
  )
