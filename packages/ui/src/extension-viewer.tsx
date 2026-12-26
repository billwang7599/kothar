import type { ComponentProps, ReactNode } from 'react'
import { Contained } from './contained.tsx'
import { lateView } from './late.ts'
import type { ExtensionViewer as Viewer } from './extension-view.tsx'
import type { Icicle as IcicleChart } from './extension-icicle.tsx'

// The panel's own late parts are defined here, in launch code, so their idle fetches start at launch as before, not
// once the panel's code is in, and the panel's file carries no list of their files.
export { MarkdownEditor } from './markdown-editor.tsx'

/**
 * An extension's panel (extension-view.tsx, with the diff view and the page frame it draws), loaded late (late.ts):
 * most launches show no extension panel, so its ~65 KB stays out of the app's main file. Fetched once the window is
 * idle; a panel already open at launch starts the fetch on its first draw (under the startup intro, which takes far
 * longer than a local file). Until it's in, the same quiet box the viewer draws while its view is on its way, so the
 * hand-over shows nothing new; if it fails, Try again in its place (late-failed.tsx).
 */
const LateViewer = lateView<ComponentProps<typeof Viewer>>(
  () => import('./extension-view.tsx').then(({ ExtensionViewer }) => ExtensionViewer),
  {
    idle: true,
    fallback: () => <LoadingBox />,
  },
)

/** The panel, contained: a view it can't draw shows a notice in its place until the extension sends another. */
export const ExtensionViewer = Object.assign(
  (props: ComponentProps<typeof Viewer>) => (
    <Contained text="This panel couldn't be shown." from={[props.view, props.error]}>
      <LateViewer {...props} />
    </Contained>
  ),
  { late: LateViewer.late },
)

/**
 * The icicle chart (extension-icicle.tsx), loaded late (late.ts): only a view that draws one, such as Memory's map,
 * needs it. Fetched once the window is idle after launch, so it's almost always in when one first shows; sooner, it
 * draws the moment its file lands.
 */
export const Icicle = lateView<ComponentProps<typeof IcicleChart>>(() => import('./extension-icicle.tsx').then(({ Icicle }) => Icicle), { idle: true })

/** Where a panel will draw, while it's on its way: its code (here) or its view (extension-view.tsx's Loading, which adds
 * its dots after a moment). */
export const LoadingBox = ({ children }: { children?: ReactNode }) => (
  <div className="flex min-h-24 items-start py-4" aria-busy="true" data-loading>
    <span className="sr-only">Loading…</span>
    {children}
  </div>
)
