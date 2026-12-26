import type { ComponentProps } from 'react'
import { lateView } from './late.ts'
import type { MovedOutNotice as Notice } from './moved-out-notice.tsx'

/**
 * The notice that some extensions are now in the Marketplace (moved-out-notice.tsx), loaded late (late.ts): only an
 * install from before that move has any to offer, so everyone else's launch leaves its code out and never reads it.
 */
export const MovedOutNotice = lateView<ComponentProps<typeof Notice>>(() => import('./moved-out-notice.tsx').then(({ MovedOutNotice }) => MovedOutNotice), {
  needed: ({ workFolder }) => !!workFolder.movedOut?.length,
  fallback: () => null,
})
