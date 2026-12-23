import type { ToolKind } from '@kothar/core/shared'
import type { ChatView, Item, Permission } from '../state.ts'
import { mcpToolTitle } from './transcript-items.tsx'
import { inboxEntries, openInbox } from '../inbox.ts'
import type { ShortcutHandlers } from '../shortcuts.ts'
import { reducedMotion } from '../reduced-motion.ts'
import { showNearest } from './view-owner.ts'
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

/** Moves focus to a waiting card's landing control (or the card itself while that's disabled), scrolling it into view. */
export function focusCard(card: HTMLElement) {
  const target = [...card.querySelectorAll<HTMLElement>(`[${CARD_FOCUS}]`)].find((el) => !el.matches(':disabled')) ?? card
  showNearest(card, !reducedMotion())
  target.focus({ preventScroll: true })
}

/**
 * Hands focus on from a card this window just answered, as its buttons leave (they're still on the page): in the
 * Inbox, to the next row (else the one before, else the popup); in a chat, to the next card waiting there, else the
 * message box. Only while focus is on the card, or fell to the page (a click leaves it there in WebKit): never taken
 * from wherever the user has put it since.
 */
export function handOnFrom(card: HTMLElement) {
  const ours = (el: Element | null) => !el || el === document.body || card.contains(el)
  if (!ours(document.activeElement)) return
  const popup = card.closest<HTMLElement>('[data-popup]')
  const entry = card.closest('[data-inbox-entry]')
  const rows = popup ? [...popup.querySelectorAll<HTMLElement>('[data-inbox-row]')] : []
  const at = entry ? rows.findIndex((row) => entry.contains(row)) : -1
  const near = at < 0 ? [] : [rows[at + 1], rows[at - 1]]
  // After this draw: the answered card is gone, and a card that came with it is drawn.
  queueMicrotask(() => {
    if (!ours(document.activeElement)) return
    if (popup) {
      const to = [...near, popup.querySelector<HTMLElement>('[data-inbox-row]')].find((row) => row?.isConnected) ?? popup
      return to.focus({ preventScroll: true })
    }
    const pane = card.closest('[data-chat-pane]') ?? document
    const next = [...pane.querySelectorAll<HTMLElement>(`[${WAITING_CARD}]`)].find((other) => other !== card && other.isConnected)
    if (next) focusCard(next)
    else focusOpenComposer()
  })
}

/** The key's action: the open chat's waiting card, else the Inbox when something waits elsewhere. */
function goToWaitingCard(chats: ChatView[]) {
  const card = waitingCard()
  if (card) return focusCard(card)
  if (inboxEntries(chats).length) openInbox()
}

/** The key's handler, off while Settings or the Marketplace covers the chat. */
export const waitingCardKeys = (covered: boolean, chats: ChatView[]): ShortcutHandlers =>
  covered ? {} : { waitingCard: () => goToWaitingCard(chats) }

/** A card's lead line: what it asks to do, its subject (shown as code) and where; and why it asks. */
type AskWords = { what: string; code?: string; where?: string; reason?: string }

const base = (path: string) => path.replace(/\/+$/, '').split('/').at(-1) || path

/** "in storefront" when a path is in one of the chat's folders (or relative, so in its own), else "outside its folders". */
function placeOf(path: string, chat: ChatView): string | undefined {
  if (!path.startsWith('/')) return chat.worker ? undefined : `in ${chat.name}`
  const folder = chat.folders.find((f) => path === f || path.startsWith(`${f.replace(/\/+$/, '')}/`))
  return folder ? `in ${base(folder)}` : `outside this ${chat.worker ? 'subagent' : 'space'}'s folders`
}

const REASONS: Partial<Record<ToolKind, string>> = {
  shell: 'Commands like this ask first in this space',
  edit: 'Edits outside the work folder ask first',
  read: 'Reading this asks first in this space',
  search: 'Searching here asks first in this space',
  fetch: 'Fetching web pages asks first in this space',
  mcp: 'Tools from MCP servers ask first',
}

/** What a waiting request asks, in the card's words, from what the request carries. */
export function askWords(p: Permission, chat: ChatView): AskWords {
  if (p.buttons) return { what: `${p.name}?` }
  const reason = REASONS[p.toolKind]
  const here = chat.worker ? undefined : `in ${chat.name}`
  switch (p.toolKind) {
    case 'shell':
      return { what: 'Run', code: p.command ?? p.summary, where: here, reason }
    case 'edit':
    case 'read': {
      const path = p.path ?? p.summary
      return { what: p.toolKind === 'edit' ? 'Edit' : 'Read', code: base(path), where: placeOf(path, chat), reason }
    }
    case 'fetch':
      return { what: 'Fetch', code: p.summary, reason }
    case 'search':
      return { what: 'Search for', code: p.summary, where: here, reason }
    default:
      return { what: `Use ${mcpToolTitle(p.name) ?? p.name}`, ...(reason && { reason }) }
  }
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
