// What this window asked the core to give back: a waiting message taken back with ×, or an undone one. Each is saved here
// from the click until the core has heard the message is safe in this window, so a dropped connection, a reload or a quit
// in between neither loses it nor brings it back twice. The core keeps its copies as long (core hand-backs.ts). What
// went unanswered is asked for again in take-back.ts, which loads late; this part is in the first load, for Undo.
import type { ClientMessage, FilesBack, QueuedMessage, Upload } from '@kothar/core/shared'
import type { Pending } from './attachments.tsx'
import { computerKey } from '../computer-key.ts'
import { takeBacks } from '../drafts.ts'
import { contentsKept, refillPending } from '../pending-attachments.ts'
import { pendingFrom } from './use-attachments.ts'

type Send = (m: ClientMessage) => void

export type Asked = {
  chatId: string
  /** When, for one whose chat stays away. */
  askedAt: number
  /** The waiting message, for ×; an undone one's words come from the core alone. */
  message?: QueuedMessage
  /** Where the chat's log ended as × was pressed, so only an entry after it can be this message being sent; absent when
   * that isn't known. */
  logEnd?: number
  /** The core's answer, until putting it back worked. */
  back?: FilesBack & { text: string; at?: string[] }
  /** Asked for again, so the queue without it says nothing about it. */
  again?: true
  /** It's back in the window: its files there, by id. */
  files?: string[]
  /** Its files are saved here too, and the core was told. */
  done?: true
  /** The window that asked (its lock's name): another one open beside it leaves it alone. */
  by?: string
}

/** What storage says or keeps; undefined without storage, or with no room: only a reload loses it then. */
export const stored = <T,>(use: () => T) => {
  try {
    return use()
  } catch {
    return undefined
  }
}

const ASKED = computerKey('kothar.takeBack.')
/** By the message's id, or the one made up for an undo. */
export const asked = new Map<string, Asked>(
  stored(() =>
    Object.keys(localStorage).filter((key) => key.startsWith(ASKED)).flatMap((key): [string, Asked][] => {
      const ask = stored(() => JSON.parse(localStorage.getItem(key)!) as Asked)
      return ask?.chatId ? [[key.slice(ASKED.length), ask]] : []
    }),
  ),
)

const locks = typeof navigator === 'undefined' ? undefined : navigator.locks
let me: string | undefined
/** Holds a lock as long as this window is open, for others to tell by; undefined where there are none. */
function mine() {
  if (!me && locks) void locks.request((me = `${ASKED}${crypto.randomUUID()}`), () => new Promise(() => {}))
  return me
}
/** Leaves alone what another open window asked for. A reload's old page may take a moment to let go of its lock. */
export const leaveOthers = locks && asked.size > 0
  ? Promise.all(
      [...asked].map(async ([id, { by }]) => {
        const free = !by || (await locks.request(by, { signal: AbortSignal.timeout(500) }, () => true).catch(() => false))
        if (!free) asked.delete(id)
      }),
    )
  : undefined

/** Saves it as it is now. With no room, what storage had of it goes, so a reload doesn't go by something out of date. */
export function keepAsked(id: string, ask: Asked) {
  const by = mine()
  if (by) ask.by = by
  asked.set(id, ask)
  try {
    localStorage.setItem(ASKED + id, JSON.stringify(ask))
  } catch {
    stored(() => localStorage.removeItem(ASKED + id))
  }
}
export function forgetAsked(id: string) {
  asked.delete(id)
  stored(() => localStorage.removeItem(ASKED + id))
}

// What asks again (take-back.ts) loads with the queue once the window is idle, which may be long after the connection is
// back. early: what was asked for by the last snapshot it missed, the only ones that snapshot says anything about.
let early: ReadonlySet<string> = new Set(asked.keys())
export const askedEarly = () => early
const load = () => void import('./take-back.ts').catch((error: unknown) => console.warn('Kothar: taking messages back failed to load; the next connection tries again', error))
takeBacks.need = () => {
  early = new Set(asked.keys())
  if (asked.size) load()
}

/** Asks the core to undo a message: it comes back in come-back.ts. */
export function askUndo(chatId: string, entry: number, send: Send) {
  const undo = crypto.randomUUID()
  keepAsked(undo, { chatId, askedAt: Date.now() })
  send({ type: 'chat.undoMessage', chatId, entry, undo })
  load()
}

/** The core's answer came again, as a reload cut off saving the files: whichever is missing here gets its contents. */
export function fillAgain(ask: Asked, attachments: readonly Upload[]) {
  const files = pendingFrom(attachments)
  if (ask.files?.length === files.length) refillPending(new Map(files.map((file, i) => [ask.files![i]!, file])))
}

/** It's back in the message box, or set aside. The core hears once its files are saved here too. */
export function wasPutBack(id: string, files: readonly Pick<Pending, 'id'>[] | undefined, send: Send) {
  const ask = asked.get(id)
  if (!ask) return
  const { chatId, askedAt } = ask
  const put = { chatId, askedAt, files: files?.map((f) => f.id) ?? ask.files ?? [] }
  keepAsked(id, put)
  void contentsKept().then(() => {
    if (!asked.has(id)) return
    // Kept until the next connection, which says it again: this one may drop with it unheard.
    keepAsked(id, { ...put, done: true })
    send({ type: 'chat.handedBack', chatId, id, saved: true })
  })
}
