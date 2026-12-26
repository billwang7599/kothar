import type { ComponentProps } from 'react'
import { lateView } from '../late.ts'
import type { ToolFrameView as View } from './tool-frame.tsx'

/**
 * An MCP App's page under its tool call (tool-frame.tsx, with the page frame it draws), loaded late (late.ts): most
 * chats have none, so its ~14 KB stays out of the app's main file. Fetched once the window is idle after launch, or at
 * once for a chat that shows one. Until it's in, its label holds its place at the height the page's own first draw has.
 */
export const ToolFrameView = lateView<ComponentProps<typeof View>>(() => import('./tool-frame.tsx').then(({ ToolFrameView }) => ToolFrameView), {
  idle: true,
  fallback: ({ frame }) => (
    <div className="flex min-w-0 flex-col gap-4" aria-busy="true" data-tool-frame-loading>
      <div className="flex min-h-24 min-w-0 items-center gap-8">
        <span className="min-w-0 flex-1 truncate text-xs text-muted">{frame.label}</span>
      </div>
      <div />
    </div>
  ),
})
