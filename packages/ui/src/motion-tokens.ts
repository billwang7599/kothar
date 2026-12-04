import type { Transition } from 'motion/react'

// The website's ease-out (--ease in styles.css): fast to arrive, slow to settle.
export const EASE_OUT = [0.16, 1, 0.3, 1] as const

/**
 * Springs without bounce, in Apple's two numbers (INTERACTIONS.md → tokens): glide for highlights that follow the
 * pointer or keys, base for selection markers such as the tab underline, layout for rows reordering or leaving.
 */
export const SPRING = {
  glide: { type: 'spring', bounce: 0, visualDuration: 0.18 },
  base: { type: 'spring', bounce: 0, visualDuration: 0.22 },
  layout: { type: 'spring', bounce: 0, visualDuration: 0.32 },
} as const satisfies Record<string, Transition>
