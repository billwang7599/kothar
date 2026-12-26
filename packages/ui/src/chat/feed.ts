import type { KeyboardEvent } from 'react'
import { showNearest } from './view-owner.ts'

export const FEED_ARTICLE = 'data-feed-article'

// Places that keep the arrow keys for themselves: typing, pickers, menus, question choices and anything that scrolls.
const KEEPS_KEYS =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="menu"], [role="menuitem"], [role="listbox"], [role="option"], [role="combobox"], [role="radiogroup"], [role="tablist"], [role="slider"], [data-question]'

/** Whether the element, or one around it inside the feed, scrolls (a code block, a long thought). */
function scrolls(from: Element, feed: Element) {
  for (let el: Element | null = from; el && el !== feed; el = el.parentElement) {
    const style = getComputedStyle(el)
    const y = /(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 1
    const x = /(auto|scroll)/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 1
    if (y || x) return true
  }
  return false
}

/** Whether a key goes to what it's pressed in (typing, a menu, something that scrolls) or was handled there, not to the transcript. */
export const keepsKey = (e: KeyboardEvent<HTMLElement>) => {
  const target = e.target as Element
  return e.defaultPrevented || !!target.closest(KEEPS_KEYS) || scrolls(target, e.currentTarget)
}

/**
 * The transcript as a feed: ↑ and ↓ move between messages and Home and End go to the first and the last, from the
 * message, anything in it, or a row between messages. Tab still walks the controls inside the message.
 */
export function moveInFeed(e: KeyboardEvent<HTMLElement>) {
  if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || e.nativeEvent.isComposing) return
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
  const feed = e.currentTarget
  const target = e.target as Element
  if (keepsKey(e)) return
  const articles = [...feed.querySelectorAll<HTMLElement>(`[${FEED_ARTICLE}]`)]
  if (!articles.length) return
  const here = target.closest<HTMLElement>(`[${FEED_ARTICLE}]`)
  let to: HTMLElement | undefined
  if (e.key === 'Home') to = articles[0]
  else if (e.key === 'End') to = articles.at(-1)
  else if (here) to = articles[articles.indexOf(here) + (e.key === 'ArrowDown' ? 1 : -1)]
  else {
    const after = articles.findIndex((a) => target.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING)
    to = e.key === 'ArrowDown' ? articles[after] : articles[(after < 0 ? articles.length : after) - 1]
  }
  if (!to) return
  e.preventDefault()
  to.focus({ preventScroll: true, focusVisible: true })
  showNearest(to)
}

// What Tab can land on. Whether it's shown and not shut off is checked in tabbable().
const TABBABLE =
  'a[href], button, input:not([type="hidden"]), select, textarea, summary, iframe, [tabindex], [contenteditable=""], [contenteditable="true"]'

function tabbable(el: HTMLElement) {
  if (el.tabIndex < 0 || (el as HTMLButtonElement).disabled || el.closest('[inert], [hidden], fieldset:disabled')) return false
  return typeof el.checkVisibility === 'function' ? el.checkVisibility({ visibilityProperty: true }) : true
}

const tabbablesIn = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter(tabbable)

const before = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) && !a.contains(b)

/** The message `el` belongs to: the one it's in, else the last one above it (a step row or card goes with the message before it). */
function headOf(el: Element, articles: HTMLElement[]) {
  let at = -1
  for (let i = 0; i < articles.length; i++) {
    const a = articles[i]!
    if (a === el || a.contains(el) || before(a, el)) at = i
    else break
  }
  return at
}

/** Whether the element is at least partly inside the scrolling view around it. */
function inView(el: HTMLElement, view: HTMLElement) {
  const box = el.getBoundingClientRect()
  const port = view.getBoundingClientRect()
  return box.bottom > port.top && box.top < port.bottom && box.height > 0
}

/**
 * The message Tab lands on coming into the transcript: the one last focused in it while it's still in view, else the
 * lowest one in view, else the newest.
 */
function landing(feed: HTMLElement, articles: HTMLElement[], last: HTMLElement | null) {
  const view = feed.closest<HTMLElement>('[data-transcript-scroller]') ?? feed
  if (last?.isConnected && articles.includes(last) && inView(last, view)) return last
  return articles.findLast((a) => inView(a, view)) ?? articles.at(-1)
}

/** The transcript's place for the message last focused in it: a ref, so moving between messages draws nothing. */
type FeedPlace = { current: HTMLElement | null }

/** Remembers which message focus is in, for the next time Tab comes into the transcript. */
export function notePlace(e: { target: EventTarget; currentTarget: HTMLElement }, place: FeedPlace) {
  const articles = [...e.currentTarget.querySelectorAll<HTMLElement>(`[${FEED_ARTICLE}]`)]
  const at = headOf(e.target as Element, articles)
  if (at >= 0) place.current = articles[at]!
}

/**
 * The transcript is one Tab stop. Tab from above it (or Shift+Tab from below) lands on one message, the one you were on
 * or the lowest in view; Tab then walks only that message's controls and the step rows and cards under it, then leaves
 * for the message box (Shift+Tab for the header). ↑↓ (moveInFeed) move between messages. Without this, Tab walked
 * every loaded message's buttons from the oldest: some 350 presses from the header to the box in a long chat.
 * On the chat pane, so it sees Tab from the header and the message box as well as from inside the transcript.
 */
export function tabPastFeed(e: KeyboardEvent<HTMLElement>, feed: HTMLElement | null, place: FeedPlace) {
  if (e.key !== 'Tab' || e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey || e.nativeEvent.isComposing) return
  const from = e.target as HTMLElement
  // A menu or dialog drawn elsewhere (a portal) still bubbles here through React: not ours.
  if (!feed || !e.currentTarget.contains(from)) return
  const articles = [...feed.querySelectorAll<HTMLElement>(`[${FEED_ARTICLE}]`)]
  if (!articles.length) return
  const back = e.shiftKey
  const go = (to: HTMLElement | undefined) => {
    if (!to) return
    e.preventDefault()
    const inFeed = feed.contains(to)
    to.focus({ preventScroll: inFeed, focusVisible: true })
    if (inFeed) showNearest(to)
  }
  if (!feed.contains(from)) {
    // Coming in: only when the browser's next stop would be inside the transcript.
    const all = tabbablesIn(document)
    const at = all.indexOf(from)
    const next = at < 0 ? undefined : all[at + (back ? -1 : 1)]
    if (!next || !feed.contains(next)) return
    return go(landing(feed, articles, place.current))
  }
  const head = headOf(from, articles)
  const start = articles[head]
  const end = articles[head + 1]
  const inPart = (el: HTMLElement) => (!start || start === el || start.contains(el) || before(start, el)) && (!end || before(el, end))
  const part = tabbablesIn(feed).filter(inPart)
  // The message itself comes first, though only Tab coming in stops on it.
  const stops = start && !part.includes(start) ? [start, ...part] : part
  const at = stops.indexOf(from)
  // From something Tab doesn't stop on (a row a key focused, a step's open output): the nearest stop that way.
  const next =
    at >= 0
      ? stops[at + (back ? -1 : 1)]
      : back
        ? stops.findLast((el) => before(el, from))
        : stops.find((el) => !!(from.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING))
  if (next) return go(next)
  // Leaving: the first stop after the transcript, or the last one before it.
  const outside = tabbablesIn(document).filter((el) => !feed.contains(el))
  go(back ? outside.findLast((el) => before(el, feed)) : outside.find((el) => before(feed, el)))
}
