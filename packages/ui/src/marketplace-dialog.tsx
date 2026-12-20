import type { ComponentProps } from 'react'
import { lateView } from './late.ts'
import type { MarketplaceDialog as Dialog } from './marketplace.tsx'

/**
 * The Marketplace (marketplace.tsx, market-item.tsx), loaded late (late.ts) like Settings: nothing of it draws at
 * launch. It's fetched once the window is idle after launch, so ⌘⇧X almost always opens it with its code already in;
 * opened sooner, it appears the moment its file has loaded, with nothing drawn before. What the rest of the window
 * needs from it without opening it is in market-shared.tsx.
 */
export const MarketplaceDialog = lateView<ComponentProps<typeof Dialog>>(
  () => import('./marketplace.tsx').then(({ MarketplaceDialog }) => MarketplaceDialog),
  { needed: ({ open }) => open, idle: true },
)
