// A number picked on a slider (DESIGN.md → Sliders): a thin track, the accent fill up to a round thumb, and the number
// beside it in tabular figures. It snaps to stops, which may be uneven (finer at the low end), and is positioned by stop,
// not by value, so 2…10 get as much room as 10…100. The thumb glides to a stop picked by key or click and follows the
// pointer at once while dragged. Nothing is saved while dragging: onInput gets each stop it passes (so warnings can
// follow it) and onCommit the one it's let go on. A slider may also mark its default with a tick, show a unit after the
// number, move several stops on Shift+←/→, and go back to its default on a double-click.
import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { NumberWarning } from '@kothar/extension-api'

/** The stops a slider snaps to: steps inside min…max, or every whole number between them. */
export function stopsOf(min: number, max: number, steps?: readonly number[]): number[] {
  const inside = steps?.filter((step) => step >= min && step <= max) ?? []
  if (inside.length >= 2) return [...new Set(inside)].sort((a, b) => a - b)
  const all: number[] = []
  for (let n = Math.ceil(min); n <= max; n++) all.push(n)
  return all.length >= 2 ? all : [min, max]
}

/** The stop nearest a value, as an index; a value between two stops goes to the nearer (the lower on a tie). */
export function nearestStop(stops: readonly number[], value: number): number {
  let best = 0
  for (let i = 1; i < stops.length; i++) if (Math.abs(stops[i]! - value) < Math.abs(stops[best]! - value)) best = i
  return best
}

/** The warning for a value: the first whose range holds it. */
export const warningFor = (warn: readonly NumberWarning[] | undefined, value: number) =>
  warn?.find((w) => (w.from === undefined || value >= w.from) && (w.upTo === undefined || value <= w.upTo))

// Page Up/Down move this share of the stops (at least one).
const PAGE_SHARE = 0.2

/**
 * The value a slider shows: what's saved, or the stop it was moved to until the saved value catches up (a save goes
 * through the core, so without this the thumb would jump back for a moment after it's let go).
 */
export function useSliderValue(value: number) {
  const [pending, setPending] = useState<number>()
  const [was, setWas] = useState(value)
  if (value !== was) {
    setWas(value)
    setPending(undefined)
  }
  return [pending ?? value, setPending] as const
}

type SliderProps = {
  /** Its name for screen readers. */
  label: string
  value: number
  min: number
  max: number
  steps?: readonly number[]
  disabled?: boolean
  /** Each stop the thumb passes while it's dragged, or the one a key or click picks (before onCommit). */
  onInput?(value: number): void
  /** The stop it's let go on, or that a key or click picks. */
  onCommit(value: number): void
  /** A small tick on the track at this value, such as the default. */
  mark?: number
  /** After the number, and in what screen readers hear ("560 px"); the number's room grows to fit it. */
  unit?: string
  /** How many stops Shift+←/→ move (one without it). */
  shiftStops?: number
  /** A double-click on the track: back to the default. */
  onReset?(): void
  /**
   * Words in place of the number, for a saved value no stop stands for (an older install's "No limit"): the thumb sits
   * at the nearest stop, and moving it picks that stop as usual. The room beside the track grows to fit them.
   */
  valueText?: string
}

/** The thumb's size in px (size-14), which its travel along the track leaves room for at each end. */
const THUMB = 14
/** Where the thumb's centre sits along the track for a share of it: inset by its radius at both ends. */
export const thumbAt = (percent: number) => `calc(${THUMB / 2}px + (100% - ${THUMB}px) * ${percent / 100})`

