// A new version of an installed extension, told at the top of its own sidebar tab: one line with Update and Not now. The
// same update as its Settings page shows (settings/extensions.tsx): the same question, the same one under way, and the same
// Not now for this version, after which only Settings keeps Update. It knows only the last check, read from disk; it never
// asks the network. Loaded late (right-sidebar.tsx), and only for an extension that came from the Marketplace.
import { use } from 'react'
import type { ClientMessage } from '@kothar/core/shared'
import { Banner } from './banners.tsx'
import { Button } from './controls.tsx'
import { MarketContext } from './market-context.ts'
import { type Market, updatesKnown } from './market-rows.ts'
import { marketFailure } from './market-shared.tsx'
import { askAndUpdate, useMutedUpdates, usePending } from './market-updates.tsx'
import { useOnline } from './online.ts'
import { useSavedListing } from './settings/item-updates.tsx'
import { marketKey } from './state.ts'

const NONE: Market = { marketFailures: {} }

export function TabUpdate({ id, connected, send }: { id: string; connected: boolean; send: (m: ClientMessage) => void }) {
  const market = use(MarketContext) ?? NONE
  const askSaved = useSavedListing({ market, connected, send })
  const updating = usePending(market)
  const muted = useMutedUpdates()
  const online = useOnline()
  const row = updatesKnown(market).find((one) => one.type === 'extension' && one.id === id)
  if (!row) return <span ref={askSaved} hidden />
  const key = marketKey('extension', id)
  const busy = key in updating.pending
  if (muted.has(row) && !busy) return null
  const failure = busy ? undefined : market.marketFailures[key]
  return (
    <Banner
      tone={failure ? 'error' : 'info'}
      aria-label={`${row.name} update`}
      // Short enough for one line beside its buttons in the narrowest sidebar; a longer one (why it failed) takes a line of
      // its own, over them.
      className="[&>[data-notice-words]]:basis-auto"
      data-tab-update={busy ? 'busy' : failure ? 'failed' : 'available'}
      action={
        !busy && (
          <>
            <Button variant="primary" disabled={!connected} onClick={() => void askAndUpdate([row], market, updating, send)}>
              {failure ? 'Try again' : 'Update'}
            </Button>
            <Button variant="ghost" onClick={() => muted.add(row)}>
              Not now
            </Button>
          </>
        )
      }
    >
      {busy ? `Updating to ${row.latest}…` : failure ? marketFailure(failure.error, online) : `${row.latest} is available`}
    </Banner>
  )
}
