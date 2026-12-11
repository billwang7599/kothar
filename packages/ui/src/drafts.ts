import { useSyncExternalStore } from 'react'

/** Unsent composer text per chat id, kept across chat switches and reloads. */
const KEY = 'kothar.drafts'
/** How long typing pauses before the draft is written, so a keystroke never waits on localStorage. */
export const DRAFT_SAVE_MS = 300

// Typed text not yet written to localStorage, by chat id.
const unsaved = new Map<string, string>()
let timer: ReturnType<typeof setTimeout> | undefined

function read(): Record<string, string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    if (!saved || typeof saved !== 'object') return {}
    return Object.fromEntries(Object.entries(saved).filter(([, text]) => typeof text === 'string' && text !== ''))
  } catch {
    return {}
  }
}

function write(drafts: Record<string, string>) {
  if (Object.keys(drafts).length) localStorage.setItem(KEY, JSON.stringify(drafts))
  else localStorage.removeItem(KEY)
}

export function draftOf(chatId: string): string {
  return unsaved.get(chatId) ?? read()[chatId] ?? ''
}

/** Saves `text` as the chat's draft now; empty text clears it. */
export function saveDraft(chatId: string, text: string) {
  unsaved.delete(chatId)
  const drafts = read()
  if ((drafts[chatId] ?? '') === text) return
  if (text) drafts[chatId] = text
  else delete drafts[chatId]
  write(drafts)
}

/** Saves `text` as the chat's draft once typing pauses. `flushDrafts` writes it sooner. */
export function saveDraftSoon(chatId: string, text: string) {
  unsaved.set(chatId, text)
  clearTimeout(timer)
  timer = setTimeout(flushDrafts, DRAFT_SAVE_MS)
}

/** Writes every draft still waiting on `saveDraftSoon`. */
export function flushDrafts() {
  clearTimeout(timer)
  timer = undefined
  if (!unsaved.size) return
  const drafts = read()
  for (const [chatId, text] of unsaved) {
    if (text) drafts[chatId] = text
    else delete drafts[chatId]
  }
  unsaved.clear()
  write(drafts)
}

/** Drops the drafts of chats that no longer exist. */
export function pruneDrafts(chatIds: Iterable<string>) {
  flushDrafts()
  const drafts = read()
  const kept = new Set(chatIds)
  const stale = Object.keys(drafts).filter((id) => !kept.has(id))
  const quotes = readQuotes()
  const staleQuotes = Object.keys(quotes).filter((id) => !kept.has(id))
  if (staleQuotes.length) {
    for (const id of staleQuotes) delete quotes[id]
    writeQuotes(quotes)
  }
  if (!stale.length) return
  for (const id of stale) delete drafts[id]
  write(drafts)
}

/* Quotes waiting in a chat's message box (chat/quote.tsx), kept beside its typed draft. They change only when one is
   added or removed, never per keystroke, so each change is written at once. */
const QUOTES_KEY = 'kothar.draftQuotes'
/** A quote card in the box: its text, and the log entry of the message it came from. */
export type DraftQuote = { text: string; entry?: number }

const isQuote = (q: unknown): q is DraftQuote =>
  !!q && typeof q === 'object' && typeof (q as DraftQuote).text === 'string' && ((q as DraftQuote).entry === undefined || typeof (q as DraftQuote).entry === 'number')

function readQuotes(): Record<string, DraftQuote[]> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(QUOTES_KEY) ?? '{}')
    if (!saved || typeof saved !== 'object') return {}
    return Object.fromEntries(
      Object.entries(saved).flatMap(([id, quotes]) => {
        const kept = Array.isArray(quotes) ? quotes.filter(isQuote) : []
        return kept.length ? [[id, kept]] : []
      }),
    )
  } catch {
    return {}
  }
}

function writeQuotes(quotes: Record<string, DraftQuote[]>) {
  if (Object.keys(quotes).length) localStorage.setItem(QUOTES_KEY, JSON.stringify(quotes))
  else localStorage.removeItem(QUOTES_KEY)
}

/** The quotes waiting in the chat's message box, oldest first. */
export function draftQuotesOf(chatId: string): DraftQuote[] {
  return readQuotes()[chatId] ?? []
}

/** Saves the quotes waiting in the chat's message box now; none clears them. */
export function saveDraftQuotes(chatId: string, quotes: readonly DraftQuote[]) {
  const all = readQuotes()
  if (quotes.length) all[chatId] = quotes.map((q) => ({ text: q.text, ...(q.entry !== undefined && { entry: q.entry }) }))
  else if (all[chatId]) delete all[chatId]
  else return
  writeQuotes(all)
}

// A reload or quit mid-word still keeps the draft.
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushDrafts)
  window.addEventListener('beforeunload', flushDrafts)
}

// Drafts offered from outside the box, such as a starter prompt: each bumps its chat's count, which the composer's key
// includes, so the box mounts again and reads the new draft (no effect needed).
const offers = new Map<string, number>()
const offerListeners = new Set<() => void>()
const subscribeOffers = (listener: () => void) => {
  offerListeners.add(listener)
  return () => offerListeners.delete(listener)
}

/** Puts `text` in the chat's message box, unsent, replacing what was there. */
export function offerDraft(chatId: string, text: string) {
  saveDraft(chatId, text)
  offers.set(chatId, (offers.get(chatId) ?? 0) + 1)
  offerListeners.forEach((listener) => listener())
}

/** How many drafts were offered to the chat: part of its composer's key. */
export function useDraftOffers(chatId: string) {
  return useSyncExternalStore(subscribeOffers, () => offers.get(chatId) ?? 0)
}
