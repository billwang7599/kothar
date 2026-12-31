// The queue above the message box: messages waiting for the turn to end, or steered ones for its next step, and the
// user's own open to edit in place. Loaded late (chat.tsx), so launch doesn't carry it.
import { memo, useRef, useState } from 'react'
import { AnimatePresence, m } from 'motion/react'
import type { ClientMessage, Connectivity, QueuedMessage } from '@kothar/core/shared'
import { computerKey } from '../computer-key.ts'
import { Button, Hint, MOTION } from '../controls.tsx'
import { turnOnModes } from '../drafts.ts'
import { NO_HOVER } from '../layout.ts'
import { PanelIcon } from '../panel-icons.tsx'
import type { ChatView } from '../state.ts'
import { holdsMessages, OFFLINE_WORDS, OfflineIcon, SENDS_ONCE_BACK } from './above-composer.tsx'
import { PaperclipIcon } from './attachments.tsx'
import { EditBox } from './message-menu.tsx'
import { goes, type Held } from './outbox.ts'
import { stored } from './handed-back.ts'
import { putBack, takeBack, typedKey } from './take-back.ts'

type Send = (m: ClientMessage) => void

type QueuedProps = {
  chat: ChatView
  connected: boolean
  send: Send
  offline?: Connectivity
  /** Messages this window holds while the computer is offline (outbox.ts): queued rows like the rest, sent once it's back. */
  held?: Held[]
  /** Takes a held message back (its ×); it's only in this window, so this works while Kothar is out of reach too. False
   * when it's gone already. */
  unhold?: (id: string) => boolean
}

// The queued message this window edits. original: its text when Edit was picked (the row keeps it once it has left the
// queue); typed: what the box holds; saved: the nonce of chat.queueEdited before Save, so the box closes once the
// answer comes, or LOST once the connection dropped before it did.
type QueueEdit = { id: string; original: string; saved?: number; typed?: string }
const LOST = -1

// What's typed is kept twice: this window's open edits (sessionStorage), so a reload finds the box as it was, and each
// message's words (localStorage), for whoever opens it next after the app quit or the window closed.
const EDITS_KEY = computerKey('kothar.queueEdits')

/** The open edits by chat id, kept in this window while another chat is open: coming back finds the box as it was. */
export const queueEdits = new Map<string, QueueEdit>(
  // A save the reload cut off goes by the queue, as one a dropped connection did.
  stored(() => (JSON.parse(sessionStorage.getItem(EDITS_KEY) ?? '[]') as [string, QueueEdit][]).map(([id, e]) => [id, e.saved === undefined ? e : { ...e, saved: LOST }])),
)
const keepEdit = (chatId: string, next?: QueueEdit) => {
  const id = (next ?? queueEdits.get(chatId))?.id
  if (next) queueEdits.set(chatId, next)
  else queueEdits.delete(chatId)
  stored(() => sessionStorage.setItem(EDITS_KEY, JSON.stringify([...queueEdits])))
  stored(() => (next?.typed === undefined ? id && localStorage.removeItem(typedKey(id)) : localStorage.setItem(typedKey(next.id), next.typed)))
}

/** On a held message's row whose files were gone when the window opened again. */
export const LOST_FILES = "Its files are gone, so it won't send. Take it back and attach them again:"
/** On the row of one a closed window left, too old or too unsure to send by itself (outbox.ts, back: 'waits'). */
export const WAITS_FOR_YOU = "Left from before, so it won't send by itself. Take it back to send it:"

// What a message Kothar hasn't said it has yet says (outbox.ts), in the queue's last line; maybe: on its ×. unsure: an
// older Kothar can't tell a repeat, so it isn't sent again.
export const SEND_WORDS = {
  sending: 'Sending…',
  back: SENDS_ONCE_BACK,
  unsure: 'Kothar may already have this. Check the chat before sending it again.',
  maybe: 'Take back. Kothar may already have it',
} as const

// What Edit on a queued message says: the box, and a row open to edit elsewhere (another window, or left open before a
// restart).
export const QUEUE_EDIT_WORDS = {
  note: 'The queue waits while you edit.',
  taking: 'Taking it back from the agent first…',
  steer: 'The agent won’t see it while you edit. Save adds it.',
  gone: 'Already sent or removed, so this edit didn’t go. Your text is kept here.',
  others: 'Being edited:',
  waits: 'Waits until the edit is saved or cancelled',
} as const

