import type { ComponentProps } from 'react'
import { lateView } from '../late.ts'
import type { WorkFolderDialog as Dialog } from './work-folder.tsx'

/**
 * The work-folder dialog (work-folder.tsx, with its profiles and Open with sections), loaded late (late.ts) like
 * Settings, which shares its code: it opens only when the user changes the work folder, or on first run when the
 * default folder is refused. It's fetched once the window is idle, so it opens with its code already in.
 */
export const WorkFolderDialog = lateView<ComponentProps<typeof Dialog>>(() => import('./work-folder.tsx').then(({ WorkFolderDialog }) => WorkFolderDialog), {
  needed: ({ open }) => open,
  idle: true,
})
