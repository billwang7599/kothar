import { useSyncExternalStore } from 'react'
import { computerKey } from './computer-key.ts'

/** Unsent composer text per chat id, kept across chat switches and reloads. */
const KEY = computerKey('kothar.drafts')
/** How long typing pauses before the draft is written, so a keystroke never waits on localStorage. */
export const DRAFT_SAVE_MS = 300

// Typed text not yet written to localStorage, by chat id.
const unsaved = new Map<string, string>()
let timer: ReturnType<typeof setTimeout> | undefined

// What localStorage had no room for, by key: read instead of what it has, so words are lost only if the window goes.
const unkept = new Map<string, string>()
const load = (key: string): unknown => JSON.parse(unkept.get(key) ?? localStorage.getItem(key) ?? '{}')
function save(key: string, all: object) {
  const json = JSON.stringify(all)
  try {
    if (json === '{}') localStorage.removeItem(key)
    else localStorage.setItem(key, json)
    unkept.delete(key)
  } catch {
    unkept.set(key, json)
  }
}

function read(): Record<string, string> {
  try {
    const saved = load(KEY)
    if (!saved || typeof saved !== 'object') return {}
    return Object.fromEntries(Object.entries(saved).filter(([, text]) => typeof text === 'string' && text !== ''))
  } catch {
    return {}
  }
}

const write = (drafts: Record<string, string>) => save(KEY, drafts)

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
  typedAt = Date.now()
  // One timer per pause, not one per key: when it fires early (typing went on), it waits out the rest of the pause.
  timer ??= setTimeout(flushWhenPaused, DRAFT_SAVE_MS)
}

// When saveDraftSoon last had a keystroke.
let typedAt = 0
function flushWhenPaused() {
  const left = typedAt + DRAFT_SAVE_MS - Date.now()
  if (left > 0) timer = setTimeout(flushWhenPaused, left)
  else flushDrafts()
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
  const stash = readStash()
  const staleStash = Object.keys(stash).filter((id) => !kept.has(id))
  if (staleStash.length) {
    for (const id of staleStash) delete stash[id]
    writeStash(stash)
  }
  if (!stale.length) return
  for (const id of stale) delete drafts[id]
  write(drafts)
}

/* Quotes waiting in a chat's message box (chat/quote.tsx), kept beside its typed draft. They change only when one is
   added or removed, never per keystroke, so each change is written at once. */
const QUOTES_KEY = computerKey('kothar.draftQuotes')
/** A quote card in the box: its text, and the log entry of the message it came from. */
type DraftQuote = { text: string; entry?: number }

const isQuote = (q: unknown): q is DraftQuote =>
  !!q && typeof q === 'object' && typeof (q as DraftQuote).text === 'string' && ((q as DraftQuote).entry === undefined || typeof (q as DraftQuote).entry === 'number')

function readQuotes(): Record<string, DraftQuote[]> {
  try {
    const saved = load(QUOTES_KEY)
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

const writeQuotes = (quotes: Record<string, DraftQuote[]>) => save(QUOTES_KEY, quotes)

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

/* Drafts set aside with ⌘S (the stashDraft shortcut), per chat, newest last: the text and quote cards the box had. ⌘S
   on an empty box takes the newest back. Kept in this window's localStorage like the drafts, never sent anywhere. */
const STASH_KEY = computerKey('kothar.draftStash')
/** The most drafts a chat keeps set aside; stashing one more lets go of the oldest. */
const MAX_STASHED = 20
type StashedDraft = { text: string; quotes: DraftQuote[] }

function readStash(): Record<string, StashedDraft[]> {
  try {
    const saved = load(STASH_KEY)
    if (!saved || typeof saved !== 'object') return {}
    return Object.fromEntries(
      Object.entries(saved).flatMap(([id, list]) => {
        const kept = Array.isArray(list)
          ? list.filter((s): s is StashedDraft => !!s && typeof s.text === 'string' && Array.isArray(s.quotes)).map((s) => ({ text: s.text, quotes: s.quotes.filter(isQuote) }))
          : []
        return kept.length ? [[id, kept]] : []
      }),
    )
  } catch {
    return {}
  }
}

const writeStash = (all: Record<string, StashedDraft[]>) => save(STASH_KEY, all)

/** How many drafts the chat has set aside. */
export const stashedCount = (chatId: string) => readStash()[chatId]?.length ?? 0

/** Sets a draft aside for the chat; returns how many it has set aside now. */
export function stashDraft(chatId: string, draft: StashedDraft) {
  const all = readStash()
  const list = [...(all[chatId] ?? []), { text: draft.text, quotes: draft.quotes.map((q) => ({ text: q.text, ...(q.entry !== undefined && { entry: q.entry }) })) }]
  all[chatId] = list.slice(-MAX_STASHED)
  writeStash(all)
  return all[chatId].length
}

/** Takes back the chat's newest stashed draft, if it has one. */
export function takeStashedDraft(chatId: string): StashedDraft | undefined {
  const all = readStash()
  const list = all[chatId]
  const taken = list?.pop()
  if (!taken) return undefined
  if (list!.length) all[chatId] = list!
  else delete all[chatId]
  writeStash(all)
  return taken
}

/** The open message box's ⌘S, for the command palette to run: the box sets it as it mounts, and lets go as it goes. */
let stashInBox: (() => void) | undefined
export function setStashInBox(run: () => void) {
  stashInBox = run
  return () => {
    if (stashInBox === run) stashInBox = undefined
  }
}
/** Runs ⌘S's stash or bring-back in the open chat's message box, if one is showing. */
export const stashInOpenBox = () => stashInBox?.()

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

/** Tests: drops every draft, quote, stash and offer, kept or still waiting on its timer, so no test sees another's text. */
export function resetDraftsForTests() {
  clearTimeout(timer)
  timer = undefined
  unsaved.clear()
  unkept.clear()
  offers.clear()
  stashInBox = undefined
  for (const key of [KEY, QUOTES_KEY, STASH_KEY]) localStorage.removeItem(key)
}
