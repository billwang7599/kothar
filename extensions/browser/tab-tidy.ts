// Closes the tabs agents are finished with, so they don't pile up in the user's Chrome. Kothar keeps whose each tab is:
// the ones a chat opened, or took, and the ones its pages opened while it worked. They're due to close:
// - when a chat's turn ends: all but the one it's on, which its next message carries on in;
// - when it finishes, is archived or is deleted: all of them;
// - when it has been idle for IDLE_MS: all of them, and it's told if it comes back.
//
// A tab that's due still waits while the user may be on it (each way to Chrome says: Kothar.unseen in relay.ts and
// direct.ts), while it's shown or handed to them (lend), and while it saves a download. One that's no longer the space's
// (dragged out, closed) is forgotten. Only tabs in this record are ever closed: a tab whose owner isn't known is left.
//
// The record is kept in a file, so a restart neither loses tabs nor closes a wrong one: Chrome never gives a target id
// twice. Nothing here opens Chrome, or runs while there's nothing to close: with Chrome gone, what's due waits until it's
// next connected, and one timer covers every tab.
import type { Connection } from './tab-connections.ts'
import { readSaved, save as saveFile } from './saved.ts'

// How long a chat's own tab stays after its last turn: a night's pause keeps it, a space left for good doesn't.
export const IDLE_MS = 12 * 60 * 60_000
// How soon a tab that couldn't close yet is looked at again: this, doubling up to RETRY_MAX_MS.
export const RETRY_MS = 60_000
const RETRY_MAX_MS = 60 * 60_000
// How long a tab the user was shown stays theirs when they never clicked Done (the chat was stopped, say).
export const LENT_MS = 60 * 60_000
const LEAVE_MS = 2000

// Asked of either way to Chrome before closing a tab: { unseen } when the user isn't on it, { gone } when it's no longer
// the space's.
export const UNSEEN = 'Kothar.unseen'

// Run in a page just before it's closed, so it can't ask "Leave site?": closing one that asks also brings its tab to the
// front. Opening the document anew takes away every listener on it and its window, and its frames. An XML page can't be.
export const LEAVE_SCRIPT = 'try { document.open(); document.close() } catch { onbeforeunload = null }'

type Held = { space: string; chat: string; due?: true }
// tabs: by target id. current: each chat's own tab. idle: since when each chat with tabs has been idle. closed: the chats
// whose own tab Kothar closed, until they're told.
type State = { tabs: Record<string, Held>; current: Record<string, string>; idle: Record<string, number>; closed: string[] }
const isRecord = (value: unknown) => typeof value === 'object' && value !== null && !Array.isArray(value)
const isWhole = ({ tabs, current, idle, closed }: Record<string, unknown>) => isRecord(tabs) && isRecord(current) && isRecord(idle) && Array.isArray(closed)

export type TidyOptions = {
  // The space's connection, making one only if Chrome is connected to Kothar now; never opens Chrome.
  connected: (spaceId: string) => Promise<Connection | undefined>
  // Where the record is kept; in memory only without it.
  file?: () => string | undefined
  // Whether the chat is still there.
  chatIs?: (chatId: string) => 'here' | 'archived' | 'gone'
  now?: () => number
}

