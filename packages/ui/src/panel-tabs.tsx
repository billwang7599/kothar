import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal, flushSync } from 'react-dom'
import type { ExtensionView } from '@kothar/extension-api'
import { m } from 'motion/react'
import { ContextMenu, DropdownMenu } from 'radix-ui'
import { Button, CountBadge, Hint, MOTION, SECTION_LABEL } from './controls.tsx'
import { ALWAYS_SHOWN } from './icon-visibility.ts'
import { GLIDE_ROW, HoverGlide } from './hover-glide.tsx'
import { PanelIcon } from './panel-icons.tsx'
import { HAIRLINE, layout, nearestGap, press, registerRow, takeSwallowedClick, useDrag, type Drag, type RowIcon } from './panel-drag.ts'
import type { Kind, Side } from './panel-sides.ts'
import { Keys } from './shortcuts-page.tsx'
import { isMac, type Binding } from './shortcuts.ts'
import { endWords, movedWords } from './reorder.ts'

/**
 * A sidebar's icon row (the left one's and the right one's): its tabs, which show a panel in the sidebar, then a
 * hairline, then its launchers, which open a popup or a dock. Each icon's name shows on hover and keyboard focus (and is
 * its accessible name). The open tab's name is the first line of the panel body (`PanelHeading`), so the row holds only
 * icons and switching tabs never moves one. Icons that don't fit the panel's width move into a "More" menu at the end of
 * the row, and the open tab always stays in the row. Nothing scrolls sideways.
 *
 * The row is one toolbar and one Tab stop: ←/→ and Home/End move focus along it, ⌥←/⌥→ (Alt off the Mac) move a
 * movable icon one place within its kind. Movable icons can also be dragged (panel-drag.ts) along the row, or onto the
 * other sidebar's row (panel-sides.ts), and the other icons slide aside to show where it will land.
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
  // A count shown on the icon or row (the Inbox's cards); `name` should say it too.
  badge?: number
  // The accessible name, when it says more than the label (the Inbox's "Inbox, 3 waiting").
  name?: string
}

// The open tab is lit and underlined in the accent, on the header's bottom edge, as the website's nav marks its page.
const TAB_CLASS = 'relative grid size-26 shrink-0 place-items-center rounded'
// The underline: 2 px, 6 px in from the tab's sides, its bottom 7 px below the tab (the header's edge).
const UNDERLINE = (tab: { x: number; y: number; w: number; h: number }) => ({ x: tab.x + 6, y: tab.y + tab.h + 5, w: tab.w - 12, h: 2 })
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

const kindOf = (t: TabEntry): Kind => (t.open ? 'launcher' : 'tab')

/** The words that say how to move an icon from the keyboard, as this platform spells the keys. */
export const moveKeys = (mac = isMac()) => (mac ? 'Drag or ⌥← ⌥→ to move' : 'Drag or Alt+← Alt+→ to move')

/**
 * Where moving `id` one place by `step` (-1 left, 1 right) puts it, among `movable` (a side's movable entries, in
 * order): its index there less itself, for `move`, and its new place among its own kind. Null at either end.
 */
export function stepTarget(movable: TabEntry[], id: string, step: -1 | 1): { index: number; place: number; of: number } | null {
  const entry = movable.find((t) => t.id === id)
  if (!entry) return null
  const same = movable.filter((t) => kindOf(t) === kindOf(entry))
  const place = same.indexOf(entry) + step
  const next = same[place]
  if (!next) return null
  const rest = movable.filter((t) => t.id !== id)
  return { index: rest.indexOf(next) + (step > 0 ? 1 : 0), place, of: same.length }
}

type PanelTabsProps = {
  tabs: TabEntry[]
  active: string
  choose: (id: string) => void
  // Which sidebar the row is in; with `move`, its movable icons can be moved along it or dragged to the other sidebar.
  side?: Side
  // Moves a panel to `side`, at `index` among that side's movable icons.
  move?: (id: string, side: Side, index: number) => void
  // Hides an icon from its row (Settings → Appearance → Icons): a right-click on one offers "Hide icon".
  hide?: (id: string) => void
  // The side's order: whether it differs from out of the box, and putting it back (a right-click's Reset order).
  order?: SideOrder
}

/** A side's order as a sidebar's right-click menu needs it. */
export type SideOrder = { reordered: boolean; reset: () => void }

// The icons sliding aside for a dragged one: short, and instant under reduced motion (MotionConfig, main.tsx).
const SLIDE = { duration: 0.16, ease: [0.16, 1, 0.3, 1] } as const
const NO_SLIDE = { duration: 0 } as const

