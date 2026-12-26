// A chat an extension holds after its turn, on disk (<chat>/held.json), for the waits that asked to outlive a restart
// (ExtensionWait.keep), such as Reconnect's pause until a usage limit resets. Without it a quit let go of the hold: a
// subagent held for the limit reported "cut off" to its lead on the next start, and the lead acted on it.
// turn.ts writes it whenever such a hold changes; the chat's loader reads it back. No file means nothing kept.
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import type { ExtensionWait } from '@kothar/extension-api'
import { readSavedJson } from './damaged-file.ts'
import { isRecord, writeFileAtomic } from './util.ts'

export const HELD_FILE = 'held.json'

export type SavedHold = { error?: string; waits: Record<string, ExtensionWait> }

/**
 * Writes a chat's kept hold safely, or removes the file when nothing is kept. Over an old one that couldn't be read too:
 * that hold is over once the chat has another, or none.
 */
export function saveHeld(dir: string, hold: SavedHold | undefined) {
  const file = join(dir, HELD_FILE)
  if (!hold || !Object.keys(hold.waits).length) return rmSync(file, { force: true })
  writeFileAtomic(file, JSON.stringify(hold, null, 2) + '\n')
}

const isWait = (wait: unknown): wait is ExtensionWait =>
  isRecord(wait) && typeof wait.text === 'string' && Array.isArray(wait.buttons) && wait.buttons.every((b) => isRecord(b) && typeof b.id === 'string' && typeof b.label === 'string')

/** What a chat says when it was paused, to go on by itself, and the file that said so was damaged. */
export const heldDamaged = (aside: string) => `This chat was paused and would have gone on by itself, but its saved pause was damaged. Send a message to go on. The old file is kept as ${aside}.`

/** A chat's kept hold, if any. A damaged file is moved aside (damaged-file.ts), and tell hears it, so the chat still loads. */
export function readHeld(dir: string, tell: (text: string) => void = () => {}): SavedHold | undefined {
  const saved = readSavedJson(join(dir, HELD_FILE), (value): SavedHold | undefined => {
    if (!isRecord(value) || !isRecord(value.waits)) return undefined
    const all = Object.entries(value.waits)
    const waits = all.filter((entry): entry is [string, ExtensionWait] => isWait(entry[1]))
    if (all.length && !waits.length) return undefined
    return { ...(typeof value.error === 'string' && { error: value.error }), waits: Object.fromEntries(waits.filter(([, wait]) => wait.keep === true)) }
  })
  if (saved.is === 'damaged') tell(heldDamaged(saved.aside))
  return saved.is === 'read' && Object.keys(saved.value.waits).length ? saved.value : undefined
}
