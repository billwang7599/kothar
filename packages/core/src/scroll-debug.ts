// The chat's scroll recorder (Debug mode only): the transcript sends what moved its view (scroll and wheel events,
// every move Kothar made and why, rows resizing), a batch a second, and it's kept as lines in the chat's own folder,
// chats/<id>/scroll-debug.jsonl, so a scroll bug seen once on a real trackpad can be read afterwards. Off, nothing is
// sent or kept. The file stops growing at MAX_BYTES; the next recording after a restart starts it again.
import { appendFileSync, existsSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** How big the file may grow before it's moved aside to scroll-debug.old.jsonl and started again. */
export const MAX_BYTES = 20 * 1024 * 1024
/** At most this many lines, each at most LINE_CHARS long, from one batch: anything past it is dropped. */
export const BATCH_LINES = 5000
export const LINE_CHARS = 2000
export const SCROLL_DEBUG_FILE = 'scroll-debug.jsonl'

export function openScrollDebug(deps: { chatsDir: string; has: (chatId: string) => boolean; debugMode: () => boolean }) {
  return (chatId: unknown, lines: unknown) => {
    if (!deps.debugMode() || typeof chatId !== 'string' || !deps.has(chatId) || !Array.isArray(lines)) return
    const kept = lines.slice(0, BATCH_LINES).filter((line): line is string => typeof line === 'string' && !line.includes('\n'))
    if (!kept.length) return
    const dir = join(deps.chatsDir, chatId)
    if (!existsSync(dir)) return
    const file = join(dir, SCROLL_DEBUG_FILE)
    if (existsSync(file) && statSync(file).size > MAX_BYTES) renameSync(file, join(dir, 'scroll-debug.old.jsonl'))
    appendFileSync(file, kept.map((line) => line.slice(0, LINE_CHARS)).join('\n') + '\n')
  }
}
