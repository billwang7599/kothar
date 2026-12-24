// The queue above the message box: messages waiting for the turn to end, or steered ones for its next step, and the
// user's own open to edit in place. Loaded late (chat.tsx), so launch doesn't carry it.
import { memo, useRef, useState } from 'react'
import { AnimatePresence, m } from 'motion/react'
import type { ClientMessage, Connectivity, QueuedMessage } from '@kothar/core/shared'
import { Button, Hint, MOTION } from '../controls.tsx'
import type { ChatView } from '../state.ts'
import { holdsMessages, OFFLINE_WORDS, OfflineIcon } from './above-composer.tsx'
import { PaperclipIcon } from './attachments.tsx'
import { EditBox } from './message-menu.tsx'
import { LOST_IN_RELOAD, type Held } from './outbox.ts'

type Send = (m: ClientMessage) => void

type QueuedProps = {
  chat: ChatView
  connected: boolean
  send: Send
  offline?: Connectivity
  /** Messages this window holds while the computer is offline (outbox.ts): queued rows like the rest, sent once it's back. */
  held?: Held[]
  /** Takes a held message back (its ×); it's only in this window, so this works while Kothar is out of reach too. */
  unhold?: (id: string) => void
}

// The queued message this window edits. original: its text when Edit was picked (the row keeps it once it has left the
// queue); typed: what the box holds; saved: the nonce of chat.queueEdited before Save, so the box closes once the
// answer comes, or LOST once the connection dropped before it did.
type QueueEdit = { id: string; original: string; saved?: number; typed?: string }
const LOST = -1

/** The open edits by chat id, kept in this window while another chat is open: coming back finds the box as it was. */
export const queueEdits = new Map<string, QueueEdit>()

// What Edit on a queued message says: the box, and a row open to edit elsewhere (another window, or left open before a
// restart).
export const QUEUE_EDIT_WORDS = {
  note: 'The queue waits while you edit.',
  gone: 'Already sent or removed, so this edit didn’t go. Your text is kept here.',
  others: 'Being edited:',
  waits: 'Waits until the edit is saved or cancelled',
} as const

/** Messages waiting for the turn to end, or steered ones for its next step, each with × while it can still be taken back.
 * The user's own can be edited in place (Edit), and the queue waits while one is open. offline: while the computer is
 * offline, the last line says they go once it's back. */
// The chat changes on every streamed chunk; the list reads only its id, queue, status and its last save's answer, so it
// draws again only when one of those (or another prop) does.
const sameQueued = (a: QueuedProps, b: QueuedProps) =>
  a.chat.id === b.chat.id && a.chat.queue === b.chat.queue && a.chat.status === b.chat.status && a.chat.queueEdited === b.chat.queueEdited &&
  a.connected === b.connected && a.send === b.send && a.offline === b.offline && a.held === b.held && a.unhold === b.unhold