/** Left from when its space was archived in Kothar 0.6.3 or before (core put-away.ts). */
export const UNTIL_WRITTEN = 'Waits until you write here'

// The pencil shows while its row is hovered or holds keyboard focus, always on a touch screen, and on a row open to edit
// elsewhere, which waits on the user. Its room is kept, so the text never moves; hidden, it still takes clicks.
const PENCIL =
  'transition-opacity duration-120 ease-out motion-reduce:transition-none opacity-0 group-hover/row:opacity-100 ' +
  'group-has-[:focus-visible]/row:opacity-100 [@media(hover:none)]:opacity-100'

// What a row says before the message. On a phone it has its own line, so the message's words get a whole one too.
const LABEL = 'shrink-0 wrap-break-word max-[480px]:w-full'

const Files = ({ names, className }: { names: readonly { name: string }[]; className: string }) => (
  <span className={`flex min-w-0 items-center gap-4 text-faint ${className}`}>
    <PaperclipIcon />
    <span className="truncate">{names.map((a) => a.name).join(', ')}</span>
  </span>
)

/** Messages waiting for the turn to end, or steered ones for its next step, each with × while it can still be taken back:
 * the user's own go back in the message box (take-back.ts), the rest are only removed. The user's own can be edited in place (the pencil), and the queue waits while one is open; a steered one is taken back
 * from the engine first, and goes into the turn again when the box closes. offline: while the computer is
 * offline, the last line says they go once it's back. */
// The chat changes on every streamed chunk; the list reads only its id, queue, status and its last save's answer, so it
// draws again only when one of those (or another prop) does.
const sameQueued = (a: QueuedProps, b: QueuedProps) =>
  a.chat.id === b.chat.id && a.chat.queue === b.chat.queue && a.chat.status === b.chat.status && a.chat.queueEdited === b.chat.queueEdited &&
  a.connected === b.connected && a.send === b.send && a.offline === b.offline && a.held === b.held && a.unhold === b.unhold
