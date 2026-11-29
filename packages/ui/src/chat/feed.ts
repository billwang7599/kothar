import type { KeyboardEvent } from 'react'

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

/**
 * The transcript as a feed: ↑ and ↓ move between messages and Home and End go to the first and the last, from the
 * message, anything in it, or a row between messages. Tab still walks the controls inside the message.
 */
export function moveInFeed(e: KeyboardEvent<HTMLElement>) {
  if (e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || e.nativeEvent.isComposing) return
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
  const feed = e.currentTarget
  const target = e.target as Element
  if (target.closest(KEEPS_KEYS) || (target !== feed && scrolls(target, feed))) return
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
  to.scrollIntoView({ block: 'nearest' })
}
