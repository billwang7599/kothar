// Which extensions' live cards (ExtensionNoteView) are on screen in a chat's transcript, so what repeats them below can
// step aside while they show: Plan's "Plan ready · Show plan" bar hides while the plan's own card, with its Approve,
// is in view, and comes back once it scrolls away. Watched by an IntersectionObserver from a ref callback on the card
// (watchCardInView), read with useSyncExternalStore (useCardInView); no effects.
import { useSyncExternalStore } from 'react'

const inView = new Set<string>()
const listeners = new Set<() => void>()

const keyOf = (chatId: string, extension: string, view: string, key: string) => `${chatId}\u0000${extension}\u0000${view}\u0000${key}`

function set(id: string, shown: boolean) {
  if (inView.has(id) === shown) return
  if (shown) inView.add(id)
  else inView.delete(id)
  for (const listener of listeners) listener()
}

// How much of a card must show to count as in view: half of it, or this many px of it for a tall card (its buttons
// and text, enough to act on it without scrolling).
const ENOUGH_PX = 120

/**
 * A ref callback for a live card: it counts as in view while at least half of it (or ENOUGH_PX of a tall one) shows
 * in the transcript's scroller. Unmounted, it's out of view.
 */
export function watchCardInView(chatId: string, extension: string, view: string, key: string) {
  const id = keyOf(chatId, extension, view, key)
  return (card: HTMLElement | null) => {
    if (!card || typeof IntersectionObserver === 'undefined') return
    // The transcript's own scroller is the window the card shows in; the composer sits outside it, so a card behind
    // the box doesn't count.
    const root = card.closest<HTMLElement>('[data-transcript-scroller]')
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return
        const shown = entry.isIntersecting && (entry.intersectionRatio >= 0.5 || entry.intersectionRect.height >= ENOUGH_PX)
        set(id, shown)
      },
      { root, threshold: [0, 0.25, 0.5, 0.75, 1] },
    )
    observer.observe(card)
    return () => {
      observer.disconnect()
      set(id, false)
    }
  }
}

const subscribe = (changed: () => void) => {
  listeners.add(changed)
  return () => listeners.delete(changed)
}

type Card = { extension: string; view: string; key: string }

/**
 * Of these cards in a chat, the extensions whose card is in view now (see watchCardInView), as a sorted list joined by
 * newlines: a string, so the snapshot stays equal while nothing changes.
 */
export function useCardsInView(chatId: string, cards: readonly Card[]): string {
  return useSyncExternalStore(
    subscribe,
    () =>
      cards
        .filter((c) => inView.has(keyOf(chatId, c.extension, c.view, c.key)))
        .map((c) => c.extension)
        .sort()
        .join('\n'),
    () => '',
  )
}

/** For tests: forget every card. */
export function resetCardsInView() {
  inView.clear()
}

/** For tests: say a card is in view, or not, as the observer would. */
export function markCardInView(chatId: string, extension: string, view: string, key: string, shown: boolean) {
  set(keyOf(chatId, extension, view, key), shown)
}
