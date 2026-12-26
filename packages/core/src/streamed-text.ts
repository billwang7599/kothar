// A reply's text as it streams lives only in the core (Chat.unsavedText) until the engine finishes it, so if Kothar is
// killed or crashes mid-reply, minutes of text would be gone. So it's also kept in the chat's folder as it comes, in
// streaming.txt: only the new text is appended, at most once per everyMs, so a long reply costs a few small writes a
// second and the log is never rewritten. When the text is finished (logged as text.completed) the file goes. At
// startup, a chat whose turn was cut off logs what the file held as its partial reply, before "Kothar quit during this
// turn" (chat-lifecycle.ts), just as a stopped turn logs what it had: Memory reads it as a reply, then the note.
import { appendFileSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { isUnread, readSavedText, setAside } from './damaged-file.ts'

export const STREAMED_FILE = 'streaming.txt'
/** How often new streamed text is written at most (ms): what a crash can lose at worst. */
const STREAMED_SAVE_MS = 500

type Pending = { dir: string; text: string; timer?: ReturnType<typeof setTimeout>; written: boolean }

/** Keeps each chat's streamed text in its folder (by chat id), until it's finished or the turn ends. */
export function openStreamedText(everyMs = STREAMED_SAVE_MS) {
  const pending = new Map<string, Pending>()

  // Writes what came since the last write. A failed write only means less is kept if Kothar dies before the end.
  const save = (id: string) => {
    const p = pending.get(id)
    if (!p) return
    clearTimeout(p.timer)
    p.timer = undefined
    if (!p.text) return
    const file = join(p.dir, STREAMED_FILE)
    try {
      // An earlier reply's text that couldn't be read or moved out of the way stays as it is.
      if (!isUnread(file)) {
        appendFileSync(file, p.text)
        p.written = true
      }
    } catch {}
    p.text = ''
  }

  return {
    /** New streamed text for the chat whose folder is dir; written within everyMs. */
    add(id: string, dir: string, text: string) {
      let p = pending.get(id)
      if (!p) pending.set(id, (p = { dir, text: '', written: false }))
      p.text += text
      if (p.timer) return
      p.timer = setTimeout(() => save(id), everyMs)
      p.timer.unref?.()
    },
    /** Writes what's waiting now. */
    save,
    /**
     * The text is finished and logged, or there's none: forget it and remove the file. Called before the log entry is
     * written, so a crash between the two loses the text rather than logging it twice.
     */
    drop(id: string) {
      const p = pending.get(id)
      if (!p) return
      pending.delete(id)
      clearTimeout(p.timer)
      if (p.written) rmSync(join(p.dir, STREAMED_FILE), { force: true })
    },
  }
}

/** What the chat says when a cut-off reply's text couldn't be read: the only copy of it is in that file. */
const UNREAD_REPLY = (file: string) => `Kothar can't read what this reply had written before it was cut off. It's kept in ${file}.`

/**
 * What a reply had streamed when Kothar stopped before finishing it, from the chat's folder, and removes the file. Read
 * once as the chat loads; empty when there's none. cutOff: the chat's last turn didn't end; after one that did, a file
 * left behind is only removed. One that can't be read is moved aside instead and tell hears where: a later load would
 * put its text after other messages, and the next reply would be written onto its end.
 */
export function takeStreamed(dir: string, cutOff: boolean, tell: (text: string) => void): string {
  const file = join(dir, STREAMED_FILE)
  if (!existsSync(file)) return ''
  const saved = cutOff ? readSavedText(file) : undefined
  if (saved?.is === 'unreadable') {
    tell(UNREAD_REPLY(setAside(file, undefined, 'unread') ?? file))
    return ''
  }
  rmSync(file, { force: true })
  return saved?.is === 'read' ? saved.text : ''
}
