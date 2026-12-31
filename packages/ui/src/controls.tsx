import {
  Activity,
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type CSSProperties,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react'
import { createPortal, flushSync } from 'react-dom'
import { AnimatePresence, m, useIsPresent, useReducedMotionConfig, type Transition } from 'motion/react'
import { AlertDialog, Select as SelectPrimitive, Switch as SwitchPrimitive, Tooltip } from 'radix-ui'
import { formatBinding, useBindings } from './shortcuts.ts'
import { useSheet } from './sheet.ts'
import { GLIDE_ROW, HoverGlide } from './hover-glide.tsx'
import { EASE_OUT, SPRING } from './motion-tokens.ts'
import { barFill } from './usage-limits.ts'
import { canReturnTo, focusOpenComposer } from './composer-focus.ts'
import { LineIcon } from './line-icon.tsx'
import { KEY_LABEL } from './shared-classes.ts'

const TOAST_MS = 6_000
const LONG_TOAST_MS = 10_000
const TOAST_GRACE_MS = 2_000
export const COPIED_MS = 1_500
export { EASE_OUT, SPRING } from './motion-tokens.ts'

export const TRANSITION: Transition = { duration: 0.22, ease: EASE_OUT }
const STILL: Transition = { duration: 0 }
/** The app's default transition: none with reduced motion on. One object per mode, so it never changes identity. */
export const motionTransition = (reduced: boolean | null): Transition => (reduced ? STILL : TRANSITION)

export const MOTION = {
  fade: { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } },
  pop: { initial: { opacity: 0, scale: 0.97 }, animate: { opacity: 1, scale: 1 }, exit: { opacity: 0, scale: 0.97 } },
  rise: { initial: { opacity: 0, y: 6 }, animate: { opacity: 1, y: 0 } },
  // Menus and tooltips open dozens of times a day, so they just appear: at most a --quick (80 ms) fade, never a rise
  // (INTERACTIONS.md [07]).
  menu: { initial: { opacity: 0 }, animate: { opacity: 1 }, transition: { duration: 0.08, ease: EASE_OUT } },
  // Popups and dialogs (Settings, the Marketplace, an extension's popup, a confirm) and their scrim: a 120 ms fade in, no
  // scale, and no exit, so closing is instant (DESIGN.md → Motion). With an exit, an Esc pressed while one animated out
  // went to the leaving dialog and was lost.
  popup: { initial: { opacity: 0 }, animate: { opacity: 1 }, transition: { duration: 0.12, ease: EASE_OUT } },
  // Overflow is hidden only while animating, so focus rings and a toast's shadow aren't clipped once open. The open state
  // names overflow too: Motion paints a transitionEnd value only if it already tracks that value, and without it the box
  // stayed clipped until something else redrew it (collapse-unclips.test.tsx).
  collapse: {
    initial: { height: 0, opacity: 0, overflow: 'hidden' },
    animate: { height: 'auto', opacity: 1, overflow: 'hidden', transitionEnd: { overflow: 'visible' } },
    exit: { height: 0, opacity: 0, overflow: 'hidden' },
  },
} as const

// Open, and never clipped again: a list drawn while it's away (KeptSheet) has its rows' effects started afresh each time
// it shows, and Motion then ran the way in's `overflow: hidden` over again, cutting a phone's finger areas meanwhile.
const COLLAPSE_OPEN = { height: 'auto', opacity: 1, overflow: 'visible' }
/** MOTION.collapse for a row of a list, which grows in only when it's new (`enters`). */
export function useCollapse(enters: boolean) {
  const present = useIsPresent()
  const [entered, setEntered] = useState(!enters)
  // On its way out, and back again before it's gone: it grows in as a new one does.
  if (!present && entered) setEntered(false)
  return {
    initial: enters && MOTION.collapse.initial,
    animate: entered ? COLLAPSE_OPEN : MOTION.collapse.animate,
    exit: MOTION.collapse.exit,
    onAnimationComplete: () => present && setEntered(true),
  }
}

type Side = 'left' | 'right'
// A sheet slides by transform, which the browser runs off the main thread and, on an iPhone, at the screen's full rate;
// a width is laid out again every frame, at 60 at most (DESIGN.md → Motion). Gone once open, so nothing inside sits in a
// transformed box.
const sheetAway = (side: Side) => ({ transform: `translateX(${side === 'left' ? -100 : 100}%)` })
const SHEET_IN = { transform: 'translateX(0%)', transitionEnd: { transform: 'none' } }
const peekRoom = ({ top, width }: { top: number; width: number }) => ({ marginTop: top, marginRight: -width, width: 'auto', overflow: 'visible' })
const sheetProps = (side: Side, open: boolean) => ({
  role: 'dialog',
  'aria-modal': true,
  'aria-label': side === 'left' ? 'Left sidebar' : 'Right sidebar',
  'data-sheet': '',
  'data-state': open ? 'open' : 'closed',
})

type SidePanelProps = {
  side: Side
  overlay: boolean
  /** The closed left sidebar floating over the chat under the mouse (edge-peek.tsx): how far down it starts, and its width. */
  peek?: { top: number; width: number }
  /** Opened as a sheet from a peek: it's already out, so it doesn't slide in again. */
  inPlace?: boolean
  children: ReactNode
}

/** A sidebar beside the chat, or, with `overlay`, over it as a modal sheet (sheet.ts). */
export function SidePanel({ side, overlay, peek, inPlace, children }: SidePanelProps) {
  const ref = useRef<HTMLDivElement>(null)
  const present = useIsPresent()
  useSheet(ref, overlay && present)
  // Above the chat header's panel toggles (z-20, so they stay clickable over the backdrop): the open sheet covers them.
  const sheet = `absolute inset-y-0 z-30 shadow-overlay ${side === 'left' ? 'left-0' : 'right-0'}`
  // A peek is out of the row, so the chat never moves for it. Pinned, the same panel joins the row with a margin that
  // takes back its width, which then opens: the panel stays put, over the chat until the chat has made room.
  const [pin, setPin] = useState<'never' | 'over' | 'done'>('never')
  if (peek && pin !== 'over') setPin('over')
  const docked = `shrink-0 transition-[box-shadow] duration-(--base) motion-reduce:transition-none ${pin === 'over' ? 'relative z-30' : ''}`
  const position = overlay ? sheet : peek ? `${sheet} ${present ? '' : 'pointer-events-none'}` : docked
  return (
    <m.div
      // A sheet and a docked sidebar move by different values, so one never turns into the other midway.
      key={overlay ? 'sheet' : 'docked'}
      ref={ref}
      className={`flex ${position}`}
      {...(peek ? { 'data-peek': '' } : { 'data-side-panel': side })}
      onAnimationComplete={() => !peek && pin === 'over' && setPin('done')}
      {...(overlay
        ? { initial: !inPlace && sheetAway(side), animate: SHEET_IN, exit: sheetAway(side), ...sheetProps(side, present) }
        : peek
          ? {
              initial: { ...sheetAway(side), ...peekRoom(peek) },
              animate: { ...SHEET_IN, ...peekRoom(peek) },
              exit: sheetAway(side),
            }
          : {
              // Clipped only while sliding, so a resize handle can reach past the edge once open.
              initial: { width: 0, overflow: 'hidden' },
              animate: {
                ...(pin !== 'never' && { ...SHEET_IN, marginTop: 0, marginRight: 0 }),
                width: 'auto',
                overflow: 'hidden',
                transitionEnd: { overflow: 'visible', ...(pin !== 'never' && SHEET_IN.transitionEnd) },
              },
              exit: { width: 0, overflow: 'hidden' },
            })}
    >
      {children}
    </m.div>
  )
}

/**
 * A phone's spaces list: a sheet over the whole window, drawn ahead while the window is idle and kept while it's away
 * (React's Activity: out of sight, its effects off, its updates left for idle time). Drawn as it was opened, all its
 * rows held up the first frame of the slide, or of the finger's swipe, by up to a third of a second on a phone.
 */
