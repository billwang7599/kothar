import { createContext } from 'react'
import { switchedOn, type PermissionSwitch, type WorkFolder } from '@kothar/core/shared'
import { lineOf, type ChatView, type Item, type Permission } from '../state.ts'
import { mcpToolTitle } from './transcript-items.tsx'
import { inboxEntries } from '../inbox.ts'
import { inboxShown, openInbox } from '../inbox-shown.ts'
import type { ShortcutHandlers } from '../shortcuts.ts'
import { reducedMotion } from '../reduced-motion.ts'
import { showNearest, showNextCard } from './view-owner.ts'
import { focusOpenComposer } from '../composer-focus.ts'

/** Marks a card that waits for the user's answer in the open chat. */
export const WAITING_CARD = 'data-waiting-card'
/** Marks the control the key and Shift+Tab land on: the primary button, or the safe one on a red ask. */
export const CARD_FOCUS = 'data-card-focus'
/** A waiting card's own look: the permission ask and the question share it. */
export const CARD_CLASS =
  'flex flex-col gap-8 rounded-lg border border-l-3 border-permission-border border-l-amber bg-permission-bg px-12 py-12 shadow-raised outline-none focus-visible:outline-2 focus-visible:outline-accent'


/** The first card waiting in the open chat, or undefined when none is answerable there. */
export const waitingCard = (root: ParentNode = document) => root.querySelector<HTMLElement>(`[data-chat-pane] [${WAITING_CARD}]`) ?? undefined

const focusIn = (card: HTMLElement) =>
  ([...card.querySelectorAll<HTMLElement>(`[${CARD_FOCUS}]`)].find((el) => !el.matches(':disabled')) ?? card).focus({ preventScroll: true })

/** Moves focus to a waiting card's landing control (or the card itself while that's disabled), scrolling it into view. */
export function focusCard(card: HTMLElement) {
  showNearest(card, !reducedMotion())
  focusIn(card)
}

/**
 * Hands focus on from a card this window just answered, as its buttons leave (they're still on the page): in the
 * Inbox, to the next row (else the one before, else the Inbox itself); in a chat, to the next card waiting there, else
 * the message box. Only while focus is on the card, or fell to the page or the Inbox itself (a click leaves it there in
 * WebKit): never taken from wherever the user has put it since.
 */
export function handOnFrom(card: HTMLElement) {
  const inbox = card.closest<HTMLElement>('[data-inbox]')
  const ours = (el: Element | null) => !el || el === document.body || el === inbox || card.contains(el)
  if (!ours(document.activeElement)) return
  const entry = card.closest('[data-inbox-entry]')
  const rows = inbox ? [...inbox.querySelectorAll<HTMLElement>('[data-inbox-row]')] : []
  const at = entry ? rows.findIndex((row) => entry.contains(row)) : -1
  const near = at < 0 ? [] : [rows[at + 1], rows[at - 1]]
  // After this draw: the answered card is gone, and a card that came with it is drawn.
  queueMicrotask(() => {
    if (!ours(document.activeElement)) return
    if (inbox) {
      const to = [...near, inbox.querySelector<HTMLElement>('[data-inbox-row]')].find((row) => row?.isConnected) ?? inbox
      return to.focus({ preventScroll: true })
    }
    const pane = card.closest('[data-chat-pane]') ?? document
    const next = [...pane.querySelectorAll<HTMLElement>(`[${WAITING_CARD}]`)].find((other) => other !== card && other.isConnected)
    if (next && landOn(next)) return
    const box = focusMessageBox()
    if (box) handedOn = { box, text: box.value, at: Date.now() }
  })
}

/**
 * Focus on the open chat's message box after a press whose button goes away (never on a touch screen, where it would
 * bring up the keyboard). A draft waiting there isn't sent by the Enter that pressed it.
 */
export function focusMessageBox() {
  if (!focusOpenComposer()) return
  const box = document.activeElement
  if (!(box instanceof HTMLTextAreaElement)) return
  ignoreHeld(box, ['Enter'])
  return box
}

/** How long what focus was just handed to ignores the answering keys: long enough for the second press of a double one. */
const UNREAD_MS = 500

/**
 * Focus handed on to a card the user hasn't read yet: the key that answered the last one can't answer it unseen. Not
 * (false) once they've scrolled since that answer: they're reading, and a card out of sight never takes the keyboard.
 */
