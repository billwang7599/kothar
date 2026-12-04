// Side padding for Settings' scrolling boxes (DESIGN.md → Whitespace, Narrow widths).
// `scroll-inset` reserves a 14 px scrollbar only where ::-webkit-scrollbar is styled (Chromium, Electron, Safari).
// Elsewhere (Firefox, overlay scrollbars) nothing is reserved, so the right padding there must carry the whole edge.
// Each box gets its full right edge by default, and the smaller one only under @supports ::-webkit-scrollbar,
// where the 14 px is drawn, so the visible edge is the same in every browser.
// Classes are written out in full so Tailwind's scanner finds them.

/** A Settings page: 32 px at the sides, 16 px under 600 px. */
export const PAGE_PAD =
  'pr-32 pl-32 max-[600px]:pr-16 max-[600px]:pl-16 supports-[selector(::-webkit-scrollbar)]:pr-18 supports-[selector(::-webkit-scrollbar)]:max-[600px]:pr-2'

/** A Settings dialog: 16 px at the sides. */
export const DIALOG_PAD = 'pr-16 pl-16 supports-[selector(::-webkit-scrollbar)]:pr-2'

/** The scrollbar `scroll-inset` reserves where ::-webkit-scrollbar is styled. */
export const SCROLLBAR = 14