export function KeptSheet({ side, open, children }: { side: Side; open: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [away, setAway] = useState(!open)
  if (open && away) setAway(false)
  const shown = open || !away
  // As it was while it slides away: a tap on a space has that space to draw first, and the list's new selected row can
  // wait until nobody sees it.
  const drawn = useRef(children)
  // oxlint-disable-next-line react/refs -- the last children drawn, swapped during render except while it slides away
  if (open || away) drawn.current = children
  useSheet(ref, open)
  return (
    <m.div
      ref={ref}
      className={`absolute inset-0 z-30 shadow-overlay ${shown ? 'flex' : 'hidden'}`}
      initial={false}
      animate={open ? SHEET_IN : sheetAway(side)}
      onAnimationComplete={() => setAway(!open)}
      {...(shown && { 'data-side-panel': side, ...sheetProps(side, open) })}
    >
      {/* oxlint-disable-next-line react/refs -- see above */}
      <Activity mode={shown ? 'visible' : 'hidden'}>{drawn.current}</Activity>
    </m.div>
  )
}

export function useSettled(ready = true) {
  const settled = useRef(false)
  useEffect(() => {
    if (ready) settled.current = true
  }, [ready])
  return settled
}

export const CHAT_NOUN = { one: 'space', many: 'spaces' }

// Radix Select hands focus back as :focus-visible even after a click, so hints track the last input instead.
let typing = false
// Whether the key being pressed is one the user moves focus with (Tab, the arrows, Home and End). A hint opens on focus
// only then: focus a view moves by itself, such as a sidebar putting it on its first tab as it opens, shows no tooltip
// at once; that one waits for the pointer, like any other (HINT_DELAY_MS).
let navigating = false
const NAVIGATION_KEYS = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'])
if (typeof document !== 'undefined') {
  document.addEventListener(
    'keydown',
    (e) => {
      typing = true
      navigating = NAVIGATION_KEYS.has(e.key)
    },
    true,
  )
  document.addEventListener('keyup', () => (navigating = false), true)
  document.addEventListener(
    'pointerdown',
    () => {
      typing = false
      navigating = false
    },
    true,
  )
}

/**
 * Puts focus back on `el` once a popup or dialog closes. Browsers ring an element focused from code whenever focus was
 * in a text field before, so after a click the Inbox button came back wearing a heavy ring. After a click the focus
 * comes back quiet (no ring) until a key is pressed on it; after a key it rings as usual (styles.css, data-quiet-focus).
 */
export function returnFocus(el: HTMLElement | null | undefined) {
  if (!el) return
  if (!typing) {
    el.dataset.quietFocus = ''
    const clear = () => {
      delete el.dataset.quietFocus
      el.removeEventListener('blur', clear)
      el.removeEventListener('keydown', clear)
    }
    el.addEventListener('blur', clear)
    el.addEventListener('keydown', clear)
  }
  el.focus()
}

/**
 * A count on an icon button's top-right corner, such as the Inbox's cards waiting or a tab's. It's the button's last
 * child or its sibling inside a `relative` box, and is drawn above the button and its focus ring, never under them. Its
 * ring is the colour of the surface behind the button (`on`), so it reads as cut out of the corner.
 */
export function CountBadge({ count, on = 'bg', ...rest }: { count: number; on?: 'bg' | 'panel' } & ComponentProps<'span'>) {
  if (!count) return null
  return (
    <span
      aria-hidden="true"
      {...rest}
      className={`pointer-events-none absolute -top-4 -right-4 z-10 min-w-14 rounded-full bg-amber px-3 text-center text-[10px] leading-[14px] font-semibold text-bg tabular-nums ring-2 ${on === 'panel' ? 'ring-panel' : 'ring-bg'}`}
    >
      {count > 99 ? '99+' : count}
    </span>
  )
}

type HintProps = Omit<ComponentProps<typeof Tooltip.Trigger>, 'asChild'> & {
  text?: ReactNode
  side?: 'top' | 'right' | 'bottom' | 'left'
  align?: 'start' | 'center' | 'end'
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** Shows only while the trigger's text, or text inside it, is cut off by truncation or a line clamp. */
  whenCut?: boolean
  children: ReactElement
}

/**
 * Whether el, or an element inside it that clips its overflow, has more text than it shows. Text only for screen
 * readers (sr-only, clipped to a pixel on purpose) isn't cut.
 */
export function isCut(el: Element | null) {
  if (!el) return false
  return [el, ...el.querySelectorAll('*')].some(
    (e) =>
      e instanceof HTMLElement &&
      !e.classList.contains('sr-only') &&
      getComputedStyle(e).overflowX !== 'visible' &&
      (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1),
  )
}

// Moving from one tooltip to the next glides one box into the other instead of blinking. A closing tooltip leaves a
// copy of itself (a "ghost": a plain node, not a tooltip, hidden from screen readers) for GLIDE_GRACE_MS while the
// pointer crosses the gap to the next trigger, which Radix opens at once inside the Provider's skip-delay window. The
// next tooltip starts at the old box's place and size and glides to its own over GLIDE_MS, its text fading in over the second half, and
// the ghost goes the moment it shows. With no next one the ghost fades. A click or key closes at once, and reduced
// motion swaps them with no glide and no ghost (DESIGN.md, Motion). The ghost is a copy, not the closing tooltip kept
// mounted: a mounted Radix tooltip closes itself again when the next one opens, which restarts the skip delay.
export const GLIDE_MS = 150
const GLIDE_GRACE_MS = 120
const GLIDE_FADE_MS = 100
const GLIDE_EASE = `cubic-bezier(${EASE_OUT.join(', ')})`

const bubbles = {
  /** Tooltips open now. */
  open: 0,
  /** Where the last tooltip to open showed, so the next one can start there. */
  last: null as DOMRect | null,
  ghost: null as HTMLElement | null,
  pressedAt: -Infinity,
  /**
   * How to close each tooltip open now on its own (not one its caller holds open), with its trigger: a click or key
   * closes them all. One whose trigger left the page while it showed is still in here, but isn't open.
   */
  closers: new Map<() => void, RefObject<HTMLElement | null>>(),
}
const dropGhost = () => {
  bubbles.ghost?.remove()
  bubbles.ghost = null
}
// What Radix layers an Esc closes: a dialog (popups, Settings, a popover's content) or a menu.
const ESC_LAYER = '[role="dialog"], [role="alertdialog"], [role="menu"], [data-radix-popper-content-wrapper]'
/** The Esc a tooltip took, sent again to where it went once the tooltip's layer has gone (next frame). */
function escapeAgain(e: KeyboardEvent, target: Element) {
  const { key, code, altKey, ctrlKey, metaKey, shiftKey } = e
  requestAnimationFrame(() => {
    if (!target.isConnected) return
    target.dispatchEvent(new KeyboardEvent('keydown', { key, code, altKey, ctrlKey, metaKey, shiftKey, bubbles: true, cancelable: true, composed: true }))
  })
}
if (typeof document !== 'undefined') {
  // A click or key anywhere closes every tooltip at once: one opened by hover stays shut until the pointer leaves its
  // trigger (Radix opens it once per entry), so it never outlives its click, or a shortcut pressed under it, and is
  // never left over a dialog that click or key opened.
  //
  // Esc with a tooltip showing (keyboard focus shows a button's) still closes the popup, menu or dialog under it, as it
  // would with none. A tooltip is a dismissable layer of its own, and Radix listens for Esc only on the top layer, so
  // Esc used to close just the tooltip and leave the popup open. So this Esc goes no further: the tooltips close, and
  // once the layer under them listens again, the same key goes to the same element.
  const press = (e: Event) => {
    bubbles.pressedAt = performance.now()
    dropGhost()
    const open = [...bubbles.closers].flatMap(([close, trigger]) => (trigger.current?.isConnected ? [close] : []))
    bubbles.closers.clear()
    // Only an Esc inside a layer of its own (a popup, dialog or menu) is held back: anywhere else, nothing under the
    // tooltip listens for layers, so the key goes on at once, as before.
    if (open.length && e instanceof KeyboardEvent && e.key === 'Escape' && e.target instanceof Element && e.target.closest(ESC_LAYER)) {
      e.stopImmediatePropagation()
      e.preventDefault()
      flushSync(() => open.forEach((close) => close()))
      escapeAgain(e, e.target)
    } else for (const close of open) close()
  }
  document.addEventListener('pointerdown', press, true)
  document.addEventListener('keydown', press, true)
}

function leaveGhost(el: HTMLElement, rect: DOMRect) {
  dropGhost()
  bubbles.last = rect
  const ghost = el.cloneNode(true) as HTMLElement
  for (const node of [ghost, ...ghost.querySelectorAll('[id], [role]')]) {
    node.removeAttribute('id')
    node.removeAttribute('role')
  }
  ghost.setAttribute('aria-hidden', 'true')
  ghost.dataset.hintGhost = ''
  Object.assign(ghost.style, {
    position: 'fixed',
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    margin: '0',
    transform: 'none',
    opacity: '1',
    visibility: 'visible',
  })
  document.body.append(ghost)
  bubbles.ghost = ghost
  ghost.animate?.([{ opacity: 1 }, { opacity: 0 }], { delay: GLIDE_GRACE_MS, duration: GLIDE_FADE_MS, fill: 'forwards' })
  setTimeout(() => bubbles.ghost === ghost && dropGhost(), GLIDE_GRACE_MS + GLIDE_FADE_MS)
}

// Tooltip.Content's asChild hands its ref, style and data attributes to this box.
type HintBubbleProps = { children: ReactNode; ref?: Ref<HTMLDivElement>; style?: CSSProperties }

function HintBubble({ children, ref, ...radix }: HintBubbleProps) {
  const box = useRef<HTMLDivElement>(null)
  const skin = useRef<HTMLDivElement>(null)
  const words = useRef<HTMLDivElement>(null)
  const setBox = useCallback(
    (el: HTMLDivElement | null) => {
      box.current = el
      if (typeof ref === 'function') ref(el)
      else if (ref) ref.current = el
      // Radix's box around ours lets the pointer through too (see its style below).
      if (el?.parentElement) el.parentElement.style.pointerEvents = 'none'
    },
    [ref],
  )
  const reduce = useReducedMotionConfig() ?? false
  const reduceNow = useRef(reduce)
  reduceNow.current = reduce
  // Decided once, on the first render: whether another tooltip is on screen (open, or its ghost) to glide from.
  const [from] = useState(() => (bubbles.ghost || bubbles.open > 0 ? bubbles.last : null))
  const gliding = from !== null && !reduce

  useLayoutEffect(() => {
    bubbles.open++
    dropGhost()
    let shown: DOMRect | null = null
    // Radix places the box after this effect (a microtask) and before the frame paints, so measure in that frame.
    const frame = requestAnimationFrame(() => {
      const el = box.current
      if (!el) return
      shown = el.getBoundingClientRect()
      bubbles.last = shown
      if (!gliding || !from || typeof el.animate !== 'function') return
      const timing = { duration: GLIDE_MS, easing: GLIDE_EASE }
      el.animate(
        [{ transform: `translate(${from.left - shown.left}px, ${from.top - shown.top}px)` }, { transform: 'translate(0, 0)' }],
        timing,
      )
      skin.current?.animate(
        [
          { width: `${from.width}px`, height: `${from.height}px` },
          { width: `${shown.width}px`, height: `${shown.height}px` },
        ],
        timing,
      )
      // The text waits until the box is halfway to its size, so a longer text never spills past a smaller box.
      words.current?.animate([{ opacity: 0 }, { opacity: 0, offset: 0.5 }, { opacity: 1 }], timing)
    })
    const el = box.current
    return () => {
      cancelAnimationFrame(frame)
      bubbles.open--
      const quick = reduceNow.current || performance.now() - bubbles.pressedAt < 100
      // Measured now if it closes before its first frame.
      const rect = shown ?? (el?.isConnected ? el.getBoundingClientRect() : null)
      if (el && rect && !quick) leaveGhost(el, rect)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per tooltip
  }, [])

  return (
    <m.div
      {...radix}
      ref={setBox}
      // Over an open menu Radix gives a tooltip pointer events back, and it took the tap meant for the menu's row.
      style={{ ...radix.style, pointerEvents: 'none' }}
      data-glide={gliding ? '' : undefined}
      className="pointer-events-none relative z-50 max-w-280 px-8 py-4 text-sm leading-[1.4] text-text"
      initial={gliding || (from && reduce) ? false : MOTION.menu.initial}
      animate={MOTION.menu.animate}
      transition={MOTION.menu.transition}
    >
      {/* The box's face, drawn apart from its text so it can take the old box's size without the text reflowing. */}
      <div ref={skin} className="absolute top-0 left-0 size-full rounded border bg-elevated shadow-floating" />
      {/* Words wrap whole; only one too long for the box, such as a path or a URL, breaks. */}
      <div ref={words} className="relative wrap-break-word">
        {children}
      </div>
    </m.div>
  )
}

// Inside another Radix trigger, nest the Hint in it: wrapped around one, the tooltip's data-state would win.
// Not hoverable: a hoverable tooltip's grace area makes neighbouring triggers ignore the pointer, so the old one stays.
export function Hint({ text, side, align, open, onOpenChange, whenCut, children, onFocus, ...props }: HintProps) {
  const trigger = useRef<HTMLButtonElement>(null)
  // Always controlled, so Radix never flips between controlled and uncontrolled when the text comes and goes: the
  // caller's open when it gives one, else our own. With no text it's shut, and our own forgets it was open.
  const [own, setOwn] = useState(false)
  if (!text && own) setOwn(false)
  const shut = useCallback(() => setOwn(false), [])
  const shown = !!text && (whenCut ? own : (open ?? own))
  // The tooltip's portal and box mount the first time it opens and stay: a closed one renders nothing in them, and
  // every row's icon buttons carry one, so never-hovered ones skip two Presence trees each. Root and Trigger always
  // render, so the trigger itself never remounts (focus, refs and its own state survive the first hover).
  const [used, setUsed] = useState(false)
  if (shown && !used) setUsed(true)
  return (
    <Tooltip.Root
      open={shown}
      onOpenChange={(next) => {
        const showing = !!text && next && (!whenCut || isCut(trigger.current))
        setOwn(showing)
        if (showing) bubbles.closers.set(shut, trigger)
        else bubbles.closers.delete(shut)
        if (!whenCut) onOpenChange?.(next)
      }}
      disableHoverableContent
    >
      <Tooltip.Trigger
        ref={trigger}
        asChild
        data-hint={text && !whenCut ? '' : undefined}
        data-hint-cut={text && whenCut ? '' : undefined}
        {...props}
        onFocus={(e) => {
          onFocus?.(e)
          if (!typing || !navigating) e.preventDefault()
        }}
      >
        {children}
      </Tooltip.Trigger>
      {(used || shown) && (
        <Tooltip.Portal>
          <Tooltip.Content asChild side={side} align={align} sideOffset={6} collisionPadding={8}>
            <HintBubble>{text}</HintBubble>
          </Tooltip.Content>
        </Tooltip.Portal>
      )}
    </Tooltip.Root>
  )
}

type PanelToggleProps = {
  side: 'left' | 'right'
  label: string
  noun: string
  open: boolean
  toggle: () => void
  /** The shortcut action that toggles the same panel, whose keys the tooltip shows. */
  action?: string
  /**
   * On a phone, where the list fills the window, the chat header's left toggle goes back to it: a ‹ named for where it
   * goes ("Spaces"), as a phone's back button is (DESIGN.md → Touch).
   */
  back?: string
}

export function PanelToggle({ side, label, noun, open, toggle, action, back }: PanelToggleProps) {
  const bindings = useBindings()
  const keys = formatBinding((action && bindings[action]) || null)
  if (back)
    return (
      <Button variant="ghost" size="none" className="-ml-4 flex h-32 shrink-0 items-center gap-2 pr-6 pl-2 text-muted touch-hit" aria-label={back} onClick={toggle} data-back>
        <LineIcon width="16" height="16" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M10 3 5 8l5 5" />
        </LineIcon>
      </Button>
    )
  return (
    <Hint
      text={
        <>
          {open ? 'Hide' : 'Show'} {noun}
          {keys && <kbd className={KEY_LABEL}>{keys}</kbd>}
        </>
      }
    >
      <Button
        variant="ghost"
        size="icon"
        className="relative z-20 grid place-items-center aria-expanded:text-text"
        aria-label={label}
        // A disclosure: screen readers say whether the sidebar it shows is open.
        aria-expanded={open}
        onClick={toggle}
        // The mouse resting on it while the sidebar is closed peeks at it (edge-peek.tsx).
        data-peek-toggle={side === 'left' && !open ? '' : undefined}
      >
        <LineIcon className={side === 'left' ? '-scale-x-100' : ''} width="16" height="16" strokeWidth="1">
          <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
          <path d="M10 2.5v11" />
          {open && <path d="M10 2.5h3a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5h-3z" fill="currentColor" />}
        </LineIcon>
      </Button>
    </Hint>
  )
}

const COPY_RESULTS = {
  copied: { text: 'Copied', color: 'text-green' },
  failed: { text: "Couldn't copy", color: 'text-red' },
}
// Shown while its parent is hovered or it has keyboard focus, and always on touch screens.
export const COPY_REVEAL = 'opacity-0 [:hover>&]:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100'

// text: what's copied, or a function giving it as the button is pressed (so it's read as things are then).
// side: where its tooltip (Copy, then Copied) opens; below a reply's Copy, so it never covers the reply's words.
// style: where it sits, when that depends on the device (a code block's corner on a touch screen).
type CopyButtonProps = { text: string | (() => string); label: string; className?: string; side?: 'top' | 'bottom'; style?: CSSProperties }

/** Copy, as a quiet 24 px icon that takes a finger's 44 px on a touch screen (touch-hit). */
export function CopyButton({ text, label, className = '', side, style }: CopyButtonProps) {
  const [result, setResult] = useState<keyof typeof COPY_RESULTS>()
  const [hovered, setHovered] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const copy = async () => {
    let copied = true
    try {
      await navigator.clipboard.writeText(typeof text === 'function' ? text() : text)
    } catch {
      copied = false
    }
    setResult(copied ? 'copied' : 'failed')
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setResult(undefined), COPIED_MS)
  }
  return (
    <Hint text={result ? COPY_RESULTS[result].text : 'Copy'} side={side} open={!!result || hovered} onOpenChange={setHovered}>
      <button
        className={`grid size-24 shrink-0 place-items-center rounded text-muted transition-[opacity,background-color,color] duration-150 hover:bg-wash hover:text-text touch-hit ${result ? '' : COPY_REVEAL} ${className}`}
        aria-label={result ? COPY_RESULTS[result].text : label}
        style={style}
        onClick={copy}
      >
        <LineIcon className={result && COPY_RESULTS[result].color}>
          {result === 'copied' ? (
            <path d="M3 8.5 6.5 12 13 4.5" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          ) : (
            <g strokeWidth="1.4">
              <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
              <path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" />
            </g>
          )}
        </LineIcon>
      </button>
    </Hint>
  )
}

type CopyBlockProps = { text: string; label: string; className?: string; children: ReactNode }

export function CopyBlock({ text, label, className = '', children }: CopyBlockProps) {
  return (
    <div className={`relative ${className}`}>
      {text && (
        <CopyButton text={text} label={label} className="absolute top-6 right-6 border bg-elevated shadow-floating" />
      )}
      {children}
    </div>
  )
}

/**
 * For a block that scrolls sideways: marks it data-fade-start or data-fade-end while there's more to see on that side
 * (styles.css fades that edge), and says whether it overflows at all. Give the returned ref to the scrolling element.
 *
 * The ref callback sets everything up once, when the block mounts. Its own scrolling and resizing measure at once (a
 * ResizeObserver reports after layout, so reading sizes there is free). Content can widen without the box resizing,
 * as a streamed line does, so changes inside it measure too, but at most once a frame: while a reply streams, a
 * block's text changes on every chunk, and reading its width each time would make the browser lay the page out again
 * each time.
 */
export function useEdgeFade<T extends HTMLElement>(axis: 'x' | 'y' = 'x') {
  const [overflows, setOverflows] = useState(false)
  // axis 'y': a block that scrolls up and down (with the edge-fade-y class), fading at its top and bottom.
  const ref = useCallback((element: T | null) => {
    if (!element) return
    let frame = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = () => {
      const hidden = axis === 'x' ? element.scrollWidth - element.clientWidth : element.scrollHeight - element.clientHeight
      return { hidden, scrolled: axis === 'x' ? element.scrollLeft : element.scrollTop }
    }
    const write = ({ hidden, scrolled }: ReturnType<typeof read>) => {
      element.toggleAttribute('data-fade-start', hidden > 1 && scrolled > 1)
      element.toggleAttribute('data-fade-end', hidden > 1 && hidden - scrolled > 1)
      setOverflows(hidden > 1)
    }
    const measure = () => {
      frame = 0
      timer = undefined
      write(read())
    }
    // Content changed (a code block streaming in): measured just after the next frame is drawn, when its layout is
    // already done, rather than inside the frame, where reading sizes forced a layout of its own.
    const later = () => {
      frame ||= requestAnimationFrame(() => void (timer ??= setTimeout(measure)))
    }
    element.addEventListener('scroll', measure, { passive: true })
    const resized = fadeObserver()
    fading.set(element, { read, write })
    resized?.observe(element)
    const changed = new MutationObserver(later)
    changed.observe(element, { childList: true, subtree: true, characterData: true })
    return () => {
      element.removeEventListener('scroll', measure)
      resized?.unobserve?.(element)
      fading.delete(element)
      changed.disconnect()
      cancelAnimationFrame(frame)
      clearTimeout(timer)
    }
  }, [axis])
  return [ref, overflows] as const
}

// Every edge-faded block shares one ResizeObserver. It reports once as a block starts, and whenever its box changes
// size, window resizes included. With one observer, the blocks a chat draws at once arrive in one callback, which
// reads all their sizes before marking any of them: a ResizeObserver each had every block read the layout the block
// before it had just changed, a layout of the whole page per block (most of opening a long chat). Made again if
// ResizeObserver itself changes, as tests stub their own.
type Fading = { read: () => { hidden: number; scrolled: number }; write: (at: { hidden: number; scrolled: number }) => void }
const fading = new WeakMap<Element, Fading>()
let fadeObserving: { observer: ResizeObserver; made: typeof ResizeObserver } | undefined
function fadeObserver() {
  if (typeof ResizeObserver === 'undefined') return undefined
  if (fadeObserving?.made !== ResizeObserver) {
    const observer = new ResizeObserver((entries) => {
      const blocks = entries.flatMap(({ target }) => fading.get(target) ?? [])
      const sizes = blocks.map((block) => block.read())
      blocks.forEach((block, i) => block.write(sizes[i]!))
    })
    fadeObserving = { observer, made: ResizeObserver }
  }
  return fadeObserving.observer
}
// Made as the app loads, so it reports before any observer made later: the transcript rows' (chat/row-heights.ts)
// marks rows measured, which lets those off screen skip drawing, and a block read in a row that skips drawing made the
// browser lay that row out just for the read, once per block.
fadeObserver()

/**
 * A card: one thing the user acts on as a unit, lifted off the canvas (DESIGN.md → Surfaces). CARD_LIFT is for a card
 * that's clicked whole: under the pointer it rises 1 px to the floating shadow, and settles back while pressed.
 */
export const CARD = 'rounded-lg border bg-elevated shadow-raised'
export const CARD_LIFT = `${CARD} transition-[background-color,border-color,box-shadow,translate] duration-(--base) hover:-translate-y-px hover:shadow-floating active:translate-y-0 active:shadow-raised active:duration-(--fast) motion-reduce:hover:translate-y-0`

export const GROUP = `flex flex-col px-12 ${CARD}`

// A section label's look, as the sidebar's (Pinned, groups) and Settings' nav draw it; NAV_LABEL adds their spacing.
export const SECTION_LABEL = 'flex items-center gap-6 label-k text-faint'
export const NAV_LABEL = `mx-8 mt-14 mb-4 ${SECTION_LABEL}`

const PRESS = 'enabled:shadow-raised enabled:active:shadow-sunken'
const PRESSABLE = `${PRESS} disabled:text-faint`
const BUTTON_VARIANTS = {
  default: `enabled:bg-raised enabled:hover:bg-hover ${PRESSABLE}`,
  // Disabled, it stays the accent, dimmed, so the default answer still reads as one while it waits (a name to type).
  primary: `enabled:border-accent enabled:bg-accent enabled:text-on-accent enabled:hover:bg-accent-hover ${PRESS} disabled:border-transparent disabled:bg-accent/35 disabled:text-on-accent/80`,
  danger: `enabled:text-red enabled:hover:border-red enabled:hover:bg-red/10 ${PRESSABLE}`,
  // A confirm's destructive answer (Delete, Allow all): filled red, the one loud button in its dialog.
  dangerSolid: `enabled:border-red enabled:bg-red enabled:text-on-accent enabled:hover:bg-red/90 ${PRESSABLE}`,
  ghost: 'border-transparent text-muted enabled:hover:bg-wash enabled:hover:text-text enabled:active:bg-hover',
}
/** The label that's always a ghost button unless a variant is given: backing out never outweighs the answer. */
const CANCEL = 'Cancel'
/**
 * A confirm's way back out. Cancel, unless the answer itself cancels something ("Cancel plan"): two buttons both saying
 * Cancel leave the user guessing which one cancels, so the way out says Go back.
 */
export const backOutLabel = (ok: string | undefined) => (ok && /\bcancel/i.test(ok) ? 'Go back' : CANCEL)
// Full-size buttons keep a key-like press (the press utility), in the same sentence-case text as every other button, so
// a core button and an extension's read the same side by side.
const BUTTON_FACE = 'press font-medium'
// Every other button (ghost, small, icon) has no lift: it darkens one step while held, at once, and fades back over
// --fast (INTERACTIONS.md [03]). Never a scale: text shimmers when scaled.
const PRESS_SMALL = 'transition-[background-color,border-color,color,box-shadow] duration-(--fast) enabled:active:duration-0'
const BUTTON_SIZES = {
  normal: 'h-control px-12',
  small: 'h-24 px-8 text-sm touch-hit',
  // An icon button centres its glyph: preflight makes an svg a block, which would otherwise sit at the left edge.
  // touch-hit: a finger's 44 px around it on a touch screen, with no change to how it looks (styles.css).
  icon: 'grid size-24 place-items-center text-[16px] leading-none touch-hit',
  none: '',
}

type ButtonProps = ComponentProps<'button'> & {
  variant?: keyof typeof BUTTON_VARIANTS
  size?: keyof typeof BUTTON_SIZES
}

export function Button({ variant: given, size = 'normal', className = '', ...props }: ButtonProps) {
  // Cancel is a ghost everywhere (DESIGN.md → Elements today), so no dialog draws it raised beside a lighter answer.
  const variant = given ?? (props.children === CANCEL ? 'ghost' : 'default')
  const face = size === 'normal' && variant !== 'ghost' ? BUTTON_FACE : PRESS_SMALL
  const classes = `rounded border whitespace-nowrap ${face} ${BUTTON_VARIANTS[variant]} ${BUTTON_SIZES[size]} ${className}`
  return <button className={classes} {...props} />
}

const SELECT_TRIGGERS = {
  field: `h-control gap-8 rounded border bg-bg px-8 enabled:hover:bg-raised ${PRESSABLE}`,
  // A borderless chip that never clips its text: a soft fill on hover and while open (the composer's model chip).
  quiet: 'h-26 shrink-0 gap-6 rounded px-8 text-sm text-muted enabled:hover:bg-raised enabled:hover:text-text disabled:text-faint data-[state=open]:bg-raised data-[state=open]:text-text',
  chip: 'h-26 max-w-220 gap-6 rounded border border-transparent pr-6 pl-8 text-sm text-muted enabled:hover:border-border enabled:hover:text-text enabled:hover:shadow-raised disabled:text-faint data-[state=open]:border-border data-[state=open]:text-text max-[900px]:max-w-150',
}

// A searchable list's menu, never taller than the room beside the trigger: its border (2 px), search box (34), one
// engine heading (22) and nine rows (26 each), with half of a tenth row showing so it's plain the list scrolls.
const SEARCH_MAX_H = 'max-h-[min(304px,var(--radix-select-content-available-height))]'

// group: options with one sit under its heading, in the order the groups first appear.
// rowLabel: what its row says under that heading, where the heading names the rest (a model's name without its
// engine). label is still what the trigger shows once it's picked, and what a search matches.
// style: how its row's text looks, such as a font menu showing each font in itself. Such rows are drawn only once
// scrolled to (content-visibility), so a long list loads only the fonts in view.
export type SelectOption = { value: string; label: string; rowLabel?: string; disabled?: boolean; group?: string; style?: CSSProperties }

type SelectProps = {
  label: string
  value: string
  options: SelectOption[]
  onChange: (value: string) => void
  placeholder?: string
  hint?: string
  disabled?: boolean
  variant?: keyof typeof SELECT_TRIGGERS
  /** Extra classes on the trigger, such as how it shrinks in a row. */
  className?: string
  /**
   * For a list that can grow long (models): the menu's height is capped so its rows scroll, and past SEARCH_AFTER
   * options a search box tops it. `label` names the box; `empty` is what shows when nothing matches.
   */
  search?: { label: string; empty: string }
  /** Called as the menu opens, such as to fetch rows only once someone looks (the installed fonts). */
  onOpen?: () => void
  /**
   * What the trigger shows in place of the picked option's label, never cut short (the composer's model chip: the model's
   * name, and its thinking level when not the default).
   */
  face?: ReactNode
  /**
   * Controls under the rows, outside their scroll, so they stay in view (the model menu's thinking level). Tab moves
   * between the rows (or search box) and the footer; inside it, its own keys work.
   */
  footer?: ReactNode
  /** Moves focus on as a pick closes the menu (to the message box, say); false leaves it to the trigger. */
  afterPick?: (value: string) => boolean
}

/** A searchable Select shows its search box only with more options than this; a short list stays as it is. */
export const SEARCH_AFTER = 8

/** Whether an option matches what's typed: every word, anywhere in its label or group, in any case. */
export function optionMatches(option: SelectOption, query: string) {
  const text = `${option.label} ${option.group ?? ''}`.toLowerCase()
  return query.toLowerCase().split(/\s+/).every((word) => text.includes(word))
}

export function Select(props: SelectProps) {
  const { label, value, options, onChange, placeholder, hint, disabled, variant = 'field', className = '', search, onOpen, face, footer, afterPick } = props
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const input = useRef<HTMLInputElement>(null)
  // Radix focuses the checked row as the menu opens (scrolling it into view), and again, or the menu itself, when a search
  // hides or shows it. Focus stays in the search box unless an arrow key or the pointer moved it to a row.
  const toRows = useRef(false)
  const picked = useRef<string>(undefined)
  const pick = (next: string) => {
    picked.current = next
    onChange(next)
  }
  const searching = !!search && options.length > SEARCH_AFTER
  const shown = searching && query.trim() ? options.filter((o) => optionMatches(o, query.trim())) : options
  const find = (text: string) => {
    toRows.current = false
    setQuery(text)
  }
  const setOpenAndReset = (next: boolean) => {
    setOpen(next)
    if (next) {
      picked.current = undefined
      onOpen?.()
    }
    toRows.current = false
    if (!next) setQuery('')
  }
  const firstRow = (content: Element) => content.querySelector<HTMLElement>('[role="option"]:not([data-disabled])')
  const inFooter = (target: EventTarget) => target instanceof Element && target.closest('[data-select-footer]') !== null
  // Tab goes between the rows (or the search box) and the footer: Radix keeps Tab from leaving its menu, so nothing
  // else would reach the footer by keyboard.
  const footerTab = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!footer || e.key !== 'Tab' || e.ctrlKey || e.metaKey || e.altKey) return false
    e.preventDefault()
    e.stopPropagation()
    const content = e.currentTarget
    if (inFooter(e.target)) {
      toRows.current = !searching
      const row = content.querySelector<HTMLElement>('[role="option"][data-state="checked"]') ?? firstRow(content)
      ;(searching ? input.current : row)?.focus({ preventScroll: true })
    } else {
      content.querySelector<HTMLElement>('[data-select-footer] [tabindex="0"], [data-select-footer] button')?.focus()
    }
    return true
  }
  // Without a search box, the menu still needs Tab to reach the footer; a search box's handlers below do that too.
  const footerProps = footer ? { onKeyDownCapture: (e: ReactKeyboardEvent<HTMLDivElement>) => void footerTab(e) } : undefined
  const searchProps = searching && {
    onFocus: (e: ReactFocusEvent<HTMLDivElement>) => {
      if (e.target !== input.current && !toRows.current && !inFooter(e.target)) input.current?.focus({ preventScroll: true })
    },
    onPointerMove: () => (toRows.current = true),
    // A key typed on a row (the pointer focuses rows) searches instead of jumping to a row by its first letters.
    onKeyDownCapture: (e: ReactKeyboardEvent<HTMLDivElement>) => {
      if (footerTab(e) || e.ctrlKey || e.metaKey || e.altKey) return
      // The footer's own keys (arrows between its choices, Space) stay its own.
      if (inFooter(e.target) && !(e.key.length === 1 && e.key !== ' ')) return
      const onRow = e.target !== input.current
      const typed = e.key.length === 1 && (e.key !== ' ' || query !== '')
      if (onRow && (typed || e.key === 'Backspace')) {
        e.preventDefault()
        e.stopPropagation()
        find(typed ? query + e.key : query.slice(0, -1))
        input.current?.focus()
      } else if (onRow && e.key === 'ArrowUp' && e.target === firstRow(e.currentTarget)) {
        e.preventDefault()
        e.stopPropagation()
        toRows.current = false
        input.current?.focus()
      } else if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key) && (onRow || e.key.startsWith('Arrow'))) {
        toRows.current = true
      }
    },
    onEscapeKeyDown: (e: KeyboardEvent) => {
      if (!query) return
      e.preventDefault()
      find('')
      input.current?.focus()
    },
  }
  return (
    <SelectPrimitive.Root value={value} onValueChange={pick} disabled={disabled} open={open} onOpenChange={setOpenAndReset}>
      <SelectPrimitive.Trigger asChild aria-label={label}>
        <Hint text={!open && hint}>
          <button
            className={`flex min-w-0 items-center whitespace-nowrap transition-[background-color,border-color,color,box-shadow] data-placeholder:text-muted ${SELECT_TRIGGERS[variant]} ${className}`}
          >
            {face !== undefined ? (
              <SelectPrimitive.Value placeholder={placeholder}>{face}</SelectPrimitive.Value>
            ) : (
              <span className="min-w-0 truncate">
                {/* A search can hide the checked row, which would take its text off the trigger, so it's given here; so is
                    the full label when the row shows a shorter one. */}
                <SelectPrimitive.Value placeholder={placeholder}>
                  {search || options.some((o) => o.rowLabel) ? options.find((o) => o.value === value)?.label : undefined}
                </SelectPrimitive.Value>
              </span>
            )}
            <SelectPrimitive.Icon className="shrink-0 text-faint">
              <svg width="10" height="6" viewBox="0 0 10 6" fill="none" stroke="currentColor" aria-hidden="true">
                <path d="M1 1l4 4 4-4" strokeWidth="1.5" />
              </svg>
            </SelectPrimitive.Icon>
          </button>
        </Hint>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        {/* overflow-clip, not hidden: a hidden box can still be scrolled by code (Radix scrolls the checked row into view),
            which would push the search box off its top. A clipped box can't scroll; only the viewport below does. */}
        <SelectPrimitive.Content
          position="popper"
          sideOffset={4}
          collisionPadding={8}
          className={`z-40 ${search ? SEARCH_MAX_H : 'max-h-(--radix-select-content-available-height)'} max-w-[calc(100vw-16px)] min-w-(--radix-select-trigger-width) overflow-clip rounded-lg border material text-text shadow-floating`}
          onCloseAutoFocus={(e) => {
            if (picked.current !== undefined && afterPick?.(picked.current)) e.preventDefault()
          }}
          {...footerProps}
          {...searchProps}
        >
          {searching && (
            <div className="shrink-0 p-4">
              <input
                ref={input}
                type="search"
                aria-label={search.label}
                placeholder={search.label}
                spellCheck={false}
                className="h-26 w-full min-w-0 text-sm"
                value={query}
                onChange={(e) => find(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    // Picks the first row that matches, as the command palette does.
                    e.preventDefault()
                    e.stopPropagation()
                    const first = shown.find((o) => !o.disabled)
                    if (first) {
                      pick(first.value)
                      setOpenAndReset(false)
                    }
                  } else if (!['ArrowDown', 'ArrowUp', 'Tab', 'Escape'].includes(e.key)) {
                    // The menu's own keys (jump to a row by its first letters, Home, End) stay out of the box.
                    e.stopPropagation()
                  }
                }}
              />
            </div>
          )}
          {/* scroll-pt: a row brought into view with the arrow keys lands below the sticky group heading, not under it. */}
          <SelectPrimitive.Viewport className={`isolate ${searching ? 'scroll-pt-22 px-4 pb-4' : 'p-4'}`}>
            {/* The highlighted row's wash, gliding as arrows or the pointer move it. */}
            <HoverGlide follow="[data-highlighted]" className="rounded-sm bg-wash" />
            {shown.length === 0 && <p className="flex h-26 items-center px-8 text-sm text-muted">{search?.empty}</p>}
            {groupsOf(shown).map(({ group, items }) =>
              group === undefined ? (
                // After groups, a row of none sits under a line, so it isn't read as the last group's.
                items.map((o) => (
                  <Fragment key={o.value}>
                    {o !== shown[0] && shown[0]?.group !== undefined && <SelectPrimitive.Separator className="mx-4 my-4 h-px shrink-0 bg-border" />}
                    {selectItem(o, o.label)}
                  </Fragment>
                ))
              ) : (
                <SelectPrimitive.Group key={group} className="not-first:pt-4">
                  <SelectPrimitive.Label
                    className={`flex h-22 items-center px-8 text-xs text-faint ${search ? 'sticky top-0 z-1 bg-panel-solid' : ''}`}
                  >
                    {group}
                  </SelectPrimitive.Label>
                  {items.map((o) => selectItem(o, o.rowLabel ?? o.label))}
                </SelectPrimitive.Group>
              ),
            )}
          </SelectPrimitive.Viewport>
          {footer && (
            <div data-select-footer className="shrink-0 border-t p-4">
              {footer}
            </div>
          )}
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  )
}

