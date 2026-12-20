import type { ComponentProps } from 'react'
import { lateView } from './late.ts'
import type { ImportSetupDialog as ImportDialog } from './import-projects.tsx'
import type { SetupScreen as Screen } from './setup-screen.tsx'
import { introPlayed, savedSetupStep } from './setup-session.ts'

/**
 * The setup screen (setup-screen.tsx, with the intro's field), loaded late (late.ts): a set-up window that has played
 * the intro draws none of it. When it's next, it's fetched at once (introDue, below, and main.tsx waits for it before
 * the first frame, so the intro is there from the start); otherwise once the window is idle, like Settings.
 */
export const SetupScreen = lateView<ComponentProps<typeof Screen>>(() => import('./setup-screen.tsx').then(({ SetupScreen }) => SetupScreen), {
  needed: ({ open }) => open,
  idle: true,
})

/** Whether this window opens on the intro: the setup screen's code must be in before its first frame. */
export const introDue = () => !introPlayed()

// A reload partway through setup comes back to it as soon as the core answers: fetched now, not at idle.
if (introDue() || savedSetupStep()) void SetupScreen.late.start().catch(() => {})

/** Import from your setup (import-projects.tsx, carryover.tsx), loaded late: it opens only on demand. */
export const ImportSetupDialog = lateView<ComponentProps<typeof ImportDialog>>(
  () => import('./import-projects.tsx').then(({ ImportSetupDialog }) => ImportSetupDialog),
  { needed: ({ open }) => open, idle: true },
)
