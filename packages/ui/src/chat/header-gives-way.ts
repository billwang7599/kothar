// The chat header's narrowing order, shared by the header (header.tsx) and the chips in it (usage.tsx, usage-meter.tsx).

/**
 * What leaves the chat header as it narrows (header widths, set by the chat column, not the window), least important
 * first: the cost, then the folders button, then the reset time beside the usage ring (the ring stays). The name is as
 * wide as its text; while the folders show beside it, it's cut off past half the row, but never under 16 characters. At the narrowest column (375 px) the toggles, the warning chip,
 * the ring, the account and extensions' icons fit beside a name of 16 characters.
 */
export const HEADER_GIVES_WAY = {
  cost: '@max-[640px]/header:hidden',
  folders: '@max-[560px]/header:hidden',
  wideName: '@min-[561px]/header:max-w-[min(100%,max(16ch,50%))]',
  reset: '@max-[480px]/header:hidden',
}