function groupsOf(options: SelectOption[]) {
  const groups: { group?: string; items: SelectOption[] }[] = []
  for (const o of options) {
    const found = groups.find((g) => g.group === o.group)
    if (found) found.items.push(o)
    else groups.push({ group: o.group, items: [o] })
  }
  return groups
}

const selectItem = (o: SelectOption, text: string) => (
  <SelectPrimitive.Item
    key={o.value}
    value={o.value}
    disabled={o.disabled}
    {...GLIDE_ROW}
    className={`flex min-h-26 items-center gap-8 rounded-sm py-2 pr-12 pl-8 text-sm outline-none data-disabled:text-faint ${o.style ? '[contain-intrinsic-size:auto_26px] [content-visibility:auto]' : ''}`}
  >
    <span className="w-12 shrink-0 text-accent">
      <SelectPrimitive.ItemIndicator>✓</SelectPrimitive.ItemIndicator>
    </span>
    {o.style ? (
      <span style={o.style}>
        <SelectPrimitive.ItemText>{text}</SelectPrimitive.ItemText>
      </span>
    ) : (
      // A long name (a space's) wraps between words at the menu's widest, rather than running out of it.
      <SelectPrimitive.ItemText className="min-w-0 wrap-break-word">{text}</SelectPrimitive.ItemText>
    )}
  </SelectPrimitive.Item>
)

