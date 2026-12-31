import { useCallback, useState, type MouseEvent, type PointerEvent } from 'react'
import { createSphere, type SphereSpace, type SphereState } from './sphere-field.ts'
import { Text, TextRow } from './text-row.tsx'
import { useAppearance } from './themes.tsx'

type InboxSphereProps = {
  /** Every space, in any order; each one's place on the ball comes from its id. */
  spaces: readonly SphereSpace[]
  /** Large while nothing waits, small above the list. */
  size: 'large' | 'small'
  /** The space whose row or dot is pointed at: its dot stands out with its name, and turns to the front. */
  highlighted?: string
  /** The pointer came onto a space's dot, or left it. */
  onHighlight: (id: string | undefined) => void
  /** A space's dot was clicked or tapped. */
  onPick: (id: string) => void
  /** There's no canvas to draw on, or drawing failed. */
  giveUp?: () => void
}

const STATE_WORDS: Record<SphereState, string> = { idle: '', running: 'running', reply: 'replied', needs: 'needs you' }

/**
 * The face of the Inbox: a ball of faint dots on which each space is a bright one (sphere-field.ts; DESIGN.md → The
 * Inbox's sphere). Only a picture: the rows and `sphereLine` say the same in words, so it's hidden from screen readers
 * and has no Tab stop. Where a canvas can't be drawn on there's nothing, and the Inbox takes its room away.
 *
 * It fills the room the Inbox gives it (inbox-face.tsx, inbox.css). As that glides to a new size, the ball is always as
 * large as fits in it.
 */
export function InboxSphere({ spaces, size, highlighted, onHighlight, onPick, giveUp }: InboxSphereProps) {
  const [sphere] = useState(() => createSphere(giveUp))
  const appearance = useAppearance()
  const box = useCallback((el: HTMLElement | null) => (el ? sphere?.mount(el) : undefined), [sphere])
  // A ref runs as React puts a change on the page: the ball hears of it then, without another render.
  const news = useCallback((el: HTMLElement | null) => (el ? sphere?.show(spaces, highlighted, appearance) : undefined), [sphere, spaces, highlighted, appearance])
  const label = useCallback((el: HTMLElement | null) => sphere?.label(el), [sphere])
  // Told as this is put on the page, before it's painted.
  const none = useCallback((el: HTMLElement | null) => (el ? giveUp?.() : undefined), [giveUp])
  if (!sphere) return <span ref={none} hidden />
  const under = ({ nativeEvent: e }: MouseEvent, finger?: boolean) => sphere.at(e.offsetX, e.offsetY, finger)
  const move = (e: PointerEvent) => {
    // A finger has no hover: it only taps.
    if (e.pointerType === 'touch') return
    sphere.pointer(true)
    const id = under(e)
    if (id !== highlighted) onHighlight(id)
  }
  const leave = () => {
    sphere.pointer(false)
    if (highlighted) onHighlight(undefined)
  }
  const pick = (e: MouseEvent) => {
    const finger = (e.nativeEvent as globalThis.PointerEvent).pointerType === 'touch'
    // A mouse picks the dot that's named: WebKit rounds where a click is, which at the edge of a dot's reach misses it.
    const id = under(e, finger) ?? (finger ? undefined : highlighted)
    if (!id) return
    // A finger points at nothing before it taps.
    if (finger) onHighlight(id)
    onPick(id)
  }
  const named = spaces.find((s) => s.id === highlighted)
  return (
    <div
      ref={box}
      aria-hidden
      className="relative size-full"
      onPointerMove={move}
      onPointerLeave={leave}
      onClick={pick}
      data-inbox-sphere={size}
    >
      <span ref={news} hidden />
      {named && (
        <div ref={label} className="pointer-events-none absolute z-1 w-max rounded border bg-elevated px-8 py-2 text-sm shadow-raised">
          <TextRow after={STATE_WORDS[named.state] && <Text kind="value" className="text-muted">{STATE_WORDS[named.state]}</Text>}>
            <Text kind="preview">{named.name}</Text>
          </TextRow>
        </div>
      )}
    </div>
  )
}
