// Settings → Marketplace → Updates: the installed extensions and themes that have a newer version, each with Update, and
// Update all; and the same row on an extension's own page. It shows what the last check found, read from disk; only Check now (or opening the Marketplace) asks
// anything of the network, since Kothar never contacts anything on its own.
import { useCallback, useState } from 'react'
import { agoSentence } from '@kothar/core/shared'
import { Button, ErrorText } from '../controls.tsx'
import type { MarketItem } from '../market-item.tsx'
import { knownListing, type Market, updatesKnown } from '../market-rows.ts'
import { marketFailure } from '../market-shared.tsx'
import { askAndUpdate, SeeChanges, Versions } from '../market-updates.tsx'
import { useOnline } from '../online.ts'
import { marketKey } from '../state.ts'
import { Steady } from '../steady.tsx'
import { Section, SettingRow, WithMore } from './rows.tsx'
import type { PageProps } from './types.ts'

export const UPDATES_ANCHOR = 'section-item-updates'
export const CHECKS_ONLY = 'Kothar checks only when you click Check now or open the Marketplace.'
const NO_MARKET: Market = { marketFailures: {} }

const keyOf = (row: Pick<MarketItem, 'type' | 'id'>) => marketKey(row.type, row.id)
const things = (count: number) => (count === 1 ? '1 item' : `${count} items`)

/**
 * Asks for the last check, read from Kothar's own disk, once Settings is open and has none: a ref for something in it.
 * So a waiting update shows without opening the Marketplace.
 */
export function useSavedListing({ market = NO_MARKET, marketplace = true, connected, send }: Pick<PageProps, 'market' | 'marketplace' | 'connected' | 'send'>) {
  const wanted = connected && marketplace && !market.catalog && fromMarketplace(market).length > 0
  return useCallback(
    (node: HTMLElement | null) => {
      if (node && wanted) send({ type: 'marketplace.list', saved: true })
    },
    [wanted, send],
  )
}

const fromMarketplace = ({ installed = [] }: Market) => installed.filter((item) => item.source !== 'local')

type UpdateRowProps = Pick<PageProps, 'connected'> & {
  row: MarketItem
  market: Market
  busy: boolean
  disabled?: boolean
  primary: boolean
  update: () => void
  /** Quiets this version (its row's dot); Update stays. */
  notNow?: () => void
}

/** One waiting update: its versions, what changed and Update, with its own progress and failure. */
export function UpdateRow({ row, market, busy, disabled, primary, connected, update, notNow }: UpdateRowProps) {
  const online = useOnline()
  const failure = !busy && market.marketFailures[keyOf(row)]
  return (
    <SettingRow
      name={row.name}
      description={
        <span className="flex flex-wrap items-baseline gap-x-6">
          <Versions row={row} />
          <SeeChanges row={row} />
        </span>
      }
      below={failure && <ErrorText>{marketFailure(failure.error, online)}</ErrorText>}
    >
      <Button
        variant={primary ? 'primary' : 'default'}
        disabled={!connected || busy || disabled}
        aria-label={busy ? `Updating ${row.name}…` : failure ? `Try again: ${row.name}` : `Update ${row.name}`}
        onClick={update}
      >
        <Steady room={['Updating…', 'Try again']}>{busy ? 'Updating…' : failure ? 'Try again' : 'Update'}</Steady>
      </Button>
      {notNow && (
        <Button variant="ghost" disabled={busy} onClick={notNow}>
          Not now
        </Button>
      )}
    </SettingRow>
  )
}

