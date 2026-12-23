// The parts of Kothar built as extensions, where Settings shows them: Plan, Memory, Skills, MCP servers and Browser each on a
// page of its own (OWN_PAGES), every other one as a section of Agents (placeOf). None is on the Extensions page, which
// lists only what's installed from the Marketplace.
import type { ExtensionInfo } from '@kothar/core/shared'
import { DocsLink, ExtensionPage, summaryOf } from './extensions.tsx'
import { Section } from './rows.tsx'
import { hasRowsOf, OWN_PAGE_ANCHORS, PARTS_PAGE, placeOf, type OwnPage } from './search.ts'
import type { PageProps } from './types.ts'

/** The part of Kothar a page of its own is for, if this Kothar has it. */
export const partOf = (extensions: ExtensionInfo[], page: OwnPage) =>
  extensions.find((extension) => placeOf(extension)?.page === page)

/**
 * The longer explanation behind a page's ⓘ, next to its one-line description. Browser's line says what it is; this
 * says how it behaves, without repeating it or its Your Chrome section (connect Chrome once, then every space).
 */
export const BROWSER_MORE =
  'Agents work in the background: Chrome never comes forward or asks you anything on its own. When a page needs ' +
  'you, such as a sign-in, you get one notice and open the tab when you choose.'
const MORE: Partial<Record<OwnPage, string>> = { browser: BROWSER_MORE }
/** Browser is off until the user connects Chrome once: turning it on is that first step, so it's a button that says so. */
export const BROWSER_TURN_ON = 'Connect Chrome'
// What Browser's `needs` says only while Chrome has never connected (extensions/browser/index.ts NEEDS_CHROME).
export const BROWSER_WAITING = 'Connect Chrome to start'
const TURN_ON: Partial<Record<OwnPage, { label: string; waiting: string }>> = { browser: { label: BROWSER_TURN_ON, waiting: BROWSER_WAITING } }

/** A page of its own, such as Settings → Browser: the part's whole page, as a community extension's sub-page has. */
export function PartPage({ page, extensions, connected, send, openMarketplace }: PageProps & { page: OwnPage }) {
  const part = partOf(extensions, page)
  return (
    <section id={OWN_PAGE_ANCHORS[page]} aria-label={part?.name ?? page} className="flex scroll-mt-12 flex-col rounded transition-colors">
      {part ? (
        <ExtensionPage extension={part} connected={connected} send={send} openMarketplace={openMarketplace} as="own" more={MORE[page]} turnOn={TURN_ON[page]?.label} waiting={TURN_ON[page]?.waiting} />
      ) : (
        <p className="text-sm text-muted">{connected ? 'This part of Kothar isn’t loaded.' : 'Connecting to Kothar…'}</p>
      )}
    </section>
  )
}

/** The parts with no page of their own and something to set, as sections of Agents: Reconnect, Processes… */
export function PartSections({ extensions, connected, send, openMarketplace }: PageProps) {
  const parts = extensions.filter((extension) => placeOf(extension)?.page === PARTS_PAGE && hasRowsOf(extension))
  return parts.map((part) => (
    <Section
      key={part.id}
      id={placeOf(part)!.anchor}
      title={part.name}
      hint={summaryOf(part)}
      action={part.docs && <DocsLink extension={part} />}
      plain
    >
      <ExtensionPage extension={part} connected={connected} send={send} openMarketplace={openMarketplace} as="section" />
    </Section>
  ))
}
