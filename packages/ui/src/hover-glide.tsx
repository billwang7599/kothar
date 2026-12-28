import { useCallback, useState } from 'react'
import { m, useReducedMotionConfig } from 'motion/react'
import { EASE_OUT, SPRING } from './motion-tokens.ts'

/**
 * One soft wash per list that glides from item to item instead of each row blinking on and off (INTERACTIONS.md [01],
 * [05]). Drop it in as the first child of the list: the list needs `relative isolate` (the wash sits under the rows,
 * above the list's own background), and each item a `data-glide-row`. The rows lose their own hover wash
 * (`GLIDE_ROW`), since this is it.
 *
 * - **Hover** (the default): the wash follows the pointer over rows. Entering the list it appears in place; moving to the
 *   next row it glides there (SPRING.glide), stretching to the row's size; over a heading or another control it hides,
 *   and it fades out over --fast when the pointer leaves the list. Touch and pen never show it.
 * - **follow** (a selector, such as `[aria-selected="true"]` or `[data-highlighted]`): the wash sits under whichever row
 *   matches, for lists driven by keys as well as the pointer (⌘O, ⌘P, menus), so both move the same highlight.
 *
 * Rows that fold away or in above the lit one move it with no word from the pointer, so the wash stays on its row by
 * watching the list's parts change size. That's told after the browser has laid out, so it forces no layout.
 *
 * No effects: the listeners go on in the ref callback (and come off in its cleanup), and the target is set in them, so
 * the wash moves the frame the pointer or the selection does. Only this component renders as it moves, never the rows.
 * Reduced motion: the wash jumps and doesn't fade.
 *
 * With `shape` it's a marker instead, such as the open tab's underline: `follow` the open item and say where the marker
 * sits on it; it slides from the old one to the new (INTERACTIONS.md [04]).
 */
