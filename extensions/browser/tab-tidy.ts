// Closes the tabs agents are finished with, so they don't pile up in the user's Chrome. Kothar keeps whose each tab is:
// the ones a chat opened, or took, and the ones its pages opened while it worked. They're due to close:
// - while a chat works: one it isn't on, LEFT_MS after it moved off it or a call last used it. By time only, however many;
// - when a chat's turn ends: all but the one it's on, which its next message carries on in;
// - when it has been idle for IDLE_MS: that one too, and it's told if it comes back;
// - when it finishes, is archived or is deleted: all of them.
//
// A tab that's due still waits while the user may be on it (each way to Chrome says: Kothar.unseen in relay.ts and
// direct.ts), while it's shown or handed to them (lend), and while it saves a download. One due only by time also waits
// for a call on it, a page still loading, and text typed and not sent (UNSENT_MS, UNSENT_LEFT_MS). One that's no longer
// the space's (dragged out, closed) is forgotten. Only tabs in this record are ever closed: a tab whose owner isn't known
// is left.
//
// The record is kept in a file, so a restart neither loses tabs nor closes a wrong one: Chrome never gives a target id
// twice. Nothing here opens Chrome, or runs while there's nothing to close: with Chrome gone, what's due waits until it's
// next connected, and one timer covers every tab.
import type { Page } from './client.ts'
import type { Connection } from './tab-connections.ts'
import { readSaved, save as saveFile } from './saved.ts'

// How long a working chat's tab stays once it has moved off it.
export const LEFT_MS = 5 * 60_000
// How long a chat's own tab stays after its last turn: a back-and-forth keeps it, a space left alone doesn't.
export const IDLE_MS = 30 * 60_000
// The longest text typed and not sent (or a page that never finishes loading) keeps a tab, from its last use. A chat's own
// tab: a night's pause, since the user may have been asked to look it over. One a working chat moved off: a while.
export const UNSENT_MS = 12 * 60 * 60_000
export const UNSENT_LEFT_MS = 30 * 60_000
// How soon a tab that couldn't close yet is looked at again: this, doubling up to RETRY_MAX_MS.
export const RETRY_MS = 60_000
const RETRY_MAX_MS = 60 * 60_000
// How long a tab the user was shown stays theirs when they never clicked Done (the chat was stopped, say).
export const LENT_MS = 60 * 60_000
const LEAVE_MS = 2000
// How many tabs gone are remembered: closed ones' addresses, for a chat that asks for one by its id, and lost ones.
const CLOSED_MAX = 200

// Asked of either way to Chrome before closing a tab: { unseen } when the user isn't on it, { gone } when it's no longer
// the space's; unloaded when Chrome hasn't loaded its page (after a restart), which then can't be asked anything.
export const UNSEEN = 'Kothar.unseen'

// Run in a page just before it's closed, so it can't ask "Leave site?": closing one that asks also brings its tab to the
// front. Opening the document anew takes away every listener on it and its window, and its frames. An XML page can't be.
export const LEAVE_SCRIPT = 'try { document.open(); document.close() } catch { onbeforeunload = null }'

// left: when its chat moved off it, or a call last used it since. unsent: until when what's typed on it keeps it.
type Held = { space: string; chat: string; due?: true; left?: number; unsent?: number }
// tabs: by target id. current: each chat's own tab. idle: since when each chat with tabs has been idle. closed: the chats
// whose own tab Kothar closed, until they're told; addresses: what those tabs showed (addressToKeep).
type State = { tabs: Record<string, Held>; current: Record<string, string>; idle: Record<string, number>; closed: string[]; addresses?: Record<string, string> }
const isRecord = (value: unknown) => typeof value === 'object' && value !== null && !Array.isArray(value)
const isWhole = ({ tabs, current, idle, closed }: Record<string, unknown>) => isRecord(tabs) && isRecord(current) && isRecord(idle) && Array.isArray(closed)

