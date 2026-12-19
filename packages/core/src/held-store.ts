// A chat an extension holds after its turn, on disk (<chat>/held.json), for the waits that asked to outlive a restart
// (ExtensionWait.keep), such as Reconnect's pause until a usage limit resets. Without it a quit let go of the hold: a
// subagent held for the limit reported "cut off" to its lead on the next start, and the lead acted on it.
// turn.ts writes it whenever such a hold changes; the chat's loader reads it back. No file means nothing kept.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ExtensionWait } from '@kothar/extension-api'
import { isRecord } from './util.ts'

export const HELD_FILE = 'held.json'

export type SavedHold = { error?: string; waits: Record<string, ExtensionWait> }

/** Writes a chat's kept hold, or removes the file when nothing is kept. Written beside it first, then renamed over it. */
export function saveHeld(dir: string, hold: SavedHold | undefined) {
  const file = join(dir, HELD_FILE)
  if (!hold || !Object.keys(hold.waits).length) return rmSync(file, { force: true })
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, JSON.stringify(hold, null, 2) + '\n')
  renameSync(temp, file)
}

const isWait = (wait: unknown): wait is ExtensionWait =>
  isRecord(wait) && typeof wait.text === 'string' && Array.isArray(wait.buttons) && wait.buttons.every((b) => isRecord(b) && typeof b.id === 'string' && typeof b.label === 'string')

/** A chat's kept hold, if any. A file that doesn't read as one counts as none, so a hand edit can't stop the chat loading. */
export function readHeld(dir: string): SavedHold | undefined {
  const file = join(dir, HELD_FILE)
  if (!existsSync(file)) return undefined
  let saved: unknown
  try {
    saved = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
  if (!isRecord(saved) || !isRecord(saved.waits)) return undefined
  const waits = Object.fromEntries(Object.entries(saved.waits).filter(([, wait]) => isWait(wait) && wait.keep === true)) as Record<string, ExtensionWait>
  if (!Object.keys(waits).length) return undefined
  return { ...(typeof saved.error === 'string' && { error: saved.error }), waits }
}