type SwitchProps = {
  label: string
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
  /** small: for dense lists, such as one switch per engine tool. */
  size?: 'normal' | 'small'
}

// While held, the knob stretches 4 px (3 small) toward the side it will go to, as Apple's do: it grows right from the
// off side, and left from the on side (so its far edge stays put).
const SWITCH_SIZES = {
  normal: {
    root: 'h-20 w-34',
    thumb:
      'h-14 w-14 data-[state=checked]:translate-x-14 group-enabled:group-active:w-18 group-enabled:group-active:data-[state=checked]:translate-x-10',
  },
  small: {
    root: 'h-16 w-28',
    thumb:
      'h-10 w-10 data-[state=checked]:translate-x-12 group-enabled:group-active:w-13 group-enabled:group-active:data-[state=checked]:translate-x-9',
  },
}

// A transparent strip 24 px tall, centred on the track, makes every size a 24 px target without changing its look.
const SWITCH_HIT = "before:absolute before:inset-x-0 before:top-1/2 before:h-24 before:-translate-y-1/2 before:content-['']"

// A round pill with a round knob, as on Apple's switches, so off never reads as a checkbox. Tokens in styles.css
// (--switch-*, DESIGN.md → Switches). Off: a sunken well of the theme's faint grey with a near-white knob. On: the
// track fills with the accent, and the knob takes --on-accent, the colour text has on the accent, as on a main
// button. In the light that's the same white knob on the strong blue; in the dark it's an ink knob on the soft field
// blue, which a white knob barely stood out from (so On read close to disabled). Disabled is half opacity and loses
// the knob's shadow, so it never looks like On. The knob slides, stretches while held, and its colour and the track's
// fade together, at once under reduced motion.
const SWITCH_TRACK =
  'group shrink-0 rounded-full border border-transparent bg-(--switch-off) shadow-[inset_0_1px_2px_var(--switch-well)] transition-[background-color,border-color] duration-(--base) ease-(--ease) motion-reduce:transition-none data-[state=checked]:border-accent data-[state=checked]:bg-accent'
