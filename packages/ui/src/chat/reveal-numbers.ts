// Which replies and thoughts type out as they arrive, and which show whole.
// oxlint-disable react/refs -- what was there when the chat opened is read and pinned during render, on purpose: it
// must be settled before the first frame draws, and changing it never needs a render of its own.
import { useMemo, useRef } from 'react'
import { moveReveal, type RevealFrom } from '../smooth.ts'
import { endOf, type ChatView, type Item } from '../state.ts'
import type { RevealOf } from './transcript-items.tsx'

/**
 * A reply is named by its place in the chat's log, which never changes however much of the chat is loaded or let go
 * of, so a finished reply keeps its name and never types out again. The streaming draft is named by the place its reply
 * will take (the log's end), so its reveal carries on in the finished reply; if something is logged while it streams,
 * its reveal moves to its new name. Replies already in the log when the chat was opened show whole; ones that arrive
 * while it's open type out. Streamed thinking isn't in the log: only the running turn has it, so it's counted. So are
 * replies of a chat given without its log (a view built from items alone).
 *
 * `draftRow` is the streaming reply's row: the name it began with, kept however its place moves. A different reply gets
 * a row of its own, even when its first words come in the same batch as the last one's end: drawn in the last one's
 * row, it took a reader scrolled up on that row down the chat with it (chat.tsx keepEye).
 */
export function useRevealNumbers(chat: ChatView) {
  const chatId = chat.id
  const end = endOf(chat)
  // Counted once per change of the items, not on every streamed chunk.
  // Replies are named by their log entry when the chat holds its log; a view built from items alone counts them.
  const logged = chat.entries !== undefined
  const { numbers, texts, thoughts, lastText } = useMemo(() => {
    const numbers = new Map<Item, number>()
    let texts = 0
    let thoughts = 0
    let lastText = -1
    for (const i of chat.items) {
      if (i.kind === 'thinking') numbers.set(i, thoughts++)
      else if (i.kind === 'text') {
        if (logged && i.entry !== undefined) lastText = i.entry
        else numbers.set(i, texts++)
      }
    }
    return { numbers, texts, thoughts, lastText }
  }, [chat.items, logged])
  const draftKey = logged ? `${chatId}:text:${end}` : `${chatId}:text:n${texts}`
  const opened = useRef({ chatId: '', end: 0, texts: 0, thoughts: 0, draftKey: '', draft: { key: '', row: '', end: 0, streaming: false } })
  if (opened.current.chatId !== chatId) {
    opened.current = { chatId, end, texts, thoughts, draftKey: chat.draft ? draftKey : '', draft: { key: draftKey, row: draftKey, end, streaming: !!chat.draft } }
  }
  const seen = opened.current
  // Messages deleted: the log is shorter, and what arrives at its end now arrived while the chat was open.
  seen.end = Math.min(seen.end, end)
  // A finished turn drops its thinking, so the next turn's thoughts count from zero again.
  seen.thoughts = Math.min(seen.thoughts, thoughts)
  // Something logged while the draft streamed (a note, say): the draft's reveal goes with it to its new name. Unless a
  // reply was logged: that was the draft's end, and this one is the next.
  if (seen.draft.key !== draftKey) {
    if (seen.draft.streaming && chat.draft && logged && lastText < seen.draft.end) {
      moveReveal(seen.draft.key, draftKey)
      if (seen.draftKey === seen.draft.key) seen.draftKey = draftKey
    } else seen.draft.row = draftKey
    seen.draft.key = draftKey
  }
  seen.draft.end = end
  seen.draft.streaming = !!chat.draft
  const numbersOf = useRef(numbers)
  numbersOf.current = numbers
  // One function for the chat's whole time open, so the transcript's memoized rows keep it. It reads what was there
  // when the chat opened as it's called.
  const revealOf = useMemo<RevealOf>(
    () => (item) => {
      if (item.kind === 'text' && !numbersOf.current.has(item) && item.entry !== undefined) {
        return { key: `${chatId}:text:${item.entry}`, from: item.entry >= opened.current.end ? 'start' : 'none' }
      }
      const n = numbersOf.current.get(item)
      if (n === undefined) return undefined
      if (item.kind === 'text') return { key: `${chatId}:text:n${n}`, from: n >= opened.current.texts ? 'start' : 'none' }
      const thought = n
      return { key: `${chatId}:thinking:${thought}`, from: thought >= opened.current.thoughts ? 'start' : 'end' }
    },
    [chatId],
  )
  const draftFrom: RevealFrom = draftKey === seen.draftKey ? 'end' : 'start'
  return { revealOf, draftKey, draftRow: seen.draft.row, draftFrom }
}