// A closed tab's address as its chat is told it, while Kothar runs: whole, unless it's too long to be of use.
const ADDRESS_MAX = 500
export const addressToTell = (url: string) => (/^(https?|file):/i.test(url) && url.length <= ADDRESS_MAX ? url : addressToKeep(url))
// And as it's written to disk: never its query, fragment or login, which can hold a key.
export const addressToKeep = (url: string) => {
  if (!/^(https?|file):/i.test(url) || !URL.canParse(url)) return ''
  const { protocol, host, pathname, search, hash } = new URL(url)
  const bare = `${protocol}//${host}${pathname}`
  if (bare.length > ADDRESS_MAX) return ''
  return search || hash ? `${bare} without its query` : bare
}

export type TidyOptions = {
  // The space's connection, making one only if Chrome is connected to Kothar now; never opens Chrome.
  connected: (spaceId: string) => Promise<Connection | undefined>
  // Where the record is kept; in memory only without it.
  file?: () => string | undefined
  // Whether the chat is still there.
  chatIs?: (chatId: string) => 'here' | 'archived' | 'gone'
  now?: () => number
  // Whether a call is going on the tab.
  inUse?: (targetId: string) => boolean
  // What the tab's page would lose by closing: text typed and not sent, or a load still going. Throws when it can't say.
  holds?: (connection: Connection, page: Page) => Promise<'unsent' | 'loading' | undefined>
}

