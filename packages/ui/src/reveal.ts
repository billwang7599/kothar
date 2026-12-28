// Bringing a message into view in the open chat: what search, Find, quotes and extensions ask for, and the chat view
// takes. Its own file, apart from the palettes in search.tsx, so launch code can use it while the palettes load late.

/**
 * A message match the chat view scrolls to once it opens: the nth message in the chat whose text holds the query, at
 * `entry` in its log (which the view loads back to first, if it's older than what's loaded).
 */
export type Reveal = { chatId: string; query: string; nth: number; entry?: number } | MessageReveal
/**
 * A message the chat view scrolls to by where it is in the chat's log, such as one an extension's view quotes. quiet:
 * brought into view without the row's flash (Find in this chat marks the match itself).
 */
export type MessageReveal = { chatId: string; entry: number; quiet?: boolean }
let pendingReveal: Reveal | null = null
const revealListeners = new Set<() => void>()
export const revealLater = (reveal: Reveal) => {
  pendingReveal = reveal
  // A chat view that's open already takes it now; one that opens takes it as it does.
  revealListeners.forEach((listener) => listener())
}
export const onReveal = (listener: () => void) => {
  revealListeners.add(listener)
  return () => void revealListeners.delete(listener)
}
export const takeReveal = (chatId: string): Reveal | null => {
  if (pendingReveal?.chatId !== chatId) return null
  const reveal = pendingReveal
  pendingReveal = null
  return reveal
}

/** Which match on screen the reveal's message is: how many loaded messages before it (from `from` on) match too. */
export function localNth(entries: readonly { type: string; text?: string; again?: true }[], from: number, reveal: Reveal & { query: string }) {
  const q = reveal.query.toLowerCase()
  const message = (e: { type: string; again?: true }) => !e.again && ['user.message', 'text.completed', 'worker.report'].includes(e.type)
  return entries
    .slice(0, Math.max(0, (reveal.entry ?? 0) - from))
    .filter((e) => message(e) && (e.text ?? '').toLowerCase().includes(q)).length
}

/**
 * Scrolls the open chat to a message the palette chose: the nth transcript entry (user message, reply or report) whose
 * text holds the query, or the last such one if fewer are on screen (a folded step hides its text). Flashes it.
 * bring moves the view to it (the chat view glides there); by default it's centred at once, unless it all shows.
 */
export function revealIn(container: HTMLElement, reveal: Reveal, bring?: (target: HTMLElement) => void) {
  if (!('query' in reveal)) return flash(messageRow(container, reveal.entry), bring, reveal.quiet)
  const q = reveal.query.toLowerCase()
  const found = [...container.querySelectorAll<HTMLElement>('[data-item-kind="user"],[data-item-kind="text"],[data-item-kind="report"]')].filter(
    (el) => (el.textContent ?? '').replace(/\s+/g, ' ').toLowerCase().includes(q),
  )
  return flash(found[Math.min(reveal.nth, found.length - 1)], bring)
}

/**
 * The transcript row of the message at `entry` in the log: its own row, or the folded steps it's in, or else the
 * nearest row before it (a message that isn't drawn on its own).
 */
export function messageRow(container: HTMLElement, entry: number): HTMLElement | undefined {
  const rows = [...container.querySelectorAll<HTMLElement>('[data-entry],[data-entry-first]')]
  const own = rows.find((row) => row.dataset.entry === String(entry))
  if (own) return own
  const first = (row: HTMLElement) => Number(row.dataset.entry ?? row.dataset.entryFirst)
  const folded = rows.find((row) => row.dataset.entryFirst && first(row) <= entry && entry <= Number(row.dataset.entryLast))
  return folded ?? rows.filter((row) => first(row) <= entry).at(-1)
}

// The nearest ancestor that scrolls, such as the transcript.
function scrollerOf(el: HTMLElement): HTMLElement | undefined {
  for (let at = el.parentElement; at && at !== document.documentElement; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at)
    if ((overflowY === 'auto' || overflowY === 'scroll') && at.scrollHeight > at.clientHeight) return at
  }
  return undefined
}

/**
 * Scrolls only the target's own scroller to centre it. scrollIntoView also scrolls every ancestor, the window's root
 * included, which pushes the app's top bar out of view.
 */
export function centreIn(target: HTMLElement) {
  const scroller = scrollerOf(target)
  if (!scroller) return target.scrollIntoView?.({ block: 'center' })
  const box = target.getBoundingClientRect()
  const view = scroller.getBoundingClientRect()
  const top = scroller.scrollTop + box.top - view.top - (scroller.clientHeight - Math.min(box.height, scroller.clientHeight)) / 2
  scroller.scrollTo?.({ top: Math.max(0, top) })
}

/** How long a revealed message keeps its highlight. */
export const FLASH_MS = 1600
const unflash = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>()

// Whether the whole of the target already shows in its scroller, so revealing it needn't move the view.
function fullyInView(target: HTMLElement) {
  const scroller = scrollerOf(target)
  if (!scroller) return false
  const box = target.getBoundingClientRect()
  const view = scroller.getBoundingClientRect()
  return box.height > 0 && box.top >= view.top && box.bottom <= view.bottom
}

/**
 * Brings the target into view (centred, unless it all shows already) and highlights it briefly. Revealed again while
 * it still shows (Show plan clicked twice), the highlight starts over and lasts its full time from that click.
 */
function flash(target: HTMLElement | undefined, bring?: (target: HTMLElement) => void, quiet = false) {
  if (!target) return false
  if (bring) bring(target)
  else if (!fullyInView(target)) centreIn(target)
  if (quiet) return true
  clearTimeout(unflash.get(target))
  if ('revealed' in target.dataset) {
    delete target.dataset.revealed
    // A style read in between, so the highlight's transition runs again instead of the change being dropped.
    void target.offsetWidth
  }
  target.dataset.revealed = ''
  unflash.set(
    target,
    setTimeout(() => {
      delete target.dataset.revealed
      unflash.delete(target)
    }, FLASH_MS),
  )
  return true
}
