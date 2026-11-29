import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { m } from 'motion/react'
import { DropdownMenu } from 'radix-ui'
import { Button, Hint, MOTION, SECTION_LABEL } from './controls.tsx'
import { PanelIcon } from './panel-icons.tsx'
import { press, registerRow, SLOT, takeSwallowedClick, useDrag, type Drag } from './panel-drag.ts'
import type { Side } from './panel-sides.ts'
import { Keys } from './shortcuts-page.tsx'
import type { Binding } from './shortcuts.ts'

/**
 * A sidebar's tab row (the left one's and the right one's): one icon per tab, its name on hover and keyboard focus (and
 * as its accessible name). The open tab's name is the first line of the panel body (`PanelHeading`), so the row holds
 * only icons and switching tabs never moves one. Tabs that don't fit the panel's width move into a "More" menu at the
 * end of the row (icons and names), and the open tab always stays in the row. Nothing scrolls sideways.
 *
 * Every icon but the row's first (Spaces, General) can be dragged (panel-drag.ts) along the row, or onto the other
 * sidebar's row, to move it (panel-sides.ts). The other icons slide aside to show where it will land. Rearranging is
 * pointer-only.
 *
 * An entry with `open` is a launcher: clicking it runs `open` (a popup opens) rather than showing a tab, so it's never
 * the open tab.
 */
export type TabEntry = {
  id: string
  label: string
  icon?: string
  open?: () => void
  keys?: Binding | null
  movable?: boolean
  // A count shown on the icon (the Inbox's cards); the label should say it too.
  badge?: number
}

// The open tab is lit and underlined in the accent, on the header's bottom edge, as the website's nav marks its page.
const TAB_CLASS = 'relative grid size-26 shrink-0 place-items-center rounded'
// Matches the row's gap-2.
const GAP_PX = 2

/**
 * Which tabs stay in the row, given each tab's width, the More button's and the room there is. All of them if they
 * fit; otherwise the open tab, then the others in order while they fit beside More. An unmeasured row (width 0, as
 * before layout) shows every tab.
 */
export function fitTabs(widths: number[], room: number, moreWidth: number, active: number): boolean[] {
  const all = widths.map(() => true)
  const total = widths.reduce((sum, w) => sum + w, 0) + GAP_PX * Math.max(widths.length - 1, 0)
  if (room <= 0 || total <= room) return all
  const shown = widths.map((_, i) => i === active)
  let used = moreWidth + (active >= 0 ? widths[active]! + GAP_PX : 0)
  widths.forEach((w, i) => {
    if (i === active || used + w + GAP_PX > room) return
    shown[i] = true
    used += w + GAP_PX
  })
  return shown
}

type PanelTabsProps = {
  tabs: TabEntry[]
  active: string
  choose: (id: string) => void
  // Which sidebar the row is in; with `move`, its movable icons can be dragged along it or to the other sidebar.
  side?: Side
  // Moves a panel to `side`, at `index` among that side's movable icons.
  move?: (id: string, side: Side, index: number) => void
}

// The icons sliding aside for a dragged one: short, and instant under reduced motion (MotionConfig, main.tsx).
const SLIDE = { duration: 0.16, ease: [0.16, 1, 0.3, 1] } as const
const NO_SLIDE = { duration: 0 } as const

