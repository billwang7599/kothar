// Putting the cursor in the message box after the user switches chats (a sidebar row, ⌘↑/⌘↓, Ctrl+Tab, ⌘O, a panel's
// link): every switch goes through main.tsx's select(), which asks for it here, and the new chat's composer takes it
// once it's on screen. It isn't taken when that would pull the user away from something: a dialog or popup still open,
// a field elsewhere they're typing in, a touch screen (where focus brings up the keyboard), or a box that's disabled.
// A view-only chat (a subagent's) has no composer, so the request just lapses.

import { giveEarlyKeys, typedEarly } from './early-keys.ts'
import { focusInbox, inboxShown } from './inbox-shown.ts'
import { typesByTouch } from './layout.ts'

/** How long a request waits for its composer, and for a closing dialog to finish closing. */
const WAIT_MS = 1500

let wanted: { chatId: string; at: number } | undefined
const listeners = new Set<() => void>()

/** Ask for the composer of this chat to take focus once it shows. A newer request replaces an older one. */
export function wantComposerFocus(chatId: string): void {
  wanted = { chatId, at: Date.now() }
  listeners.forEach((listener) => listener())
}

/** Whether a request for this chat is waiting, and not stale. */
function pendingFor(chatId: string): boolean {
  if (!wanted || wanted.chatId !== chatId) return false
  if (Date.now() - wanted.at > WAIT_MS) {
    wanted = undefined
    return false
  }
  return true
}

/** A field the user may be typing in: focus there stays put. */
function isEditable(el: Element | null): boolean {
  if (!(el instanceof HTMLElement) || !el.isConnected) return false
  if (el.isContentEditable) return true
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true
  if (el instanceof HTMLInputElement) return !['button', 'checkbox', 'radio', 'range', 'submit', 'reset', 'file', 'color'].includes(el.type)
  return false
}

const DIALOG = '[role="dialog"], [role="alertdialog"]'

/** What's in the way: 'open' if a dialog is open (don't take focus), 'closing' if one is animating out (wait). */
function blocker(): 'open' | 'closing' | undefined {
  const dialogs = [...document.querySelectorAll<HTMLElement>(DIALOG)]
  if (dialogs.some((d) => d.dataset.state !== 'closed')) return 'open'
  return dialogs.length ? 'closing' : undefined
}

/** Whether a dialog, a popup, setup or a sidebar over the page is open, so what's under it can't all be seen. */
export const coveredByDialog = () => blocker() === 'open'

/**
 * Focus the box if a request for this chat is waiting and nothing is in the way. The caret is left where it was if
 * the box was used before (`keepCaret`), and otherwise goes to the end of the draft. `instead`: another box the cursor
 * belongs in now, unless it's in this one already or words typed under the intro go in this one. Returns a cleanup.
 */
export function takeComposerFocus(chatId: string, box: () => HTMLTextAreaElement | null, keepCaret: () => boolean, instead?: () => HTMLTextAreaElement | null): () => void {
  let frame = 0
  const attempt = () => {
    frame = 0
    if (!pendingFor(chatId)) return
    const own = box()
    if (!own || own.disabled) return
    const block = blocker()
    // A dialog closing hands focus back to where it was when it closes, so wait until it's gone.
    if (block === 'closing') {
      frame = requestAnimationFrame(attempt)
      return
    }
    wanted = undefined
    const node = (document.activeElement !== own && !typedEarly() && instead?.()) || own
    // What was typed under the startup intro goes in first, wherever the cursor ends up.
    giveEarlyKeys(node)
    if (block === 'open') return
    if (typesByTouch()) return
    const active = document.activeElement
    if (active !== node && isEditable(active) && !node.closest('[data-composer]')?.contains(active)) return
    // Asked before focusing, since focusing marks the box used.
    const keep = node === own && keepCaret()
    node.focus({ preventScroll: true })
    if (!keep) node.setSelectionRange(node.value.length, node.value.length)
  }
  const schedule = () => {
    if (!frame && pendingFor(chatId)) frame = requestAnimationFrame(attempt)
  }
  schedule()
  listeners.add(schedule)
  return () => {
    listeners.delete(schedule)
    if (frame) cancelAnimationFrame(frame)
  }
}

// A sidebar shown over the chat in a narrow window (sheet.ts): a modal sheet, with the chat under it inert.
const SHEET = '[data-sheet][data-state="open"]'
const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])'

/** The sidebar sheet over the chat, when it's the only thing open: where the user was before a popup opened over it. */
function openSheet(): HTMLElement | undefined {
  const open = [...document.querySelectorAll<HTMLElement>(DIALOG)].filter((d) => d.dataset.state !== 'closed')
  return open.length > 0 && open.every((d) => d.matches(SHEET)) ? open.at(-1) : undefined
}

/**
 * A closing popup whose opener is gone (the command palette that opened Settings, search swapped for the palette) or
 * was nothing (the page itself): the open chat's message box takes focus, as if the user had come back to the chat,
 * rather than focus falling to the page, where typing and Tab start nowhere. In a narrow window with a sidebar open over
 * the chat, the box is covered (and inert), so focus goes back into that sidebar, where the user was: its open tab,
 * else its first control. Not while another dialog is open (the one this popup opened), on a touch screen, or into a
 * disabled box. With the Inbox in the main area it's the Inbox that takes focus. Returns whether anything did.
 */
export function focusOpenComposer(): boolean {
  if (typesByTouch()) return false
  const sheet = openSheet()
  if (sheet) {
    const target = sheet.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ?? sheet.querySelector<HTMLElement>(FOCUSABLE)
    target?.focus({ preventScroll: true })
    return !!target && document.activeElement === target
  }
  if (blocker() === 'open') return false
  if (inboxShown()) return focusInbox()
  const node = document.querySelector<HTMLTextAreaElement>('[data-composer] textarea')
  if (!node || node.disabled) return false
  node.focus({ preventScroll: true })
  return document.activeElement === node
}

/** Whether focus can go back to what opened a popup: it's still on the page, isn't the page itself, and isn't in the chat
 * behind the Inbox, which isn't shown. */
export const canReturnTo = (el: HTMLElement | null | undefined): el is HTMLElement =>
  !!el && el.isConnected && el !== document.body && !(inboxShown() && el.closest('[data-column]'))
