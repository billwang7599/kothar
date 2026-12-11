// The chat header's narrowing order, shared by the header (header.tsx) and the chips in it (usage.tsx, usage-meter.tsx).

/**
 * What leaves the chat header as it narrows (header widths, set by the chat column, not the window), least important
 * first: the cost, then the folders button's words (its folder icon stays, so a space's folders are always a click away,
 * the folder's name in its tooltip), then the reset time beside the usage ring (the ring stays). The name is as
 * wide as its text; while the folders show beside it, it's cut off past half the row, but never under 16 characters. At the narrowest column (375 px) the toggles, the warning chip,
 * the ring, the account and extensions' icons fit beside a name of 16 characters.
 */
export const HEADER_GIVES_WAY = {
  cost: '@max-[640px]/header:hidden',
  folders: '@max-[560px]/header:shrink-0',
  // The folder's name and +N count, gone from the button below the same width. The name is squeezed to nothing rather
  // than hidden, so the button's tooltip, shown while its words are cut off, still names the folder.
  folderWords: '@max-[560px]/header:w-0',
  folderCount: '@max-[560px]/header:hidden',
  wideName: '@min-[561px]/header:max-w-[min(100%,max(16ch,50%))]',
  // Below it, the name leaves room for the folder icon (its button and the gap before it).
  narrowName: '@max-[560px]/header:max-w-[calc(100%-42px)]',
  reset: '@max-[480px]/header:hidden',
}
