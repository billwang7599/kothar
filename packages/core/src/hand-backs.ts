// What the core gave back to a window (a waiting message taken back with ×, an undone one) and hasn't heard is saved
// there: the words and the files, in <chat>/handed-back.json until the window says so (chat.handedBack). A socket that
// took the bytes proves nothing, since a paired device can drop its connection halfway, and these can be the only copy.
// The window asks again once it's connected (ChatState.handedBack names what waits), so a restart in between loses
// nothing. One that never answers, such as an older Kothar's window, leaves its files here for 30 days, as an unsent
// upload is kept (uploads.ts); its words aren't kept, since it can't ask for them.
import { join } from 'node:path'
import { attachmentsHere } from './attachment-paths.ts'
import type { Chat } from './chat.ts'
import { readSavedJson, removeSaved, saveJson } from './damaged-file.ts'
import { unusedFiles } from './message-edits.ts'
import type { Reply } from './protocol.ts'
import type { Attachment } from './shared.ts'
import { deleteCopies, giveBack } from './take-back.ts'
import { isRecord, messageOf } from './util.ts'

export const HANDED_BACK_FILE = 'handed-back.json'
const STALE_MS = 30 * 24 * 60 * 60 * 1000

export type HandBack = {
  id: string
  at: string
  files: Attachment[]
  /** Absent once saved, and on disk for a window that won't say it has them. */
  text?: string
  modes?: string[]
  /** An undone message's place in the log: until the entry there is removed, the undo hasn't happened. */
  entry?: number
  /** The files it got, when some couldn't be read: only these go once it has them. */
  given?: string[]
  /** The window has it, but the running turn may still say it took the message in, so the files stay until it ends. */
  saved?: true
  /** The window will say it has them, and may ask again. On disk, having its text says the same. */
  confirms?: boolean
}

const isHandBack = (value: unknown): value is HandBack =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  typeof value.at === 'string' &&
  Array.isArray(value.files) &&
  value.files.every((f) => isRecord(f) && typeof f.name === 'string' && typeof f.path === 'string')

const isUndone = (chat: Chat, { entry }: HandBack) => entry === undefined || chat.entries[entry]?.type === 'entry.removed'

/** The ids of what a window may still ask for again, for ChatState. */
export const owedIds = (chat: Chat) => (chat.handedBack ?? []).filter((b) => b.confirms && !b.saved).map((b) => b.id)

export function openHandBacks({ stage, now }: { stage: (path: string) => { id: string; size: number }; now: () => Date }) {
  // The window each one goes to: the last that asked, so one asked for again before an undo landed goes to the new socket.
  const windows = new WeakMap<HandBack, Reply>()

  const find = (chat: Chat, id: string) => chat.handedBack?.find((b) => b.id === id)
  // Throws when it couldn't be saved; it's then in memory only.
  const save = (chat: Chat, all: HandBack[]) => {
    chat.handedBack = all.length ? all : undefined
    const file = join(chat.dir, HANDED_BACK_FILE)
    if (!all.length) return removeSaved(file)
    saveJson(file, all.map(({ confirms, text, modes, ...rest }) => ({ ...rest, ...(confirms && text !== undefined && { text, ...(modes && { modes }) }) })))
  }
  const trySave = (chat: Chat, all: HandBack[]) => {
    try {
      save(chat, all)
    } catch (error) {
      console.error(`Kothar couldn't save what it gave back in ${chat.dir}: ${messageOf(error)}`)
    }
  }
  const without = (chat: Chat, back: HandBack) => (chat.handedBack ?? []).filter((b) => b !== back)

  // Off the list first, so its own files no longer count as used.
  const finish = (chat: Chat, back: HandBack) => {
    trySave(chat, without(chat, back))
    deleteCopies(unusedFiles(chat, back.given ?? back.files.map((f) => f.path)))
  }

  const answer = (chat: Chat, back: HandBack) => {
    const { id, text = '', modes, files, entry, confirms } = back
    const [chatId, kept] = [chat.info.id, confirms && { kept: id }]
    const given = giveBack(files, stage, (parts) =>
      windows.get(back)?.(
        entry === undefined
          ? { type: 'chat.takenBack', chatId, id, text, ...kept, ...parts }
          : { type: 'chat.undone', chatId, text, ...(modes && { modes }), ...kept, ...parts },
      ),
    )
    if (given.length === files.length) delete back.given
    else back.given = given
    // Written before it was answered, so only what changed since is.
    if (back.given) trySave(chat, chat.handedBack ?? [])
  }

  return {
    /** Saves what's about to be given back, before the message leaves the queue or the log. Throws when it can't be. */
    keep(chat: Chat, back: Omit<HandBack, 'at'>, to: Reply) {
      const kept: HandBack = { ...back, at: now().toISOString() }
      windows.set(kept, to)
      save(chat, [...(chat.handedBack ?? []).filter((b) => b.id !== back.id), kept])
    },
    /** Gives it to its window, once the message is out of the queue or the log. */
    give(chat: Chat, id: string) {
      const back = find(chat, id)
      if (back) answer(chat, back)
    },
    /** The window connected again without an answer: it goes there now, or as its undo lands. */
    again(chat: Chat, id: string, to: Reply) {
      const back = find(chat, id)
      if (!back?.confirms || back.saved) return
      windows.set(back, to)
      if (isUndone(chat, back)) answer(chat, back)
    },
    /** The window has it saved: the core's copies go, now or once the running turn can't have taken the message in. */
    saved(chat: Chat, id: string) {
      const back = find(chat, id)
      if (!back) return
      if (!chat.takenBack?.has(id)) return finish(chat, back)
      const { text: _, modes: __, ...rest } = back
      trySave(chat, [...without(chat, back), { ...rest, saved: true }])
    },
    /** The turn it was steered into is over, without taking it in. */
    turnOver(chat: Chat, id: string) {
      const back = find(chat, id)
      if (back?.saved) finish(chat, back)
    },
    /** It wasn't given back after all: the undo failed, or the turn took the message in. Its files stay. */
    drop(chat: Chat, id: string) {
      const back = find(chat, id)
      if (back) trySave(chat, without(chat, back))
    },
    /** As a chat loads: what a crash left half done, or nobody asked for in 30 days, goes. */
    loaded(chat: Chat) {
      const oldest = now().getTime() - STALE_MS
      for (const back of [...(chat.handedBack ?? [])]) {
        // Kothar stopped before the message left the queue or the log: it's still there, files and all.
        if (!isUndone(chat, back) || chat.queue.some((q) => q.id === back.id)) this.drop(chat, back.id)
        else if (back.saved || !(Date.parse(back.at) > oldest)) finish(chat, back)
      }
    },
  }
}
export type HandBacks = ReturnType<typeof openHandBacks>

/** What a chat still has to give back, read as it loads. One that's damaged is moved aside, its files left. */
export function readHandedBack(dir: string): HandBack[] | undefined {
  const saved = readSavedJson(join(dir, HANDED_BACK_FILE), (value) => (Array.isArray(value) ? value.filter(isHandBack) : undefined))
  if (saved.is !== 'read' || !saved.value.length) return undefined
  return saved.value.map((back) => ({ ...back, confirms: typeof back.text === 'string', files: attachmentsHere(join(dir, 'attachments'), back.files) ?? [] }))
}