export function PanelTabs({ tabs, active, choose, side = 'right', move }: PanelTabsProps) {
  const row = useRef<HTMLDivElement>(null)
  const ruler = useRef<HTMLDivElement>(null)
  const fixed = useRef<HTMLButtonElement | null>(null)
  const [room, setRoom] = useState(0)
  const [widths, setWidths] = useState<number[]>([])
  const drag = useDrag()
  const key = tabs.map((t) => `${t.id}\t${t.icon ?? ''}`).join('\n')
  // Measured before paint, from an invisible copy of every tab and the More button, so the row never shows a frame of
  // overflow.
  useLayoutEffect(() => {
    const measure = () => {
      const next = [...(ruler.current?.children ?? [])].map((c) => Math.ceil(c.getBoundingClientRect().width))
      setWidths((prev) => (prev.length === next.length && prev.every((w, i) => w === next[i]) ? prev : next))
      setRoom(row.current?.clientWidth ?? 0)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    if (row.current) observer.observe(row.current)
    if (ruler.current) observer.observe(ruler.current)
    return () => observer.disconnect()
  }, [key])
  const activeIndex = tabs.findIndex((t) => t.id === active)
  const measured = widths.length === tabs.length + 1
  const tabWidths = widths.slice(0, tabs.length)
  const moreWidth = widths[tabs.length] ?? 0
  const shown = measured ? fitTabs(tabWidths, room, moreWidth, activeIndex) : tabs.map(() => true)
  const hidden = tabs.filter((_, i) => !shown[i])
  const movable = move ? tabs.filter((t) => t.movable) : []
  // The movable icons in the row (not in More), in order.
  const inRow = movable.filter((t) => shown[tabs.indexOf(t)])
  // The last of the fixed icons the row starts with: drops land after it.
  const firstMovable = tabs.findIndex((t) => t.movable)
  const lastFixed = (firstMovable < 0 ? tabs.length : firstMovable) - 1

  // What a drag needs to know about this row, kept current every render.
  const live = useRef({ inRow, movable })
  useLayoutEffect(() => {
    live.current = { inRow, movable }
  })
  useEffect(() => {
    if (!move || !row.current) return
    const el = row.current
    return registerRow({
      side,
      el,
      start: () => {
        const r = fixed.current?.getBoundingClientRect()
        return r ? r.right + GAP_PX : el.getBoundingClientRect().left
      },
      count: (id) => live.current.inRow.filter((t) => t.id !== id).length,
      place: (index, id) => {
        const all = live.current.movable.filter((t) => t.id !== id)
        const there = live.current.inRow.filter((t) => t.id !== id)
        if (index < there.length) return all.indexOf(there[index]!)
        return there.length ? all.indexOf(there.at(-1)!) + 1 : 0
      },
    })
  }, [move, side])

  // Where each movable icon sits while something is dragged: the dragged one leaves a hole, the others close up around
  // it and open a gap where it would land. The row's own layout never changes mid-drag, only these offsets, so the
  // slots a drop is measured against stay put.
  const fromHere = !!drag && drag.from === side && inRow.some((t) => t.id === drag.id)
  const gap = !drag
    ? null
    : drag.over?.side === side
      ? drag.over.index
      : fromHere && !drag.over
        ? inRow.findIndex((t) => t.id === drag.id)
        : null
  const offsetOf = (id: string) => {
    if (!drag) return 0
    const natural = inRow.findIndex((t) => t.id === id)
    const rank = inRow.filter((t) => t.id !== drag.id).findIndex((t) => t.id === id)
    return (rank + (gap !== null && rank >= gap ? 1 : 0) - natural) * SLOT
  }

  return (
    // The row takes the header's free width (and its full height, for the open tab's underline) whatever the tabs need,
    // so measuring it never feeds back. The open tab's name isn't here: it heads the panel body (PanelHeading).
    <div ref={row} className="relative flex min-w-0 flex-1 items-center gap-2 self-stretch overflow-hidden" data-side={side}>
      <div
        role="tablist"
        aria-label={side === 'left' ? 'Left sidebar' : 'Panel'}
        className={`flex min-w-0 items-center gap-2 self-stretch ${drag ? 'pointer-events-none' : ''}`}
      >
        {tabs.map((t, i) => {
          if (!shown[i]) return null
          const launcher = !!t.open
          const canDrag = !!(t.movable && move)
          const lifted = drag?.id === t.id && fromHere
          const button = (
            <button
              ref={i === lastFixed && !canDrag ? fixed : undefined}
              type="button"
              role={launcher ? undefined : 'tab'}
              aria-selected={launcher ? undefined : t.id === active}
              aria-haspopup={launcher ? 'dialog' : undefined}
              aria-label={t.label}
              data-movable={canDrag ? '' : undefined}
              className={`${TAB_CLASS} text-muted transition-[background-color,color] select-none after:absolute after:inset-x-6 after:-bottom-7 after:h-2 after:rounded-full after:bg-accent after:opacity-0 after:transition-opacity hover:bg-raised hover:text-text aria-selected:text-text aria-selected:after:opacity-100 ${canDrag ? 'touch-none' : ''} ${lifted ? 'opacity-0' : ''}`}
              onClick={() => {
                if (takeSwallowedClick()) return
                if (t.open) t.open()
                else choose(t.id)
              }}
              onPointerDown={
                canDrag
                  ? (e) => {
                      if (e.button !== 0) return
                      press({
                        id: t.id,
                        label: t.label,
                        icon: t.icon,
                        from: side,
                        x: e.clientX,
                        y: e.clientY,
                        box: e.currentTarget.getBoundingClientRect(),
                        move: move!,
                      })
                    }
                  : undefined
              }
            >
              <PanelIcon icon={t.icon} title={t.label} />
              {!!t.badge && (
                <span
                  aria-hidden="true"
                  data-badge
                  className="absolute -top-2 -right-4 min-w-14 rounded-full bg-amber px-3 text-center text-[10px] leading-[14px] font-semibold text-bg tabular-nums"
                >
                  {t.badge > 99 ? '99+' : t.badge}
                </span>
              )}
            </button>
          )
          const hint = (
            <Hint
              text={
                t.keys ? (
                  <span className="flex items-center gap-8">
                    {t.label} <Keys binding={t.keys} />
                  </span>
                ) : (
                  t.label
                )
              }
              side="bottom"
            >
              {button}
            </Hint>
          )
          if (!canDrag) return <Fragment key={t.id}>{hint}</Fragment>
          return (
            <m.span
              key={t.id}
              className="flex self-stretch items-center"
              data-slot={t.id}
              data-offset={offsetOf(t.id)}
              animate={{ x: offsetOf(t.id) }}
              transition={drag ? SLIDE : NO_SLIDE}
            >
              {hint}
            </m.span>
          )
        })}
      </div>
      {hidden.length > 0 && <MoreTabs tabs={hidden} choose={choose} />}
      {/* The ruler: every tab and the More button, at natural width; never seen or reached. */}
      <div ref={ruler} aria-hidden="true" className="pointer-events-none invisible absolute top-0 left-0 flex w-max">
        {tabs.map((t) => (
          <span key={t.id} className={TAB_CLASS} />
        ))}
        <span className="size-24 shrink-0" />
      </div>
      {drag && drag.from === side && <Lifted drag={drag} />}
    </div>
  )
}

/** The dragged icon, following the pointer, lifted off the row. */
function Lifted({ drag }: { drag: Drag }) {
  return createPortal(
    <m.div
      aria-hidden="true"
      data-lifted={drag.id}
      // Not TAB_CLASS: its `relative` would beat `fixed`.
      className="pointer-events-none fixed z-50 grid size-26 place-items-center rounded border bg-panel text-text shadow-floating"
      style={{ left: drag.x - drag.grabX, top: drag.y - drag.grabY }}
      initial={{ scale: 1, opacity: 1 }}
      animate={{ scale: 1.08, opacity: 0.92 }}
      transition={SLIDE}
    >
      <PanelIcon icon={drag.icon} title={drag.label} />
    </m.div>,
    document.body,
  )
}

/**
 * The open tab's name, as the first line of the panel body, in the left sidebar's section-label style (SECTION_LABEL),
 * so it scrolls with the content like any other heading there. It never shares the icons' row, so it never takes their
 * room; on an extremely narrow panel it truncates (the full name in `title`). The body's gap-18 is tightened under it.
 */
export function PanelHeading({ title }: { title: string }) {
  return (
    <h2 className={`${SECTION_LABEL} -mb-10 shrink-0 pr-12`} title={title}>
      <span className="min-w-0 truncate">{title}</span>
    </h2>
  )
}

function MoreTabs({ tabs, choose }: { tabs: TabEntry[]; choose: (id: string) => void }) {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <Button variant="ghost" size="icon" className="shrink-0" aria-label={`More tabs: ${tabs.map((t) => t.label).join(', ')}`}>
          ⋯
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content asChild align="end" sideOffset={4}>
          <m.div
            className="z-20 flex min-w-140 flex-col rounded-lg border bg-panel p-4 shadow-floating outline-none"
            initial={MOTION.menu.initial}
            animate={MOTION.menu.animate}
            transition={MOTION.menu.transition}
          >
            {tabs.map((t) => (
              <DropdownMenu.Item
                key={t.id}
                onSelect={() => (t.open ? t.open() : choose(t.id))}
                className="flex h-26 items-center gap-8 rounded-sm px-8 text-sm whitespace-nowrap text-text outline-none data-highlighted:bg-raised"
              >
                <span aria-hidden="true" className="text-muted">
                  <PanelIcon icon={t.icon} title={t.label} />
                </span>
                {t.label}
              </DropdownMenu.Item>
            ))}
          </m.div>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
