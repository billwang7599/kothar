// What a turn changed, for the quiet changes line under its reply: what extensions report with host.changed (a note, a
// rule), gathered while the turn runs and logged as one turn.changes entry once it ends, after onTurnCompleted, so
// what an extension reports there (Memory's saved rules) joins the same line. A report while the chat is idle gets an
// entry of its own. The entry is for the user: memory skips it (memory.ts reads only messages), so it adds nothing to
// what agents see.
import type { Chat } from './chat.ts'
import type { ChangeItem, ChatEntry } from './shared.ts'
import type { TurnFiles } from './turn-files.ts'

export type TurnChangesDeps = {
  now: () => Date
  append: (chat: Chat, entry: ChatEntry) => void
  // The files each turn changed (turn-files.ts), listed first on its line.
  files?: Pick<TurnFiles, 'collect'>
}

// The most rows one turn's line keeps; a turn that changed more lists the first ones (files first).
const CHANGES_MAX_ITEMS = 200

export function openTurnChanges(deps: TurnChangesDeps) {
  const { now, append, files } = deps
  // What extensions reported for each chat's running turn, in order.
  const reported = new WeakMap<Chat, ChangeItem[]>()
  // Keys already given, so two turns ending in the same millisecond don't share copies.
  let last = ''
  let n = 0

  // A key for the turn's kept copies: its end time, safe as a folder name, unique in this core.
  const keyOf = () => {
    const at = now().toISOString().replace(/[:.]/g, '-')
    n = at === last ? n + 1 : 0
    last = at
    return n ? `${at}-${n}` : at
  }

  const write = (chat: Chat, items: ChangeItem[], key = keyOf()) => {
    if (!items.length) return
    append(chat, { at: now().toISOString(), type: 'turn.changes', key, items: items.slice(0, CHANGES_MAX_ITEMS) })
  }

  const busy = (chat: Chat) => chat.status !== 'idle' || chat.ending === true

  return {
    // An extension's report (host.changed): kept for the running turn, or logged at once when the chat is idle.
    report(chat: Chat, item: ChangeItem) {
      if (!busy(chat)) return write(chat, [item])
      reported.set(chat, [...(reported.get(chat) ?? []), item])
    },
    // The turn ended and extensions heard of it: everything it changed goes in one entry, its files first. What
    // extensions reported is taken at once, so a next turn's reports never join it. When the turn ran a command in a
    // git folder (a git status) or changed a lot (turn-files.ts rowsOf), its files take a moment, so it's a promise the
    // core waits on before queued messages run; otherwise it's logged at once.
    ended(chat: Chat): Promise<void> | undefined {
      const items = reported.get(chat) ?? []
      reported.delete(chat)
      if (!files) return void write(chat, items)
      const key = keyOf()
      let changed: ReturnType<TurnFiles['collect']>
      try {
        changed = files.collect(chat, key)
      } catch {
        changed = []
      }
      if (Array.isArray(changed)) return void write(chat, [...changed, ...items], key)
      return changed.then(
        (found) => write(chat, [...found, ...items], key),
        () => write(chat, items, key),
      )
    },
  }
}

export type TurnChanges = ReturnType<typeof openTurnChanges>