export function Slider({ label, value, min, max, steps, disabled, onInput, onCommit, mark, unit, shiftStops, onReset, valueText }: SliderProps) {
  const stops = stopsOf(min, max, steps)
  const at = nearestStop(stops, value)
  const last = stops.length - 1
  const track = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState(false)
  const percent = (at / last) * 100
  // The thumb's centre travels between its own radius from each end, so at the ends it stays inside the track and never
  // reaches the number beside it; the fill ends under the thumb's centre.
  const along = thumbAt(percent)
  const markAt = mark === undefined || last === 0 ? undefined : thumbAt((nearestStop(stops, mark) / last) * 100)
  const text = valueText ?? (unit ? `${stops[at]} ${unit}` : String(stops[at]))
  // Room for the widest number and its unit, so the row never jumps as it changes.
  const textWidth = `${Math.max(String(stops[last]).length + (unit ? unit.length + 1 : 0), valueText?.length ?? 0)}ch`

  const pick = (index: number) => {
    const next = stops[Math.max(0, Math.min(last, index))]!
    onInput?.(next)
    if (next !== value) onCommit(next)
  }
  const stopAt = (clientX: number) => {
    const box = track.current?.getBoundingClientRect()
    if (!box || box.width === 0) return at
    const travel = box.width - THUMB
    if (travel <= 0) return at
    return Math.round(Math.max(0, Math.min(1, (clientX - box.left - THUMB / 2) / travel)) * last)
  }
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    e.currentTarget.querySelector<HTMLElement>('[role="slider"]')?.focus()
    setDragging(true)
    onInput?.(stops[stopAt(e.clientX)]!)
  }
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return
    const next = stops[stopAt(e.clientX)]!
    if (next !== value) onInput?.(next)
  }
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return
    setDragging(false)
    const next = stops[stopAt(e.clientX)]!
    onInput?.(next)
    onCommit(next)
  }
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const page = Math.max(1, Math.round(last * PAGE_SHARE))
    const step = e.shiftKey && shiftStops ? shiftStops : 1
    const moves: Record<string, number> = {
      ArrowRight: at + step,
      ArrowUp: at + step,
      ArrowLeft: at - step,
      ArrowDown: at - step,
      PageUp: at + page,
      PageDown: at - page,
      Home: 0,
      End: last,
    }
    const to = moves[e.key]
    if (to === undefined || disabled) return
    e.preventDefault()
    pick(to)
  }

  return (
    <div className="flex min-w-0 items-center gap-8" data-slider>
      <div
        ref={track}
        className={`group relative flex h-20 w-160 min-w-96 shrink touch-none items-center ${disabled ? 'opacity-50' : 'cursor-pointer'}`}
        data-dragging={dragging ? '' : undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          // The pointer was taken away mid-drag: keep the stop it showed rather than leave it unsaved.
          if (!dragging) return
          setDragging(false)
          onCommit(value)
        }}
        onDoubleClick={() => {
          if (!disabled) onReset?.()
        }}
      >
        <div className="relative h-4 w-full overflow-hidden rounded-full bg-raised shadow-sunken">
          <div className="slider-glide absolute inset-y-0 left-0 rounded-full bg-accent" style={{ width: along }} />
        </div>
        {markAt !== undefined && (
          <div aria-hidden className="pointer-events-none absolute top-1/2 h-10 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-faint" style={{ left: markAt }} data-slider-mark />
        )}
        <div
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-label={label}
          aria-valuemin={stops[0]}
          aria-valuemax={stops[last]}
          aria-valuenow={stops[at]}
          aria-valuetext={unit || valueText ? text : undefined}
          aria-disabled={disabled || undefined}
          aria-orientation="horizontal"
          className="slider-thumb slider-glide absolute top-1/2 size-14 -translate-x-1/2 -translate-y-1/2 rounded-full border bg-panel-solid shadow-raised"
          style={{ left: along }}
          onKeyDown={onKeyDown}
        />
      </div>
      <span className="shrink-0 text-right whitespace-nowrap tabular-nums" style={{ width: textWidth }} aria-hidden data-slider-value>
        {text}
      </span>
    </div>
  )
}

/** A slider's warning for its value, inline in amber; a new one rises in (styles.css note-rise), so it never snaps. */
export function SliderWarning({ warn, value }: { warn?: readonly NumberWarning[]; value: number }) {
  const shown = warningFor(warn, value)
  if (!shown) return null
  return (
    <p key={shown.text} className="slider-warning text-sm text-amber wrap-break-word" role="status" data-slider-warning>
      {shown.text}
    </p>
  )
}
