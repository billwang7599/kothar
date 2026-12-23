import type { ComponentProps } from 'react'
import { lateView } from './late.ts'
import type { ExtensionViewer as Viewer } from './extension-view.tsx'

/**
 * An extension's panel (extension-view.tsx, with the diff view and the page frame it draws), loaded late (late.ts):
 * most launches show no extension panel, so its ~65 KB stays out of the app's main file. Fetched once the window is
 * idle; a panel already open at launch starts the fetch on its first draw (under the startup intro, which takes far
 * longer than a local file). Until it's in, the same quiet box the viewer draws while its view is on its way, so the
 * hand-over shows nothing new; if it fails, Try again in its place (late-failed.tsx).
 */
export const ExtensionViewer = lateView<ComponentProps<typeof Viewer>>(
  () => import('./extension-view.tsx').then(({ ExtensionViewer }) => ExtensionViewer),
  {
    idle: true,
    fallback: () => (
      <div className="flex min-h-24 items-start py-4" aria-busy="true" data-loading>
        <span className="sr-only">Loading…</span>
      </div>
    ),
  },
)