export const QueuedMessages = memo(function QueuedMessages({ chat, connected, send, offline, held = [], unhold }: QueuedProps) {
  const [edit, showEdit] = useState(() => queueEdits.get(chat.id))
  const setEdit = (next?: QueueEdit) => {
    keepEdit(chat.id, next)
    showEdit(next)
  }
  // Focus goes back to the row's Edit once the box closes (its ref, below), unless the user moved it meanwhile.
  const refocus = useRef<string>(undefined)
  const answer = chat.queueEdited
  const saving = edit?.saved !== undefined && edit.saved !== LOST
  const saved = saving && answer?.id === edit.id && answer.nonce !== edit.saved ? answer : undefined
  const inQueue = edit && chat.queue.find((q) => q.id === edit.id)
  // Saved and landed (the answer says so, or the queue has it): the box closes, while drawing (no effect), and the row
  // shows the new text. A dropped connection takes the answer with it, so the box goes by the queue from then on.
  // Gone from the queue by then, the chat itself says whether the saved words went, so they're never offered again.
  const landed = edit?.saved === LOST && !inQueue && chat.entries?.some((e) => e.type === 'user.message' && e.text === edit.typed)
  if ((saved && !saved.error) || landed || (edit?.saved !== undefined && inQueue && !inQueue.editing && inQueue.text === edit.typed)) setEdit()
  else if (saving && !connected) setEdit({ ...edit, saved: LOST })
  // Left the queue under the user (sent before the hold landed, or removed in another window), or a save it refused:
  // the box stays with what was typed and says so; Send as new sends it as a message of its own. While a save waits for
  // its answer the row stays too, even if the queue has sent it meanwhile.
  const gone = !!edit && ((!saving && !inQueue) || !!saved?.error)
  const editQueued = (id: string, more: { text?: string; hold?: boolean }) => send({ type: 'chat.editQueued', chatId: chat.id, id, ...more })
  const open = (q: QueuedMessage) => {
    // Left open before a restart, or in a window since closed: what was typed there comes along.
    const typed = q.editing && stored(() => localStorage.getItem(typedKey(q.id)))
    setEdit({ id: q.id, original: q.text, ...(typed && { typed }) })
    editQueued(q.id, { hold: true })
  }
  const close = (id: string) => {
    if (!gone) editQueued(id, {})
    setEdit()
  }
  const backTo = (id: string) => () => {
    const active = document.activeElement
    if (active && active !== document.body) return
    document.querySelector<HTMLElement>(`[data-queued-edit="${CSS.escape(id)}"]`)?.focus({ preventScroll: true })
  }
  // A held message shows as the queued row it becomes once the core has it, so nothing moves when it's sent.
  const rows = [
    // The one being edited that has left the queue keeps its row, first, so its box (and what was typed) stays; not its
    // files, which Send as new doesn't send.
    ...(edit && !inQueue ? [{ id: edit.id, text: edit.original, remove: () => {}, canRemove: false }] : []),
    ...chat.queue.map((q) => ({
      ...q,
      remove: () => (q.byUser ? takeBack(chat, q, send) : send({ type: 'chat.unqueue', chatId: chat.id, id: q.id })),
      canRemove: connected,
      ...(q.byUser && (!q.steering || q.takeBack) && { edit: () => open(q) }),
    })),
    ...held.map((h) => ({
      id: h.id,
      text: h.message.text,
      ...(h.names?.length && { attachments: h.names.map((name) => ({ name })) }),
      held: true as const,
      ...(h.lost ? { stuck: LOST_FILES } : !goes(h) && { stuck: WAITS_FOR_YOU }),
      ...(h.maybe && { maybe: true as const }),
      byUser: true as const,
      remove: () => {
        if (!unhold?.(h.id)) return
        const { text, attachments } = h.message
        const modes = h.message.modes ?? h.picked
        // Its mode (Plan first) is on again with it: sending used it up.
        if (putBack(chat.id, { text, attachments, modes, missing: attachments ? [] : h.names }).inBox) turnOnModes(chat.id, modes, send)
      },
      // Not one on its way. With a mode, only while the core can hear that it's on again: the words alone, sent once it's
      // back, could edit.
      canRemove: !!unhold && !h.flying && (connected || !(h.message.modes ?? h.picked)?.length),
    })),
  ] as (Pick<QueuedMessage, 'id' | 'text' | 'byUser' | 'report' | 'steering' | 'takeBack' | 'resteer' | 'editing' | 'untilWritten'> & {
    attachments?: { name: string }[]
    held?: true
    /** Why it won't go by itself. */
    stuck?: string
    maybe?: true
    remove: () => void
    canRemove: boolean
    edit?: () => void
  })[]
  const going = held.some(goes)
  const unsure = held.some((h) => h.maybe && !h.flying)
  const waiting = chat.queue.filter((q) => !q.steering && !q.resteer)
  const waitsForUser = !going && !unsure && waiting.length > 0 && waiting.every((q) => q.untilWritten)
  const waitsForEdit = chat.queue.some((q) => q.editing)
  return (
    <AnimatePresence initial={false}>
      {rows.length > 0 && (
        <m.div key="queue" {...MOTION.collapse}>
          <ul className="mx-auto mb-8 flex max-w-column flex-col text-sm" aria-label="Queued messages">
            <AnimatePresence initial={false}>
              {rows.map((q) => (
                <m.li key={q.id} {...MOTION.collapse} data-held={q.held ? '' : undefined}>
                  {edit?.id === q.id ? (
                    <div className="mb-8 flex flex-col items-end gap-6">
                      {q.attachments && <Files names={q.attachments} className="max-w-full" />}
                      <EditBox
                        text={edit.typed ?? edit.original}
                        note={
                          gone ? (
                            <span role="status" className="text-amber">
                              {QUEUE_EDIT_WORDS.gone}
                            </span>
                          ) : (
                            QUEUE_EDIT_WORDS[q.steering ? 'taking' : q.resteer && chat.status !== 'stopping' ? 'steer' : 'note']
                          )
                        }
                        saveLabel={gone ? 'Send as new' : 'Save'}
                        // Emptied, one without files can't save (× drops it), so nothing goes away without the user asking.
                        canSave={(text) => connected && (gone || (!!inQueue && !(q.steering && q.editing))) && (text.trim() !== '' || (!gone && !!q.attachments?.length))}
                        save={(text) => {
                          if (gone) {
                            send({ type: 'chat.send', chatId: chat.id, text, draft: true })
                            return setEdit()
                          }
                          // The ask to take it back was lost with the connection (or another window saved it): ask again.
                          if (q.steering) return editQueued(q.id, { hold: true })
                          // Its Edit takes focus back when the box closes on the answer (Edit's ref).
                          refocus.current = q.id
                          setEdit({ ...edit, saved: answer?.nonce ?? 0, typed: text })
                          editQueued(q.id, { text })
                        }}
                        typing={(typed) => keepEdit(chat.id, { ...(queueEdits.get(chat.id) ?? edit), typed })}
                        cancel={() => close(q.id)}
                        backTo={backTo(q.id)}
                      />
                    </div>
                  ) : (
                    // On a touch screen its two buttons are 44 px wide each, side by side (touch.css).
                    <div className={`group/row mb-4 flex items-center max-[480px]:flex-wrap rounded border border-dashed py-2 pr-4 pl-10 text-muted ${NO_HOVER ? '' : 'gap-x-8'}`}>
                      <Hint text={q.text} whenCut>
                        <span className="flex min-w-0 flex-1 items-center gap-x-6 max-[480px]:flex-wrap">
                          {q.steering && <span className={`${LABEL} text-faint`}>Joins in at the next step:</span>}
                          {q.report && <span className={`${LABEL} text-faint`}>Subagent {q.report.name} reported:</span>}
                          {/* Open in another window (or left open there before a restart): Edit here picks it up. */}
                          {q.editing && <span className={`${LABEL} text-faint`}>{QUEUE_EDIT_WORDS.others}</span>}
                          {/* Beside others that do go, it says so itself; else the last line does. */}
                          {q.untilWritten && !waitsForUser && <span className={`${LABEL} text-faint`}>{UNTIL_WRITTEN}:</span>}
                          {q.stuck && <span className={`${LABEL} text-amber`}>{q.stuck}</span>}
                          {q.text && (
                            <span className="truncate" dir="auto">
                              {q.text}
                            </span>
                          )}
                          {q.attachments && <Files names={q.attachments} className="shrink-0 last:shrink" />}
                        </span>
                      </Hint>
                      {q.edit && (
                        <Hint text="Edit">
                          <Button
                            variant="ghost"
                            size="icon"
                            className={`shrink-0 disabled:text-faint ${q.editing ? '' : PENCIL}`}
                            aria-label={q.steering ? 'Edit message' : 'Edit queued message'}
                            data-queued-edit={q.id}
                            disabled={!connected || edit !== undefined}
                            ref={(node: HTMLButtonElement | null) => {
                              if (!node || refocus.current !== q.id) return
                              refocus.current = undefined
                              const active = document.activeElement
                              if (!active || active === document.body) node.focus({ preventScroll: true })
                            }}
                            onClick={q.edit}
                          >
                            <PanelIcon icon="pencil" title="Edit" />
                          </Button>
                        </Hint>
                      )}
                      {q.steering && !q.takeBack ? (
                        <span className={`${LABEL} text-faint`}>Already with the agent, can't be taken back</span>
                      ) : (
                        <Hint text={q.maybe ? SEND_WORDS.maybe : q.byUser ? 'Take back' : 'Remove queued message'}>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="shrink-0"
                            aria-label={q.byUser ? 'Take back' : 'Remove queued message'}
                            disabled={!q.canRemove}
                            onClick={q.remove}
                          >
                            ×
                          </Button>
                        </Hint>
                      )}
                    </div>
                  )}
                </m.li>
              ))}
            </AnimatePresence>
            {(going || unsure || waiting.length > 0) && (
              <li className="flex items-center gap-6 text-sm text-faint">
                {waitsForUser && !waitsForEdit ? (
                  UNTIL_WRITTEN
                ) : holdsMessages(offline) && (going || (!unsure && chat.status === 'idle')) ? (
                  <>
                    <OfflineIcon />
                    {OFFLINE_WORDS.queued}
                  </>
                ) : going || unsure ? (
                  SEND_WORDS[!connected && going ? 'back' : unsure ? 'unsure' : 'sending']
                ) : waitsForEdit ? (
                  QUEUE_EDIT_WORDS.waits
                ) : (
                  'Sends when this reply is done'
                )}
              </li>
            )}
          </ul>
        </m.div>
      )}
    </AnimatePresence>
  )
}, sameQueued)