const SWITCH_KNOB =
  'rounded-full bg-(--switch-knob) shadow-[0_1px_2px_var(--switch-knob-shade),0_0_0_0.5px_var(--switch-knob-edge)] transition-[translate,width,background-color] duration-(--base) ease-(--ease) motion-reduce:transition-none data-[state=checked]:bg-on-accent group-disabled:shadow-none'

export function Switch({ label, checked, disabled, onChange, size = 'normal' }: SwitchProps) {
  const sized = SWITCH_SIZES[size]
  return (
    <SwitchPrimitive.Root
      aria-label={label}
      checked={checked}
      disabled={disabled}
      onCheckedChange={onChange}
      className={`relative ${sized.root} ${SWITCH_HIT} ${SWITCH_TRACK} focus-visible:outline-offset-2 disabled:opacity-50`}
    >
      <SwitchPrimitive.Thumb className={`absolute top-2 left-2 ${sized.thumb} ${SWITCH_KNOB}`} />
    </SwitchPrimitive.Root>
  )
}

export type MeterTone = 'accent' | 'amber' | 'red' | 'faint'

type MeterProps = {
  /** How full, 0 to 1. Left out, the bar only says something is under way (no steps to count): a band slides across. */
  value?: number
  /** accent while fine, amber when getting close (a warning), red once reached or failed, faint when it no longer holds. */
  tone?: MeterTone
  /** normal: 6 px, a bar on its own row (Settings, an install). small: 4 px, inside a card or under a line of text. */
  size?: 'normal' | 'small'
  /** What it measures, for screen readers. Without one the bar is decoration (the words beside it say it all). */
  label?: string
  /** What screen readers hear for the value, such as "30% used". */
  valueText?: string
  /** meter: how much of something is used (a limit). progressbar: how far a job has got (an install). */
  role?: 'meter' | 'progressbar'
  /** Fills from empty to value over this many seconds, easing in and out, instead of springing: a bar that stands for time. */
  over?: number
  /** Width and placement only (the bar fills its box). */
  className?: string
}

