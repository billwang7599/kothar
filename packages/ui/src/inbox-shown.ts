import { useSyncExternalStore } from 'react'
import { computerKey } from './computer-key.ts'
import { typesByTouch } from './layout.ts'

/**
 * Whether the main area shows the Inbox (inbox-view.tsx) in place of the open chat, which stays selected behind it, to
 * come back to. It's where the window opens. Being in a chat is what's kept, for as long as the window lives: a reload
 * comes back to that chat, and a launch opens the Inbox.
 */
const KEY = computerKey('kothar.inChat')
let shown = typeof sessionStorage === 'undefined' || sessionStorage.getItem(KEY) !== 'true'
let landed = shown
const listeners = new Set<() => void>()

export const inboxShown = () => shown

/** Swaps the Inbox in or out, and nothing else: openInbox also closes what covers it. */
export function showInbox(on: boolean) {
  if (on === shown) return
  shown = on
  landed = false
  listeners.forEach((listener) => listener())
  if (on) sessionStorage.removeItem(KEY)
  else sessionStorage.setItem(KEY, 'true')
}

/** Whether it shows because the window opened on it, not because the user came to it. */
export const landedOnInbox = () => landed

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

/** The Inbox's first row, or the Inbox itself when it's empty. */
export const inboxTop = () => document.querySelector<HTMLElement>('[data-inbox-row]') ?? document.querySelector<HTMLElement>('[data-inbox]')

/**
 * Puts focus on the Inbox's first row, so ↓ and Enter work at once and what needs the user comes first. With no rows, in
 * its message box, so they can just type; not by touch, where that would bring up the keyboard. leaving: what rows there
 * are, are going.
 */
export function focusInbox(leaving = false) {
  const empty = (leaving || !document.querySelector('[data-inbox-row]')) && !typesByTouch()
  const to = (empty && document.querySelector<HTMLElement>('[data-inbox-compose] textarea')) || inboxTop()
  to?.focus({ preventScroll: true })
  return !!to && document.activeElement === to
}
