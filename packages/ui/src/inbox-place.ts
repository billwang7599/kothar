// Keeps what the user reads in the Inbox where it is as answers and cards come in around it.
import { Component } from 'react'
import { frame } from 'motion/react'
import { typesByTouch } from './layout.ts'

const listNow = () => document.querySelector<HTMLElement>('[data-inbox]')

/** The box of the reply that's open, when it has one of its own. Not of one that's folding shut. */
export const openReplyBox = () => document.querySelector<HTMLTextAreaElement>('[data-inbox-entry]:has([data-inbox-row][data-open]) [data-reply-box]')

/** The cursor is in the message box over the rows. */
export const inMessageBox = () => !!document.activeElement?.matches('[data-inbox-compose] textarea')

/**
 * Whether the user is at other rows than this one: the keys or the pointer are on one, or they've scrolled down among
 * them. Opened by itself then, it would push what they're reading away. Read as it is now, as an answer comes in. By
 * touch there's no pointer: what was tapped last keeps :hover, and so does a row that comes to be where that was.
 */
export function readsElsewhere(key: string) {
  const list = listNow()
  if (!list) return false
  const at = list.querySelectorAll<HTMLElement>(`[data-inbox-entry]:is(${typesByTouch() ? '' : ':hover, '}:focus-within)`)
  return list.scrollTop > 0 || [...at].some((row) => row.dataset.inboxEntry !== key)
}

/** The row being read: the open one in view, else, scrolled down, the first in view. */
function rowRead(list: HTMLElement) {
  const { top, bottom } = list.getBoundingClientRect()
  const rows = [...list.querySelectorAll<HTMLElement>('[data-inbox-entry]')].filter((row) => {
    const at = row.getBoundingClientRect()
    return at.bottom > top && at.top < bottom
  })
  return rows.find((row) => row.querySelector('[data-inbox-row][data-open]')) ?? (list.scrollTop > 0 ? rows[0] : undefined)
}

/**
 * The message box is in view with unsent words: it's what stays, and the rows under it move. Not while it's pinned over
 * the answer it replies to: it stays anyway.
 */
const writesIn = (list: HTMLElement) => {
  const box = list.querySelector('[data-inbox-compose]')
  return !!box && !(list.scrollTop > 0 && box.matches('[data-answers]')) && box.getBoundingClientRect().bottom > list.getBoundingClientRect().top && !!box.querySelector('textarea')?.value.trim()
}

/** rows: which there are, in order. opens: the one that opened by itself: the one read until then gave way to it. */
type HeldPlaceProps = { rows: string; opens?: string }
type Held = { list: HTMLElement; row: HTMLElement; top: number }
const topOf = (el: HTMLElement) => el.getBoundingClientRect().top

// The row that stays where it is while others fold away over it, and how far the list was scrolled when last looked at.
let kept: (Held & { scrolled: number }) | undefined

/** This row is to stay where it is while others leave; none for nothing. */
export function holdPlace(row?: HTMLElement) {
  const list = listNow()
  kept = row && list ? { list, row, top: topOf(row), scrolled: list.scrollTop } : undefined
}

/** Once a step of that is on the page, scrolls by as much as it moved the row. */
function keepNow() {
  if (!kept?.row.isConnected) return
  const { list, row } = kept
  // The user scrolls meanwhile: it goes along.
  kept.top += kept.scrolled - list.scrollTop
  const moved = topOf(row) - kept.top
  if (moved) list.scrollTop += moved
  kept.scrolled = list.scrollTop
}
export const keepPlace = () => frame.postRender(keepNow)

/**
 * A row coming in over the one the user reads, or leaving there, moves the scroll by as much, so that one stays where it
 * is. The browser's own scroll anchoring does it only once scrolled, and WebKit never.
 *
 * A class, for getSnapshotBeforeUpdate, as ReorderSlide is (reorder.ts): where the row was can only be read in the
 * commit, just before React changes the page. It draws nothing itself.
 */
export class HeldPlace extends Component<HeldPlaceProps> {
  override getSnapshotBeforeUpdate(before: HeldPlaceProps): Held | null {
    const { rows, opens } = this.props
    const list = before.rows === rows || (opens && opens !== before.opens) ? null : listNow()
    const row = list && !writesIn(list) ? rowRead(list) : undefined
    return list && row ? { list, row, top: topOf(row) } : null
  }

  override componentDidUpdate(before: HeldPlaceProps, _state: object, held: Held | null) {
    const row = held?.row.isConnected ? held.row : undefined
    if (held && row) {
      const moved = topOf(row) - held.top
      if (moved) held.list.scrollTop += moved
    }
    // One that left is still folding.
    if (before.rows !== this.props.rows) holdPlace(row)
  }

  override render() {
    return null
  }
}