export function createTidy(options: TidyOptions) {
  const now = options.now ?? Date.now
  const tabs = new Map<string, Held>()
  const current = new Map<string, string>()
  const idle = new Map<string, number>()
  const closed = new Set<string>()
  // Tabs being closed now: no chat may pick one up.
  const closing = new Set<string>()
  // Chats whose tabs the user has been shown. all: any tab of the space, for a chat with none of its own.
  const lent = new Map<string, { space: string; all: boolean; opened: boolean; until: number }>()
  const sweeping = new Map<string, Promise<void>>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let retryAt: number | undefined
  let retryMs = RETRY_MS

  const save = () => {
    const file = options.file?.()
    if (!file) return
    const body: State = { tabs: Object.fromEntries(tabs), current: Object.fromEntries(current), idle: Object.fromEntries(idle), closed: [...closed] }
    try {
      saveFile(file, body, isWhole)
    } catch {
      // At worst the next start doesn't know these tabs, and leaves them open.
    }
  }

  const owned = (chatId: string) => [...tabs].filter(([, held]) => held.chat === chatId)
  const isLent = (held: Held) => {
    for (const [chatId, { space, all, until }] of lent) {
      if (until <= now()) lent.delete(chatId)
      else if (all ? space === held.space : chatId === held.chat) return true
    }
    return false
  }
  const drop = (targetId: string) => {
    const held = tabs.get(targetId)
    tabs.delete(targetId)
    if (held && current.get(held.chat) === targetId) current.delete(held.chat)
    if (held && !owned(held.chat).length) idle.delete(held.chat)
  }

  // One timer, for whichever comes first: a chat idle too long, or another look at a tab that couldn't close yet.
  const plan = () => {
    clearTimeout(timer)
    timer = undefined
    const at = Math.min(retryAt ?? Infinity, ...[...idle.values()].map((since) => since + IDLE_MS))
    if (at === Infinity) return
    timer = setTimeout(expire, Math.min(Math.max(0, at - now()), IDLE_MS))
    timer.unref?.()
  }
  const expire = () => {
    let changed = false
    for (const [chatId, since] of [...idle]) {
      if (since + IDLE_MS > now()) continue
      idle.delete(chatId)
      for (const [, held] of owned(chatId)) held.due = changed = true
    }
    if (changed) save()
    if (retryAt !== undefined && retryAt <= now()) retryAt = undefined
    void sweep()
    plan()
  }

  // Closes one tab, if it still may be: whether to look at it again later.
  const closeOne = async (connection: Connection, targetId: string, held: Held): Promise<boolean> => {
    const { client, pages, quiet, letGo } = connection
    const page = pages.get(targetId)
    // Closed some other way, or Chrome's own bar was cancelled on it: the user's to deal with.
    if (!page) {
      drop(targetId)
      return false
    }
    const may = async () => {
      if (isLent(held)) return false
      const saving = quiet.saving(page.sessionId)
      if (saving) {
        void saving.then(() => sweepSpace(held.space))
        return false
      }
      const { unseen, gone } = await client.send<{ unseen?: boolean; gone?: boolean }>(UNSEEN, { targetId }, undefined, 10_000)
      if (gone) drop(targetId)
      // A chat may have taken the tab meanwhile.
      return unseen === true && held.due === true && tabs.get(targetId) === held
    }
    if (!(await may())) return tabs.get(targetId) === held && held.due === true
    // From here it closes: the page is emptied, so no chat may have it back.
    closing.add(targetId)
    try {
      if (page.away) await letGo?.ready(page).catch(() => {})
      // A page paused by a dialog answers nothing, and closes without asking.
      if (!page.dialog) await client.send('Runtime.evaluate', { expression: LEAVE_SCRIPT }, page.sessionId, LEAVE_MS).catch(() => {})
      await pages.close(targetId)
    } finally {
      closing.delete(targetId)
    }
    connection.tabs.delete(targetId)
    connection.ids.delete(targetId)
    if (current.get(held.chat) === targetId && options.chatIs?.(held.chat) !== 'gone') closed.add(held.chat)
    drop(targetId)
    return false
  }

  const closeDue = async (spaceId: string) => {
    const due = () => [...tabs].filter(([, held]) => held.due && held.space === spaceId)
    if (!due().length) return
    const connection = await options.connected(spaceId)
    // Chrome isn't there: they wait for it (sweep, as it connects).
    if (!connection) return
    const before = tabs.size
    const again = await Promise.all(due().map(([targetId, held]) => closeOne(connection, targetId, held).catch(() => !connection.client.closed)))
    if (tabs.size !== before) save()
    if (tabs.size !== before) retryMs = RETRY_MS
    if (!again.includes(true)) return
    retryAt = Math.min(retryAt ?? Infinity, now() + retryMs)
    retryMs = Math.min(retryMs * 2, RETRY_MAX_MS)
  }
  // One at a time per space; it never fails.
  const sweepSpace = (spaceId: string) => {
    const mine = (sweeping.get(spaceId) ?? Promise.resolve())
      .then(() => closeDue(spaceId))
      .catch(() => {})
      .then(() => {
        if (sweeping.get(spaceId) === mine) sweeping.delete(spaceId)
        plan()
      })
    sweeping.set(spaceId, mine)
    return mine
  }
  // Closes every tab that's due, where Chrome is connected.
  const sweep = async () => {
    await Promise.all([...new Set([...tabs.values()].filter((held) => held.due).map((held) => held.space))].map(sweepSpace))
  }

  // The chat's turn ended, or the chat did ('gone').
  const ended = (chatId: string, how: 'turn' | 'gone') => {
    if (options.chatIs?.(chatId) === 'gone') closed.delete(chatId)
    const mine = owned(chatId)
    if (!mine.length) return
    for (const [targetId, held] of mine) if (how === 'gone' || targetId !== current.get(chatId)) held.due = true
    if (how === 'gone') idle.delete(chatId)
    else idle.set(chatId, now())
    save()
    if (mine.some(([, held]) => held.due)) void sweepSpace(mine[0]![1].space)
    plan()
  }

  return {
    current,
    closing,
    sweep,
    ended,
    // The record as an earlier run left it: tabs of chats gone since are due, and the rest count as idle from now.
    load() {
      const file = options.file?.()
      const saved = file ? readSaved<State>(file, isWhole) : undefined
      if (saved?.is !== 'read') return
      for (const [targetId, held] of Object.entries(saved.value.tabs)) if (typeof held?.space === 'string' && typeof held.chat === 'string') tabs.set(targetId, held)
      for (const [chatId, targetId] of Object.entries(saved.value.current)) if (tabs.get(targetId)?.chat === chatId) current.set(chatId, targetId)
      for (const chatId of saved.value.closed) closed.add(chatId)
      for (const held of tabs.values()) {
        if ((options.chatIs?.(held.chat) ?? 'here') !== 'here') held.due = true
        else idle.set(held.chat, Number(saved.value.idle[held.chat]) || now())
      }
      plan()
    },
    // The chat is on this tab now: it's the chat's, whoever had it, and nothing closes it.
    claim(chatId: string, spaceId: string, targetId: string) {
      const held = tabs.get(targetId)
      // It's working, whether or not that was heard (Browser was just turned on, say).
      if (idle.delete(chatId)) plan()
      if (current.get(chatId) === targetId && held?.chat === chatId && !held.due) return
      if (held && held.chat !== chatId) drop(targetId)
      tabs.set(targetId, { space: spaceId, chat: chatId })
      current.set(chatId, targetId)
      save()
    },
    // A tab one of the space's pages opened: it's the chat's whose page that was. Not while the chat isn't working, or the
    // user has its tab: they may have opened it themselves (a link, in a new tab), so it's nobody's, and left.
    adopt(targetId: string, opener: string) {
      const by = tabs.get(opener)
      if (!by || by.due || tabs.has(targetId) || idle.has(by.chat)) return
      if ([...lent].some(([chatId, loan]) => loan.opened && (loan.all ? loan.space === by.space : chatId === by.chat))) return
      tabs.set(targetId, { space: by.space, chat: by.chat })
      save()
    },
    ownerOf: (targetId: string) => tabs.get(targetId)?.chat,
    // The space's tabs as Chrome has them now, on a new connection: the rest are gone.
    keepOnly(spaceId: string, open: (targetId: string) => boolean) {
      const before = tabs.size
      for (const [targetId, held] of [...tabs]) if (held.space === spaceId && !open(targetId)) drop(targetId)
      if (tabs.size !== before) save()
    },
    // The chat works again: the tab it's on stays.
    working(chatId: string) {
      const held = tabs.get(current.get(chatId) ?? '')
      if (!idle.delete(chatId) && !held?.due) return
      if (held) delete held.due
      save()
      plan()
    },
    // The user is asked to look at the chat's tab, or act in it: nothing of the chat's closes until giveBack.
    lend(chatId: string, spaceId: string) {
      lent.set(chatId, { space: spaceId, all: !current.has(chatId), opened: false, until: Infinity })
    },
    // They had it brought forward.
    shown(chatId: string) {
      const loan = lent.get(chatId)
      if (loan) loan.opened = true
    },
    // The ask is over. Without a Done (the chat was stopped), a tab they opened may still be in use, so it stays a while.
    giveBack(chatId: string, done: boolean) {
      const loan = lent.get(chatId)
      if (!loan) return
      if (done || !loan.opened) lent.delete(chatId)
      else loan.until = now() + LENT_MS
      void sweep()
    },
    // Whether Kothar closed the chat's own tab since it last had one; said once.
    wasClosed(chatId: string) {
      if (!closed.delete(chatId)) return false
      save()
      return true
    },
    // Stops, leaving the record as saved. Tabs stay as they are.
    stop() {
      clearTimeout(timer)
      timer = retryAt = undefined
      retryMs = RETRY_MS
      for (const kept of [tabs, current, idle, closed, closing, lent]) kept.clear()
    },
  }
}
export type Tidy = ReturnType<typeof createTidy>