export function PanelTabs({ tabs: given, active, choose, side = 'right', move, hide, order }: PanelTabsProps) {
  const tabs = [...given.filter((t) => !t.open), ...given.filter((t) => t.open)]
  const row = useRef<HTMLDivElement>(null)
  const ruler = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState(0)
  const [widths, setWidths] = useState<number[]>([])
  const [current, setCurrent] = useState<string | null>(null)
  const [said, setSaid] = useState('')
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
  const bothKinds = tabs.some((t) => t.open) && tabs.some((t) => !t.open)
  const shown = measured ? fitTabs(tabWidths, room - (bothKinds ? HAIRLINE : 0), moreWidth, activeIndex) : tabs.map(() => true)
  const hidden = tabs.filter((_, i) => !shown[i])
  const inRowAll = tabs.filter((_, i) => shown[i])
  const split = inRowAll.some((t) => t.open) && inRowAll.some((t) => !t.open)
  const movable = move ? tabs.filter((t) => t.movable) : []
  // The movable icons in the row (not in More), in order.
  const inRow = movable.filter((t) => shown[tabs.indexOf(t)])
  const icons: RowIcon[] = inRowAll.map((t) => ({ id: t.id, kind: kindOf(t), movable: !!(t.movable && move) }))

  // What a drag needs to know about this row, kept current every render.
  const live = useRef({ inRow, movable, icons, split })
  // oxlint-disable-next-line react/refs -- the latest value, for callbacks after this render
  live.current = { inRow, movable, icons, split }
  useEffect(() => {
    if (!move || !row.current) return
    const el = row.current
    return registerRow({
      side,
      el,
      index: (left, id, kind) => {
        const { icons, split } = live.current
        return nearestGap(icons, split, left - el.getBoundingClientRect().left, id, kind)
      },
      place: (index, id) => {
        const all = live.current.movable.filter((t) => t.id !== id)
        const there = live.current.inRow.filter((t) => t.id !== id)
        if (index < there.length) return all.indexOf(there[index]!)
        return there.length ? all.indexOf(there.at(-1)!) + 1 : 0
      },
    })
  }, [move, side])

  // Where each icon sits while something is dragged: the dragged one leaves a hole, the others close up around it and
  // open a gap where it would land. The row's own layout never changes mid-drag, only these offsets, so the slots a drop
  // is measured against stay put.
  const fromHere = !!drag && drag.from === side && inRow.some((t) => t.id === drag.id)
  const gap = !drag
    ? null
    : drag.over?.side === side
      ? { index: drag.over.index, kind: drag.kind }
      : fromHere && !drag.over
        ? { index: inRow.findIndex((t) => t.id === drag.id), kind: drag.kind }
        : null
  const natural = layout(icons, split)
  const during = drag ? layout(icons, split, fromHere ? drag.id : undefined, gap) : natural
  const offsetOf = (id: string) => (during.at.get(id) ?? 0) - (natural.at.get(id) ?? 0)
  const hairlineOffset = (during.hairline ?? 0) - (natural.hairline ?? 0)

  // One Tab stop: the icon last focused here, else the open tab, else the first icon.
  const stops = [...inRowAll.map((t) => t.id), ...(hidden.length ? [MORE] : [])]
  const stop = current && stops.includes(current) ? current : stops.includes(active) ? active : stops[0]

  const announce = (text: string) => setSaid((was) => (was === text ? `${text}\u00a0` : text))
  const step = (t: TabEntry, by: -1 | 1) => {
    const target = stepTarget(movable, t.id, by)
    if (!target) {
      announce(endWords(t.label, by < 0))
      return
    }
    flushSync(() => {
      move!(t.id, side, target.index)
      announce(movedWords(t.label, target.place + 1, target.of))
    })
    // Focus stays on the icon, though React moved its node.
    const el = document.querySelector<HTMLElement>(`[data-side="${side}"] [data-roving="${CSS.escape(t.id)}"]`)
    if (el && document.activeElement !== el) el.focus()
  }
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey) return
    const id = (e.target as HTMLElement).closest<HTMLElement>('[data-roving]')?.dataset.roving
    const at = id ? stops.indexOf(id) : -1
    if (at < 0) return
    const arrow = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
    if (e.altKey) {
      const t = movable.find((x) => x.id === id)
      if (!arrow || !t) return
      e.preventDefault()
      step(t, arrow)
      return
    }
    const to = arrow ? (at + arrow + stops.length) % stops.length : e.key === 'Home' ? 0 : e.key === 'End' ? stops.length - 1 : -1
    if (to < 0) return
    e.preventDefault()
    row.current?.querySelector<HTMLElement>(`[data-roving="${CSS.escape(stops[to]!)}"]`)?.focus()
  }

  const icon = (t: TabEntry) => {
    const launcher = !!t.open
    const canDrag = !!(t.movable && move)
    const lifted = drag?.id === t.id && fromHere
    const button = (
      <button
        type="button"
        role={launcher ? undefined : 'tab'}
        aria-selected={launcher ? undefined : t.id === active}
        aria-haspopup={launcher ? 'dialog' : undefined}
        aria-label={t.name ?? t.label}
        aria-keyshortcuts={canDrag ? 'Alt+ArrowLeft Alt+ArrowRight' : undefined}
        tabIndex={t.id === stop ? 0 : -1}
        data-roving={t.id}
        data-movable={canDrag ? '' : undefined}
        {...GLIDE_ROW}
        className={`${TAB_CLASS} text-muted transition-[background-color,color] select-none hover:bg-raised hover:text-text aria-selected:text-text ${canDrag ? 'cursor-grab touch-none' : ''} ${lifted ? 'opacity-0' : ''}`}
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
                  kind: kindOf(t),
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
        <CountBadge count={t.badge ?? 0} on="panel" data-badge />
      </button>
    )
    const name = t.keys ? (
      <span className="flex items-center gap-8">
        {t.label} <Keys binding={t.keys} />
      </span>
    ) : (
      t.label
    )
    const menu: RowMenuActions = {
      across: true,
      ...(!!hide && !ALWAYS_SHOWN.has(t.id) && { hide: () => hide(t.id) }),
      ...(canDrag && {
        earlier: stepTarget(movable, t.id, -1) ? () => step(t, -1) : null,
        later: stepTarget(movable, t.id, 1) ? () => step(t, 1) : null,
      }),
      ...(order?.reordered && { reset: order.reset }),
    }
    const hideable = hasRowMenu(menu)
    const hint = (
      <Hint
        text={
          canDrag ? (
            <span className="flex flex-col gap-2">
              {name}
              <span className="text-muted">{moveKeys()}</span>
            </span>
          ) : (
            name
          )
        }
        side="bottom"
      >
        {hideable ? <ContextMenu.Trigger asChild>{button}</ContextMenu.Trigger> : button}
      </Hint>
    )
    return (
      <Slot key={t.id} id={t.id} offset={offsetOf(t.id)} sliding={!!drag}>
        {hideable ? (
          <RowMenu label={t.label} {...menu}>
            {hint}
          </RowMenu>
        ) : (
          hint
        )}
      </Slot>
    )
  }

  return (
    // The row takes the header's free width (and its full height, for the open tab's underline) whatever the tabs need,
    // so measuring it never feeds back. The open tab's name isn't here: it heads the panel body (PanelHeading).
    <div
      ref={row}
      role="toolbar"
      aria-label={side === 'left' ? 'Left sidebar icons' : 'Right sidebar icons'}
      className={`relative flex min-w-0 flex-1 items-center gap-2 self-stretch overflow-hidden ${drag ? 'pointer-events-none' : ''}`}
      data-side={side}
      onKeyDown={onKeyDown}
      onFocus={(e) => {
        const id = (e.target as HTMLElement).closest<HTMLElement>('[data-roving]')?.dataset.roving
        if (id) setCurrent(id)
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setCurrent(null)
      }}
    >
      <div role="tablist" aria-label={side === 'left' ? 'Left sidebar' : 'Panel'} className="relative flex min-w-0 items-center gap-2 self-stretch">
        {/* The open tab's underline, on the header's bottom edge: one line that slides to the tab you open. */}
        <HoverGlide follow='[aria-selected="true"]' shape={UNDERLINE} spring="base" className="rounded-full bg-accent" />
        {inRowAll.filter((t) => !t.open).map(icon)}
      </div>
      {split && (
        <m.span
          aria-hidden="true"
          data-hairline
          className="mx-4 h-16 w-px shrink-0 bg-border"
          animate={{ x: hairlineOffset }}
          transition={drag ? SLIDE : NO_SLIDE}
        />
      )}
      {inRowAll.filter((t) => t.open).map(icon)}
      {hidden.length > 0 && <MoreTabs tabs={hidden} choose={choose} focusable={stop === MORE} />}
      {/* The ruler: every tab and the More button, at natural width; never seen or reached. */}
      <div ref={ruler} aria-hidden="true" className="pointer-events-none invisible absolute top-0 left-0 flex w-max">
        {tabs.map((t) => (
          <span key={t.id} className={TAB_CLASS} />
        ))}
        <span className="size-24 shrink-0" />
      </div>
      <span role="status" aria-live="polite" className="sr-only">
        {said}
      </span>
      {drag && drag.from === side && <Lifted drag={drag} />}
    </div>
  )
}