export function createTidy(options: TidyOptions) {
  const now = options.now ?? Date.now
  const tabs = new Map<string, Held>()
  const current = new Map<string, string>()
  const idle = new Map<string, number>()
  const closed = new Map<string, { tell: string; keep: string }>()
  // Tabs a new connection didn't have, which Chrome may still be bringing back after a restart (renamed).
  const lost = new Map<string, { held: Held; on: boolean; idleSince?: number }>()
  // Tabs being closed now: no chat may pick one up.
  const closing = new Set<string>()
  // Chats whose tabs the user has been shown. all: any tab of the space, for a chat with none of its own.
  const lent = new Map<string, { space: string; all: boolean; opened: boolean; until: number }>()
  const sweeping = new Map<string, Promise<void>>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let retryAt: number | undefined
  let retryMs = RETRY_MS
  // When every tab due by then was last looked at.
  let swept = 0

  const save = () => {
    const file = options.file?.()
    if (!file) return
    const body: State = { tabs: Object.fromEntries(tabs), current: Object.fromEntries(current), idle: Object.fromEntries(idle), closed: [...closed.keys()], addresses: Object.fromEntries([...closed].map(([chatId, { keep }]) => [chatId, keep])) }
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

  // When the tab was last used, as far as closing it goes, and when it's due: at once, at a time, or not while it's on.
  const lastUse = (targetId: string, held: Held) => (current.get(held.chat) === targetId ? (idle.get(held.chat) ?? Infinity) : (held.left ?? 0))
  const dueAt = (targetId: string, held: Held) => {
    if (held.due) return 0
    return Math.max(lastUse(targetId, held) + (current.get(held.chat) === targetId ? IDLE_MS : LEFT_MS), held.unsent ?? 0)
  }
  const isDue = (targetId: string, held: Held) => tabs.get(targetId) === held && dueAt(targetId, held) <= now()
  // The chat isn't on the tab from now.
  const leave = (targetId: string | undefined) => {
    const held = tabs.get(targetId ?? '')
    if (!held) return
    held.left = now()
    delete held.unsent
  }

  // One timer, for whichever comes first: a tab coming due, the user's time with one ending, or another look at a tab that
  // couldn't close yet. What's due already waits for one of those, or for Chrome.
  const plan = () => {
    clearTimeout(timer)
    timer = undefined
    const times = [...[...tabs].map(([targetId, held]) => dueAt(targetId, held)), ...(tabs.size ? [...lent.values()].map(({ until }) => until) : [])]
    const at = Math.min(retryAt ?? Infinity, ...times.filter((time) => time > swept))
    if (at === Infinity) return
    timer = setTimeout(expire, Math.min(Math.max(0, at - now()), UNSENT_MS))
    timer.unref?.()
  }
  const expire = () => {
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
    let blank = false
    const may = async () => {
      if (isLent(held) || (!held.due && options.inUse?.(targetId))) return false
      const saving = quiet.saving(page.sessionId)
      if (saving) {
        void saving.then(() => sweepSpace(held.space))
        return false
      }
      const { unseen, gone, unloaded } = await client.send<{ unseen?: boolean; gone?: boolean; unloaded?: boolean }>(UNSEEN, { targetId }, undefined, 10_000)
      blank = unloaded === true
      if (gone) drop(targetId)
      // A chat may have taken the tab meanwhile, or started a call on it.
      return unseen === true && isDue(targetId, held) && (held.due || !options.inUse?.(targetId))
    }
    if (!(await may())) return isDue(targetId, held)
    if (!held.due) {
      const until = lastUse(targetId, held) + (current.get(held.chat) === targetId ? UNSENT_MS : UNSENT_LEFT_MS)
      if (until > now()) {
        // One Chrome hasn't loaded may hold text too: it can't be asked without loading it.
        if (!blank && page.away) await letGo?.ready(page)
        const holds = blank ? 'unsent' : page.dialog ? 'loading' : await options.holds?.(connection, page).catch(() => 'loading' as const)
        if (holds === 'unsent' && isDue(targetId, held)) {
          // Not asked again until then: each time would show Chrome's bar.
          held.unsent = until
          save()
          return false
        }
        // The user may have come to it, or its chat gone back, while it was asked.
        if (holds || !(await may())) return isDue(targetId, held)
      }
    }
    const { url } = await pages.describe(page)
    // From here it closes: the page is emptied, so no chat may have it back.
    closing.add(targetId)
    const id = connection.ids.get(targetId)
    if (id) connection.closed.set(id, addressToTell(url))
    if (connection.closed.size > CLOSED_MAX) connection.closed.delete(connection.closed.keys().next().value!)
    try {
      if (page.away && !blank) await letGo?.ready(page).catch(() => {})
      // A page paused by a dialog answers nothing, and closes without asking.
      if (!page.dialog && !blank) await client.send('Runtime.evaluate', { expression: LEAVE_SCRIPT }, page.sessionId, LEAVE_MS).catch(() => {})
      await pages.close(targetId)
    } finally {
      closing.delete(targetId)
    }
    connection.tabs.delete(targetId)
    connection.ids.delete(targetId)
    if (current.get(held.chat) === targetId && options.chatIs?.(held.chat) !== 'gone') closed.set(held.chat, { tell: addressToTell(url), keep: addressToKeep(url) })
    drop(targetId)
    return false
  }

  const closeDue = async (spaceId: string) => {
    const due = () => [...tabs].filter(([targetId, held]) => held.space === spaceId && isDue(targetId, held))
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
    swept = now()
    await Promise.all([...new Set([...tabs].filter(([targetId, held]) => isDue(targetId, held)).map(([, held]) => held.space))].map(sweepSpace))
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
    // The record as an earlier run left it: tabs of chats gone since are due, and chats that were working count as idle
    // from now, the tabs they had moved off as left when they were.
    load() {
      const file = options.file?.()
      const saved = file ? readSaved<State>(file, isWhole) : undefined
      if (saved?.is !== 'read') return
      for (const [targetId, held] of Object.entries(saved.value.tabs)) if (typeof held?.space === 'string' && typeof held.chat === 'string') tabs.set(targetId, held)
      for (const [chatId, targetId] of Object.entries(saved.value.current)) if (tabs.get(targetId)?.chat === chatId) current.set(chatId, targetId)
      for (const chatId of saved.value.closed) {
        const kept = saved.value.addresses?.[chatId]
        const address = typeof kept === 'string' ? kept : ''
        closed.set(chatId, { tell: address, keep: address })
      }
      // Never from a time to come: the clock may have been set back.
      const past = (time: unknown) => Math.min(Number(time) || now(), now())
      for (const [targetId, held] of tabs) {
        if ((options.chatIs?.(held.chat) ?? 'here') !== 'here') held.due = true
        else idle.set(held.chat, past(saved.value.idle[held.chat]))
        if (current.get(held.chat) !== targetId) held.left = past(held.left)
      }
      plan()
    },
    // The chat is on this tab now: it's the chat's, whoever had it, and nothing closes it. The one it was on is left.
    claim(chatId: string, spaceId: string, targetId: string) {
      const held = tabs.get(targetId)
      const before = current.get(chatId)
      // It's working, whether or not that was heard (Browser was just turned on, say).
      const wasIdle = idle.delete(chatId)
      if (before === targetId && held?.chat === chatId && !held.due) {
        delete held.unsent
        if (wasIdle) plan()
        return
      }
      if (before !== targetId) leave(before)
      if (held && held.chat !== chatId) drop(targetId)
      tabs.set(targetId, { space: spaceId, chat: chatId })
      current.set(chatId, targetId)
      save()
      plan()
    },
    // A call on the tab ended: one its chat has moved off since (two calls at once) counts as left from now.
    used(targetId: string) {
      const held = tabs.get(targetId)
      if (held && current.get(held.chat) !== targetId) leave(targetId)
    },
    // A tab one of the space's pages opened: it's the chat's whose page that was. Not while the chat isn't working, or the
    // user has its tab: they may have opened it themselves (a link, in a new tab), so it's nobody's, and left.
    adopt(targetId: string, opener: string) {
      const by = tabs.get(opener)
      if (!by || by.due || tabs.has(targetId) || idle.has(by.chat)) return
      if ([...lent].some(([chatId, loan]) => loan.opened && (loan.all ? loan.space === by.space : chatId === by.chat))) return
      tabs.set(targetId, { space: by.space, chat: by.chat, left: now() })
      save()
      plan()
    },
    // Chrome restarted and brought a tab back under a new id (agent.js takeBack): it's the one it was. was: its ids before.
    renamed(was: string[], targetId: string) {
      const old = was.find((id) => tabs.has(id) || lost.has(id))
      if (old === undefined || tabs.has(targetId)) return
      const { held, on, idleSince } = lost.get(old) ?? { held: tabs.get(old)!, on: current.get(tabs.get(old)!.chat) === old }
      lost.delete(old)
      tabs.delete(old)
      tabs.set(targetId, held)
      // A chat that found its tab gone may be on another by now.
      if (on && (current.get(held.chat) ?? old) === old) {
        current.set(held.chat, targetId)
        if (idleSince !== undefined) idle.set(held.chat, idleSince)
      } else held.left ??= now()
      save()
      plan()
    },
    // Its chat closed the tab itself.
    forget(targetId: string) {
      for (const [chatId, id] of current) if (id === targetId) current.delete(chatId)
      if (!tabs.has(targetId)) return
      drop(targetId)
      save()
      plan()
    },
    ownerOf: (targetId: string) => tabs.get(targetId)?.chat,
    // The space's tabs as Chrome has them now, on a new connection: the rest are gone.
    keepOnly(spaceId: string, open: (targetId: string) => boolean) {
      const before = tabs.size
      for (const [targetId, held] of [...tabs]) {
        if (held.space !== spaceId || open(targetId)) continue
        const idleSince = idle.get(held.chat)
        lost.set(targetId, { held, on: current.get(held.chat) === targetId, ...(idleSince !== undefined && { idleSince }) })
        if (lost.size > CLOSED_MAX) lost.delete(lost.keys().next().value!)
        drop(targetId)
      }
      if (tabs.size !== before) save()
    },
    // The chat works again: the tab it's on stays.
    working(chatId: string) {
      const held = tabs.get(current.get(chatId) ?? '')
      if (!idle.delete(chatId) && !held?.due) return
      if (held) {
        delete held.due
        delete held.unsent
      }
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
      // What they just had isn't left alone since the chat was last on it.
      for (const [targetId, held] of tabs) if (loan.all ? held.space === loan.space : held.chat === chatId) this.used(targetId)
      void sweep()
      plan()
    },
    // Whether Kothar closed the chat's own tab since it last had one, and what it showed ('' when that's not known); said
    // once.
    wasClosed(chatId: string): string | undefined {
      const address = closed.get(chatId)?.tell
      if (!closed.delete(chatId)) return undefined
      save()
      return address
    },
    // Stops, leaving the record as saved. Tabs stay as they are.
    stop() {
      clearTimeout(timer)
      timer = retryAt = undefined
      retryMs = RETRY_MS
      swept = 0
      for (const kept of [tabs, current, idle, closed, closing, lent, lost]) kept.clear()
    },
  }
}
export type Tidy = ReturnType<typeof createTidy>
