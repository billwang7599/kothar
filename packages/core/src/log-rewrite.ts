// Writing a long chat's whole log again without holding up everything else, as after the user deletes a message: a
// piece at a time to a file beside it, with a breath after each, the flush on another thread, then the rename. Until
// then the log and the chat in memory stay as they were, and the chat goes on: what it adds meanwhile is appended to
// the old log as ever, so a crash loses nothing, and is added to the new one last, just before the rename. The new log
// takes the old one's place and the chat's entries change in one step, so neither is ever ahead of the other.
import { readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { setImmediate as breath } from 'node:timers/promises'
import { rewriteLog } from './chat-store.ts'
import { plainFsError } from './fs-errors.ts'
import { openPieces } from './safe-save.ts'
import type { ChatEntry } from './shared.ts'

const LOG = 'log.jsonl'
// A log up to this long is written in one go (chat-store.ts rewriteLog): that's quick, and done before the call returns.
export const AT_ONCE_BYTES = 1_000_000
// The text written between two breaths: a few milliseconds' work.
export const PIECE_CHARS = 512 * 1024

/** Whether a chat's log is long enough to be written again in pieces. */
export const writesInPieces = (dir: string) => (statSync(join(dir, LOG), { throwIfNoEntry: false })?.size ?? 0) > AT_ONCE_BYTES

// Why the log wasn't written, in plain words when the disk refused: about the chat's folder, not the temp file the error
// names.
const notWritten = (error: unknown, dir: string) => {
  const why = plainFsError({ code: (error as NodeJS.ErrnoException).code }, dir)
  return why ? new Error(`Nothing was changed. ${why}`) : error
}

/** Writes a short chat's log.jsonl again before it returns (chat-store.ts rewriteLog). */
export function rewriteLogAtOnce(dir: string, entries: readonly ChatEntry[], changes: ReadonlyMap<number, ChatEntry>) {
  try {
    clearCutOffRewrites(dir)
    rewriteLog(dir, entries, changes)
  } catch (error) {
    throw notWritten(error, dir)
  }
}

// Removes what a rewrite cut off by a crash left beside the log: it holds messages the user may be deleting now.
function clearCutOffRewrites(dir: string) {
  for (const name of readdirSync(dir)) {
    if (name.startsWith(`${LOG}.`) && name.endsWith('.tmp')) rmSync(join(dir, name), { force: true })
  }
}

type RewriteSteps<T> = {
  /** The chat is gone (deleted meanwhile): nothing is left to write, and the promise gives undefined. */
  gone: () => boolean
  /** Runs right before the new log takes the old one's place. It throws to leave everything as it was. */
  landing: () => void
  /** Runs right after, before anything else can: changes the chat's entries to match. */
  landed: () => T
}

/**
 * Writes a chat's log.jsonl again in pieces, with changes (entry index → what stands there now) in place of those
 * entries. entries is the chat's own list, which may grow meanwhile but not change otherwise. One at a time per chat.
 * If it fails, the old log stays and the new one is removed.
 */
export async function rewriteLogInPieces<T>(dir: string, entries: readonly ChatEntry[], changes: ReadonlyMap<number, ChatEntry>, steps: RewriteSteps<T>): Promise<T | undefined> {
  let file: ReturnType<typeof openPieces> | undefined
  let next = 0
  // Writes the next piece; false once every entry is written.
  const writeMore = () => {
    let text = ''
    for (; next < entries.length && text.length < PIECE_CHARS; next++) text += JSON.stringify(changes.get(next) ?? entries[next]) + '\n'
    if (text) file!.add(text)
    return next < entries.length
  }
  try {
    clearCutOffRewrites(dir)
    file = openPieces(join(dir, LOG))
    while (!steps.gone() && writeMore()) await breath()
    if (!steps.gone()) await file.flush()
    if (steps.gone()) {
      file.drop()
      return undefined
    }
    steps.landing()
    // What was added since, usually nothing or an entry or two.
    while (writeMore());
    file.land()
  } catch (error) {
    file?.drop()
    throw notWritten(error, dir)
  }
  return steps.landed()
}
