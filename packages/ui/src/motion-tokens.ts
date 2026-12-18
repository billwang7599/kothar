import { calcGeneratorDuration, generateLinearEasing, spring, supportsLinearEasing, type Transition } from 'motion/react'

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

/**
 * The furthest a row slides when its list's order changes (INTERACTIONS.md [19]). A row whose new place is further than
 * this slides in from this far and fades in, so a long jump never flies across the whole list. About four rows.
 */
export const REORDER_TRAVEL = 120

/**
 * One of the springs above as CSS, for the Web Animations API (an element animated outside Motion, so its own `style`
 * stays React's): how long it runs in ms, and its curve as `linear()`. Where `linear()` isn't supported, the ease-out.
 */
export function springCss(s: { visualDuration: number; bounce: number }): { ms: number; easing: string } {
  const curve = spring({ keyframes: [0, 1], visualDuration: s.visualDuration, bounce: s.bounce })
  const ms = calcGeneratorDuration(curve)
  const easing = supportsLinearEasing()
    ? generateLinearEasing((p) => curve.next(p * ms).value, ms)
    : `cubic-bezier(${EASE_OUT.join(', ')})`
  return { ms, easing }
}
