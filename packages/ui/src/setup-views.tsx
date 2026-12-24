import type { ComponentProps } from 'react'
import { lateView } from './late.ts'
import type { ImportSetupDialog as ImportDialog } from './import-projects.tsx'

/**
 * The setup screen stays in launch code: it holds the intro, which plays on every launch (a new window's session),
 * so it's needed before the first frame almost every time. Fetching it as a file of its own made the window wait for
 * it and added a long task to the intro (bench/perf intro.longTaskMs, 288 → ~420 ms).
 */
export { SetupScreen } from './setup-screen.tsx'

/** Import from your setup (import-projects.tsx, carryover.tsx), loaded late: it opens only on demand. */
export const ImportSetupDialog = lateView<ComponentProps<typeof ImportDialog>>(
  () => import('./import-projects.tsx').then(({ ImportSetupDialog }) => ImportSetupDialog),
  { needed: ({ open }) => open, idle: true },
)
