// Settings → Browser: a page of its own, as Browser is part of Kothar rather than an extension to turn on in the
// Extensions list. It's the Browser extension's page (its switch, Connect Chrome and pairing, the out-of-date Chrome
// extension notice and its options), drawn where the nav lists General and Engines.
import { ExtensionPage } from './extensions.tsx'
import { ANCHORS, ownPage } from './search.ts'
import type { PageProps } from './types.ts'

export function BrowserPage({ extensions, connected, send }: PageProps) {
  const browser = extensions.find((extension) => ownPage(extension) === 'browser')
  return (
    <section id={ANCHORS.browser} aria-label="Browser" className="flex scroll-mt-12 flex-col rounded transition-colors">
      {browser ? (
        <ExtensionPage extension={browser} connected={connected} send={send} own />
      ) : (
        <p className="text-sm text-muted">{connected ? 'Browser isn’t loaded in this Kothar.' : 'Connecting to Kothar…'}</p>
      )}
    </section>
  )
}
