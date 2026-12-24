import type { ComponentProps } from 'react'
import { lateView } from './late.ts'
import type { SettingsDialog as Dialog } from './settings.tsx'

/**
 * Settings (settings.tsx and most of settings/), loaded late (late.ts): none of its pages draw at launch. It's fetched
 * once the window is idle after launch, so ⌘, almost always opens it with its code already in; opened sooner, it
 * appears the moment its file has loaded, with nothing drawn before.
 */
export const SettingsDialog = lateView<ComponentProps<typeof Dialog>>(() => import('./settings.tsx').then(({ SettingsDialog }) => SettingsDialog), {
  needed: ({ open }) => open,
  idle: true,
})