const METER_HEIGHT = { normal: 'h-6', small: 'h-4' }
const METER_FILL: Record<MeterTone, string> = { accent: 'bg-accent', amber: 'bg-amber', red: 'bg-red', faint: 'bg-faint' }

/**
 * Kothar's one bar for how full or how far: a round track that fills from the left, springing to each new value (at
 * once with Reduce Motion). 0% stays empty and a little shows at least a sliver, as the number beside it reads
 * (barFill). Without a value it slides a band across instead.
 */
export function Meter({ value, tone = 'accent', size = 'normal', label, valueText, role = 'meter', over, className = '' }: MeterProps) {
  const known = value !== undefined
  const a11y = label
    ? {
        role,
        'aria-label': label,
        ...(known && { 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(Math.min(1, Math.max(0, value)) * 100) }),
        ...(known && valueText && { 'aria-valuetext': valueText }),
      }
    : { 'aria-hidden': true }
  return (
    <span {...a11y} data-meter={known ? 'determinate' : 'indeterminate'} className={`relative block ${METER_HEIGHT[size]} shrink-0 overflow-hidden rounded-full bg-wash ${className}`}>
      {known ? (
        <m.span
          className={`absolute inset-0 origin-left rounded-full transition-colors ${METER_FILL[tone]}`}
          initial={{ scaleX: 0 }}
          animate={{ scaleX: barFill(value) }}
          transition={over ? { duration: over, ease: 'easeInOut' } : SPRING.layout}
        />
      ) : (
        <span className={`indeterminate absolute inset-y-0 left-0 w-1/3 rounded-full ${METER_FILL[tone]}`} />
      )}
    </span>
  )
}

/** The fold arrow. A row can move its glyph down onto its text's lowercase with --chevron-y (Row does). */
export function Chevron() {
  return (
    // aria-hidden: the › is drawn as text, which screen readers would read out as part of the heading's name.
    <span aria-hidden="true" className="w-10 shrink-0 text-faint before:inline-block before:translate-y-(--chevron-y,0) before:text-[14px] before:leading-none before:transition-transform before:duration-120 before:content-['›'] group-open:before:rotate-90 group-data-open:before:rotate-90" />
  )
}

/** An error's line: a red dot and text. quiet: the same line muted, for one the user needn't act on (a usage limit). */
export function ErrorText({ children, quiet }: { children: ReactNode; quiet?: boolean }) {
  return (
    <div className={`flex min-w-0 items-baseline gap-8 text-ui ${quiet ? 'text-muted' : 'text-red'} before:size-7 before:shrink-0 before:-translate-y-1 before:rounded-full before:bg-current`}>
      <span className="min-w-0 wrap-break-word">{children}</span>
    </div>
  )
}

export type ToastKind = 'error' | 'info'
/** A toast's one button. run is a UI function, such as an undo; the toast closes once it's pressed. */
export type ToastAction = { label: string; run: () => void }
/**
 * detail: a short second line under the message, such as why it happened. decline: the other answer, which makes it a
 * question: both buttons sit under the words, and it stays until answered, with no ×.
 */
export type ToastRequest = { message: string; detail?: string; kind?: ToastKind; action?: ToastAction; decline?: ToastAction }
/** count: how many times the same toast was asked for while it showed (state.ts withToast merges them). */
export type ToastItem = ToastRequest & { id: number; count?: number }

let toastSink: ((toast: ToastRequest) => void) | undefined

/** Where showToast's toasts go: the app hands its reducer here. */
export function setToastSink(sink?: (toast: ToastRequest) => void) {
  toastSink = sink
}

/** Shows a toast from anywhere in the UI: info unless kind says otherwise. */
export function showToast(toast: ToastRequest) {
  toastSink?.({ kind: 'info', ...toast })
}

/** A toast's time on screen: longer for errors and for one with a button. Paused while hovered or focused. */
const toastMs = ({ kind = 'error', action }: ToastRequest) => (action || kind === 'error' ? LONG_TOAST_MS : TOAST_MS)

