// The chat's view has one owner: the transcript (chat.tsx), which follows the bottom, keeps a page loading above in
// place, holds a sent message near the top and keeps the row being read still. Code elsewhere that brings something in
// the transcript into view (the message keys, the waiting card's key, the reply actions' key, Find) goes through it here,
// so its move is one the owner knows of: a browser smooth scroll it didn't know of read as the user's own steps, and
// following the bottom cut it short on the next streamed line.

/** What the transcript lets others ask of its view. */
type ViewOwner = {
  /** Brings target into view by the nearest edge (as scrollIntoView's block: 'nearest'), gliding when smooth. */
  show: (target: HTMLElement, smooth: boolean) => void
  /** Takes the view to top, gliding when smooth. */
  to: (top: number, smooth: boolean) => void
  /** A card was just answered in this window: the next one is brought into view, unless the user moves the view first. */
  answered: () => void
  /** Brings a card that waits after that answer into view; false once the user has moved the view since. */
  next: (card: HTMLElement) => boolean
}

const owners = new WeakMap<Element, ViewOwner>()
const SCROLLER = '[data-transcript-scroller]'

/** The transcript's list owns its view while it's in the page; returns the stop. */
export function ownView(list: HTMLElement, owner: ViewOwner) {
  owners.set(list, owner)
  return () => void owners.delete(list)
}

const ownerOf = (el: Element) => {
  const list = el.closest(SCROLLER)
  return list ? owners.get(list) : undefined
}

/** Tells the chat a waiting card is in, or above the message box of, that this window is answering it. */
export function cardAnswered(card: Element | null) {
  const list = card?.closest('[data-chat-pane]')?.querySelector(SCROLLER)
  if (list) owners.get(list)?.answered()
}

/** Brings the card after the one just answered into view; false when the user has moved the view since they answered. */
export function showNextCard(card: HTMLElement, smooth: boolean) {
  const owner = ownerOf(card)
  if (owner) return owner.next(card)
  showNearest(card, smooth)
  return true
}

/** Brings target into view by its nearest edge: through the transcript's owner when it's in one, else the browser. */
export function showNearest(target: HTMLElement, smooth = false) {
  const owner = ownerOf(target)
  if (owner) return owner.show(target, smooth)
  target.scrollIntoView?.({ block: 'nearest', ...(smooth && { behavior: 'smooth' as const }) })
}

/** Takes list's view to top: through its owner when it's the transcript, else the browser. */
export function viewTo(list: HTMLElement, top: number, smooth = false) {
  const owner = owners.get(list)
  if (owner) return owner.to(top, smooth)
  list.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' })
}
