import type { ComponentProps } from 'react'
import { lateView } from './late.ts'
import type { SearchPalette as Search } from './search.tsx'
import type { CommandPalette as Commands } from './command-palette.tsx'

/**
 * Search (⌘O) and the command palette, loaded late: they open only on demand, so they're fetched once the window is
 * idle after launch (almost always in before the first press), or at once if opened sooner. What launch code needs
 * from them stays in files of its own: reveal.ts (bringing a message into view) and command-score.ts (the Actions list).
 */
export const SearchPalette = lateView<ComponentProps<typeof Search>>(
  () => import('./search.tsx').then(({ SearchPalette }) => SearchPalette),
  { needed: ({ open }) => open, idle: true },
)

export const CommandPalette = lateView<ComponentProps<typeof Commands>>(
  () => import('./command-palette.tsx').then(({ CommandPalette }) => CommandPalette),
  { needed: ({ open }) => open, idle: true },
)
