import { useSyncExternalStore } from 'react'
import { computerKey } from './computer-key.ts'

/**
 * Whether the main area shows the Inbox (inbox-view.tsx) in place of the open chat, which stays selected behind it, to
 * come back to. For as long as the window lives: a reload comes back to the Inbox, and a launch starts in a chat.
 */
const KEY = computerKey('kothar.inboxShown')
let shown = typeof sessionStorage !== 'undefined' && sessionStorage.getItem(KEY) === 'true'
const listeners = new Set<() => void>()

export const inboxShown = () => shown

/** Swaps the Inbox in or out, and nothing else: openInbox also closes what covers it. */
export function showInbox(on: boolean) {
  if (on === shown) return
  shown = on
  listeners.forEach((listener) => listener())
  if (on) sessionStorage.setItem(KEY, 'true')
  else sessionStorage.removeItem(KEY)
}

export const useInboxShown = () =>
  useSyncExternalStore(
    (listener) => (listeners.add(listener), () => void listeners.delete(listener)),
    inboxShown,
  )

let opener = () => showInbox(true)

/** The window's own way to open the Inbox, which closes whatever covers it (main.tsx). */
export const setInboxOpener = (open: () => void) => {
  opener = open
}

/** Opens the Inbox, from anywhere: its row, a key, a notification, a toast. */
export const openInbox = () => opener()

/** Puts focus on the Inbox's first row, so ↓ and Enter work at once, or on the Inbox itself when it's empty. */
export function focusInbox() {
  const to = document.querySelector<HTMLElement>('[data-inbox-row]') ?? document.querySelector<HTMLElement>('[data-inbox]')
  to?.focus({ preventScroll: true })
  return !!to && document.activeElement === to
}