const MORE = 'more'

/**
 * What a right-click on a sidebar icon or row offers: Move up / Move down (Move left / Move right in an icon row; dimmed
 * at either end), Reset order (only while the side's order isn't the one out of the box), and Hide icon, which Settings
 * → Appearance → Icons undoes. Each is left out when not given.
 */
export type RowMenuActions = {
  hide?: () => void
  // Moves the row one place; null at that end of its group (shown dimmed), undefined when it can't move at all.
  earlier?: (() => void) | null
  later?: (() => void) | null
  reset?: () => void
  // Up/down for a list of rows, left/right for an icon row.
  across?: boolean
}

export const hasRowMenu = ({ hide, earlier, later, reset }: RowMenuActions) =>
  !!hide || earlier !== undefined || later !== undefined || !!reset

const MENU_ITEM =
  'flex h-26 items-center rounded-sm px-8 text-sm whitespace-nowrap text-text outline-none data-disabled:text-faint data-highlighted:bg-raised'

export function RowMenu({ label, children, hide, earlier, later, reset, across }: RowMenuActions & { label: string; children: ReactNode }) {
  const moves = earlier !== undefined || later !== undefined
  return (
    <ContextMenu.Root modal={false}>
      {children}
      <ContextMenu.Portal>
        <ContextMenu.Content asChild>
          <m.div
            aria-label={`${label} icon`}
            className="z-50 flex min-w-140 flex-col rounded-lg border bg-panel p-4 shadow-floating outline-none"
            initial={MOTION.menu.initial}
            animate={MOTION.menu.animate}
            transition={MOTION.menu.transition}
          >
            {moves && (
              <>
                <ContextMenu.Item disabled={!earlier} onSelect={() => earlier?.()} className={MENU_ITEM}>
                  {across ? 'Move left' : 'Move up'}
                </ContextMenu.Item>
                <ContextMenu.Item disabled={!later} onSelect={() => later?.()} className={MENU_ITEM}>
                  {across ? 'Move right' : 'Move down'}
                </ContextMenu.Item>
              </>
            )}
            {reset && (
              <ContextMenu.Item onSelect={reset} className={MENU_ITEM}>
                Reset order
              </ContextMenu.Item>
            )}
            {hide && (
              <>
                {(moves || reset) && <ContextMenu.Separator className="my-4 h-px bg-border" />}
                <ContextMenu.Item onSelect={hide} className={MENU_ITEM}>
                  Hide icon
                </ContextMenu.Item>
              </>
            )}
          </m.div>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}

/** An icon's place in the row, offset while an icon is dragged. */
function Slot({ id, offset, sliding, children }: { id: string; offset: number; sliding: boolean; children: ReactNode }) {
  return (
    <m.span
      className="flex items-center self-stretch"
      data-slot={id}
      data-offset={offset}
      animate={{ x: offset }}
      transition={sliding ? SLIDE : NO_SLIDE}
    >
      {children}
    </m.span>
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
 * room; on an extremely narrow panel it truncates (the full name in a tooltip). The body's gap-18 is tightened under it.
 */
export function PanelHeading({ title, actions }: { title: string; actions?: ReactNode }) {
  const heading = (
    <h2 className={`${SECTION_LABEL} -mb-10 shrink-0`}>
      <Hint text={title} whenCut>
        <span className="min-w-0 truncate">{title}</span>
      </Hint>
    </h2>
  )
  if (!actions) return heading
  // A tab's own actions (a stack's header) on its title line, right-aligned.
  return (
    <div className="-mb-10 flex shrink-0 items-center justify-between gap-8" data-panel-heading>
      <h2 className={`${SECTION_LABEL} min-w-0`}>
        <Hint text={title} whenCut>
          <span className="min-w-0 truncate">{title}</span>
        </Hint>
      </h2>
      <div className="-my-4 flex shrink-0 items-center gap-2">{actions}</div>
    </div>
  )
}

/**
 * A tab's extension view without the heading it opens with when that heading is the tab's own name, since the chrome
 * draws the name (PanelHeading) for every tab in one style.
 */
export function withoutTabHeading(view: ExtensionView | undefined, title: string): ExtensionView | undefined {
  if (!view) return view
  const same = (node: ExtensionView) => node.type === 'heading' && node.text.trim().toLowerCase() === title.trim().toLowerCase()
  if (same(view)) return { type: 'stack', children: [] }
  if ((view.type !== 'stack' && view.type !== 'row') || !view.children.length) return view
  const [first, ...rest] = view.children
  if (same(first!)) return { ...view, children: rest }
  const inner = withoutTabHeading(first, title)
  return inner === first ? view : { ...view, children: [inner!, ...rest] }
}

function MoreTabs({ tabs, choose, focusable }: { tabs: TabEntry[]; choose: (id: string) => void; focusable: boolean }) {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="shrink-0"
          tabIndex={focusable ? 0 : -1}
          data-roving={MORE}
          aria-label={`More tabs: ${tabs.map((t) => t.label).join(', ')}`}
        >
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
