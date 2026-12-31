import { useCallback, useState, useSyncExternalStore, type FocusEvent, type PointerEvent } from 'react'
import { late } from './late.ts'
import { typesByTouch } from './layout.ts'
import type { SphereSpace } from './sphere-field.ts'
import './inbox.css'

// The Inbox's face, as the Inbox uses it: the sphere loaded late, and which space is pointed at. The sphere itself is
// inbox-sphere.tsx.

/** Fetched after the Inbox's own code, once the window is idle again: the list never waits for it. */
const code = late(() => import('./inbox-sphere.tsx'), { idle: true })

// ---------------------------------------------------------------------------------------------------------------------
// The space pointed at, on the ball or in the list. Kept outside React's tree, so going over the rows draws the sphere
// and the rows that change, never the whole Inbox.

type Lit = { id: string; from: 'dot' | 'row' }
let lit: Lit | undefined
const listeners = new Set<() => void>()
const onLit = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener))

export function light(id?: string, from: Lit['from'] = 'row') {
  if (id === lit?.id && (!id || from === lit?.from)) return
  lit = id ? { id, from } : undefined
  listeners.forEach((listener) => listener())
}

/** Whether a space's rows stand out: its dot is pointed at. A row pointed at has its own hover. */
export const useRowLit = (space?: string) => useSyncExternalStore(onLit, () => !!space && lit?.from === 'dot' && lit.id === space)

const spaceAt = (el: EventTarget | null) => (el instanceof Element ? el.closest<HTMLElement>('[data-inbox-of]')?.dataset.inboxOf : undefined)

// The last thing in the list was a tap, not a key. What's tapped takes focus, which is no pointing at it.
let tapped = false

/**
 * For what holds the list: a row under the pointer, or that focus moved to, lights its space's dot. Focus the Inbox gives
 * its first row as it opens doesn't, or the ball would never turn for someone who opened it with the keys. By touch no row
 * does: a small ball's label would stand over it with nothing to send it away. There only a dot tapped is named, until the
 * next tap.
 */
export const LIGHTS_DOTS = {
  onPointerOver: (e: PointerEvent) => {
    // The ball says what's under the pointer itself, and a finger has no hover.
    if (e.pointerType === 'touch' || (e.target as Element).closest('[data-inbox-sphere]')) return
    light(spaceAt(e.target))
  },
  onPointerLeave: (e: PointerEvent) => {
    if (e.pointerType !== 'touch') light()
  },
  onPointerDownCapture: (e: PointerEvent) => {
    tapped = e.pointerType === 'touch'
    if (tapped) light()
  },
  onKeyDownCapture: () => {
    tapped = false
  },
  onFocus: (e: FocusEvent) => {
    if (tapped || typesByTouch()) return
    if (e.relatedTarget?.closest('[data-inbox-view]')) light(spaceAt(e.target))
  },
  onBlur: (e: FocusEvent) => {
    // A press on the ball takes focus from the rows: the dot it's on stays named, for the click that follows.
    if (lit?.from === 'row' && !spaceAt(e.relatedTarget)) light()
  },
}

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Whether the sphere has no place here: its code didn't load, or it can't be drawn. Then the Inbox is as it is without
 * one, with no room left for it.
 */
export function useSphereOut() {
  const [undrawn, setUndrawn] = useState(false)
  const failed = useSyncExternalStore(code.subscribe, () => code.state().failed)
  const giveUp = useCallback(() => setUndrawn(true), [])
  return { out: undrawn || failed, giveUp }
}

type InboxFaceProps = {
  spaces: readonly SphereSpace[]
  size: 'large' | 'small'
  /** A space's dot was clicked or tapped. */
  onPick: (id: string) => void
  /** It can't be drawn. */
  giveUp: () => void
}

const pointAt = (id: string | undefined) => light(id, 'dot')

/**
 * The sphere, or its room until its code is in, so nothing moves when it comes. The large one and the words under it
 * stand in the middle of the view together.
 */
export function InboxFace({ spaces, size, onPick, giveUp }: InboxFaceProps) {
  const Sphere = code.use()?.InboxSphere
  const highlighted = useSyncExternalStore(onLit, () => lit?.id)
  return (
    <div className="w-full shrink-0" data-inbox-face={size}>
      {Sphere && <Sphere spaces={spaces} size={size} highlighted={highlighted} onHighlight={pointAt} onPick={onPick} giveUp={giveUp} />}
    </div>
  )
}
