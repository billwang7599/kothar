import { createElement, memo, useRef, useState, type ComponentType } from 'react'
import { Contained } from './contained.tsx'
import { closeOf } from './late.ts'
import type { ChatView } from './state.ts'

// A reply streaming in changes one thing many times a second: its chat's draft. Only the open chat's transcript draws
// the draft; the sidebar, the header, the composer and every dialog draw everything else about chats. So those are
// given chats that stay the same objects while only drafts change, and they're memoized, so a streamed word redraws
// the transcript alone.

/** Whether two chats differ in nothing but their draft (the reply streaming in). */
export function sameButDraft(a: ChatView, b: ChatView) {
  if (a === b) return true
  for (const key in a) if (key !== 'draft' && a[key as keyof ChatView] !== b[key as keyof ChatView]) return false
  for (const key in b) if (!(key in a)) return false
  return true
}

/** Whether two lists of chats differ in nothing but drafts. */
export const sameChatsButDrafts = (a: readonly ChatView[], b: readonly ChatView[]) =>
  a === b || (a.length === b.length && a.every((chat, i) => sameButDraft(chat, b[i]!)))

// The sidebar, the Inbox and ⌘K draw a chat's name, status, unread mark, place and engine, never its messages. A reply
// changes more than its draft as it streams: its thinking, and each finished text or tool, grow `items` and the loaded
// log (`entries`). So those parts are given chats that stay the same objects while only messages change, and a reply
// redraws the transcript alone, not every sidebar row with its ⋯ and tooltips.
const MESSAGES = new Set<string>(['draft', 'items', 'entries', 'from', 'shift', 'window', 'restored'])

/**
 * Whether two chats differ in nothing the sidebar, the Inbox or ⌘K draws. A chat waiting on the user is the exception:
 * the Inbox shows its question and permission cards and the line before them, read from its messages, so then every
 * field counts. A chat waits with no reply streaming, so this costs nothing while one does.
 */
export function sameForChrome(a: ChatView, b: ChatView) {
  if (a === b) return true
  const all = a.status === 'waiting' || b.status === 'waiting' || !!a.waits?.length || !!b.waits?.length
  for (const key in a) if ((all || !MESSAGES.has(key)) && a[key as keyof ChatView] !== b[key as keyof ChatView]) return false
  for (const key in b) if ((all || !MESSAGES.has(key)) && !(key in a)) return false
  return true
}

/** Whether two lists of chats differ in nothing the sidebar, the Inbox or ⌘K draws. */
export const sameChatsForChrome = (a: readonly ChatView[], b: readonly ChatView[]) =>
  a === b || (a.length === b.length && a.every((chat, i) => sameForChrome(chat, b[i]!)))

/** Whether two objects hold the very same values under the same keys (the window's state with its quiet chats). */
export function sameFields<T extends object>(a: T, b: T) {
  if (a === b) return true
  for (const key in a) if (a[key] !== b[key]) return false
  for (const key in b) if (!(key in a)) return false
  return true
}

/**
 * The value as first seen, for as long as `same` says the new one is no different: what's drawn from it keeps the
 * same object, so memoized parts skip drawing. Kept in a ref: it's a cache, and a cached equal value is always right.
 */
export function useQuiet<T>(value: T, same: (kept: T, next: T) => boolean): T {
  const kept = useRef(value)
  // oxlint-disable-next-line react/refs -- a cache of an equal value, read and replaced during render on purpose
  return same(kept.current, value) ? kept.current : (kept.current = value)
}

/**
 * Handlers that keep their identity across draws and always run the latest version, so a memoized part given them
 * doesn't draw again just because its parent did. Only for handlers called from events, never during a draw.
 */
// oxlint-disable-next-line typescript/no-explicit-any -- any function's arguments pass straight through
export function useSteady<T extends Record<string, (...args: any[]) => any>>(handlers: T): T {
  const latest = useRef(handlers)
  // oxlint-disable-next-line react/refs -- the latest handlers, for the steady ones to call from events
  latest.current = handlers
  const [steady] = useState(
    () => Object.fromEntries(Object.keys(handlers).map((key) => [key, (...args: unknown[]) => latest.current[key]!(...args)])) as T,
  )
  return steady
}

/**
 * A dialog that doesn't draw while it stays closed. A closed dialog shows nothing, yet drawing it ran all of its code
 * (Settings builds its search index) every time the window drew, which while a reply streams is every frame. It draws
 * as it opens, while open, and once as it closes (its exit animation), with the props of that moment.
 */
export function quietWhileClosed<P extends object>(Dialog: ComponentType<P>, isOpen: (props: P) => boolean) {
  // A dialog that throws as it draws shows the small sheet of a part that didn't load instead (late-failed.tsx), closed
  // with Close or Esc, and the window stays.
  const Safe = (props: P) =>
    createElement(Contained, { sheet: { open: isOpen(props), close: closeOf(props) } }, createElement(Dialog, props))
  return memo(Safe, (before, after) => !isOpen(before) && !isOpen(after))
}
