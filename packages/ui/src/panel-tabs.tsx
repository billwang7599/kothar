import { Fragment, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import { m } from 'motion/react'
import { ContextMenu, DropdownMenu } from 'radix-ui'
import { Button, Hint, MOTION, SECTION_LABEL } from './controls.tsx'
import { PanelIcon } from './panel-icons.tsx'
import { otherSide, SIDE_NAME, type Side } from './panel-sides.ts'
import { Keys } from './shortcuts-page.tsx'
import type { Binding } from './shortcuts.ts'

/**
 * A sidebar's tab row (the left one's and the right one's): one icon per tab, its name on hover and keyboard focus (and
 * as its accessible name). The open tab's name is the first line of the panel body (`PanelHeading`), so the row holds
 * only icons and switching tabs never moves one. Tabs that don't fit the panel's width move into a "More" menu at the
 * end of the row (icons and names), and the open tab always stays in the row. Nothing scrolls sideways.
 *
 * Every icon but the row's first (Spaces, General) can move (panel-sides.ts): dragged along the row or onto the other
 * sidebar's row, or from its context menu (right-click, or Shift+F10 or the menu key on a focused icon).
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
  // Which sidebar the row is in; with `move`, its movable icons can go along it or to the other sidebar.
  side?: Side
  // Moves a panel to `side`, at `index` among that side's movable icons (the end without one).
  move?: (id: string, side: Side, index?: number) => void
}

// The icon being dragged, so the other sidebar's row knows what's coming (dataTransfer can't be read during a drag).
let dragged: { id: string; side: Side } | null = null
const setDragged = (next: typeof dragged) => {
  dragged = next
}
const DRAG_TYPE = 'application/x-kothar-panel'

const MENU_ITEM = 'flex h-26 items-center rounded-sm px-8 text-sm whitespace-nowrap text-text outline-none data-highlighted:bg-raised'

export function PanelTabs({ tabs, active, choose, side = 'right', move }: PanelTabsProps) {
  const row = useRef<HTMLDivElement>(null)
  const ruler = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState(0)
  const [widths, setWidths] = useState<number[]>([])
  // Where a dragged icon would land: its index among the movable icons, and the x of the line that shows it.
  const [drop, setDrop] = useState<{ index: number; x: number } | null>(null)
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
  const movable = tabs.filter((t) => t.movable)
  const placeOf = (id: string) => movable.findIndex((t) => t.id === id)

  // Where along the row the pointer is, as an index among the movable icons: before the first icon whose middle is
  // right of it, else after the last shown.
  const dropAt = (e: DragEvent) => {
    const box = row.current?.getBoundingClientRect()
    const icons = [...(row.current?.querySelectorAll<HTMLElement>('[data-tab-index]') ?? [])]
    for (const icon of icons) {
      const r = icon.getBoundingClientRect()
      if (e.clientX < r.left + r.width / 2) {
        return { index: Math.max(0, Number(icon.dataset.tabIndex)), x: r.left - (box?.left ?? 0) - 1 }
      }
    }
    const last = icons.at(-1)?.getBoundingClientRect()
    return { index: movable.length, x: last ? last.right - (box?.left ?? 0) + 1 : 0 }
  }
  const dragHandlers = move && {
    onDragOver: (e: DragEvent) => {
      if (!dragged || !e.dataTransfer?.types.includes(DRAG_TYPE)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      const next = dropAt(e)
      if (next.index !== drop?.index || next.x !== drop.x) setDrop(next)
    },
    onDragLeave: (e: DragEvent) => {
      if (!row.current?.contains(e.relatedTarget as Node | null)) setDrop(null)
    },
    onDrop: (e: DragEvent) => {
      const from = dragged
      // The dragged icon may leave its row now, and its dragend with it.
      setDragged(null)
      setDrop(null)
      if (!from) return
      e.preventDefault()
      let { index } = dropAt(e)
      // Along its own row, the icon's old place closes up first.
      const was = from.side === side ? placeOf(from.id) : -1
      if (was >= 0 && was < index) index -= 1
      move(from.id, side, index)
    },
  }
  const openMenu = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu')) return
    e.preventDefault()
    const r = e.currentTarget.getBoundingClientRect()
    e.currentTarget.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.bottom }),
    )
  }

  return (
    // The row takes the header's free width (and its full height, for the open tab's underline) whatever the tabs need,
    // so measuring it never feeds back. The open tab's name isn't here: it heads the panel body (PanelHeading).
    <div
      ref={row}
      className="relative flex min-w-0 flex-1 items-center gap-2 self-stretch overflow-hidden"
      data-side={side}
      {...dragHandlers}
    >
      <div role="tablist" aria-label={side === 'left' ? 'Left sidebar' : 'Panel'} className="flex min-w-0 items-center gap-2 self-stretch">
        {tabs.map((t, i) => {
          if (!shown[i]) return null
          const launcher = !!t.open
          const place = placeOf(t.id)
          const button = (
            <button
              type="button"
              role={launcher ? undefined : 'tab'}
              aria-selected={launcher ? undefined : t.id === active}
              aria-haspopup={launcher ? 'dialog' : undefined}
              aria-label={t.label}
              aria-keyshortcuts={t.movable && move ? 'Shift+F10' : undefined}
              data-tab-index={t.movable ? place : -1}
              draggable={!!(t.movable && move)}
              className={`${TAB_CLASS} text-muted transition-[background-color,color] after:absolute after:inset-x-6 after:-bottom-7 after:h-2 after:rounded-full after:bg-accent after:opacity-0 after:transition-opacity hover:bg-raised hover:text-text aria-selected:text-text aria-selected:after:opacity-100`}
              onClick={() => (t.open ? t.open() : choose(t.id))}
              onKeyDown={t.movable && move ? openMenu : undefined}
              onDragStart={
                t.movable && move
                  ? (e) => {
                      setDragged({ id: t.id, side })
                      e.dataTransfer?.setData(DRAG_TYPE, t.id)
                      e.dataTransfer?.setData('text/plain', t.label)
                      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
                    }
                  : undefined
              }
              onDragEnd={() => {
                setDragged(null)
                setDrop(null)
              }}
            >
              <PanelIcon icon={t.icon} title={t.label} />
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
          if (!t.movable || !move) return <Fragment key={t.id}>{hint}</Fragment>
          const there = otherSide(side)
          return (
            <ContextMenu.Root key={t.id} modal={false}>
              <ContextMenu.Trigger asChild>{hint}</ContextMenu.Trigger>
              <ContextMenu.Portal>
                <ContextMenu.Content asChild aria-label={`Move ${t.label}`}>
                  <m.div
                    className="z-30 flex min-w-160 flex-col rounded-lg border bg-panel p-4 shadow-floating outline-none"
                    initial={MOTION.menu.initial}
                    animate={MOTION.menu.animate}
                    transition={MOTION.menu.transition}
                  >
                    <ContextMenu.Item className={MENU_ITEM} onSelect={() => move(t.id, there)}>
                      Move to {SIDE_NAME[there]}
                    </ContextMenu.Item>
                    {place > 0 && (
                      <ContextMenu.Item className={MENU_ITEM} onSelect={() => move(t.id, side, place - 1)}>
                        Move earlier
                      </ContextMenu.Item>
                    )}
                    {place < movable.length - 1 && (
                      <ContextMenu.Item className={MENU_ITEM} onSelect={() => move(t.id, side, place + 1)}>
                        Move later
                      </ContextMenu.Item>
                    )}
                  </m.div>
                </ContextMenu.Content>
              </ContextMenu.Portal>
            </ContextMenu.Root>
          )
        })}
      </div>
      {hidden.length > 0 && <MoreTabs tabs={hidden} choose={choose} />}
      {/* Where a dragged icon would land. */}
      {drop && (
        <span
          aria-hidden="true"
          data-drop-line=""
          className="pointer-events-none absolute inset-y-8 w-2 rounded-full bg-accent"
          style={{ left: drop.x }}
        />
      )}
      {/* The ruler: every tab and the More button, at natural width; never seen or reached. */}
      <div ref={ruler} aria-hidden="true" className="pointer-events-none invisible absolute top-0 left-0 flex w-max">
        {tabs.map((t) => (
          <span key={t.id} className={TAB_CLASS} />
        ))}
        <span className="size-24 shrink-0" />
      </div>
    </div>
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
