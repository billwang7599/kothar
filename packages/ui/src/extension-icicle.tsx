import { useRef, useState, type KeyboardEvent } from 'react'
import type { ExtensionAction, ExtensionIcicleCell, ExtensionTone, ExtensionView } from '@kothar/extension-api'
import { Hint } from './controls.tsx'
import { ROW_PRESSABLE } from './row-states.ts'

type IcicleNode = Extract<ExtensionView, { type: 'icicle' }>
type Act = (action: ExtensionAction) => void

// Each tone as a cell's fill, its edge, and a legend's dot. Written out whole so Tailwind finds them.
const FILL: Record<ExtensionTone, string> = {
  normal: 'bg-text/10 border-text',
  muted: 'bg-muted/15 border-muted',
  faint: 'bg-transparent border-faint border-dashed',
  accent: 'bg-accent/20 border-accent',
  success: 'bg-green/20 border-green',
  warning: 'bg-amber/20 border-amber',
  error: 'bg-red/20 border-red',
}
const DOT: Record<ExtensionTone, string> = {
  normal: 'bg-text',
  muted: 'bg-muted',
  faint: 'border border-dashed border-faint',
  accent: 'bg-accent',
  success: 'bg-green',
  warning: 'bg-amber',
  error: 'bg-red',
}
const PLAIN = 'bg-raised border-border'

const CELL = '[data-icicle-cell]'

// The cell to move to from `cell` on an arrow key: along its row, or in the row above or below, the one under its
// middle (else the nearest). Rows without cells are skipped.
function nextCell(chart: HTMLElement, cell: HTMLElement, key: string): HTMLElement | undefined {
  const rows = [...chart.querySelectorAll<HTMLElement>('[data-icicle-row]')].filter((row) => row.querySelector(CELL))
  const row = cell.closest<HTMLElement>('[data-icicle-row]')!
  const at = rows.indexOf(row)
  const cells = (r: HTMLElement) => [...r.querySelectorAll<HTMLElement>(CELL)]
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const own = cells(row)
    return own[own.indexOf(cell) + (key === 'ArrowRight' ? 1 : -1)]
  }
  if (key === 'Home' || key === 'End') {
    const own = cells(row)
    return key === 'Home' ? own[0] : own.at(-1)
  }
  const other = rows[at + (key === 'ArrowDown' ? 1 : -1)]
  if (!other) return undefined
  const middle = (Number(cell.dataset.from) + Number(cell.dataset.to)) / 2
  let best: HTMLElement | undefined
  let bestDistance = Infinity
  for (const candidate of cells(other)) {
    const from = Number(candidate.dataset.from)
    const to = Number(candidate.dataset.to)
    const distance = middle >= from && middle < to ? 0 : 1 + Math.abs(middle - (from + to) / 2)
    if (distance < bestDistance) [best, bestDistance] = [candidate, distance]
  }
  return best
}

function moveBetween(e: KeyboardEvent<HTMLElement>) {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
  const cell = (e.target as HTMLElement).closest<HTMLElement>(CELL)
  if (!cell) return
  e.preventDefault()
  nextCell(e.currentTarget, cell, e.key)?.focus()
}

// The list a narrow chart becomes: Up and Down move through every cell.
function moveInList(e: KeyboardEvent<HTMLElement>) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-icicle-item]')]
  const at = all.indexOf(document.activeElement as HTMLElement)
  if (at < 0) return
  e.preventDefault()
  all[at + (e.key === 'ArrowDown' ? 1 : -1)]?.focus()
}

// After a click, Enter or drag the chart is often drawn anew, and the focused cell with it, which leaves the keyboard
// nowhere (on the page's body). The cell that takes Tab then takes it back, so arrows and Enter keep working; it never
// takes focus from anything else.
function reclaim(el: HTMLElement | null) {
  if (!el || !el.closest('[role="dialog"]')) return
  const active = document.activeElement
  if (!active || active === document.body) el.focus({ preventScroll: true })
}