function landOn(card: HTMLElement) {
  if (!showNextCard(card, !reducedMotion())) return false
  focusIn(card)
  ignoreHeld(card, ['Enter', ' '])
  return true
}

/**
 * The key that answered a card may still be down (a held Enter presses again and again) or pressed twice, and would
 * press whatever focus went to: these keys do nothing in it until they're let go and UNREAD_MS has passed. Over once
 * focus leaves it or a press of one gets through.
 */
function ignoreHeld(target: HTMLElement, keys: string[]) {
  const from = Date.now()
  const over = new AbortController()
  const options = { capture: true, signal: over.signal }
  let ignored = false
  const press = (e: KeyboardEvent) => {
    if (!keys.includes(e.key)) return
    // Space presses a button as it comes up, so an ignored press is ignored both ways.
    if (e.type === 'keydown') ignored = e.repeat || Date.now() - from < UNREAD_MS
    if (ignored) {
      e.preventDefault()
      e.stopPropagation()
    } else if (e.type === 'keydown') over.abort()
  }
  target.addEventListener('keydown', press, options)
  target.addEventListener('keyup', press, options)
  target.addEventListener('focusout', (e) => !target.contains(e.relatedTarget as Node | null) && over.abort(), options)
}

/**
 * How long a card that arrives after the message box took focus may still take it. An engine that asks one thing at a
 * time sends its next ask only once this one's answered, a moment after the hand-on; later than this, the user may be
 * about to type, and a key landing on Approve would answer for them.
 */
const LATE_CARD_MS = 1500
let handedOn: { box: HTMLTextAreaElement; text: string; at: number } | undefined

/**
 * A card that starts waiting (its buttons arrive): when focus went to the message box from a card just answered, and is
 * still there with nothing typed, the new card takes it, as it would have had it come a moment sooner.
 */
export function takeHandOn(card: HTMLElement) {
  const from = handedOn
  handedOn = undefined
  if (!from || Date.now() - from.at > LATE_CARD_MS) return
  if (document.activeElement !== from.box || from.box.value !== from.text) return
  // A card in the open chat (the Inbox hands on to its own rows).
  if (!card.closest('[data-chat-pane]')) return
  landOn(card)
}

/** The key's action: the waiting card of the chat in view, else the Inbox when something waits elsewhere. */
function goToWaitingCard(chats: ChatView[]) {
  const card = inboxShown() ? undefined : waitingCard()
  if (card) return focusCard(card)
  if (inboxEntries(chats).length) openInbox()
}

/** The key's handler, off while Settings or the Marketplace covers the chat. */
export const waitingCardKeys = (covered: boolean, chats: ChatView[]): ShortcutHandlers =>
  covered ? {} : { waitingCard: () => goToWaitingCard(chats) }

/** A card's lead line: what it asks to do, its subject (shown as code) and where. */
type AskWords = { what: string; code?: string; where?: string }

const base = (path: string) => path.replace(/\/+$/, '').split('/').at(-1) || path

/**
 * A path as the card shows it, and where it is: inside one of the chat's folders, its path from that folder and the
 * folder's name ("src/schedule.ts" "in storefront"); relative, so in the chat's own, as given; anywhere else, the whole
 * path, so the file being approved is never hidden.
 */
