import { useLayoutEffect, useRef, useState } from 'react'
import { m } from 'motion/react'
import { DropdownMenu } from 'radix-ui'
import { Button, Hint, MOTION, SECTION_LABEL } from './controls.tsx'
import { PanelIcon } from './panel-icons.tsx'

/**
 * The right panel's tab row: one icon per tab, its name on hover and keyboard focus (and as its accessible name). The
 * open tab's name is the first line of the panel body (`PanelHeading`), so the row holds only icons and switching tabs
 * never moves one. Tabs that don't fit the panel's width move into a "More" menu at the end of the row (icons and
 * names), and the open tab always stays in the row. Nothing scrolls sideways.
 */
export type TabEntry = { id: string; label: string; icon?: string }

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

type PanelTabsProps = { tabs: TabEntry[]; active: string; choose: (id: string) => void }

export function PanelTabs({ tabs, active, choose }: PanelTabsProps) {
  const row = useRef<HTMLDivElement>(null)
  const ruler = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState(0)
  const [widths, setWidths] = useState<number[]>([])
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
  return (
    // The row takes the header's free width (and its full height, for the open tab's underline) whatever the tabs need,
    // so measuring it never feeds back. The open tab's name isn't here: it heads the panel body (PanelHeading).
    <div ref={row} className="relative flex min-w-0 flex-1 items-center gap-2 self-stretch overflow-hidden">
      <div role="tablist" aria-label="Panel" className="flex min-w-0 items-center gap-2 self-stretch">
        {tabs.map(
          (t, i) =>
            shown[i] && (
              <Hint key={t.id} text={t.label} side="bottom">
                <button
                  type="button"
                  role="tab"
                  aria-selected={t.id === active}
                  aria-label={t.label}
                  className={`${TAB_CLASS} text-muted transition-[background-color,color] after:absolute after:inset-x-6 after:-bottom-7 after:h-2 after:rounded-full after:bg-accent after:opacity-0 after:transition-opacity hover:bg-raised hover:text-text aria-selected:text-text aria-selected:after:opacity-100`}
                  onClick={() => choose(t.id)}
                >
                  <PanelIcon icon={t.icon} title={t.label} />
                </button>
              </Hint>
            ),
        )}
      </div>
      {hidden.length > 0 && <MoreTabs tabs={hidden} choose={choose} />}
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
                onSelect={() => choose(t.id)}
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