/** An icicle view: rows of cells over one axis, or a list of them when narrow (see the type in @kothar/extension-api). */
export function Icicle({ node, act }: { node: IcicleNode; act: Act }) {
  // A drag across a row (node.range): the row, and the cells it was pressed on and is over now.
  const [drag, setDrag] = useState<{ row: number; start: ExtensionIcicleCell; over: ExtensionIcicleCell }>()
  const dragged = drag && { from: Math.min(drag.start.from, drag.over.from), to: Math.max(drag.start.to, drag.over.to) }
  const endDrag = () => {
    if (drag && dragged && node.range && drag.start.key !== drag.over.key) {
      act({ name: node.range, value: `${Math.max(node.from, dragged.from)}-${Math.min(node.to, dragged.to)}` })
    }
    setDrag(undefined)
  }
  const span = Math.max(1, node.to - node.from)
  const marked = new Set(node.marked ?? [])
  const pick = (cell: ExtensionIcicleCell) => act({ name: node.action, value: cell.key })
  const all = node.rows.flatMap((row) => row.cells)
  // One cell takes Tab: the picked one, else the first; the arrows reach the rest.
  const tabbable = all.some((cell) => cell.key === node.selected) ? node.selected : all[0]?.key
  const chart = useRef<HTMLDivElement>(null)

  const cellButton = (cell: ExtensionIcicleCell, row: number) => {
    const from = Math.max(node.from, cell.from)
    const to = Math.min(node.to, cell.to)
    if (to <= from) return null
    const selected = cell.key === node.selected
    const inDrag = !!dragged && drag!.row === row && drag!.start.key !== drag!.over.key && cell.from >= dragged.from && cell.to <= dragged.to
    const button = (
      <button
        type="button"
        ref={cell.key === tabbable ? reclaim : undefined}
        data-icicle-cell
        data-dragged={inDrag || undefined}
        onPointerDown={node.range ? (e) => e.button === 0 && e.isPrimary !== false && setDrag({ row, start: cell, over: cell }) : undefined}
        onPointerEnter={drag && drag.row === row ? () => setDrag({ ...drag, over: cell }) : undefined}
        data-from={from}
        data-to={to}
        data-tone={cell.tone}
        data-marked={marked.has(cell.key) || undefined}
        aria-pressed={selected}
        aria-label={cell.text ? `${cell.label}: ${cell.text}` : cell.label}
        tabIndex={cell.key === tabbable ? 0 : -1}
        onClick={() => pick(cell)}
        className={`@container absolute inset-y-0 flex min-w-[3px] flex-col items-start gap-2 overflow-hidden rounded-sm border-l-2 px-4 py-2 text-left hover:brightness-110 ${
          cell.tone ? FILL[cell.tone] : PLAIN
        } ${selected ? 'z-10 outline-2 -outline-offset-2 outline-text' : inDrag ? 'outline-2 -outline-offset-2 outline-accent brightness-110' : marked.has(cell.key) ? 'outline-1 -outline-offset-1 outline-accent' : ''} transition-[filter,outline-color] duration-150`}
        style={{ left: `calc(${((from - node.from) / span) * 100}% + 1px)`, width: `calc(${((to - from) / span) * 100}% - 2px)` }}
      >
        <span className="max-w-full shrink-0 truncate text-xs leading-none text-muted tabular-nums @max-[27px]:hidden">{cell.label}</span>
        {/* Too narrow to read: only its colour shows; its name is still read out, and a click opens it. */}
        {cell.text && <span className="line-clamp-3 max-w-full text-xs leading-snug text-text [overflow-wrap:anywhere] @max-[27px]:hidden">{cell.text}</span>}
      </button>
    )
    return cell.hint ? (
      <Hint key={cell.key} text={cell.hint}>
        {button}
      </Hint>
    ) : (
      <span key={cell.key} className="contents">
        {button}
      </span>
    )
  }

  const legend = node.legend?.length ? (
    <ul className="flex flex-wrap gap-x-14 gap-y-4 text-xs text-muted" aria-label="What the colours mean" data-icicle-legend>
      {node.legend.map((entry) => {
        const item = (
          <li className={`flex items-center gap-6 ${entry.hint ? 'cursor-help' : ''}`}>
            <span className={`size-8 shrink-0 rounded-sm ${entry.tone ? DOT[entry.tone] : 'border border-border bg-raised'}`} />
            {entry.label}
          </li>
        )
        return entry.hint ? (
          <Hint key={entry.label} text={entry.hint}>
            {item}
          </Hint>
        ) : (
          <span key={entry.label} className="contents">
            {item}
          </span>
        )
      })}
    </ul>
  ) : null

  return (
    <div className="@container flex min-w-0 flex-col gap-8" data-icicle>
      <div
        ref={chart}
        role="group"
        aria-label={node.label}
        className={`grid min-w-0 grid-cols-[max-content_minmax(0,1fr)] gap-x-8 gap-y-2 @max-[419px]:hidden ${node.range ? 'select-none' : ''}`}
        onKeyDown={moveBetween}
        onPointerUp={drag ? endDrag : undefined}
        onPointerLeave={drag ? () => setDrag(undefined) : undefined}
        data-icicle-chart
      >
        {/* Two columns: the rows' labels, as wide as the widest and never wrapped ("Groups of 16" once broke into a
            50 px column), then the bars. Each row is `contents`, so its label and bar sit in the shared columns. */}
        {node.rows.map((row, i) => (
          <div key={i} className="contents" data-icicle-row>
            <span className="self-center text-right text-xs leading-tight whitespace-nowrap text-faint" data-icicle-row-label>
              {row.label}
            </span>
            <div className="relative h-68 min-w-0">{row.cells.map((cell) => cellButton(cell, i))}</div>
          </div>
        ))}
        {node.ends && (
          <div className="col-start-2 flex justify-between gap-8 text-xs text-faint" data-icicle-ends>
            <span>{node.ends[0]}</span>
            <span>{node.ends[1]}</span>
          </div>
        )}
      </div>
      <div className="hidden min-w-0 flex-col gap-12 @max-[419px]:flex" aria-label={node.label} role="group" onKeyDown={moveInList} data-icicle-list>
        {node.rows.map((row, i) =>
          row.cells.length ? (
            <section key={i} className="flex min-w-0 flex-col gap-2">
              <h4 className="text-xs font-medium text-muted">{row.label}</h4>
              <ul className="flex min-w-0 flex-col">
                {row.cells.map((cell) => (
                  <li key={cell.key}>
                    <button
                      type="button"
                      ref={cell.key === tabbable ? reclaim : undefined}
                      data-icicle-item
                      aria-pressed={cell.key === node.selected}
                      onClick={() => pick(cell)}
                      className={`flex w-full min-w-0 items-start gap-8 rounded px-6 py-4 text-left ${marked.has(cell.key) ? 'bg-accent/10' : ''} ${ROW_PRESSABLE}`}
                    >
                      <span className={`mt-5 size-7 shrink-0 rounded-full ${cell.tone ? DOT[cell.tone] : 'border border-border bg-raised'}`} />
                      <span className="flex min-w-0 flex-col gap-2">
                        <span className="text-xs text-muted tabular-nums">{cell.label}</span>
                        {cell.text && <span className="line-clamp-3 text-sm [overflow-wrap:anywhere]">{cell.text}</span>}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null,
        )}
      </div>
      {legend}
    </div>
  )
}
