import { useState } from 'react'

/** Follows the pointer across the whole window until release, showing `cursor`, with text selection off meanwhile. */
export function useDrag(cursor: string) {
  const [dragging, setDragging] = useState(false)
  const start = (move: (at: PointerEvent) => void) => {
    setDragging(true)
    const body = document.body.style
    const saved = { userSelect: body.userSelect, cursor: body.cursor }
    body.userSelect = 'none'
    body.cursor = cursor
    const onUp = () => {
      setDragging(false)
      Object.assign(body, saved)
      removeEventListener('pointermove', move)
      removeEventListener('pointerup', onUp)
      removeEventListener('pointercancel', onUp)
    }
    addEventListener('pointermove', move)
    addEventListener('pointerup', onUp)
    addEventListener('pointercancel', onUp)
  }
  return [dragging, start] as const
}