export function Toast({ toast, dismiss }: { toast: ToastItem; dismiss: (id: number) => void }) {
  const { id, message, detail, kind = 'error', action, decline, count = 1 } = toast
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const left = useRef(toastMs(toast))
  const counted = useRef(count)
  const fullMs = toastMs(toast)
  // A question waits for its answer.
  const asks = decline !== undefined
  useEffect(() => {
    // The same toast again: its time starts over.
    if (counted.current !== count) {
      counted.current = count
      left.current = fullMs
    }
    if (hovered || focused || asks) return
    const started = Date.now()
    const timer = setTimeout(() => dismiss(id), Math.max(left.current, TOAST_GRACE_MS))
    return () => {
      clearTimeout(timer)
      left.current -= Date.now() - started
    }
  }, [hovered, focused, id, dismiss, count, fullMs, asks])
  return (
    <m.div {...MOTION.collapse} data-toast>
      <div
        className={`mb-8 flex items-start gap-8 ${decline ? 'flex-wrap' : ''} rounded-lg border bg-elevated py-8 pr-6 shadow-floating ${kind === 'error' ? 'border-l-3 border-l-red pl-12' : 'pl-14'}`}
        data-kind={kind}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={(e) => e.currentTarget.contains(e.relatedTarget) || setFocused(false)}
      >
        <span className={`${decline ? 'basis-full pr-8' : 'flex-1'} pt-3 [word-break:break-word]`}>
          {message}
          {count > 1 && (
            <span className="ml-6 text-sm text-faint tabular-nums" data-toast-count>
              ×{count}
            </span>
          )}
          {detail && (
            <span className="mt-2 block text-sm text-muted" data-toast-detail>
              {detail}
            </span>
          )}
        </span>
        {action && (
          <Button
            size={decline ? 'normal' : 'small'}
            variant={decline ? 'primary' : 'default'}
            className="shrink-0"
            onClick={() => {
              action.run()
              dismiss(id)
            }}
          >
            {action.label}
          </Button>
        )}
        <Button variant="ghost" size={decline ? 'normal' : 'icon'} className="shrink-0" aria-label={decline ? undefined : 'Dismiss'} onClick={decline?.run ?? (() => dismiss(id))}>
          {decline?.label ?? '×'}
        </Button>
      </div>
    </m.div>
  )
}

// Room kept above everything below the transcript for the chat's ↓ jump button (32 px and its 12 px clearance), so
// a toast never covers it; kept whether the button shows or not, so toasts don't hop when it comes and goes.
export const JUMP_LANE_PX = 44

/**
 * Where the toasts sit: above the open chat's ↓ button, over what's below its transcript (waits, queue, the composer:
 * [data-toasts-above]), ending at the composer's right edge; else the window's corner, as in the Inbox, whose box is on top.
 */
function toastPlace(view: { width: number; height: number }, below?: { top: number }, composer?: { right: number; width: number }) {
  if (!below || !composer?.width) return { bottom: 16, right: 16 }
  return { bottom: Math.max(16, view.height - below.top + JUMP_LANE_PX + 8), right: Math.max(16, view.width - composer.right) }
}