export const QueuedMessages = memo(function QueuedMessages({ chat, connected, send, offline, held = [], unhold }: QueuedProps) {
  const [edit, showEdit] = useState(() => queueEdits.get(chat.id))
  const setEdit = (next?: QueueEdit) => {
    if (next) queueEdits.set(chat.id, next)
    else queueEdits.delete(chat.id)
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
  if ((saved && !saved.error) || (edit?.saved !== undefined && inQueue && !inQueue.editing && inQueue.text === edit.typed)) setEdit()
  else if (saving && !connected) setEdit({ ...edit, saved: LOST })
  // Left the queue under the user (sent before the hold landed, or removed in another window), or a save it refused:
  // the box stays with what was typed and says so; Send as new sends it as a message of its own. While a save waits for
  // its answer the row stays too, even if the queue has sent it meanwhile.
  const gone = !!edit && ((!saving && !inQueue) || !!saved?.error)
  const editQueued = (id: string, more: { text?: string; hold?: boolean }) => send({ type: 'chat.editQueued', chatId: chat.id, id, ...more })
  const open = (q: QueuedMessage) => {
    setEdit({ id: q.id, original: q.text })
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
      remove: () => send({ type: 'chat.unqueue', chatId: chat.id, id: q.id }),
      canRemove: connected,
      ...(q.byUser && !q.steering && { edit: () => open(q) }),
    })),
    ...held.map((h) => ({
      id: h.id,
      text: h.message.text,
      ...(h.names?.length && { attachments: h.names.map((name) => ({ name })) }),
      held: true as const,
      ...(h.lost && { lost: true as const }),
      remove: () => unhold?.(h.id),
      canRemove: !!unhold,
    })),
  ] as (Pick<QueuedMessage, 'id' | 'text' | 'report' | 'steering' | 'takeBack' | 'editing'> & {
    attachments?: { name: string }[]
    held?: true
    lost?: true
    remove: () => void
    canRemove: boolean
    edit?: () => void
  })[]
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
                      {q.attachments && (
                        <span className="flex max-w-full min-w-0 items-center gap-4 text-faint">
                          <PaperclipIcon />
                          <span className="truncate">{q.attachments.map((a) => a.name).join(', ')}</span>
                        </span>
                      )}
                      <EditBox
                        text={edit.typed ?? edit.original}
                        note={gone ? <span role="status" className="text-amber">{QUEUE_EDIT_WORDS.gone}</span> : QUEUE_EDIT_WORDS.note}
                        saveLabel={gone ? 'Send as new' : 'Save'}
                        // Emptied, one without files can't save (× drops it), so nothing goes away without the user asking.
                        canSave={(text) => connected && (gone || !!inQueue) && (text.trim() !== '' || (!gone && !!q.attachments?.length))}
                        save={(text) => {
                          if (gone) {
                            send({ type: 'chat.send', chatId: chat.id, text, draft: true })
                            return setEdit()
                          }
                          // Its Edit takes focus back when the box closes on the answer (Edit's ref).
                          refocus.current = q.id
                          setEdit({ ...edit, saved: answer?.nonce ?? 0, typed: text })
                          editQueued(q.id, { text })
                        }}
                        typing={(typed) => queueEdits.set(chat.id, { ...(queueEdits.get(chat.id) ?? edit), typed })}
                        cancel={() => close(q.id)}
                        backTo={backTo(q.id)}
                      />
                    </div>
                  ) : (
                    <div className="mb-4 flex items-center gap-8 rounded border border-dashed py-2 pr-4 pl-10 text-muted">
                      <Hint text={q.text} whenCut>
                        <span className="flex min-w-0 flex-1 items-center gap-6">
                          {q.steering && <span className="shrink-0 text-faint">Steering in at the next step:</span>}
                          {q.report && <span className="shrink-0 text-faint">Subagent {q.report.name} reported:</span>}
                          {/* Open in another window (or left open there before a restart): Edit here picks it up. */}
                          {q.editing && <span className="shrink-0 text-faint">{QUEUE_EDIT_WORDS.others}</span>}
                          {/* Its pasted files were gone after a reload: it won't send, and the row says why (outbox.ts). */}
                          {q.lost && <span className="shrink-0 text-amber">{LOST_IN_RELOAD}</span>}
                          {q.text && (
                            <span className="truncate" dir="auto">
                              {q.text}
                            </span>
                          )}
                          {q.attachments && (
                            <span className="flex min-w-0 shrink-0 items-center gap-4 text-faint last:shrink">
                              <PaperclipIcon />
                              <span className="truncate">{q.attachments.map((a) => a.name).join(', ')}</span>
                            </span>
                          )}
                        </span>
                      </Hint>
                      {q.edit && (
                        <Button
                          variant="ghost"
                          size="small"
                          className="shrink-0 disabled:text-faint"
                          aria-label="Edit queued message"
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
                          Edit
                        </Button>
                      )}
                      {q.steering && !q.takeBack ? (
                        <span className="shrink-0 text-faint">With the engine, can't be taken back</span>
                      ) : (
                        <Hint text={q.steering ? 'Take back' : 'Remove queued message'}>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="shrink-0"
                            aria-label={q.steering ? 'Take back' : 'Remove queued message'}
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
            {(held.length > 0 || chat.queue.some((q) => !q.steering)) && (
              <li className="flex items-center gap-6 text-sm text-faint">
                {held.length > 0 || (holdsMessages(offline) && chat.status === 'idle') ? (
                  <>
                    <OfflineIcon />
                    {OFFLINE_WORDS.queued}
                  </>
                ) : waitsForEdit ? (
                  QUEUE_EDIT_WORDS.waits
                ) : (
                  'Sends when this turn ends'
                )}
              </li>
            )}
          </ul>
        </m.div>
      )}
    </AnimatePresence>
  )
}, sameQueued)
