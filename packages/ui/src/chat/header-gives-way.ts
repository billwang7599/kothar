// The chat header's narrowing order, shared by the header (header.tsx) and the chips in it (usage.tsx, usage-meter.tsx).

/**
 * What leaves the chat header as it narrows (header widths, set by the chat column, not the window), least important
 * first: the cost, then the folders button's words (its folder icon stays, so a space's folders are always a click away,
 * the folder's name in its tooltip) and the session's percentage beside the usage ring (its hover still says it), then
 * the reset time beside the ring (the ring stays). The name comes before
 * all of them: it's as wide as its text, up to the whole row less the folder icon, and the folders button's words give
 * way to it at any width. Past that it wraps onto a second line, only between words, and is cut with "…" only after
 * two lines (its tooltip has it whole). At the narrowest column (375 px) the toggles, the warning chip, the ring, the
 * account and extensions' icons fit beside it.
 */
export const HEADER_GIVES_WAY = {
  cost: '@max-[640px]/header:hidden',
  folders: '@max-[560px]/header:shrink-0',
  // The folder's name and +N count, gone from the button below the same width. The name is squeezed to nothing rather
  // than hidden, so the button's tooltip, shown while its words are cut off, still names the folder.
  folderWords: '@max-[560px]/header:w-0',
  folderCount: '@max-[560px]/header:hidden',
  // A space's name leaves room for the folder icon (its button and the gap before it), and nothing else.
  name: 'max-w-[calc(100%-42px)]',
  // Two lines at most (one at the largest text sizes, where two are taller than the header: header-name-lines in
  // styles.css), broken only between words. A single word longer than the whole row
  // breaks at its edge, so the cut after two lines still shows its "…".
  nameWraps: 'line-clamp-2 header-name-lines whitespace-normal wrap-break-word leading-tight',
  // The session's "62%" beside the usage ring: before the reset time, which says something more urgent.
  percent: '@max-[560px]/header:hidden',
  reset: '@max-[480px]/header:hidden',
}