function useAboveComposer(active: boolean) {
  const [place, setPlace] = useState({ bottom: 16, right: 16 })
  useEffect(() => {
    if (!active || typeof ResizeObserver === 'undefined') return
    let watched: Element[] = []
    const measure = () => {
      const composer = document.querySelector('[data-composer]:not([data-inbox-compose])')
      const below = composer?.closest('[data-toasts-above]') ?? composer
      const now = [composer, below].filter((e): e is Element => !!e?.isConnected)
      if (now.length !== watched.length || now.some((e, i) => e !== watched[i])) {
        for (const e of watched) observer.unobserve(e)
        for (const e of now) observer.observe(e)
        watched = now
      }
      const view = { width: window.innerWidth, height: window.innerHeight }
      setPlace(composer?.isConnected && below ? toastPlace(view, below.getBoundingClientRect(), composer.getBoundingClientRect()) : toastPlace(view))
    }
    const observer = new ResizeObserver(measure)
    measure()
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [active])
  return place
}

/**
 * Whether a popup's outside press or focus landed on a toast: a popup ignores it (onInteractOutside), so a toast's
 * button, such as a theme's Undo over the Marketplace, works without closing the popup it was pressed over. The popup asks
 * a moment after the press, when the toast may be off the page (Reduce Motion), so the toast itself counts too.
 */
export const onToast = (e: Event) => e.target instanceof Element && !!e.target.closest('[data-toast], [data-toasts]')

const inToasts = (node: EventTarget | null) => node instanceof Element && !!node.closest('[data-toasts]')
const TABBABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
const tabbablesIn = (root: ParentNode | null | undefined) =>
  root ? [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter((el) => !el.closest('[inert], [hidden], [aria-hidden="true"]')) : []
const toastStack = () => document.querySelector<HTMLElement>('[data-toasts]')
/** The open popup on top, whose focus trap the toasts sit outside of. */
const topPopup = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]')].at(-1)
const isTab = (e: ReactKeyboardEvent) => e.key === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey

/**
 * For a popup's onKeyDown: Tab past its last control goes on to the toasts, and Shift+Tab before its first to the
 * toasts' last, so a toast raised over a popup (a theme's Undo over the Marketplace) is reached like anything else.
 * The popup's focus trap would otherwise wrap round to its own first control.
 */
export function tabToToasts(e: ReactKeyboardEvent<HTMLElement>) {
  if (!isTab(e) || e.defaultPrevented) return
  const toasts = tabbablesIn(toastStack())
  if (!toasts.length) return
  const own = tabbablesIn(e.currentTarget)
  const edge = e.shiftKey ? own[0] : own.at(-1)
  if (own.length && document.activeElement !== edge && document.activeElement !== e.currentTarget) return
  e.preventDefault()
  ;(e.shiftKey ? toasts.at(-1) : toasts[0])?.focus()
}

// Where focus was before it went into the toasts, so Esc there takes the user back.
let beforeToasts: HTMLElement | null = null

/**
 * An open popup traps focus (Radix's FocusScope, listening on the document), so it would pull focus straight back out
 * of a toast. Focus moving into the toasts stops at the page's root element, after the toasts' own handlers (on the
 * body, React's portal root) and before the popup's. Installed once, by the toasts' ref.
 */
function keepToastFocus(el: HTMLElement | null) {
  if (!el) return
  const root = document.documentElement
  const into = (e: FocusEvent) => {
    if (e.type === 'focusin' ? inToasts(e.target) : inToasts(e.relatedTarget)) e.stopPropagation()
    if (e.type === 'focusout' && inToasts(e.relatedTarget) && !inToasts(e.target) && e.target instanceof HTMLElement) beforeToasts = e.target
  }
  root.addEventListener('focusin', into)
  root.addEventListener('focusout', into)
  return () => {
    root.removeEventListener('focusin', into)
    root.removeEventListener('focusout', into)
  }
}

/** Tab off the toasts' ends goes back into the popup under them; Esc goes back to where the user was. */
function toastKeys(e: ReactKeyboardEvent<HTMLElement>) {
  if (e.key === 'Escape') {
    const back = beforeToasts?.isConnected && !beforeToasts.closest('[inert]') ? beforeToasts : tabbablesIn(topPopup())[0]
    if (!back) return
    e.preventDefault()
    back.focus()
    return
  }
  const popup = topPopup()
  if (!isTab(e) || !popup) return
  const toasts = tabbablesIn(e.currentTarget)
  if (document.activeElement !== (e.shiftKey ? toasts[0] : toasts.at(-1))) return
  const own = tabbablesIn(popup)
  const next = e.shiftKey ? own.at(-1) : own[0]
  if (!next) return
  e.preventDefault()
  next.focus()
}

/**
 * The toasts, stacked at the window's right above the composer, in a live region so each is announced. Drawn on the
 * page's top level, beside the popups, so one raised over an open popup (a theme's Undo over the Marketplace) shows
 * above it: inside the app's isolated layer it sat under every popup. pointer-events-auto: an open popup's modal layer
 * turns pointer events off on the body, which left a toast's button unpressable.
 */
export function Toasts({ toasts, dismiss }: { toasts: ToastItem[]; dismiss: (id: number) => void }) {
  const place = useAboveComposer(toasts.length > 0)
  return createPortal(
    <div
      data-toasts
      ref={keepToastFocus}
      onKeyDown={toastKeys}
      className="pointer-events-auto fixed z-30 flex w-[min(360px,calc(100vw-32px))] flex-col"
      style={place}
      role="status"
      aria-live="polite"
      aria-label="Notifications"
    >
      <AnimatePresence initial={false}>
        {toasts.map((t) => (
          <Toast key={t.id} toast={t} dismiss={dismiss} />
        ))}
      </AnimatePresence>
    </div>,
    document.body,
  )
}

// Radix dialogs return focus to their Trigger, and ours open without one, so put it back where it was. When that's
// gone (a palette that opened this dialog) or was the page itself, the open chat's message box takes it instead.
export function useReturnFocus() {
  const opener = useRef<HTMLElement | null>(null)
  return {
    remember: () => {
      opener.current = document.activeElement as HTMLElement | null
    },
    restore: (e: Event) => {
      e.preventDefault()
      if (canReturnTo(opener.current)) returnFocus(opener.current)
      else focusOpenComposer()
    },
  }
}

/**
 * One short tag (1–3 words): what an extension or other item asks to use. hint: the longer words, as its tooltip.
 * warning: what acts as the user (amber). added: new since the version the user said yes to (an accent dot).
 */
export type Tag = { label: string; hint?: string; warning?: boolean; added?: boolean }

/**
 * A row of tags, read as a list named by label ("What Git asks for"). Each tag keeps its words on one line, so the row
 * wraps only between tags. A tag with a hint can be focused to read it, as on hover: the row is one Tab stop (its first
 * such tag), and ← → move between them, so six tags aren't six Tab presses on the way to what's after them.
 */
export function Tags({ label, tags }: { label: string; tags: readonly Tag[] }) {
  const first = tags.findIndex((t) => t.hint)
  return (
    <ul className="flex flex-wrap gap-6" aria-label={label} data-tags onKeyDown={moveBetweenTags}>
      {tags.map(({ label: text, hint, warning, added }, i) => {
        const tag = (
          <span
            tabIndex={hint ? (i === first ? 0 : -1) : undefined}
            className={`inline-flex items-center gap-6 rounded-full border px-8 py-2 text-xs leading-[1.5] whitespace-nowrap transition-[color,background-color,border-color] duration-(--fast) ease-(--ease) hover:bg-wash focus-visible:bg-wash ${warning ? 'border-permission-border text-amber' : 'text-muted hover:text-text focus-visible:text-text'}`}
            data-tag={warning ? 'warning' : ''}
          >
            {added && <span className="size-5 rounded-full bg-accent" aria-hidden="true" data-tag-added />}
            {text}
            {added && <span className="sr-only">, new</span>}
          </span>
        )
        return <li key={text}>{hint ? <Hint text={hint}>{tag}</Hint> : tag}</li>
      })}
    </ul>
  )
}

/** ← → between a row's focusable tags. */
function moveBetweenTags(e: ReactKeyboardEvent<HTMLElement>) {
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[tabindex]')]
  const i = all.indexOf(e.target as HTMLElement)
  all[e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : -1]?.focus()
}

// text: the question, as the dialog's title; body: what follows it, such as what goes (words, or a list of its own); tags: what it asks to use, as
// tags after the body; after: the words after the tags; ok: the confirming button's label. danger: a red confirming
// button, with focus starting on Cancel.
export type ConfirmRequest = { text: string; body?: ReactNode; tags?: { label: string; items: readonly Tag[] }; after?: string; ok?: string; danger?: boolean }
type PendingConfirm = ConfirmRequest & { resolve: (ok: boolean) => void }
let pendingConfirm: PendingConfirm | null = null
const confirmListeners = new Set<() => void>()

function settleConfirm(ok: boolean, next: PendingConfirm | null = null) {
  pendingConfirm?.resolve(ok)
  pendingConfirm = next
  confirmListeners.forEach((listener) => listener())
}

export function confirm(request: string | ConfirmRequest) {
  const asked = typeof request === 'string' ? { text: request } : request
  return new Promise<boolean>((resolve) => settleConfirm(false, { ...asked, resolve }))
}

// When the last ConfirmDialog goes, nothing is left to answer its question: it's answered no, so whatever asked moves
// on and a dialog drawn later doesn't open with an old question.
const subscribeConfirm = (listener: () => void) => {
  confirmListeners.add(listener)
  return () => {
    confirmListeners.delete(listener)
    if (!confirmListeners.size && pendingConfirm) settleConfirm(false)
  }
}

export function ConfirmDialog() {
  const pending = useSyncExternalStore(subscribeConfirm, () => pendingConfirm)
  // Above everything else, popups (z-20) and the setup screen (z-50) included: a popup's or setup's switches ask here
  // too. At z-50 it opens over setup, as its portal comes later; menus and tooltips at z-50 still open over it.
  // Kept while the dialog animates out, after pending is cleared.
  const [shown, setShown] = useState<ConfirmRequest>({ text: '' })
  if (pending && (['text', 'body', 'tags', 'after', 'ok', 'danger'] as const).some((key) => pending[key] !== shown[key])) {
    setShown(pending)
  }
  const { text, body, tags, after, ok, danger } = shown
  const described = !!(body || tags || after)
  const okRef = useRef<HTMLButtonElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const focus = useReturnFocus()
  return (
    <AlertDialog.Root open={!!pending} onOpenChange={(open) => open || settleConfirm(false)}>
      <AnimatePresence>
        {pending && (
          <AlertDialog.Portal forceMount>
            <AlertDialog.Overlay forceMount asChild>
              <m.div className="fixed inset-0 z-50 bg-backdrop" {...MOTION.popup} />
            </AlertDialog.Overlay>
            <AlertDialog.Content
              forceMount
              asChild
              {...(!described && { 'aria-describedby': undefined })}
              onOpenAutoFocus={(e) => {
                focus.remember()
                e.preventDefault()
                const first = pending.danger ? cancelRef : okRef
                first.current?.focus()
              }}
              onCloseAutoFocus={focus.restore}
            >
              <m.div
                className="fixed inset-0 z-50 m-auto flex h-fit max-h-[calc(100vh-32px)] w-[min(420px,calc(100vw-32px))] flex-col gap-16 scroll-inset overflow-y-auto rounded-xl border bg-elevated py-16 pr-2 pl-16 text-text shadow-overlay"
                // 16 px all round: the right side's 2 px sits beside scroll-inset's 14 px scrollbar gutter.
                data-confirm
                {...MOTION.popup}
              >
                <div className="flex flex-col gap-8">
                  {/* A question in sentence case, never display capitals: a question in capitals shouts. */}
                  <AlertDialog.Title
                    className={`leading-[1.4] wrap-break-word whitespace-pre-line ${described ? 'text-title font-bold [font-stretch:104%]' : 'text-body'}`}
                  >
                    {text}
                  </AlertDialog.Title>
                  {described && (
                    <AlertDialog.Description asChild>
                      <div className="flex flex-col gap-12 text-ui leading-[1.5] whitespace-pre-line text-muted">
                        {typeof body === 'string' ? body && <p>{body}</p> : body}
                        {tags && <Tags label={tags.label} tags={tags.items} />}
                        {after && <p>{after}</p>}
                      </div>
                    </AlertDialog.Description>
                  )}
                </div>
                <div className="flex justify-end gap-8">
                  <AlertDialog.Cancel asChild>
                    <Button ref={cancelRef} variant="ghost">
                      {backOutLabel(ok)}
                    </Button>
                  </AlertDialog.Cancel>
                  <AlertDialog.Action asChild onClick={() => settleConfirm(true)}>
                    <Button ref={okRef} variant={danger ? 'dangerSolid' : 'primary'}>
                      {ok ?? 'OK'}
                    </Button>
                  </AlertDialog.Action>
                </div>
              </m.div>
            </AlertDialog.Content>
          </AlertDialog.Portal>
        )}
      </AnimatePresence>
    </AlertDialog.Root>
  )
}

type EscClaim = { node: () => HTMLElement | null; cancel: () => void; dirty: () => boolean; ask?: string | ConfirmRequest }
const escClaims = new Set<EscClaim>()

/**
 * Lets an inline form inside a dialog take Esc (Radix hears it on the document first): Esc in the ref's element cancels
 * the form, asking first when dirty and ask is given. A dirty form also makes the dialog ask before it closes.
 * around: Esc anywhere in the element's holder too, for a form drawn with controls of its own beside it (Choose steps'
 * switches above its note), which are as much a part of it.
 */
export function useEscCancels<T extends HTMLElement = HTMLElement>(
  cancel: () => void,
  { active = true, dirty = false, ask, around = false }: { active?: boolean; dirty?: boolean; ask?: string | ConfirmRequest; around?: boolean } = {},
) {
  const ref = useRef<T | null>(null)
  const [opener] = useState(() => (typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null)))
  const latest = useRef({ cancel, dirty, ask })
  // oxlint-disable-next-line react/refs -- the latest values, for a claim made once
  latest.current = { cancel, dirty, ask }
  useEffect(() => {
    if (!active) return
    const claim: EscClaim = {
      node: () => (around ? (ref.current?.parentElement ?? null) : ref.current),
      cancel: () => {
        latest.current.cancel()
        setTimeout(() => opener?.isConnected && !ref.current?.contains(document.activeElement) && opener.focus(), 0)
      },
      dirty: () => latest.current.dirty,
      get ask() {
        return latest.current.ask
      },
    }
    escClaims.add(claim)
    return () => void escClaims.delete(claim)
  }, [active, opener, around])
  return ref
}

/** For a dialog's onEscapeKeyDown: true (and the event's default prevented) when a form took this Esc. */
export function escapeClaimed(event: KeyboardEvent) {
  const target = (event.target as Node | null) ?? document.activeElement
  // Esc in a toast over the dialog goes back to where the user was (toastKeys), not closing the dialog.
  if (inToasts(target)) {
    event.preventDefault()
    return true
  }
  // A name being typed in place (name-field.tsx) puts the old name back itself: the dialog around it stays open.
  if (target instanceof HTMLElement && target.dataset.nameField !== undefined) {
    event.preventDefault()
    return true
  }
  const claim = [...escClaims].find((c) => target && c.node()?.contains(target))
  if (!claim) return false
  event.preventDefault()
  event.stopPropagation()
  if (claim.dirty() && claim.ask) {
    const ask = typeof claim.ask === 'string' ? { text: claim.ask, ok: 'Discard', danger: true } : claim.ask
    void confirm(ask).then((ok) => ok && claim.cancel())
  } else claim.cancel()
  return true
}

/** The question to ask before a dialog closes over a form with typed work, or undefined when nothing would be lost. */
export function unsavedChanges(within?: HTMLElement | null): string | undefined {
  const claim = [...escClaims].find((c) => c.dirty() && (!within || within.contains(c.node())))
  return claim && ((typeof claim.ask === 'string' ? claim.ask : claim.ask?.text) ?? 'Discard your changes?')
}

/**
 * Tests: this module's shared state back to a fresh window's, so no test leans on what an earlier one left: an open
 * question answered no, no form claiming Esc, and no key held down (a keydown with no keyup leaves hints opening on
 * focus, so the next test's first Esc closes a tooltip rather than its popup), and no tooltip still counted as open.
 */
export function resetControlsForTests() {
  settleConfirm(false)
  escClaims.clear()
  typing = false
  navigating = false
  bubbles.closers.clear()
  bubbles.open = 0
  bubbles.last = null
  bubbles.pressedAt = -Infinity
  dropGhost()
}