export function ItemUpdates({ market = NO_MARKET, marketplace = true, connected, send, updating }: PageProps) {
  const online = useOnline()
  const { catalog } = market
  // What a check replaces, while it's under way: answered once the catalog is another one.
  const [asked, setAsked] = useState<{ was: Market['catalog'] }>()
  if (asked && !connected) setAsked(undefined)
  const checking = !!asked && (asked.was === catalog || !!catalog?.saved)
  // The rows sent together last, for the one line saying how that went.
  const [batch, setBatch] = useState<MarketItem[]>([])
  const known = knownListing(market)
  const tracked = fromMarketplace(market)
  if (!tracked.length || !updating) return null
  if (!marketplace) {
    return (
      <Section id={UPDATES_ANCHOR} title="Updates">
        <p className="py-12 text-sm text-muted">Turn on the Marketplace to check for updates.</p>
      </Section>
    )
  }
  const rows = updatesKnown(market)
  const ready = rows.filter((row) => !(keyOf(row) in updating.pending))
  const mine = (known?.entries ?? []).filter((entry) => tracked.some((item) => item.kind === entry.kind && item.id === entry.id))
  const unread = mine.filter((entry) => !entry.latest).map((entry) => entry.name)

  // Nothing answered the last check, so older releases stand in.
  const stale = !catalog?.error && !catalog?.saved && mine.some((entry) => entry.asOf !== undefined)

  const update = async (these: MarketItem[]) => {
    if (await askAndUpdate(these, market, updating, send)) setBatch(these)
  }
  const check = () => {
    setAsked({ was: catalog })
    setBatch([])
    send({ type: 'marketplace.list' })
  }

  const name = rows.length
    ? rows.length === 1
      ? '1 update available'
      : `${rows.length} updates available`
    : !known
      ? catalog?.error
        ? 'Couldn’t check for updates'
        : 'Not checked yet'
      : unread.length
        ? 'No updates found'
        : 'Everything is up to date'
  const ago = known?.checkedAt === undefined ? '' : agoSentence(known.checkedAt)
  const found = [
    resultOf(batch, updating.outcome),
    catalog?.error && marketFailure(catalog.error, online),
    stale && 'Can’t check right now.',
    !catalog?.error && unread.length > 0 && `Couldn’t check ${unread.join(', ')}.`,
    ago && `${catalog?.error || stale ? 'Last checked' : 'Checked'} ${ago}.`,
  ]
    .filter(Boolean)
    .join(' ')
  const status = checking ? 'Checking…' : found
  return (
    <Section
      id={UPDATES_ANCHOR}
      title="Updates"
      action={
        rows.length > 1 && (
          <Button variant="primary" disabled={!connected || checking || !ready.length} onClick={() => void update(ready)}>
            <Steady room={['Update all', 'Updating…']}>{ready.length ? 'Update all' : 'Updating…'}</Steady>
          </Button>
        )
      }
    >
      <SettingRow
        name={name}
        description={
          // With nothing to say yet, the line says when Kothar checks; after that it's under ⓘ.
          // Checking… keeps the room of what it stands in for.
          <Steady status room={checking ? found || CHECKS_ONLY : undefined}>
            {status ? <WithMore text={status} more={CHECKS_ONLY} /> : CHECKS_ONLY}
          </Steady>
        }
      >
        <Button disabled={!connected || checking} onClick={check}>
          Check now
        </Button>
      </SettingRow>
      {rows.map((row) => (
        <UpdateRow
          key={keyOf(row)}
          row={row}
          market={market}
          busy={keyOf(row) in updating.pending}
          disabled={checking}
          primary={rows.length === 1}
          connected={connected}
          update={() => void update([row])}
        />
      ))}
    </Section>
  )
}

/** How the updates sent together went, once every one is answered: "Updated 3 items. 1 couldn't update." */
function resultOf(batch: readonly MarketItem[], outcome: (key: string) => 'done' | 'failed' | 'pending' | undefined) {
  const went = batch.map((row) => outcome(keyOf(row)))
  if (!went.length || went.includes('pending')) return ''
  const done = went.filter((o) => o === 'done').length
  const failed = went.filter((o) => o === 'failed').length
  return [
    done > 0 && (batch.length === 1 ? `Updated ${batch[0]!.name}.` : `Updated ${things(done)}.`),
    failed > 0 && (batch.length === 1 ? `${batch[0]!.name} couldn’t update.` : `${things(failed)} couldn’t update.`),
  ]
    .filter(Boolean)
    .join(' ')
}