function placeOf(path: string, chat: ChatView): { code: string; where?: string; outside?: true } {
  const trimmed = path.replace(/\/+$/, '') || path
  if (!path.startsWith('/')) return { code: trimmed.replace(/^\.\//, ''), where: chat.worker ? undefined : `in ${chat.name}` }
  const folder = chat.folders.map((f) => f.replace(/\/+$/, '')).find((f) => trimmed === f || trimmed.startsWith(`${f}/`))
  if (folder) return { code: trimmed.slice(folder.length + 1) || base(path), where: `in ${base(folder)}` }
  return { code: trimmed, where: `outside this ${chat.worker ? 'subagent' : 'space'}'s folders`, outside: true }
}

/** What the window knows of a chat's permissions: the chats above it and Settings' own switches (main.tsx). */
export type PermissionView = { chats: ChatView[]; workFolder: WorkFolder }
export const PermissionViewContext = createContext<PermissionView | undefined>(undefined)

/** What each kind of request does, for "Kothar asks before …". */
const DOING: Partial<Record<Permission['toolKind'], string>> = {
  shell: 'running commands',
  read: 'reading files',
  search: 'searching files',
  fetch: 'opening web pages',
  mcp: 'using MCP servers',
}

/**
 * Why a request asks, in plain words, from what this window knows: the chat's switches as they resolve (the chat, the
 * chats above it, then Settings) and whether its path is outside the chat's folders. Where the shield changes it, it
 * says so: below the card in a chat, or the chat's own when the card shows away from it (the Inbox). Nothing when that
 * can't say why for sure: an edit inside the folders, or a read that asks though reads run without asking (a login or
 * key file).
 */
export function askReason(p: Permission, chat: ChatView, view: PermissionView | undefined, away = false): string | undefined {
  if (p.buttons) return
  const path = p.path ?? p.summary
  const outside = (p.toolKind === 'edit' || p.toolKind === 'read' || (p.toolKind === 'search' && !!p.path)) && !!placeOf(path, chat).outside
  const there = ` outside this ${chat.worker ? 'subagent' : 'space'}'s folders`
  // An edit outside asks whatever the switches say: the core lets edits in the work folder through, and the sandbox
  // refuses the rest rather than asking.
  if (p.toolKind === 'edit') return outside ? `Kothar asks before editing files${there}.` : undefined
  const doing = DOING[p.toolKind]
  if (!view || !doing) return
  const layers = [...lineOf(view.chats, chat), view.workFolder]
  const on = (name: PermissionSwitch) => switchedOn(name, ...layers)
  if (on('allowAll')) return
  const asks = (what: string) => `Kothar asks before ${what}. Change this with the shield ${away ? "in the chat's message box" : 'below'}.`
  switch (p.toolKind) {
    case 'shell':
      if (!on('autoRunCommands')) return asks(doing)
      if (on('editAnywhere') || !view.workFolder.canSandbox) return 'Commands here can change files anywhere, so Kothar asks first.'
      return 'Kothar asks before running commands like this one.'
    case 'read':
    case 'search':
      if (on('autoRead')) return
      if (!on('autoReadInSpace')) return asks(doing)
      return outside ? asks(doing + there) : undefined
    case 'fetch':
    case 'mcp':
      return on(p.toolKind === 'fetch' ? 'autoFetch' : 'autoMcp') ? undefined : asks(doing)
  }
}

/** What a waiting request asks, in the card's words, from what the request carries. */
export function askWords(p: Permission, chat: ChatView): AskWords {
  if (p.buttons) return { what: `${p.name}?` }
  const here = chat.worker ? undefined : `in ${chat.name}`
  switch (p.toolKind) {
    case 'shell':
      return { what: 'Run', code: p.command ?? p.summary, where: here }
    case 'edit':
    case 'read': {
      const { code, where } = placeOf(p.path ?? p.summary, chat)
      return { what: p.toolKind === 'edit' ? 'Edit' : 'Read', code, where }
    }
    case 'fetch':
      return { what: 'Fetch', code: p.summary }
    case 'search':
      return { what: 'Search for', code: p.summary, where: here }
    default:
      return { what: `Use ${mcpToolTitle(p.name) ?? p.name}` }
  }
}

/**
 * The change an edit asks to make, as its engine gave it when the step started (the step's own diffs, which the chat
 * draws above its card); undefined when the engine gave none, or the request belongs to no step.
 */
export function diffsAsked(chat: ChatView, requestId: string) {
  const step = chat.items.findLast((i) => i.kind === 'tool' && i.permission?.requestId === requestId)
  return step?.kind === 'tool' && step.diffs?.length ? { diffs: step.diffs, toolId: step.toolId } : undefined
}

/** The lead line as one line of plain text. */
export const askText = ({ what, code, where }: AskWords) => [what, code, where].filter(Boolean).join(' ')

/** What the live region says for a newly waiting card. */
export function announcement(
  entry:
    | { kind: 'permission'; permission: Permission; chat: ChatView; worker?: boolean }
    | { kind: 'question'; item: Extract<Item, { kind: 'question' }>; chat?: ChatView; worker?: boolean },
) {
  if (entry.kind === 'question') {
    const question = entry.item.questions[0]?.question ?? ''
    return entry.worker && entry.chat ? `Question from subagent ${entry.chat.name}: ${question}` : `Question: ${question}`
  }
  const words = askText(askWords(entry.permission, entry.chat))
  return entry.worker ? `Approval needed for subagent ${entry.chat.name}: ${words}` : `Approval needed: ${words}`
}