export function HoverGlide({ follow, className = 'bg-raised/50', shape, spring = 'glide' }: GlideProps) {
  const [box, setBox] = useState<Box>()
  const reduce = useReducedMotionConfig()

  // stay: the row itself moved or changed size, so the wash goes with it rather than gliding after it.
  const place = useCallback((list: HTMLElement, row: HTMLElement | null, stay = false) => {
    const next = row ? boxOf(list, row) : undefined
    setBox((was) => {
      if (!next) return was?.shown ? { ...was, shown: false } : was
      if (was?.shown && was.x === next.x && was.y === next.y && was.w === next.w && was.h === next.h) return was
      // Hidden before this move: it appears in place rather than travelling from the last row.
      return { ...next, jump: stay || !was?.shown }
    })
  }, [])

  // The same function every draw: a new one would be attached afresh as the wash moves, forgetting the lit row.
  const attach = useCallback((wash: HTMLSpanElement | null) => {
    const list = wash?.parentElement
    if (!list) return
    list.dataset.glide = ''
    // A row of this list, not of a list nested in it (which has its own wash).
    const own = (el: Element | null) => {
      const row = el?.closest<HTMLElement>('[data-glide-row]')
      return row && row.parentElement?.closest('[data-glide]') === list ? row : null
    }
    if (follow) {
      const sync = () => place(list, [...list.querySelectorAll<HTMLElement>(follow)].map(own).find(Boolean) ?? null)
      const watch = new MutationObserver(sync)
      watch.observe(list, { subtree: true, childList: true, attributes: true, attributeFilter: attributesOf(follow) })
      // Placed now, in the commit (as a layout effect would), so it shows on the same frame as the rows.
      sync()
      return () => {
        watch.disconnect()
        delete list.dataset.glide
      }
    }
    let lit: HTMLElement | null = null
    const light = (row: HTMLElement | null) => {
      if (row && !lit) watchParts()
      if (!row) unwatch()
      lit = row
      place(list, row)
    }
    // Only while a row is lit. The list may be a scroller that never changes size itself, so its parts are watched, and
    // it's asked which they are again as one comes or goes.
    const restay = () => lit && (lit.isConnected ? place(list, lit, true) : light(null))
    const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(restay)
    const parts = new MutationObserver(() => {
      watchParts()
      restay()
    })
    const watchParts = () => {
      sizes?.disconnect()
      for (const part of list.children) if (part !== wash) sizes?.observe(part)
      parts.observe(list, { childList: true })
    }
    const unwatch = () => {
      sizes?.disconnect()
      parts.disconnect()
    }
    const over = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return
      const target = e.target as Element
      // The list's own gaps between rows keep the wash where it is, so it never blinks between two rows.
      if (target === list) return
      light(own(target))
    }
    const leave = () => light(null)
    list.addEventListener('pointerover', over)
    list.addEventListener('pointerleave', leave)
    return () => {
      unwatch()
      list.removeEventListener('pointerover', over)
      list.removeEventListener('pointerleave', leave)
      delete list.dataset.glide
    }
  }, [follow, place])

  const move = reduce || box?.jump ? { duration: 0 } : SPRING[spring]
  const to = box && shape ? { ...box, ...shape(box) } : box
  return (
    <m.span
      ref={attach}
      aria-hidden="true"
      data-glide-wash={box?.shown ? '' : undefined}
      // Where it's headed (x y width height), for tests and anyone reading the DOM.
      data-glide-to={to && `${to.x} ${to.y} ${to.w} ${to.h}`}
      // A wash sits under the rows; a marker (with a shape) over them.
      className={`pointer-events-none absolute top-0 left-0 ${shape ? '' : '-z-1 rounded'} ${className}`}
      initial={false}
      animate={to ? { x: to.x, y: to.y, width: to.w, height: to.h, opacity: to.shown ? 1 : 0 } : { opacity: 0 }}
      transition={{
        default: move,
        // On at once (it lights in place); off over --fast, or at once with reduced motion.
        opacity: box?.shown || reduce ? { duration: 0 } : { duration: 0.15, ease: EASE_OUT },
      }}
      // Faded out, it takes no room: left where the last row was, it held a list open that a search had since made
      // shorter, so the list stayed scrolled down to nothing.
      onAnimationComplete={() => setBox((b) => (b?.h && !b.shown ? { x: 0, y: 0, w: 0, h: 0, shown: false, jump: true } : b))}
    />
  )
}

type GlideProps = {
  follow?: string
  className?: string
  // A marker rather than a wash: where it sits, given the row's box, such as a 2 px line under a tab. Drawn over the
  // rows.
  shape?: (row: { x: number; y: number; w: number; h: number }) => { x: number; y: number; w: number; h: number }
  // SPRING.glide for highlights that follow the pointer or keys; base for a selection marker (INTERACTIONS.md [04]).
  spring?: 'glide' | 'base'
}

/** For a row in a glide list: the row's own hover wash goes, since the list's HoverGlide draws it. */
export const GLIDE_ROW = { 'data-glide-row': '' } as const

type Box = { x: number; y: number; w: number; h: number; shown: boolean; jump?: boolean }

// Where the row sits in the list's content (scrolled or not, and ignoring transforms such as a menu's or a popup's
// opening scale): offsets summed up to the list.
function boxOf(list: HTMLElement, row: HTMLElement): Box {
  let x = 0
  let y = 0
  let at: Element | null = row
  while (at && at !== list && at instanceof HTMLElement) {
    x += at.offsetLeft
    y += at.offsetTop
    at = at.offsetParent
  }
  if (at !== list) {
    // The list isn't the row's offset parent (it isn't positioned): measure on screen instead.
    const r = row.getBoundingClientRect()
    const l = list.getBoundingClientRect()
    x = r.left - l.left - list.clientLeft + list.scrollLeft
    y = r.top - l.top - list.clientTop + list.scrollTop
  }
  return { x, y, w: row.offsetWidth, h: row.offsetHeight, shown: true }
}

// The attributes a follow selector reads, so the observer wakes only for those.
function attributesOf(selector: string) {
  const names = [...selector.matchAll(/\[([\w-]+)/g)].map((match) => match[1]!)
  return names.length ? names : undefined
}
