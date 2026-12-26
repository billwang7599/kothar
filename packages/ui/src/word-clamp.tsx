// One line of text that, when it's too long for its row, is cut after the last whole word that fits, with … (one word too
// long for the row, after the last letter that fits). CSS alone cuts mid-word ("text t…"), even with line-clamp when the
// … doesn't fit the gap. It refits when its row's width changes or the fonts load; no effect hooks, a ref callback
// watches the row.
import { useCallback } from 'react'

/**
 * The longest start of text, whole words only, that fits with … after it (trailing punctuation dropped before the …).
 * fits measures a candidate. Text that fits whole comes back whole. A first word too long on its own, such as an email
 * address, is cut after the last letter that fits: whole, it would push its … out of the row.
 */
export function fitWords(text: string, fits: (candidate: string) => boolean): string {
  if (fits(text)) return text
  const ended = (start: string) => `${start.replace(/[\s,.;:–—-]+$/, '')}…`
  // How many parts fit, up to max; 0 when not even one does.
  const most = (max: number, cut: (n: number) => string) => {
    let lo = 0
    let hi = max
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      if (fits(cut(mid))) lo = mid
      else hi = mid - 1
    }
    return lo
  }
  const words = text.split(' ')
  const byWord = (n: number) => ended(words.slice(0, n).join(' '))
  const fitting = most(words.length - 1, byWord)
  if (fitting) return byWord(fitting)
  const letters = [...words[0]!]
  const byLetter = (n: number) => ended(letters.slice(0, n).join(''))
  return byLetter(Math.max(1, most(letters.length, byLetter)))
}

/** The label, one line, cut at a word to fit; data-full holds the whole text while it's cut (for the row's hover). */
export function WordClamp({ text, className = '' }: { text: string; className?: string }) {
  const fit = useCallback(
    (el: HTMLSpanElement | null) => {
      if (!el) return
      const run = () => {
        el.textContent = text
        const shown = fitWords(text, (candidate) => {
          el.textContent = candidate
          return el.scrollWidth <= el.clientWidth
        })
        el.textContent = shown
        if (shown === text) delete el.dataset.full
        else el.dataset.full = text
      }
      run()
      void document.fonts?.ready.then(() => el.isConnected && run())
      const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(run)
      observer?.observe(el.parentElement ?? el)
      return () => observer?.disconnect()
    },
    [text],
  )
  // flex-1: its width is the room the row gives it, never its text's, so a shorter cut still measures against the row.
  return (
    <span ref={fit} className={`min-w-0 flex-1 overflow-hidden whitespace-nowrap ${className}`} data-row-label>
      {text}
    </span>
  )
}
