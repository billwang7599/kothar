// Clear ended and its Undo.
import type { ExtensionHost } from '@kothar/extension-api'
import type { Lists } from './lists.ts'
import { removeLogs } from './output.ts'
import type { Proc } from './proc.ts'
import type { Changed } from './runner.ts'

// How long Clear ended offers Undo before the cleared processes' logs are deleted.
export const UNDO_MS = 8000

export type Cleared = ReturnType<typeof openCleared>

export function openCleared({ spaces, listOf }: Lists, changed: Changed, undoMs: number) {
  // Per space, the processes Clear ended took off the list, kept with their logs until Undo's time runs out.
  const cleared = new Map<string, { procs: Proc[]; order: string[]; timer: ReturnType<typeof setTimeout> }>()

  const forget = (spaceId: string) => {
    const held = cleared.get(spaceId)
    if (!held) return
    clearTimeout(held.timer)
    cleared.delete(spaceId)
    held.procs.forEach(removeLogs)
  }

  // Ended processes leave the list at once; their logs go when Undo is no longer offered.
  const clear = (host: ExtensionHost, spaceId: string) => {
    forget(spaceId)
    const list = listOf(spaceId)
    const procs = list.filter((p) => p.status !== 'running')
    if (!procs.length) return
    const order = list.map((p) => p.id)
    spaces.set(spaceId, list.filter((p) => p.status === 'running'))
    const timer = setTimeout(() => (forget(spaceId), changed(host, spaceId)), undoMs)
    cleared.set(spaceId, { procs, order, timer })
  }

  const undoClear = (spaceId: string) => {
    const held = cleared.get(spaceId)
    if (!held) return
    clearTimeout(held.timer)
    cleared.delete(spaceId)
    const rank = (p: Proc) => (held.order.includes(p.id) ? held.order.indexOf(p.id) : Infinity)
    spaces.set(spaceId, [...listOf(spaceId), ...held.procs].sort((a, b) => rank(a) - rank(b)))
  }

  return { cleared, forget, clear, undoClear }
}
